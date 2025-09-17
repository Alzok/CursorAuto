# Chrome Web Store – Permissions & QA

## Summary
- Minimal permissions: `storage`
- Host permissions: `https://cursor.com/*`, `https://*.cursor.com/*`
- Content script runs only on Cursor Background Agents pages.
- No third‑party analytics or tracking.

## Justifications
- `storage`: persist user settings (API key locally, UI state like prompts/options). Improves UX and resilience. No sensitive data is sent to third parties.
- Host permissions: needed so the content script can render the panel on `cursor.com/agents` and interact with Cursor’s official API (via fetch) when user explicitly triggers actions in API mode.

## Privacy & Security
- API key (if provided) is stored locally (chrome.storage/local) and only sent to `https://api.cursor.com` when user triggers API actions.
- No token logging, no analytics.
- PRIVACY.md in the extension package documents behavior and opt‑ins.

## Review Notes
- The UI is visible only on `cursor.com/agents…` URLs.
- Uninstalling clears extension storage per Chrome behavior.
- The extension does not modify other websites nor inject on unrelated pages.
