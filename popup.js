'use strict';

// ─── State ────────────────────────────────────────────────────────────────────
let currentProfile   = null;
let isGenerating     = false;
let currentTabId     = null;
let currentProfileId = null;
let tabStateSaveTimer = null;
let replyMode        = false;
let replyChatData    = null;

function saveTabStateSoon() {
  clearTimeout(tabStateSaveTimer);
  tabStateSaveTimer = setTimeout(saveTabState, 120);
}

async function saveTabState() {
  if (!currentTabId || !currentProfileId) return;
  const key = `tab_${currentTabId}`;
  const existing = await chrome.storage.session.get(key);
  const existingState = existing[key];
  const messageVisible = !document.getElementById('message-section')?.classList.contains('hidden');
  const scrapedData = {
    profile: currentProfile,
    messageType: document.getElementById('message-type')?.value || 'Networking',
    tone: document.getElementById('tone')?.value || 'Neutral',
    instructions: document.getElementById('message-instructions')?.value || '',
    messageVisible,
    profileVisible: !document.getElementById('profile-section')?.classList.contains('hidden'),
    activeTab: document.querySelector('.tab-btn.active')?.dataset.tab || 'current'
  };
  await chrome.storage.session.set({
    [key]: {
      profileId: currentProfileId,
      status: existingState?.status === 'generating' ? 'generating' : messageVisible ? 'done' : 'idle',
      scrapedData,
      draftMessage: document.getElementById('generated-message')?.value || ''
    }
  });
}

async function restoreTabState(state) {
  const data = state?.scrapedData || {};
  currentProfile = data.profile || null;
  replyMode = false;
  replyChatData = null;
  document.getElementById('message-type').value = data.messageType || 'Networking';
  document.getElementById('tone').value = data.tone || 'Neutral';
  document.getElementById('message-instructions').value = data.instructions || '';
  document.getElementById('generated-message').value = state?.draftMessage || '';
  updateCharCount();
  const messageVisible = data.messageVisible !== undefined
    ? data.messageVisible
    : Boolean(state?.draftMessage);
  const profileVisible = data.profileVisible !== undefined
    ? data.profileVisible
    : Boolean(currentProfile);
  document.getElementById('message-section').classList.toggle('hidden', !messageVisible);
  document.getElementById('profile-section').classList.toggle('hidden', !profileVisible);
  if (currentProfile && profileVisible) renderProfileCard(currentProfile);
  applyReplyModeUI();
  if (state?.status === 'loading' || state?.status === 'generating') {
    setButtonLoading('scrape-btn', 'btn-label', 'btn-spinner', true, 'Generating…');
  }
  switchTab(data.activeTab || 'current', false);
}

function resetWorkspaceUI() {
  currentProfile = null;
  replyMode = false;
  replyChatData = null;
  document.getElementById('generated-message').value = '';
  document.getElementById('message-section').classList.add('hidden');
  document.getElementById('profile-section').classList.add('hidden');
  updateCharCount();
}

// ─── Boot ─────────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', async () => {
  initTabs();
  wireSettingsEvents();
  wireCurrentEvents();
  wireRecentEvents();
  wireTabStatePersistence();
  initReplyMode();
  await checkCurrentPage();
  await loadSettings();
  await restoreCurrentTab();
  await renderRecentContacts();
  await checkGeminiKeyStatus();
});

async function restoreCurrentTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs[0];
  currentTabId = tab?.id || null;
  currentProfileId = extractLinkedInProfileId(tab?.url) || extractLinkedInThreadId(tab?.url);
  if (!currentTabId || !currentProfileId) {
    resetWorkspaceUI();
    return;
  }
  const result = await sendToBackground({
    type: 'ENSURE_TAB_STATE',
    tabId: currentTabId,
    profileId: currentProfileId
  });
  if (result.fresh) {
    resetWorkspaceUI();
    const s = await loadStoredSettings();
    if ((s.geminiApiKey || '').trim() && extractLinkedInProfileId(tab?.url)) {
      await handleScrapeAndGenerate();
    }
  } else {
    await restoreTabState(result.state);
  }
}

// ─── Gemini API key status banner ─────────────────────────────────────────────
async function checkGeminiKeyStatus() {
  const s = await loadStoredSettings();
  const warning = document.getElementById('no-key-warning');
  const hasKey = Boolean((s.geminiApiKey || '').trim());
  warning.classList.toggle('hidden', hasKey);
}

// ─── Tabs ─────────────────────────────────────────────────────────────────────
function initTabs() {
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });
}

function switchTab(name, persist = true) {
  document.querySelectorAll('.tab-btn').forEach(b => {
    const active = b.dataset.tab === name;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
  document.getElementById(`tab-${name}`)?.classList.add('active');
  if (name === 'recent') renderRecentContacts();
  if (persist) saveTabStateSoon();
}

// ─── Page check ───────────────────────────────────────────────────────────────
async function checkCurrentPage() {
  let tab = null;
  let onProfile = false;
  for (let attempt = 0; attempt < 5; attempt++) {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    tab = tabs[0] || null;
    onProfile = Boolean(extractLinkedInProfileId(tab?.url || tab?.pendingUrl));
    if (onProfile) break;
    await new Promise(resolve => setTimeout(resolve, 200));
  }

  document.getElementById('scrape-btn').disabled = !onProfile;
  document.getElementById('page-warning').classList.toggle('hidden', onProfile || replyMode);

  if (tab?.id) currentTabId = tab.id;
  if (onProfile) currentProfileId = extractLinkedInProfileId(tab.url || tab.pendingUrl);
  return onProfile;
}

// ─── Wire events ──────────────────────────────────────────────────────────────
function wireCurrentEvents() {
  document.getElementById('scrape-btn').addEventListener('click', handleScrapeAndGenerate);
  document.getElementById('insert-btn').addEventListener('click', handleInsert);
  document.getElementById('regenerate-btn').addEventListener('click', handleRegenerate);
  document.getElementById('copy-btn').addEventListener('click', handleCopy);
  document.getElementById('generated-message').addEventListener('input', updateCharCount);
}

function wireSettingsEvents() {
  document.getElementById('save-settings-btn').addEventListener('click', handleSaveSettings);
  document.getElementById('test-gemini-btn').addEventListener('click', handleTestGemini);
  document.getElementById('gemini-api-key').addEventListener('keydown', e => {
    if (e.key === 'Enter') handleTestGemini();
  });

  // Resume upload
  const dropArea = document.getElementById('file-upload-area');
  dropArea.addEventListener('click', () => document.getElementById('resume-upload').click());
  dropArea.addEventListener('dragover', (e) => { e.preventDefault(); dropArea.classList.add('drag-over'); });
  dropArea.addEventListener('dragleave', () => dropArea.classList.remove('drag-over'));
  dropArea.addEventListener('drop', (e) => {
    e.preventDefault();
    dropArea.classList.remove('drag-over');
    const file = e.dataTransfer.files[0];
    if (file) processResumeFile(file);
  });
  document.getElementById('resume-upload').addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (file) processResumeFile(file);
  });
}

function wireRecentEvents() {
  document.getElementById('clear-recent-btn').addEventListener('click', async () => {
    await Cache.clearContacts();
    renderRecentContacts();
  });
}

function wireTabStatePersistence() {
  ['message-type', 'tone', 'message-instructions'].forEach(id => {
    const el = document.getElementById(id);
    el.addEventListener('change', saveTabStateSoon);
    el.addEventListener('input', saveTabStateSoon);
  });

  document.getElementById('generated-message').addEventListener('input', saveTabStateSoon);
  window.addEventListener('beforeunload', saveTabState);
}

// ─── Reply Mode ───────────────────────────────────────────────────────────────
function initReplyMode() {
  document.getElementById('reply-mode-toggle').addEventListener('click', toggleReplyMode);
  document.getElementById('generate-reply-btn').addEventListener('click', handleGenerateReply);
  chrome.tabs.onActivated?.addListener(async () => {
    await checkCurrentPage();
  });
  chrome.tabs.onUpdated?.addListener(async (tabId, changeInfo) => {
    if (tabId !== currentTabId) return;
    if (changeInfo.url || changeInfo.status === 'complete') await checkCurrentPage();
  });
  applyReplyModeUI();
}

function toggleReplyMode() {
  replyMode = !replyMode;
  applyReplyModeUI();
  checkCurrentPage();
  if (replyMode) handleScrapeConversation();
}

function applyReplyModeUI() {
  const toggle = document.getElementById('reply-mode-toggle');
  toggle.classList.toggle('active', replyMode);
  toggle.setAttribute('aria-pressed', String(replyMode));
  document.getElementById('reply-mode-label').textContent = replyMode ? 'Replying' : 'Reply Mode';
  document.getElementById('outreach-ui').classList.toggle('hidden', replyMode);
  document.getElementById('reply-ui').classList.toggle('hidden', !replyMode);
  checkCurrentPage();

  if (replyChatData) renderReplyContext(replyChatData);
}

function renderReplyContext(chat) {
  document.getElementById('reply-context-name').textContent = chat.name || 'LinkedIn conversation';
  document.getElementById('reply-context-headline').textContent =
    chat.headline || `${chat.messages?.length || 0} recent messages found`;
}

async function handleScrapeConversation() {
  setButtonLoading('generate-reply-btn', 'generate-reply-label', 'generate-reply-spinner', true, 'Reading conversation…');
  try {
    const chat = await sendToBackground({ action: 'scrapeConversation' });
    replyChatData = chat;
    renderReplyContext(chat);
    showCurrentStatus(
      chat.messages?.length
        ? `Conversation loaded: ${chat.wordCount || chat.messages.length} words from ${chat.messages.length} messages.`
        : 'Conversation opened, but no messages were found.',
      chat.messages?.length ? 'success' : 'error'
    );
  } catch (err) {
    replyChatData = null;
    showCurrentStatus(err.message, 'error');
  } finally {
    setButtonLoading('generate-reply-btn', 'generate-reply-label', 'generate-reply-spinner', false, 'Generate Reply');
  }
}

async function handleGenerateReply() {
  if (isGenerating) return;
  if (!replyChatData) await handleScrapeConversation();
  if (!replyChatData) return;

  isGenerating = true;
  hideMessage();
  setButtonLoading('generate-reply-btn', 'generate-reply-label', 'generate-reply-spinner', true, 'Generating reply…');
  clearCurrentStatus();

  try {
    const settings = await loadStoredSettings();
    const instructions = document.getElementById('reply-instructions').value.trim();
    const data = {
      chatData: replyChatData,
      instructions,
      settings,
      tabId: currentTabId,
      profileId: currentProfileId
    };
    const reply = await sendToBackground({ action: 'generateGeminiReply', data });
    renderMessage(reply);
    showCurrentStatus('Reply ready.', 'success');
  } catch (err) {
    showCurrentStatus(err.message, 'error');
  } finally {
    isGenerating = false;
    setButtonLoading('generate-reply-btn', 'generate-reply-label', 'generate-reply-spinner', false, 'Generate Reply');
  }
}

// ─── Outreach Generation (Gemini BYOK) ────────────────────────────────────────
async function handleScrapeAndGenerate() {
  if (isGenerating) return;

  isGenerating = true;
  hideMessage();
  setButtonLoading('scrape-btn', 'btn-label', 'btn-spinner', true, 'Scraping profile…');
  clearCurrentStatus();

  try {
    const profile = await sendToBackground({ action: 'scrapeProfile' });
    currentProfile = profile;
    currentProfileId = extractLinkedInProfileId(profile.profileUrl) || currentProfileId;
    renderProfileCard(profile);
    setButtonLoading('scrape-btn', 'btn-label', 'btn-spinner', true, 'Generating message…');

    const message = await callGeminiGenerate(profile);
    renderMessage(message);

    await Cache.addContact({
      profileUrl: profile.profileUrl || '',
      name:       profile.name       || 'Unknown',
      headline:   profile.headline   || '',
      company:    profile.currentCompany || '',
      message,
      timestamp:  Date.now()
    });

    showCurrentStatus('Message ready.', 'success');
  } catch (err) {
    showCurrentStatus(err.message, 'error');
  } finally {
    isGenerating = false;
    setButtonLoading('scrape-btn', 'btn-label', 'btn-spinner', false, 'Scrape &amp; Generate');
  }
}

async function callGeminiGenerate(profile) {
  const settings     = await loadStoredSettings();
  const messageType  = document.getElementById('message-type').value;
  const tone         = document.getElementById('tone').value;
  const instructions = document.getElementById('message-instructions').value.trim();
  return sendToBackground({
    action: 'generateGeminiMessage',
    data: {
      profileData: profile,
      settings,
      messageType,
      tone,
      instructions,
      tabId: currentTabId,
      profileId: currentProfileId
    }
  });
}

async function handleRegenerate() {
  if (isGenerating) return;
  if (replyMode) { handleGenerateReply(); return; }
  if (!currentProfile) return;

  isGenerating = true;
  setButtonLoading('scrape-btn', 'btn-label', 'btn-spinner', true, 'Regenerating…');

  try {
    const message = await callGeminiGenerate(currentProfile);
    renderMessage(message);
    showCurrentStatus('Regenerated!', 'success');
  } catch (err) {
    showCurrentStatus(err.message, 'error');
  } finally {
    isGenerating = false;
    setButtonLoading('scrape-btn', 'btn-label', 'btn-spinner', false, 'Scrape &amp; Generate');
  }
}

// ─── Settings ─────────────────────────────────────────────────────────────────
async function loadSettings() {
  const s = await loadStoredSettings();
  if (s.userName) document.getElementById('user-name').value = s.userName;
  if (s.userBio) document.getElementById('user-bio').value = s.userBio;
  document.getElementById('gemini-model').value = s.geminiModel || 'gemini-2.5-flash-lite';
  document.getElementById('gemini-api-key').value = s.geminiApiKey || '';
  if (s.resumeFileName) {
    document.getElementById('file-label').textContent = s.resumeFileName;
    document.getElementById('file-upload-area').classList.add('has-file');
    const statusEl = document.getElementById('resume-status');
    statusEl.textContent = `${s.resumeFileName} saved ✓`;
    statusEl.className = 'resume-status success';
    statusEl.classList.remove('hidden');
  }
}

async function handleSaveSettings() {
  const userName     = document.getElementById('user-name').value.trim();
  const userBio      = document.getElementById('user-bio').value.trim();
  const geminiModel  = document.getElementById('gemini-model').value.trim() || 'gemini-2.5-flash-lite';
  const geminiApiKey = document.getElementById('gemini-api-key').value.trim();

  const savePayload = { userName, userBio, geminiModel, geminiApiKey };
  if (pendingResume) {
    savePayload.resumeBase64   = pendingResume.base64;
    savePayload.resumeFileName = pendingResume.fileName;
    pendingResume = null;
    const statusEl = document.getElementById('resume-status');
    statusEl.textContent = 'Resume saved ✓';
    statusEl.className = 'resume-status success';
  }
  await new Promise(resolve => chrome.storage.local.set(savePayload, resolve));
  showSettingsStatus('Settings saved!', 'success');
  await checkGeminiKeyStatus();
}

async function handleTestGemini() {
  const key   = document.getElementById('gemini-api-key').value.trim();
  const model = document.getElementById('gemini-model').value.trim() || 'gemini-2.5-flash-lite';
  const el    = document.getElementById('key-validation-status');
  const btn   = document.getElementById('test-gemini-btn');
  if (!key) {
    el.textContent = '✗ Enter a Gemini API key first.';
    el.className = 'key-validation-status invalid';
    el.classList.remove('hidden');
    return;
  }
  btn.disabled = true;
  btn.textContent = 'Testing…';
  const result = await new Promise(resolve => chrome.runtime.sendMessage({ type: 'TEST_GEMINI', payload: { key, model } }, resolve));
  btn.disabled = false;
  btn.textContent = 'Test Gemini Connection';
  el.classList.remove('hidden');
  if (result?.valid) {
    el.textContent = `✓ Gemini connected — ${model}`;
    el.className = 'key-validation-status valid';
    await new Promise(resolve => chrome.storage.local.set({ geminiApiKey: key, geminiModel: model }, resolve));
    await checkGeminiKeyStatus();
  } else {
    el.textContent = `✗ ${result?.reason || 'Gemini connection failed.'}`;
    el.className = 'key-validation-status invalid';
  }
}

// ─── UI helpers ───────────────────────────────────────────────────────────────
function renderProfileCard(data) {
  const section = document.getElementById('profile-section');
  section.classList.remove('hidden');
  const name = data.name || 'Unknown';
  document.getElementById('profile-avatar').textContent  = name.charAt(0).toUpperCase();
  document.getElementById('profile-name').textContent    = name;
  document.getElementById('profile-headline').textContent = data.headline || '';
  document.getElementById('profile-company').textContent  = data.currentCompany || '';
}

function renderMessage(text) {
  document.getElementById('generated-message').value = text;
  document.getElementById('message-section').classList.remove('hidden');
  updateCharCount();
  saveTabStateSoon();
}

function hideMessage() { document.getElementById('message-section').classList.add('hidden'); }
function updateCharCount() {
  document.getElementById('char-count').textContent = `${document.getElementById('generated-message').value.length} chars`;
}

async function handleCopy() {
  const text = document.getElementById('generated-message').value;
  if (!text) return;
  try { await navigator.clipboard.writeText(text); } catch(_) {
    const ta = document.getElementById('generated-message');
    ta.select(); document.execCommand('copy');
  }
  const btn = document.getElementById('copy-btn');
  btn.textContent = '✓ Copied!';
  btn.classList.add('btn-secondary'); btn.classList.remove('btn-primary');
  setTimeout(() => {
    btn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none"><rect x="9" y="9" width="13" height="13" rx="2" stroke="currentColor" stroke-width="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" stroke="currentColor" stroke-width="2"/></svg> Copy`;
    btn.classList.remove('btn-secondary'); btn.classList.add('btn-primary');
  }, 2200);
}

async function handleInsert() {
  const text = document.getElementById('generated-message').value.trim();
  if (!text) return;

  const btn = document.getElementById('insert-btn');
  btn.disabled = true;
  try {
    await sendInsertToLinkedIn(text);
    btn.innerHTML = '✓ Inserted';
    showCurrentStatus('Message inserted. Review it and press Send yourself.', 'success');
  } catch (err) {
    showCurrentStatus(err.message, 'error');
  } finally {
    setTimeout(() => {
      btn.disabled = false;
      btn.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 20V4M5 11l7-7 7 7" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M5 20h14" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg><span>Insert</span>`;
    }, 2200);
  }
}

function showCurrentStatus(msg, type = '') {
  const el = document.getElementById('status-message');
  el.textContent = msg;
  el.className = `status-bar${type ? ' status-' + type : ''}`;
  el.classList.remove('hidden');
  saveTabStateSoon();
}

function clearCurrentStatus() {
  const el = document.getElementById('status-message');
  el.classList.add('hidden');
  el.textContent = '';
}

function showSettingsStatus(msg, type = '') {
  const el = document.getElementById('settings-status');
  el.textContent = msg;
  el.className = `status-bar${type ? ' status-' + type : ''}`;
  el.classList.remove('hidden');
  setTimeout(() => el.classList.add('hidden'), 2500);
}

function setButtonLoading(btnId, labelId, spinnerId, loading, labelText) {
  document.getElementById(btnId).disabled = loading;
  document.getElementById(labelId).innerHTML = labelText;
  document.getElementById(spinnerId).classList.toggle('hidden', !loading);
}

// ─── Recent contacts ──────────────────────────────────────────────────────────
async function renderRecentContacts() {
  const contacts  = await Cache.getContacts();
  const listEl    = document.getElementById('recent-list');
  const emptyEl   = document.getElementById('no-recent');
  const actionsEl = document.getElementById('recent-actions');
  listEl.innerHTML = '';
  if (contacts.length === 0) {
    emptyEl.classList.remove('hidden'); actionsEl.classList.add('hidden'); return;
  }
  emptyEl.classList.add('hidden'); actionsEl.classList.remove('hidden');
  contacts.forEach((c, i) => listEl.appendChild(buildContactCard(c, i)));
}

function buildContactCard(contact, idx) {
  const card = document.createElement('div');
  card.className = 'contact-card';
  const date    = new Date(contact.timestamp).toLocaleDateString('en-US', { month:'short', day:'numeric' });
  const preview = (contact.message || '').substring(0, 110) + ((contact.message || '').length > 110 ? '…' : '');
  card.innerHTML = `
    <div class="contact-header">
      <div class="contact-info">
        <div class="contact-name">${esc(contact.name||'Unknown')}</div>
        <div class="contact-meta">${esc(contact.headline||contact.company||'')}</div>
      </div>
      <div class="contact-date">${esc(date)}</div>
    </div>
    <div class="contact-message-preview" id="prev-${idx}">${esc(preview)}</div>
    <div class="contact-message-full hidden" id="full-${idx}">${esc(contact.message||'')}</div>
    <div class="contact-actions">
      <button class="btn-link" id="expand-${idx}">Show full message</button>
      <button class="btn btn-sm btn-primary" id="copy-c-${idx}">Copy</button>
    </div>`;

  card.querySelector(`#expand-${idx}`).addEventListener('click', () => {
    const isHidden = card.querySelector(`#full-${idx}`).classList.contains('hidden');
    card.querySelector(`#prev-${idx}`).classList.toggle('hidden', isHidden);
    card.querySelector(`#full-${idx}`).classList.toggle('hidden', !isHidden);
    card.querySelector(`#expand-${idx}`).textContent = isHidden ? 'Show less' : 'Show full message';
  });

  card.querySelector(`#copy-c-${idx}`).addEventListener('click', async () => {
    await navigator.clipboard.writeText(contact.message || '').catch(() => {});
    const btn = card.querySelector(`#copy-c-${idx}`);
    btn.textContent = 'Copied!';
    setTimeout(() => { btn.textContent = 'Copy'; }, 2200);
  });

  return card;
}

// ─── Chrome messaging ─────────────────────────────────────────────────────────
function sendToBackground(msg) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(msg, (response) => {
      if (chrome.runtime.lastError) { reject(new Error(chrome.runtime.lastError.message)); return; }
      if (!response) { reject(new Error('No response from background.')); return; }
      if (!response.success) { reject(new Error(response.error || 'Background returned an error.')); return; }
      if (response.state !== undefined) { resolve(response); return; }
      if (response.data !== undefined) { resolve(response.data); return; }
      if (response.generatedMessage !== undefined) { resolve(response.generatedMessage); return; }
      reject(new Error('Unexpected response: ' + JSON.stringify(Object.keys(response))));
    });
  });
}

function sendInsertToLinkedIn(message) {
  return new Promise(async (resolve, reject) => {
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      const tab = tabs[0];
      if (!tab?.id) throw new Error('No active tab found.');
      if (!tab.url || !tab.url.includes('linkedin.com')) {
        throw new Error('Please navigate to a LinkedIn profile page first.');
      }

      const sendToTab = (callback) => chrome.tabs.sendMessage(
        tab.id,
        { action: 'insertMessage', message },
        callback
      );

      const retryAfterInjection = () => {
        chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: ['content_script.js']
        }).then(async () => {
          await new Promise(r => setTimeout(r, 400));
          sendToTab(response => {
            if (chrome.runtime.lastError) {
              reject(new Error(chrome.runtime.lastError.message));
              return;
            }
            if (!response?.success) {
              reject(new Error(response?.error || 'Could not insert the message.'));
              return;
            }
            resolve();
          });
        }).catch(err => reject(err));
      };

      sendToTab(response => {
        if (chrome.runtime.lastError) {
          retryAfterInjection();
          return;
        }
        if (!response?.success) {
          reject(new Error(response?.error || 'Could not insert the message.'));
          return;
        }
        resolve();
      });
    } catch (err) {
      reject(err);
    }
  });
}

// ─── Resume upload ────────────────────────────────────────────────────────────
let pendingResume = null;

function processResumeFile(file) {
  const statusEl  = document.getElementById('resume-status');
  const dropArea  = document.getElementById('file-upload-area');
  const fileLabel = document.getElementById('file-label');

  if (file.type !== 'application/pdf') {
    statusEl.textContent = 'Please upload a PDF file.';
    statusEl.className   = 'resume-status error';
    statusEl.classList.remove('hidden');
    return;
  }

  if (file.size > 4 * 1024 * 1024) {
    statusEl.textContent = 'File too large — max 4MB.';
    statusEl.className   = 'resume-status error';
    statusEl.classList.remove('hidden');
    return;
  }

  const reader = new FileReader();
  reader.onload = (e) => {
    const base64 = e.target.result.split(',')[1];
    pendingResume = { base64, fileName: file.name };
    fileLabel.textContent = file.name;
    dropArea.classList.add('has-file');
    statusEl.textContent  = `${file.name} ready — click Save Settings to confirm.`;
    statusEl.className    = 'resume-status pending';
    statusEl.classList.remove('hidden');
  };
  reader.onerror = () => {
    statusEl.textContent = 'Error reading file.';
    statusEl.className   = 'resume-status error';
    statusEl.classList.remove('hidden');
  };
  reader.readAsDataURL(file);
}

function loadStoredSettings() {
  return new Promise(resolve => {
    chrome.storage.local.get([
      'userName', 'userBio', 'resumeBase64', 'resumeFileName',
      'geminiApiKey', 'geminiModel'
    ], resolve);
  });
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

function esc(str) {
  return String(str||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}
