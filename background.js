'use strict';

// background.js — Reach out (Gemini BYOK)
// Direct-to-Google Gemini API integration. No external backend server.

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

function tabStateKey(tabId) {
  return `tab_${tabId}`;
}

function extractLinkedInProfileId(url) {
  try {
    const parsed = new URL(String(url || ''));
    if (!/^([a-z0-9-]+\.)*linkedin\.com$/i.test(parsed.hostname)) return null;
    const match = parsed.pathname.match(/^\/in\/([^/?#]+)/i);
    if (!match) return null;
    return decodeURIComponent(match[1]).trim().toLowerCase();
  } catch (_) {
    return null;
  }
}

function extractLinkedInThreadId(url) {
  try {
    const parsed = new URL(String(url || ''));
    if (!/^([a-z0-9-]+\.)*linkedin\.com$/i.test(parsed.hostname)) return null;
    const match = parsed.pathname.match(/^\/messaging\/(?:thread\/)?([^/?#]+)/i);
    return match ? `thread-${decodeURIComponent(match[1]).toLowerCase()}` : null;
  } catch (_) {
    return null;
  }
}

async function getTabState(tabId) {
  const result = await chrome.storage.session.get(tabStateKey(tabId));
  return result[tabStateKey(tabId)] || null;
}

async function setTabState(tabId, state) {
  await chrome.storage.session.set({ [tabStateKey(tabId)]: state });
  return state;
}

async function ensureTabState(tabId, profileId) {
  const existing = await getTabState(tabId);
  if (existing?.profileId === profileId) return { state: existing, fresh: false };
  const state = {
    profileId,
    status: 'idle',
    scrapedData: null,
    draftMessage: ''
  };
  await setTabState(tabId, state);
  return { state, fresh: true };
}

async function updateTabState(tabId, profileId, changes) {
  const current = await getTabState(tabId);
  if (!current || current.profileId !== profileId) return null;
  const next = { ...current, ...changes };
  await setTabState(tabId, next);
  return next;
}

async function markGenerationStarted(tabId, profileId) {
  if (tabId && profileId) {
    await updateTabState(tabId, profileId, { status: 'generating' });
  }
}

async function markGenerationFinished(tabId, profileId, message) {
  if (tabId && profileId) {
    await updateTabState(tabId, profileId, {
      status: 'done',
      draftMessage: message
    });
  }
}

async function markGenerationFailed(tabId, profileId) {
  if (tabId && profileId) {
    await updateTabState(tabId, profileId, { status: 'error' });
  }
}

chrome.tabs.onRemoved.addListener((tabId) => {
  chrome.storage.session.remove(tabStateKey(tabId));
});

chrome.webNavigation.onHistoryStateUpdated.addListener(async details => {
  if (details.frameId !== 0) return;
  const profileId = extractLinkedInProfileId(details.url) || extractLinkedInThreadId(details.url);
  const existing = await getTabState(details.tabId);
  if (existing?.profileId !== profileId) {
    await setTabState(details.tabId, {
      profileId,
      status: 'idle',
      scrapedData: null,
      draftMessage: ''
    });
  }
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo) => {
  if (!changeInfo.url) return;
  const profileId = extractLinkedInProfileId(changeInfo.url) || extractLinkedInThreadId(changeInfo.url);
  const existing = await getTabState(tabId);
  if (existing?.profileId !== profileId) {
    await setTabState(tabId, {
      profileId,
      status: 'idle',
      scrapedData: null,
      draftMessage: ''
    });
  }
});

// ─── Router ───────────────────────────────────────────────────────────────────
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {

  if (message.type === 'ENSURE_TAB_STATE') {
    ensureTabState(message.tabId, message.profileId)
      .then(result => sendResponse({ success: true, ...result }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.action === 'scrapeProfile') {
    handleScrapeProfile(sendResponse);
    return true;
  }

  if (message.action === 'scrapeConversation') {
    handleScrapeConversation(sendResponse);
    return true;
  }

  if (message.action === 'generateGeminiReply') {
    handleGeminiReply(message.data, sendResponse);
    return true;
  }

  if (message.action === 'generateGeminiMessage') {
    handleGeminiGenerate(message.data, sendResponse);
    return true;
  }

  if (message.action === 'insertMessage') {
    handleInsertMessage(message.message, sendResponse);
    return true;
  }

  if (message.type === 'TEST_GEMINI') {
    handleTestGemini(message.payload, sendResponse);
    return true;
  }

  if (message.type === 'SAVE_RECENT') {
    chrome.storage.local.get(['recentContacts'], (result) => {
      const recent  = result.recentContacts || [];
      const updated = [message.payload, ...recent.filter(c => c.profileUrl !== message.payload.profileUrl)].slice(0, 5);
      chrome.storage.local.set({ recentContacts: updated });
      sendResponse({ status: 'saved' });
    });
    return true;
  }

  if (message.type === 'GET_RECENT') {
    chrome.storage.local.get(['recentContacts'], (result) => {
      sendResponse({ contacts: result.recentContacts || [] });
    });
    return true;
  }
});

// ─── Scrape profile from active tab ───────────────────────────────────────────
async function handleScrapeConversation(sendResponse) {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs[0];
    if (!tab?.id) throw new Error('No active tab found.');
    if (!tab.url || !tab.url.includes('linkedin.com')) {
      throw new Error('Please open a LinkedIn conversation.');
    }

    let result;
    try {
      result = await chrome.tabs.sendMessage(tab.id, { action: 'scrapeConversation' });
    } catch (_) {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content_script.js'] });
      await delay(400);
      result = await chrome.tabs.sendMessage(tab.id, { action: 'scrapeConversation' });
    }

    if (!result?.success) throw new Error(result?.error || 'Could not read the conversation.');
    sendResponse({ success: true, data: result.data });
  } catch (err) {
    sendResponse({ success: false, error: err.message });
  }
}

async function handleGeminiReply(data, sendResponse) {
  try {
    const { chatData, instructions, settings, tabId, profileId } = data;
    const key = (settings?.geminiApiKey || '').trim();
    const model = (settings?.geminiModel || 'gemini-2.5-flash-lite').trim();
    if (!key) throw new Error('No Gemini API key found. Add it in Settings.');
    await markGenerationStarted(tabId, profileId);
    const message = await callGemini(key, model, buildReplyPrompt(chatData, instructions), instructions);
    const reply = cleanGeneratedMessage(message);
    await markGenerationFinished(tabId, profileId, reply);
    sendResponse({ success: true, generatedMessage: reply });
  } catch (err) {
    await markGenerationFailed(data.tabId, data.profileId);
    sendResponse({ success: false, error: normalizeGeminiError(err) });
  }
}

function buildReplyPrompt(chatData, instructions) {
  const conversation = (chatData?.messages || [])
    .map(message => `${message.sender}: ${message.text}`)
    .join('\n\n');
  return `You are writing a natural LinkedIn chat reply.

RECIPIENT
Name: ${chatData?.name || 'Unknown'}
Headline: ${chatData?.headline || 'Not available'}
Profile: ${chatData?.profileUrl || 'Not available'}

CONVERSATION
${conversation || 'No messages found'}

CUSTOM INSTRUCTIONS
${String(instructions || '').trim() || 'Reply naturally and appropriately to the latest message'}

RULES
- Reply only to the conversation above.
- Use the latest relevant message as the main context.
- Do not invent facts or commitments.
- Be concise, professional, and conversational.
- Output only the reply text.`;
}

async function handleScrapeProfile(sendResponse) {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab  = tabs[0];
    if (!tab) throw new Error('No active tab found.');
    if (!tab.url || !tab.url.includes('linkedin.com')) {
      throw new Error('Please navigate to a LinkedIn profile page first.');
    }

    let result;
    try {
      result = await chrome.tabs.sendMessage(tab.id, { action: 'scrapeProfile' });
    } catch (_) {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content_script.js'] });
      await delay(400);
      result = await chrome.tabs.sendMessage(tab.id, { action: 'scrapeProfile' });
    }

    if (!result?.success) throw new Error(result?.error || 'Scrape failed.');
    const profileId = extractLinkedInProfileId(tab.url);
    if (profileId) {
      await updateTabState(tab.id, profileId, {
        status: 'loading',
        scrapedData: { profile: result.data }
      });
    }
    sendResponse({ success: true, data: result.data });
  } catch (err) {
    sendResponse({ success: false, error: err.message });
  }
}

async function handleInsertMessage(message, sendResponse) {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs[0];
    if (!tab?.id) throw new Error('No active tab found.');
    if (!tab.url || !tab.url.includes('linkedin.com')) {
      throw new Error('Please navigate to LinkedIn first.');
    }

    let result;
    try {
      result = await chrome.tabs.sendMessage(tab.id, { action: 'insertMessage', message });
    } catch (_) {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content_script.js'] });
      await delay(400);
      result = await chrome.tabs.sendMessage(tab.id, { action: 'insertMessage', message });
    }

    if (!result?.success) throw new Error(result?.error || 'Could not insert the message.');
    sendResponse({ success: true });
  } catch (err) {
    sendResponse({ success: false, error: err.message });
  }
}

// ─── Gemini BYOK mode ─────────────────────────────────────────────────────────
// Direct-to-Google path. Your Gemini key is sent directly to Google's Gemini API.
async function handleTestGemini({ key, model }, sendResponse) {
  try {
    if (!key || !model) throw new Error('Gemini API key and model are required.');
    const result = await callGemini(key, model, 'Reply with exactly: OK');
    sendResponse({ valid: Boolean(result) });
  } catch (err) {
    sendResponse({ valid: false, reason: normalizeGeminiError(err) });
  }
}

async function handleGeminiGenerate(data, sendResponse) {
  try {
    const { profileData, settings, messageType, tone, instructions, tabId, profileId } = data;
    await markGenerationStarted(tabId, profileId);
    const key = (settings?.geminiApiKey || '').trim();
    const model = (settings?.geminiModel || 'gemini-2.5-flash-lite').trim();
    if (!key) throw new Error('No Gemini API key found. Add it in Settings.');
    if (!model) throw new Error('Enter a Gemini model ID in Settings.');

    const p = normalizeProfile(profileData);
    const hooks = buildHooks(p);
    const prompt = buildGeminiPrompt({ profileData: p, hooks, settings, messageType, tone, instructions });
    const message = await callGemini(key, model, prompt, instructions);
    const generatedMessage = cleanGeneratedMessage(message);
    await markGenerationFinished(tabId, profileId, generatedMessage);
    sendResponse({ success: true, generatedMessage });
  } catch (err) {
    await markGenerationFailed(data.tabId, data.profileId);
    sendResponse({ success: false, error: normalizeGeminiError(err) });
  }
}

function buildGeminiPrompt({ profileData, hooks, settings, messageType, tone, instructions }) {
  const profile = JSON.stringify({
    name: profileData.name,
    headline: profileData.headline,
    title: profileData.currentTitle,
    company: profileData.currentCompany,
    location: profileData.location,
    about: truncate(profileData.about, 500),
    recentPosts: profileData.recentPosts,
    skills: profileData.skills,
    experienceEntries: profileData.experienceEntries,
    pastCompanies: profileData.pastCompanies,
    educationEntries: profileData.educationEntries
  }, null, 2);

  return `You are a LinkedIn outreach message writer.

TASK
Write one concise, natural LinkedIn message for the target profile below.

MESSAGE TYPE: ${messageType}
TONE: ${tone}

TARGET PROFILE
${profile}

PERSONALIZATION SIGNALS
${hooks.join(' | ') || 'None available'}

SENDER
Name: ${settings?.userName || '(not given)'}
Bio: ${settings?.userBio || '(not given)'}

CUSTOM INSTRUCTIONS
${instructions?.trim() || 'None'}

${messageType === 'Job' || messageType === 'Referral'
  ? `MESSAGE LENGTH
If CUSTOM INSTRUCTIONS contains a character limit or exact length target, follow that target strictly and ignore the default 500–700 character range.
Otherwise, write a detailed message between 300 and 500 characters.`
  : 'MESSAGE LENGTH\nKeep the default natural and concise style for Networking or Collaboration.'}

RULES
- Use only information present in the supplied profile and sender context.
- Follow every custom instruction, especially character limits and exact length targets.
- Personalize around one or two concrete, relevant signals from the profile.
- Do not invent a relationship, achievement, company fact, or shared experience.
- Avoid generic openings such as "I hope you're doing well" or "I came across your profile".
- Do not mention that you are an AI.
- Keep it conversational and human.
- Keep the message conversational and natural.
- Output ONLY the message text. No quotation marks, labels, analysis, or bullet points.`;
}

async function callGemini(apiKey, model, prompt, instructions = '') {
  const explicitChars = extractCharacterTarget(instructions);
  const maxOutputTokens = explicitChars ? Math.max(300, Math.ceil(explicitChars * 1.5)) : 800;
  const url = `${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.7, maxOutputTokens }
    })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message || `Gemini API returned HTTP ${res.status}.`);
  const text = data?.candidates?.[0]?.content?.parts?.map(part => part.text || '').join('').trim();
  if (!text) throw new Error('Gemini returned an empty response.');
  return text;
}

function cleanGeneratedMessage(text) {
  return String(text || '').replace(/^```(?:text)?\s*/i, '').replace(/\s*```$/i, '').trim();
}

function normalizeGeminiError(err) {
  const msg = err?.message || String(err);
  if (/API key not valid|invalid api key|unauthenticated|401/i.test(msg)) return 'Invalid Gemini API key.';
  if (/not found|404/i.test(msg)) return 'Gemini model not found. Check the model ID in Settings.';
  if (/permission|403/i.test(msg)) return 'Gemini API access was denied. Check your API key/project restrictions.';
  if (/quota|rate limit|429/i.test(msg)) return 'Gemini quota or rate limit reached.';
  return msg;
}

// ─── Profile helpers ──────────────────────────────────────────────────────────
function normalizeProfile(raw = {}) {
  return {
    name:              (raw.name || '').trim(),
    firstName:         ((raw.name || '').trim().split(/\s+/)[0]) || 'there',
    headline:          raw.headline || '',
    currentTitle:      raw.currentTitle || '',
    currentCompany:    raw.currentCompany || '',
    location:          raw.location || '',
    about:             raw.about || '',
    recentPosts:       raw.recentPosts || [],
    experienceEntries: raw.experienceEntries || [],
    pastCompanies:     raw.pastCompanies || [],
    educationEntries:  raw.educationEntries || [],
    skills:            raw.skills || [],
    profileUrl:        raw.profileUrl || ''
  };
}

function buildHooks(p) {
  const hooks = [];
  if (p.recentPosts.length) hooks.push(`Recent post: "${truncate(p.recentPosts[0], 90)}"`);
  if (p.currentTitle && p.currentCompany) hooks.push(`Works as ${p.currentTitle} at ${p.currentCompany}`);
  else if (p.currentCompany) hooks.push(`Currently at ${p.currentCompany}`);
  if (p.skills.length) hooks.push(`Skilled in ${p.skills.slice(0, 3).join(', ')}`);
  if (p.pastCompanies.length) hooks.push(`Previously at ${p.pastCompanies.slice(0, 2).join(' and ')}`);
  if (p.educationEntries.length) hooks.push(`Studied at ${stringify(p.educationEntries[0])}`);
  if (!hooks.length && p.headline) hooks.push(`Headline: ${p.headline}`);
  return hooks.slice(0, 3);
}

// ─── Utils ────────────────────────────────────────────────────────────────────
function truncate(s, n) { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; }
function extractCharacterTarget(text) {
  const match = String(text || '').match(/(\d{2,4})\s*(?:characters?|chars?|c\b)/i);
  return match ? Math.min(4000, Number(match[1])) : null;
}
function stringify(x) { return typeof x === 'string' ? x : (x?.school || x?.name || x?.title || Object.values(x || {}).join(', ')); }
function delay(ms) { return new Promise(r => setTimeout(r, ms)); }
