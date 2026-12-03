# Architecture

```mermaid
flowchart LR
  UI[Responsive browser UI] <-->|Socket.IO| HTTP[Express + origin and payload policy]
  HTTP --> Rooms[Canonical rooms + server clocks]
  HTTP --> Bot[Separate Stockfish.js playing engine]
  Rooms --> Live[Private incremental analysis]
  HTTP --> Live
  Live --> Pool[Four persistent native SF19 workers]
  Pool --> Cache[History-keyed evaluation cache]
  Cache --> Final[Complete Lichess accuracy + six counts]
  Final --> Gate[Completed-game ownership and active-room checks]
  Gate --> UI
  UI --> Guru[Local verified facts + cached legal PV replay]
  Guru --> Practice[Authorized targeted same-root practice]
  Practice --> Optional[Separate bounded optional worker]
```

The frontend uses plain HTML/CSS/JavaScript, chessboard.js, frontend chess.js and locally hosted assets. Board Studio stores only presentation preferences in localStorage. Mobile layouts activate at 900px and below; larger layouts retain the original desktop rules.

The backend uses Express, Socket.IO and backend chess.js. Socket membership controls room actions. A cryptographically generated 10-character invitation code is a room capability, not an account password. Each socket occupies at most one room. Server clocks use monotonic elapsed time; client-reported timeouts cannot end a game. Moves are validated against the canonical server game.

The bot engine is Node-hosted Stockfish.js 19, separate from native review engines. Standard analysis uses native Stockfish 19 NNUE, four persistent workers, one thread/64 MB hash per worker and 800,000 nodes per nonterminal position. Required jobs receive finalization priority; cached results are reused. No full-game second pass is mandatory. Deep/adaptive research remains outside normal finalization.

Results are returned only after required positions finish and authorization is checked. Both room participants share canonical analysis. Guru uses completed data, legal board facts and validated principal variations. Alternative practice moves may require two selected-root searches in a separate bounded worker; practice never changes the original game.

Rooms, socket payloads, connections, queues, sessions and caches have capacity/lifetime controls. Finished/abandoned rooms expire. State is memory-only and is lost on server restart. There is no account-based match recovery, rated matchmaking or permanent game database.

See accuracy.md for the meaning and limits of percentages, SECURITY.md for deployment policy and THIRD_PARTY_NOTICES.md for component provenance.
