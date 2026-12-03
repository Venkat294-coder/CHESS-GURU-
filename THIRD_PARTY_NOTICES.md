# Third-party notices

Application source is distributed under GPL-3.0-only (see LICENSE), except for components and assets explicitly listed below. Existing notices in vendored sources remain authoritative. No claim of endorsement is implied.

| Component | Usage | License / source |
| --- | --- | --- |
| Stockfish 19 | Native analysis; source under backend/engines/stockfish | GNU GPL v3; retain AUTHORS and Copying.txt; https://github.com/official-stockfish/Stockfish/tree/sf_19 |
| Stockfish.js 19.0.1 | Separate Node/WASM playing engine, installed via npm | GPL v3; https://github.com/nmrugg/stockfish.js ; bundled engine license in the installed package |
| chess.js 1.4.x | Backend legal moves | BSD-2-Clause; npm package LICENSE and https://github.com/jhlywa/chess.js |
| chess.js 0.10.3 | Existing frontend legal moves | BSD-2-Clause; frontend/vendor/chess-LICENSE.txt |
| chessboard.js 1.0.0 | Board rendering | MIT, Chris Oakman; frontend/vendor/chessboard-LICENSE.md |
| jQuery 3.7.1 | chessboard.js dependency | MIT; frontend/vendor/jquery-LICENSE.txt |
| Socket.IO | Client/server transport | MIT; client served by installed socket.io package; package licenses apply |
| Express and cors | HTTP service | MIT; installed package license files apply |

Classic chess artwork derives from the Wikimedia chess pieces by **Cburnett** and contributors, rasterized in the chessboard.js Wikipedia collection. Credit: https://commons.wikimedia.org/wiki/User:Cburnett and https://github.com/oakmac/chessboardjs/tree/master/website/img/chesspieces/wikipedia . This project uses the **CC BY-SA 3.0** option for that artwork: https://creativecommons.org/licenses/by-sa/3.0/ . Source file family: Chess_klt45.svg / Chess_kdt45.svg, qlt/qdt, rlt/rdt, blt/bdt, nlt/ndt, plt/pdt at Wikimedia Commons. The project includes raster copies and a CSS purple-pawn recolouring in the Heritage review theme; this visual adaptation remains under CC BY-SA 3.0. Individual source pages record additional contributors and alternative licenses. See frontend/assets/chesspieces/NOTICE.md.

Atelier SVG pieces, the local synthesized move cue and UI icons were created for this application and are supplied under the project license. The move cue can be regenerated with tools/generate-sound.py. The knight logo is a project-created generated artwork; it is not an official Stockfish, Lichess or Chess.com mark. System fonts are used without redistributing font files.

The production Lichess-style mathematics is an independently written JavaScript implementation of the public formulas, attributed to https://lichess.org/page/accuracy and the linked lila/scalachess sources. Mathematical constants and methodology are not a claim that our code is official Lichess code. No AGPL lila source file was copied into the production runtime. The algorithm's one-point adjustment, perspective normalization and game aggregation are tested.

The separately licensed T-Julsgaard GPL experimental integration remains local and is excluded from this initial production publication, along with downloaded research snapshots and raw calibration evidence. It was not promoted into the application. No code from repositories without an identified license was incorporated.

Vendored frontend URLs and SHA-256 values are recorded in frontend/vendor/manifest.json. No third-party sound effect or CDN script is requested by the released frontend. Dependency versions and integrity values are in backend/package-lock.json.
