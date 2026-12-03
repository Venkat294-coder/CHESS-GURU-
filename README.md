<div align="center">
  <img src="docs/assets/social-preview.png" width="960" alt="Chess Guru — Play. Analyse. Learn. Improve.">
  <h1>CHESS GURU</h1>
  <p><strong>Play. Analyse. Learn. Improve.</strong></p>
  <p>A Stockfish-powered chess learning platform with intelligent game review and personalized mistake practice.</p>
  <p><img alt="Node.js 24+" src="https://img.shields.io/badge/Node.js-24%2B-43853d"> <img alt="Stockfish 19" src="https://img.shields.io/badge/Stockfish-19-1c2a42"> <img alt="License GPL v3" src="https://img.shields.io/badge/license-GPLv3-d8b363"></p>
</div>

## Overview

Chess Guru connects play with learning. Challenge the bot or invite a friend into a private room, then inspect a complete engine-based review: both players' accuracy, six colourful move categories, legal alternatives and concise position-specific coaching. Replay a recommendation, try a mistake again and keep the original game intact.

The navy-and-gold interface adapts to phones without replacing the established laptop/desktop design. It is a learning project with tested engineering boundaries, not a rated chess service or a claim of perfect tactical understanding.

## Application showcase

These are genuine application captures using real engine reviews, not concept mockups. The move/accuracy values belong to the demonstrated games; screenshots are not performance claims.

| Play | Review |
| --- | --- |
| ![Landing and branding](docs/assets/landing.png) | ![Completed accuracy report](docs/assets/results.png) |
| ![Game modes](docs/assets/modes.png) | ![Desktop review](docs/assets/review-desktop.png) |
| ![Stockfish gameplay](docs/assets/gameplay.png) | ![Chess Guru coaching](docs/assets/guru.png) |
| ![Mobile review](docs/assets/review-mobile.png) | ![Board Studio](docs/assets/studio.png) |
| ![Learn from mistakes on an isolated practice board](docs/assets/practice.png) | |

## Key features

- Stockfish-powered bot play and invitation-code multiplayer rooms.
- Canonical legal moves and server-authoritative multiplayer clocks.
- Private native Stockfish background analysis with complete move coverage.
- Both players' genuine Lichess-style accuracy and six exclusive move categories.
- Clickable history, complete responsive board, first/previous/next/last navigation and aligned arrows.
- Chess Guru explanations supported by legal positions and cached engine evidence.
- Recommended continuation replay and isolated mistake practice with targeted alternative-move verification.
- Board themes, Classic/Atelier pieces, sound/volume, reduced-motion and orientation preferences.
- Phone-specific Moves/Guru/Statistics tabs and touch promotion selection.

Public matchmaking, accounts, permanent My Games storage and account-based recovery are **not implemented**. The existing online matchmaking card is labelled coming soon. Bot games are untimed; private multiplayer uses the existing ten-minute clocks.

## Technical architecture

```mermaid
flowchart LR
  Browser[Browser · play and learn] <-->|Socket.IO| Backend[Express backend]
  Backend --> Rooms[Canonical rooms + clocks]
  Backend --> Playing[Separate Stockfish.js bot engine]
  Rooms --> Background[Private incremental analysis]
  Background --> Native[Four persistent native SF19 workers]
  Native --> Cache[Full-history evaluation cache]
  Cache --> Accuracy[Complete Lichess accuracy report]
  Accuracy --> Authorization[Completed-game authorization]
  Authorization --> Browser
  Browser --> Guru[Verified facts + legal PV replay]
  Guru --> Practice[Bounded targeted practice checks]
```

See [architecture](docs/architecture.md) for component boundaries, lifecycle and resource management.

## Accuracy methodology

Production preserves the tested public Lichess methodology rather than switching to a more convincing-looking percentage. Every move counts; missing or failed evaluations do not become fabricated final scores. Winning-chance saturation can keep accuracy high in a lost position, and deeper searches can change evaluations. Guru adds legal facts and line evidence without pretending to prove every tactic.

Read [accuracy and validation](docs/accuracy.md) for formulas, historical comparisons, experimental findings and limitations. This does **not** reproduce Chess.com's proprietary review algorithm.

## Engineering highlights

The analysis pool stays alive across moves, separates gameplay from review searches and caches evaluations using canonical history. Incremental calculations use gameplay time; game end prioritizes unfinished required work and returns one complete report. Selecting moves and changing mobile tabs reuse cached data. Practice uses a separate position and optional selected-root analysis.

Responsive rendering reuses chessboard.js and ResizeObserver without resetting the game. Tactical explanations distinguish geometric attacks from verified line consequences, and PVs are replayed legally before presentation. Server-side room membership and active-game gates protect private review data.

## Technology stack

| Area | Technology |
| --- | --- |
| Runtime | Node.js 24+ |
| Frontend | HTML, CSS, JavaScript; jQuery 3.7.1; chessboard.js 1.0.0; chess.js 0.10.3 |
| Backend | Express 4, Socket.IO 4, chess.js 1.4.x |
| Playing engine | Stockfish.js 19.0.1, Node/WASM, separate from review |
| Review engine | Official native Stockfish 19 NNUE |
| Tests | Node test runner; real Chromium/Edge browser tests |

Exact dependency versions and integrity hashes are in backend/package-lock.json. Essential browser libraries and assets are local; the Socket.IO client is served by the installed server package.

## Getting started

1. Install Node.js 24+ and clone this repository.
2. Obtain **native Stockfish 19** from the [official download page](https://stockfishchess.org/download/). Select the build for your operating system/CPU and verify the official release provenance. Keep its license and source information. Executables and large network files are intentionally not committed here.
3. From the repository root:

```sh
cd backend
npm ci --ignore-scripts
```

4. Configure the trusted native engine path. In PowerShell:

```powershell
$env:STOCKFISH_ANALYSIS_PATH = 'C:\path\to\official\stockfish.exe'
npm start
```

On Linux/macOS:

```sh
export STOCKFISH_ANALYSIS_PATH=/absolute/path/to/official/stockfish
npm start
```

Alternatively copy backend/.env.example to backend/.env and set your local path there. Never commit that file. The default Windows location is backend/engines/stockfish/stockfish.exe. The binary must identify as Stockfish 19; analysis initialization fails closed if it is absent or incompatible.

5. Open `http://localhost:3000/index.html`. Wait for the engine-ready message, choose a mode and start playing. If port 3000 is occupied, stop your existing instance or set PORT to another available port; do not force-stop unrelated processes.

Production defaults: 800K nodes, four native workers, one thread and 64 MB hash each. Explicit environment configuration takes precedence. In production set NODE_ENV=production and APP_ORIGINS to your exact trusted HTTPS origin, and deploy behind a configured HTTPS reverse proxy. Do not expose development servers through router port forwarding. There is no public demo URL advertised by this repository.

## Testing and performance

From backend:

```sh
npm test
npm run test:browser
npm run test:review-board
npm run test:guru
npm run test:appearance
npm run test:mobile
```

Browser suites need Edge/Chromium. On Windows the default Edge path is used; set EDGE_PATH for another installed Chromium executable. They create isolated local servers and temporary browser profiles. Read-only source fingerprints help identify stale backend instances.

The release audit ran the Node regression suite, controlled negative security tests and real browser checks. See [testing](docs/testing.md) for actual recorded results and reproduction details. Unit checks cover numerical accuracy, native lifecycle/failure, queues, canonical history, authorization and Guru practice. Browser tests exercise bot replies, two-client rooms, responsive boards, touch input and caching.

Browser suites use reduced analysis budgets unless explicitly overridden. Hardware, game pace and unfinished positions affect latency. No universal instant-review or benchmark badge is claimed. This application has not been certified across physical devices, Internet load or every browser engine.

## Security

See [SECURITY.md](SECURITY.md). Private review endpoints check completed-game ownership and active-room state. Origin, payload, connection, room and engine limits reduce avoidable abuse; they do not turn an anonymous learning app into an authenticated competitive service. No credentials are required in source files. Report security concerns privately rather than including personal data or exploits in public issues.

## Roadmap

Completed: native background analysis, interactive review, Guru facts/replay, isolated practice, Board Studio and viewport-scoped mobile layouts.

Future work: authenticated recovery, permanent game history, public matchmaking, broader independent calibration/tactical validation, physical-device/browser coverage and controlled concurrent-load performance testing. Experimental scoring will remain outside production until independent evidence supports promotion.

## Acknowledgements and license

Thanks to Stockfish, chess.js, chessboard.js, jQuery, Socket.IO and the Lichess community for the engines, libraries and public methodology this project builds on. Classic artwork credits include Cburnett and Wikimedia contributors.

Application code is **GPL-3.0-only**. Third-party code and artwork retain their own licenses. Read [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) before redistribution. The project is not endorsed by Stockfish, Lichess or Chess.com.
