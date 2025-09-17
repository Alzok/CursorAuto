# Privacy Policy (Cursor Cruise Control)

This extension runs entirely client-side and interacts only with pages you open that match `https://cursor.com/agents*`. It does not transmit data to any server owned by this project.

Data stored:
- Extension settings via Chrome storage (sync/local) or localStorage as a fallback.
- Your Cursor API key (if you opt into API mode) is stored locally and only sent to Cursor’s official API when you trigger actions.
- Optional execution history saved locally in your browser storage.

Data not collected:
- We do not collect, transmit, or sell any user data. No analytics or telemetry is included.

Third-party services:
- None.

Security note:
- This extension automates actions on Background Agents that can execute code. Understand the risks of prompt injection and data exfiltration as outlined in Cursor’s documentation. When using API mode, the token is never logged or sent anywhere except `https://api.cursor.com`.

