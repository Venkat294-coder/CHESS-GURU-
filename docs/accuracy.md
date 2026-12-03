# Accuracy and validation

Production uses the existing independently implemented Lichess-style methodology: capped centipawn-to-winning-chance conversion, exponential per-move accuracy with the published uncertainty adjustment, player-perspective normalization and a game score combining volatility-weighted and harmonic means. Typed mates and actual terminal positions are handled separately where required. Six exclusive move categories remain Best, Excellent, Good, Inaccuracy, Mistake and Blunder; they are application categories, not a claim of official Chess.com labels.

Every played move is retained. An engine failure produces an unavailable report, not invented percentages. Canonical history is part of cache identity because repetition, castling and en passant cannot be reconstructed safely from a bare displayed board alone.

Lichess accuracy measures loss of winning chances, not every material or tactical error. Saturation in an already lost position can produce high percentages despite further losses. Finite-node searches may disagree with deeper references. Guru therefore reports verified facts, legal lines, mate opportunities and evaluation changes alongside percentages; it does not treat a high score as proof of precise play.

Earlier local validation compared 306 half-moves at uniform 800K and 3.2M node budgets. The maximum stored game-accuracy difference was 5.133 percentage points. Those were finite-search comparisons, not a calibrated professional ground-truth dataset. The separate T-Julsgaard-style experimental model was tested and recalibrated privately, but a small dataset, unstable fits and missed-faster-mate limitations prevented production adoption. Its fitted percentages are not displayed by this app.

Prior local production-budget short-game browser observations ranged from about 1.985 to 4.460 seconds. They are not a universal 0–3-second guarantee or a fresh release benchmark. The browser regression suite normally uses explicit 20K budgets to test functionality quickly; those timings must not be advertised as 800K production performance. Additional targeted practice can take several seconds without blocking cached review navigation.

References: https://lichess.org/page/accuracy ; https://github.com/lichess-org/lila/blob/master/modules/analyse/src/main/AccuracyPercent.scala ; https://github.com/lichess-org/scalachess/blob/master/core/src/main/scala/eval.scala . No proprietary Chess.com algorithm reproduction is claimed.
