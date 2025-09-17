## Cursor Auto — Automate your Cursor Background Agents

<p align="left">
  <img alt="status" src="https://img.shields.io/badge/Status-Ready-success?style=for-the-badge"/>
  <img alt="cursor" src="https://img.shields.io/badge/Cursor-Background%20Agents-6A5ACD?style=for-the-badge"/>
  <img alt="manifest" src="https://img.shields.io/badge/Chrome-Manifest%20v3-4285F4?style=for-the-badge&logo=googlechrome&logoColor=white"/>
</p>

Make Cursor work for you while you code, sleep… or ship. Cursor Auto orchestrates prompt sequences on your Background Agents — with a clean UI, robust tracking, and zero friction.

<img src="store/example_2.png" alt="Aperçu de l’extension" height="420"/>

### What you get

<div align="left">

<details open>
<summary><b>Card • Prompt orchestration</b></summary>

- Prompt queue with instant reordering
- “Global prefix” applied across the sequence
- Start/Stop, ETA, animated progress
</details>

<details open>
<summary><b>Card • Existing or new agents</b></summary>

- Send follow‑ups to an existing agent
- Create a new agent from the first prompt
</details>

<details open>
<summary><b>Card • Live observability</b></summary>

- Concise “Activity” timeline (actions, statuses, errors)
- Compact summaries when sections are collapsed (repo, branch, model, status)
- Adaptive polling with backoff + jitter to respect 429
</details>

</div>

<img src="store/example_1.png" alt="Queue de prompts et Activity" height="420"/>

### Use with Cursor Background Agents

- Open `cursor.com/agents`
- Provide your Cursor API key in the extension panel
- Select repo/branch/model (or keep “Auto”)
- Drop your prompts and start: the extension sequences and supervises

 

### Respect for your context

- Works only on `cursor.com/...`
- API key and preferences are stored locally
- Uses Cursor’s official API (no DOM hacks)

### Build & Packaging

- Chrome extension: run `npm run -w apps/chrome-extension build` to generate `apps/chrome-extension/dist/`, then `npm run -w apps/chrome-extension zip` to create a release zip.
- Note: the legacy `dist/` at the repo root is obsolete; use `apps/chrome-extension/dist/` going forward.

Permissions (Chrome):
- `storage` (persist minimal settings)
- Host permissions: `https://cursor.com/*`, `https://*.cursor.com/*`
No network calls are made except to Cursor’s official API when API mode is used.

### Compatibility

- Chrome/Chromium (Manifest v3)
- Cursor account with Background Agents + API key

—

<p align="left">
  <a href="https://buymeacoffee.com/alzok" target="_blank" rel="noopener">
    <img src="https://img.shields.io/badge/Buy%20Me%20A%20Coffee-donate-FFDD00?style=for-the-badge&logo=buymeacoffee&logoColor=black" alt="Buy Me a Coffee"/>
  </a>
</p>

Made with ❤️ to supercharge Cursor Background Agents.
