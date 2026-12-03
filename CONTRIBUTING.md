# Contributing

Use Node.js 24+, work on a branch and keep changes focused. Read README.md and docs/architecture.md before changing engine or game-state code. Install dependencies with `npm ci --ignore-scripts` from backend and configure an official native Stockfish 19 binary as described in the README.

Before submitting:

- Run `npm test` in backend. Browser commands require installed Edge/Chromium and EDGE_PATH if it is not at the Windows default location.
- Keep new behavior covered by meaningful tests. Include desktop/mobile screenshots for UI changes and verify the complete board.
- Preserve canonical history, server clock authority and private analysis during active rooms. Never substitute fake accuracy after an engine failure.
- Keep library licenses/notices when updating vendored files. Do not add external tracking, arbitrary executable downloads or private calibration data.
- Do not commit node_modules, .env files, engine executables/weights, archives, raw audit reports or personal screenshots.
- Use a GitHub no-reply author email if you do not want your email published.

Pull requests run with read-only default workflow permissions. Fork changes must not require project secrets. Contact maintainers privately about security issues using SECURITY.md.

Project code is GPL-3.0-only; third-party assets retain the licenses documented in THIRD_PARTY_NOTICES.md. Contributions must be compatible with those terms.
