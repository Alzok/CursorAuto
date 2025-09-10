## Cursor Cruise Control (Chrome Extension)

Automate sequential prompts in the Cursor background agent web UI with a floating control panel: queue prompts, add a global prefix, run overnight with robust completion detection, pause/continue/skip, and more.

### Install (Load Unpacked)
1. Build icons and place in `icons/` (16/32/48/128).
2. Open Chrome → `chrome://extensions/` → Enable Developer mode.
3. Click "Load unpacked" and select this folder.

### Package for Chrome Web Store
1. Replace icons under `icons/` (16/32/48/128 PNG) and store assets under `store/`:
   - `store/icon_128.png`, `store/icon_512.png`, `store/cover_1280x800.png`, `store/promo_440x280.png`
2. Update `manifest.json` version (semantic versioning). Changelog in `CHANGELOG.md`.
3. Zip the folder contents (exclude VCS files) and upload to the Chrome Web Store Dashboard.
4. Include links to `PRIVACY.md` and `LICENSE`. Ensure permissions are minimal and correct.

### Usage
1. Open the Cursor background agent page (`https://cursor.com/agents?...`).
2. The panel appears at top-right. Enter a global prefix and prompts (one per line).
3. Optional: open Queue to reorder prompts via drag & drop and apply back.
4. Configure min wait, hard timeout, strict/ultra-strict detection, retries/backoff, and (optionally) Dry Run.
5. Click Start to run. You can Pause/Continue/Skip, Stop, and Resume after refresh.

### Key Features
- Robust multi-signal completion detection (submit enabled, spinner gone, new message). Ultra-strict adds sidebar state.
- MutationObserver-based event detection with minimal polling.
- Resume after reload, multi-tab lock, retry/backoff, continue-on-error.
- Debug panel with sensor states.
- Queue manager (build from text, reorder, apply to text, clear).
- Prefix presets A/B/C.
- Execution history (timestamps, durations), export/clear.
- Panel position persistence.

### Advanced Selectors
In Advanced, you can override:
- Input, Submit, Chat, Spinner selectors
- Sidebar "generating" and "idle" selectors

### Dry Run
Enable Dry Run to simulate completion without sending messages. Useful to validate detection and UI settings.

### Permissions
`activeTab`, `scripting`, `storage`. The script runs on `https://cursor.com/agents*`.

### Notes
- This extension interacts with the page DOM. If Cursor changes their UI, update selectors in Advanced.
- For best reliability, use Strict or Ultra-strict when running long sequences.

# CursorAuto
