# Reach out

A local-first Chrome extension for personalized LinkedIn outreach and conversation replies powered directly by your own **Google Gemini API key (BYOK)**.

## Features
- **Gemini BYOK Only**: Requests go directly from Chrome to Google's Gemini API (`generativelanguage.googleapis.com`). No external backend server or third-party proxy.
- **LinkedIn Outreach Generator**: Scrapes the active LinkedIn profile and generates tailored messages by type (Networking, Job Opportunity, Referral Request, Collaboration), tone, and custom instructions.
- **Reply Mode**: Reads your active LinkedIn messaging thread and drafts contextual replies.
- **Direct Insert & Copy**: Inserts the generated message directly into LinkedIn's message composer or copies it to your clipboard.
- **Tab-Isolated State & Recent Contacts**: Preserves drafts per LinkedIn tab and keeps your last 5 contacts locally.
- **Sender Profile & PDF Resume**: Personalizes messages using your name, bio, and optional PDF resume stored locally in Chrome.
- **Quick Shortcut**: Press `Alt+R` to open **Reach out**.

## Installation (Chrome)
1. Extract this ZIP archive.
2. Open `chrome://extensions` in Chrome.
3. Enable **Developer mode**.
4. Click **Load unpacked** and select the extracted `reach-out` folder.
5. Open **Reach out**, go to **Settings**, paste your Gemini API key, enter your preferred model ID (default: `gemini-2.5-flash-lite`), click **Test Gemini Connection**, and save.
