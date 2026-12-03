# Testing and measured release checks

The release preparation was tested locally on Windows, Node.js 24.22.0 and installed Microsoft Edge (headless Chromium), with the existing official native Stockfish 19 executable. No remote production deployment was tested.

From `backend`, install the lockfile with `npm ci --ignore-scripts`, configure `STOCKFISH_ANALYSIS_PATH`, then run:

| Command | Coverage |
| --- | --- |
| `npm test` | 64 Node tests: Lichess mathematics, histories, workers, cache/queue limits, failure/cancellation, authorization races, legal Guru facts and negative security integration |
| `npm run test:browser` | Real bot replies, two connected multiplayer clients, shared completed reports and active-game privacy |
| `npm run test:review-board` | Six viewport sizes, 64 squares/16 coordinates, square dimensions, replay/arrows and responsive history |
| `npm run test:guru` | Cached recommendations, legal continuation replay, original-game isolation and alternative practice checks |
| `npm run test:appearance` | Persisted appearance preferences across live/review boards |
| `npm run test:mobile` | Eleven viewport sizes, touchscreen moves, promotion, mode/lobby/results layouts, tabs and oriented clock rails |

All commands above passed during preparation. Browser suites use **20,000 nodes** by default to check functionality, not production review strength. They create isolated servers on available ports; no active localhost game needs to be stopped. Set `EDGE_PATH` to another compatible installed Chromium executable if necessary.

The additional local desktop preservation comparison used the retained pre-mobile fixture at 1024×768 and 1440×900 across modes, gameplay, results and review: eight before/after pairs. Measured geometry and computed typography/colours/spacing matched in all eight. Pixel differences were 0–2 except the 1440-pixel mode screen (2,481 pixels), where animation timing differs. This supports layout preservation, not pixel identity for moving artwork. That private historical fixture is not part of the public package.

## Latency observations

One fresh **800,000-node** Guru browser run on the four-half-move Fool's Mate fixture measured **2,373.9 ms** from game end to the completed result after two animation frames. Move selection took **7.3–25.2 ms**, requested no whole-game reanalysis, and optional alternative practice verification took **5,143 ms**. A reduced-budget 20K run measured **419.9 ms** for its completed result and **1,992 ms** for optional practice verification.

These are individual functional-test observations on one laptop, not medians, concurrent-load results or a 0–3-second guarantee. They include a short synthetic fixture; longer rapid games, pending searches, cold engines and CPU contention can take longer. Optional practice is user-triggered work and is separate from finalization. Historical deeper accuracy comparisons and their dataset limitations are summarized in [accuracy](accuracy.md).

## Security and dependency checks

Local negative tests exercised disallowed origins, private/static paths, malformed paths, oversized Socket.IO payloads, participant ownership, illegal/out-of-turn moves, active-game assistance restrictions and forged timeout rejection. Unit tests cover authoritative clock arithmetic, stale-room review suppression and hard cache/queue capacities. Request/connection/room limits are bounded controls, not a distributed denial-of-service certification.

Compatible dependency updates removed four reported high-severity advisory entries. A subsequent full `npm audit` returned zero known vulnerabilities for the installed lockfile. This is an advisory snapshot, not proof that all code is safe. The release includes pinned least-privilege CI/CodeQL workflows and weekly Dependabot configuration; remote workflow results only exist after publication and execution.

## Reproduction limits

Native engine settings remain four persistent workers, one thread/64 MB hash each and 800K nodes per position. Production accuracy formulas were not changed by release preparation. Physical phones, Safari/WebKit, Firefox, Internet multiplayer, assistive technology and sustained concurrent load were not comprehensively tested. Anonymous invitation rooms do not provide authenticated human identity or robust reconnection recovery. Benchmark scripts requiring private historical `.qa` datasets are research tools and need their own input artifacts; ordinary regression/browser commands do not require those datasets.
