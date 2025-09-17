# CursorAuto VS Code Extension

Run CursorAuto prompt sequences from a VS Code sidebar using Cursor Background Agents API.

## Features
- Sidebar UI: prompts (Ask/Code, count, infinite) + global context
- Use existing agent or create a new one
- Follow-up sending with status polling
- Update agent context (PATCH instructions)
- Status bar item and commands: start/stop/reveal

## Requirements
- VS Code >= 1.85
- Cursor API key (Background Agents access)

## Setup
1. Open the sidebar (View → Appearance → Activity Bar → CursorAuto).
2. Paste your Cursor API key and choose repository/ref/model (optional).
3. Select an agent (or create new) and enter your prompts.
4. Click Start.

## Run in VS Code (dev)
1. Execute `npm run compile` to copy `src/extension.js` into `out/extension.js`.
2. Open this folder in VS Code and press `F5` (or use *Run and Debug → Run Extension*).
3. A second "Extension Development Host" window opens with CursorAuto installed. Open the CursorAuto view there and follow the setup steps above.
4. When you change the source, rerun `npm run compile` (or `npm run build`) and restart the debug session.

## Build & Packaging
- Development copy: `npm run compile`
- Optimised build (esbuild + minify): `npm run build`
- Generate a `.vsix`: `npm run package` (requires `vsce` installed)

From the monorepo root you can also run `npm run build:vscode` or `npm run package:vscode`.

Set a valid `publisher` in `package.json` and add your marketplace metadata before publishing.

### Install in VS Code / Cursor
- VS Code: Extensions → menu (…) → Install from VSIX → select generated `.vsix`.
- Cursor: Extensions → Install from VSIX (same flow).
