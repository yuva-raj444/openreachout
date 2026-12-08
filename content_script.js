'use strict';

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.action === 'scrapeProfile') {
    scrapeWithScroll().then(profile => {
      sendResponse({ success: true, data: profile });
    }).catch(err => {
      sendResponse({ success: false, error: err.message });
    });
    return true;
  }

  if (msg.action === 'insertMessage') {
    insertMessage(msg.message).then(result => {
      sendResponse(result);
    }).catch(err => {
      sendResponse({ success: false, error: err.message });
    });
    return true;
  }

  if (msg.action === 'scrapeConversation') {
    scrapeConversation().then(result => {
      sendResponse({ success: true, data: result });
    }).catch(err => {
      sendResponse({ success: false, error: err.message });
    });
    return true;
  }
});

function deepTextQueryAll(selector, root = document) {
  return deepQueryAll(selector, root);
}

async function scrapeConversation() {
  const cleanText = (text) => (text || '').replace(/\s+/g, ' ').trim();
  let list = deepQueryAll(
    '.msg-s-message-list, .msg-s-message-list-content, [class*="message-list"], [role="log"]'
  )[0];

  if (!list && /^https:\/\/(?:www\.)?linkedin\.com\/in\//i.test(location.href)) {
    const messageButton = deepQueryAll('main button, main a').find(el =>
      cleanText(el.innerText) === 'Message'
    );
    if (messageButton) {
      messageButton.click();
      for (let attempt = 0; !list && attempt < 20; attempt++) {
        await wait(300);
        list = deepQueryAll(
          '.msg-s-message-list, .msg-s-message-list-content, [class*="message-list"], [role="log"]'
        )[0];
      }
    }
  }

  for (let attempt = 0; !list && attempt < 20; attempt++) {
    await wait(300);
    list = deepQueryAll(
      '.msg-s-message-list, .msg-s-message-list-content, [class*="message-list"], [role="log"]'
    )[0];
  }
  if (!list) throw new Error('Open a LinkedIn conversation thread first.');
  const scroller = deepQueryAll(
    '.msg-s-message-list, [class*="message-list"], [role="log"]'
  )[0] || list;

  let lastHeight = -1;
  for (let i = 0; i < 12; i++) {
    scroller.scrollTop = 0;
    await wait(900);
    const hasCard = deepQueryAll(".msg-s-profile-card, [class*='profile-card']").length > 0;
    if (hasCard || scroller.scrollHeight === lastHeight) break;
    lastHeight = scroller.scrollHeight;
  }
  await wait(400);

  const firstText = (selectors) => {
    for (const selector of selectors) {
      for (const el of deepQueryAll(selector)) {
        const text = cleanText(el.innerText);
        if (text) return text;
      }
    }
    return '';
  };

  const name = firstText([
    '.msg-s-profile-card__name',
    '.msg-overlay-bubble-header__title a',
    '.msg-overlay-bubble-header__title',
    '.msg-entity-lockup__entity-title',
    '.msg-thread__link-to-profile',
    '[class*="thread"] [class*="participant"]',
    '[class*="conversation"] [class*="title"]',
    '[class*="entity-lockup"] [class*="title"]'
  ]) || cleanText(document.querySelector('h1')?.innerText);

  const linkEl = deepQueryAll(
    ".msg-s-profile-card a[href*='/in/'], [class*='profile-card'] a[href*='/in/'], .msg-overlay-bubble-header a[href*='/in/'], .msg-entity-lockup a[href*='/in/'], a.msg-thread__link-to-profile"
  )[0];
  let profileUrl = '';
  if (linkEl) {
    try {
      const url = new URL(linkEl.href, location.origin);
      profileUrl = `${url.origin}${url.pathname.replace(/\/$/, '')}`;
    } catch (_) {
      profileUrl = linkEl.href || '';
    }
  }
  if (!profileUrl && /^https:\/\/(?:www\.)?linkedin\.com\/in\//i.test(location.href)) {
    profileUrl = location.origin + location.pathname.replace(/\/$/, '');
  }

  const headline = firstText([
    '.msg-s-profile-card__headline',
    '.msg-entity-lockup__headline',
    "[class*='profile-card'] [class*='headline']",
    "[class*='profile-card'] [class*='subtitle']",
    '.msg-overlay-bubble-header__subtitle',
    '[class*="entity-lockup"] [class*="headline"]',
    '[class*="entity-lockup"] [class*="subtitle"]'
  ]);

  const seen = new Set();
  const messages = [];
  let lastSender = null;
  const messageItems = deepQueryAll(
    'li.msg-s-message-list__event, .msg-s-event-listitem, [data-event-urn], [class*="message-event"], [class*="message-item"]'
  );
  messageItems.forEach(li => {
    const body = li.querySelector(
      '.msg-s-event-listitem__body, [class*="event-listitem__body"], [class*="message"] [class*="body"], [data-test-message-body]'
    ) || li;
    if (!body || seen.has(body)) return;
    seen.add(body);
    const text = cleanText(body.innerText);
    if (!text) return;

    const senderName = li.querySelector(
      '.msg-s-message-group__name, .msg-s-message-group__profile-link'
    )?.innerText?.trim();
    if (senderName) lastSender = senderName;

    const isMine = li.className.includes('--self')
      || Boolean(li.closest("[class*='--self']"))
      || Boolean(li.querySelector("[class*='--self']"));
    messages.push({
      sender: isMine ? 'Me' : (lastSender && lastSender !== 'Me' ? lastSender : (name || 'Them')),
      text
    });
  });

  const minWords = 400;
  const maxWords = 500;
  let wordCount = 0;
  let startIndex = messages.length;
  for (let i = messages.length - 1; i >= 0; i--) {
    const words = messages[i].text.trim().split(/\s+/).filter(Boolean).length;
    if (wordCount + words > maxWords && wordCount >= minWords) break;
    startIndex = i;
    wordCount += words;
    if (wordCount >= minWords) break;
  }

  const recentMessages = messages.slice(Math.max(0, startIndex));
  scroller.scrollTop = scroller.scrollHeight;

  return {
    name: name || 'Unknown',
    headline: headline || '',
    profileUrl,
    messages: recentMessages,
    wordCount: recentMessages.reduce((count, message) =>
      count + message.text.trim().split(/\s+/).filter(Boolean).length, 0
    )
  };
}

function deepQueryAll(selector, root = document) {
  let results = [...root.querySelectorAll(selector)];
  root.querySelectorAll('*').forEach(el => {
    if (el.shadowRoot) {
      results = results.concat(deepQueryAll(selector, el.shadowRoot));
    }
  });
  return results;
}

async function waitFor(getter, timeout = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const el = getter();
    if (el) return el;
    await wait(250);
  }
  return null;
}

async function insertMessage(message) {
  const text = String(message || '').trim();
  if (!text) throw new Error('Generated message is empty.');

  let box = deepQueryAll('div[contenteditable="true"][role="textbox"]')[0]
    || deepQueryAll('div.msg-form__contenteditable')[0];

  if (!box) {
    const messageButton = deepQueryAll('main button, main a').find(el =>
      el.innerText?.trim().toLowerCase() === 'message'
    );
    if (!messageButton) throw new Error('LinkedIn Message button not found.');
    messageButton.click();

    box = await waitFor(() =>
      deepQueryAll('div[contenteditable="true"][role="textbox"]')[0]
      || deepQueryAll('div.msg-form__contenteditable')[0]
    );
  }

  if (!box) throw new Error('LinkedIn message box did not open.');

  box.focus();
  await wait(300);

  let inserted = document.execCommand('insertText', false, text);
  if (!inserted || !box.innerText.includes(text.slice(0, 10))) {
    box.innerHTML = '';
    text.split('\n').forEach((line, index) => {
      if (index > 0) box.appendChild(document.createElement('br'));
      box.appendChild(document.createTextNode(line));
    });
    box.dispatchEvent(new InputEvent('input', {
      bubbles: true,
      composed: true,
      inputType: 'insertText',
      data: text
    }));
  }

  return { success: true };
}

async function scrapeWithScroll() {
  window.scrollTo(0, 800);  await wait(500);
  window.scrollTo(0, 1600); await wait(500);
  window.scrollTo(0, 2400); await wait(600);
  window.scrollTo(0, 0);    await wait(300);
  return scrapeProfile();
}

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function scrapeProfile() {
  const clean = (str) => (str || '').replace(/\s+/g, ' ').trim();

  // Find section by h2 heading text
  function getSection(heading) {
    return Array.from(document.querySelectorAll('section')).find(s =>
      s.querySelector('h2')?.innerText?.trim().toLowerCase().includes(heading.toLowerCase())
    ) || null;
  }

  // Get all leaf text nodes from a section using P tags and spans
  function getTexts(section) {
    if (!section) return [];
    return Array.from(section.querySelectorAll('p, span'))
      .filter(el => el.children.length === 0)
      .map(el => clean(el.innerText))
      .filter(t => t.length > 2 && !/^[·•\s]+$/.test(t));
  }

  // ── NAME ──────────────────────────────────────────────────────────────────
  const name = clean(document.querySelector('h1')?.innerText) ||
               clean(document.title.split('|')[0]);

  // ── HEADLINE ──────────────────────────────────────────────────────────────
  let headline = null;
  const allSections = Array.from(document.querySelectorAll('section'));
  for (const sec of allSections) {
    if (sec.querySelector('h1')) {
      const pTags = Array.from(sec.querySelectorAll('p'))
        .filter(p => p.children.length === 0)
        .map(p => clean(p.innerText))
        .filter(t => t.length > 5 && t !== name);
      // Headline often contains | or @ or job title keywords
      const headlineEl = pTags.find(t =>
        t.includes('|') || t.includes('@') || t.includes('·') ||
        /manager|engineer|analyst|developer|designer|founder|director|lead|specialist|consultant|intern|fellow|trainee/i.test(t)
      ) || pTags[0];
      if (headlineEl) { headline = headlineEl; break; }
    }
  }

  // ── LOCATION ──────────────────────────────────────────────────────────────
  let location = null;
  for (const sec of allSections) {
    if (sec.querySelector('h1')) {
      const pTags = Array.from(sec.querySelectorAll('p'))
        .filter(p => p.children.length === 0)
        .map(p => clean(p.innerText))
        .filter(t => t.length > 3);
      // Location is usually the 2nd or 3rd p tag — looks like "City, Country"
      const locEl = pTags.find(t =>
        t.includes(',') && t.length < 60 && !t.includes('|') && !t.includes('@')
      );
      if (locEl) { location = locEl; break; }
    }
  }

  // ── ABOUT ─────────────────────────────────────────────────────────────────
  let about = null;
  const aboutSection = getSection('About');
  if (aboutSection) {
    const texts = getTexts(aboutSection);
    const longText = texts.find(t => t.length > 80 && !t.includes('Experience') && !t.includes('Skills'));
    if (longText) about = longText;
  }

  // ── EXPERIENCE ────────────────────────────────────────────────────────────
  const experienceEntries = [];
  const expSection = getSection('Experience');
  if (expSection) {
    const pTags = Array.from(expSection.querySelectorAll('p'))
      .filter(p => p.children.length === 0)
      .map(p => clean(p.innerText))
      .filter(t => t.length > 2 && t !== 'Experience');

    // Group into entries of 3-4 lines each
    // Pattern: title, company·type, date, location(optional)
    let i = 0;
    while (i < pTags.length) {
      const title   = pTags[i];
      const company = pTags[i+1] || null;
      const dur     = pTags[i+2] || null;

      // Skip if looks like a date/location (not a title)
      if (/^\d{4}|present|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec/i.test(title)) {
        i++; continue;
      }

      experienceEntries.push({
        title,
        company:   company ? company.split('·')[0].trim() : null,
        duration:  dur && /\d{4}|present|yr|mos|mo\b/i.test(dur) ? dur : null,
        isCurrent: experienceEntries.length === 0
      });

      // Advance past this entry (title + company + date + optional location = 3-4 lines)
      i += /remote|onsite|on-site|hybrid|india|bengaluru|mumbai|delhi/i.test(pTags[i+3] || '')
        ? 4 : 3;
    }
  }

  const currentEntry   = experienceEntries[0] || null;
  const currentTitle   = currentEntry?.title   || extractFromHeadline(headline, 'title');
  const currentCompany = currentEntry?.company || extractFromHeadline(headline, 'company');
  const pastCompanies  = [...new Set(
    experienceEntries.slice(1).map(e => e.company).filter(Boolean)
  )];

  // ── SKILLS ────────────────────────────────────────────────────────────────
  const skills = [];
  const skillsSection = getSection('Skills');
  if (skillsSection) {
    const texts = getTexts(skillsSection);
    texts.filter(t =>
      t !== 'Skills' &&
      t.length < 60 &&
      t.length > 2 &&
      !/\d{4}|follower|connection|endorsement|endorse|show all|see all|dialog|window|escape/i.test(t)
    ).forEach(t => skills.push(t));
  }

  // ── EDUCATION ─────────────────────────────────────────────────────────────
  const educationEntries = [];
  const eduSection = getSection('Education');
  if (eduSection) {
    const pTags = Array.from(eduSection.querySelectorAll('p'))
      .filter(p => p.children.length === 0)
      .map(p => clean(p.innerText))
      .filter(t => t.length > 2 && t !== 'Education');
    for (let i = 0; i < pTags.length; i += 3) {
      if (pTags[i]) educationEntries.push(
        [pTags[i], pTags[i+1]].filter(Boolean).join(' — ')
      );
    }
  }

  // ── RECENT POSTS ──────────────────────────────────────────────────────────
  const recentPosts = [];
  const activitySection = getSection('Activity');
  if (activitySection) {
    Array.from(activitySection.querySelectorAll('p, span'))
      .filter(el => el.children.length === 0)
      .map(el => clean(el.innerText))
      .filter(t =>
        t.length > 40 && t.length < 500 &&
        !/dialog|window|escape|cancel|close|beginning|notifications|premium|people you may|you might/i.test(t)
      )
      .forEach(t => { if (!recentPosts.includes(t)) recentPosts.push(t); });
  }

  return {
    name,
    headline,
    currentTitle,
    currentCompany,
    location,
    about,
    recentPosts:       recentPosts.slice(0, 3),
    experienceEntries: experienceEntries.slice(0, 5),
    pastCompanies:     pastCompanies.slice(0, 4),
    educationEntries:  educationEntries.slice(0, 3),
    skills:            skills.slice(0, 10),
    profileUrl:        window.location.href.split('?')[0],
    rawTitle:          document.title
  };
}

function extractFromHeadline(headline, field) {
  if (!headline) return null;
  const atMatch = headline.match(/^(.+?)\s+at\s+(.+)$/i);
  if (atMatch) return field === 'title' ? atMatch[1].trim() : atMatch[2].trim();
  const pipeMatch = headline.match(/^(.+?)\s*[|·]\s*(.+)$/);
  if (pipeMatch) return field === 'title' ? pipeMatch[1].trim() : pipeMatch[2].trim();
  return null;
}