# Accuracy and validation

Production uses the existing independently implemented Lichess-style methodology: capped centipawn-to-winning-chance conversion, exponential per-move accuracy with the published uncertainty adjustment, player-perspective normalization and a game score combining volatility-weighted and harmonic means. Typed mates and actual terminal positions are handled separately where required. Six exclusive move categories remain Best, Excellent, Good, Inaccuracy, Mistake and Blunder; they are application categories, not a claim of official Chess.com labels.

Every played move is retained. An engine failure produces an unavailable report, not invented percentages. Canonical history is part of cache identity because repetition, castling and en passant cannot be reconstructed safely from a bare displayed board alone.

Lichess accuracy measures loss of winning chances, not every material or tactical error. Saturation in an already lost position can produce high percentages despite further losses. Finite-node searches may disagree with deeper references. Guru therefore reports verified facts, legal lines, mate opportunities and evaluation changes alongside percentages; it does not treat a high score as proof of precise play.

Earlier local validation compared 306 half-moves at uniform 800K and 3.2M node budgets. The maximum stored game-accuracy difference was 5.133 percentage points. Those were finite-search comparisons, not a calibrated professional ground-truth dataset. The separate T-Julsgaard-style experimental model was tested and recalibrated privately, but a small dataset, unstable fits and missed-faster-mate limitations prevented production adoption. Its fitted percentages are not displayed by this app.

Prior local production-budget short-game browser observations ranged from about 1.985 to 4.460 seconds. They are not a universal 0–3-second guarantee or a fresh release benchmark. The browser regression suite normally uses explicit 20K budgets to test functionality quickly; those timings must not be advertised as 800K production performance. Additional targeted practice can take several seconds without blocking cached review navigation.

References: https://lichess.org/page/accuracy ; https://github.com/lichess-org/lila/blob/master/modules/analyse/src/main/AccuracyPercent.scala ; https://github.com/lichess-org/scalachess/blob/master/core/src/main/scala/eval.scala . No proprietary Chess.com algorithm reproduction is claimed.


## Local verification and optional Deep Review

Standard Review remains 800,000 nodes for each nonterminal position, with up to four persistent workers subject to CPU capacity, one thread and 64 MB hash per worker. Deep Review is an explicit action in Game Review and uses the existing separate one-worker pool at four times the Standard budget. Standard and Deep reports remain separate; switching to a cached report makes no new request. Cancelling detaches the requesting subscriber; shared work may continue for other subscribers or the room cache. Failure retains the Standard report.

Accuracy measures preservation of estimated winning chances, not the percentage of objectively correct moves. Verified immediate checkmates receive Best credit even when they differ from the exact engine pick. The numerical formula and category thresholds remain unchanged. Faster-mate coaching normalizes UCI mate distances to one root in half-moves, then requires a bounded exhaustive legal proof for the shorter line and rejection of every equally short played continuation. A proof budget exhaustion produces no claim. Ordinary winning practice still accepts slower winning mates.

Material losses and tactical opportunities in cached lines are described as finite legal lines, not as forced wins against every defence. Background same-root refinement remains experimental (`ANALYSIS_ADAPTIVE=true`), capped at two move pairs per game and four times the Standard node limit per restricted root search. Its results are separate diagnostics and never overwrite production scores or classifications.

From `backend`, run `npm test`, the five existing browser scripts, and `npm run test:momentic`. Browser tests use 20,000 nodes unless `REVIEW_BOARD_NODES=800000` is explicitly set. Run `npm run benchmark:accuracy-quality` for the public, deterministic 18-case smoke corpus at 800,000 versus 3,200,000 nodes. It no longer depends on `ratedQualityFixtures.json`. Results and engine identities are written under `.qa/momentic/`. Comparator agreement is not an overall correctness percentage.

Optional external data can be supplied with `ACCURACY_DATASET` pointing to a JSON file containing `license`, `source`, and `games`. Each game has `name`, an array `sans` and optional `initialFen`. Only use data you have permission to process. Private datasets are unnecessary for smoke benchmarks and should remain outside the public repository.
