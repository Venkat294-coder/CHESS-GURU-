# Stockfish engine

The backend starts the `lite-single` Stockfish engine from the pinned `stockfish`
npm dependency as a separate Node.js child process. Engine requests are handled
through UCI over the child process's stdin and stdout; no engine API or runtime
CDN request is used.

Post-game reviews use a separate native Stockfish 19 process from
`backend/engines/stockfish/stockfish.exe`, not this bot engine. See
`docs/architecture.md` and `docs/accuracy.md` at the repository root for
configuration, accuracy mathematics and verification.

Stockfish.js is distributed under the GNU General Public License v3.0. Its
license and upstream source are available at <https://github.com/nmrugg/stockfish.js>.
