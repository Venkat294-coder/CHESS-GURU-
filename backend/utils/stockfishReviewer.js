const { Chess, DEFAULT_POSITION } = require('chess.js');
const { NativeAnalysisEngine, analysisSettings } = require('./nativeAnalysisEngine');
const { CLASSIFICATIONS, BADGE_COLORS, scoreToCentipawns, winPercent, moveAccuracy, gameAccuracy, classifyMove } = require('./chessAccuracy');

function toUci(move) { return `${move.from}${move.to}${move.promotion || ''}`; }
function fensEquivalent(first, second) {
  const a = typeof first === 'string' ? first.trim().split(/\s+/) : [];
  const b = typeof second === 'string' ? second.trim().split(/\s+/) : [];
  // chess.js versions differ in whether they export an uncapturable en-passant target.
  return a.length === 6 && b.length === 6 && a.every((field, i) => i === 3
    ? field === b[i] || (field === '-' && /^[a-h][36]$/.test(b[i])) || (b[i] === '-' && /^[a-h][36]$/.test(field))
    : field === b[i]);
}
function terminalEvaluation(game) {
  if (game.isCheckmate()) return { bestMove: null, score: { type: 'cp', value: game.turn() === 'w' ? -1000 : 1000 }, source: 'terminal', terminal: 'checkmate' };
  if (game.isDraw()) return { bestMove: null, score: { type: 'cp', value: 0 }, source: 'terminal', terminal: 'draw' };
  return null;
}
function prepare(history, initialFen = DEFAULT_POSITION) {
  if (!Array.isArray(history) || history.length > 1000) throw new Error('The game history is missing or too long to review.');
  if (typeof initialFen !== 'string' || initialFen.length > 150 || /[\r\n]/.test(initialFen)) throw new Error('Invalid initial FEN.');
  const game = new Chess(initialFen);
  const start = game.fen();
  const positions = [{ fen: start, terminal: terminalEvaluation(game) }];
  const verified = history.map(item => {
    if (!item || typeof item.san !== 'string' || typeof item.uci !== 'string' || !fensEquivalent(item.before, game.fen()) || item.color !== game.turn()) {
      throw new Error('The game history positions do not match the moves.');
    }
    if (game.isGameOver()) throw new Error('The history continues after the game ended.');
    const match = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/.exec(item.uci);
    if (!match) throw new Error('Invalid UCI move in game history.');
    const before = game.fen();
    let move;
    try { move = game.move({ from: match[1], to: match[2], promotion: match[3] }); } catch (_) { throw new Error('Illegal move in game history.'); }
    if (move.san !== item.san || !fensEquivalent(item.after, game.fen())) throw new Error('The game history could not be verified.');
    positions.push({ fen: game.fen(), terminal: terminalEvaluation(game) });
    return { before, after: game.fen(), san: move.san, uci: toUci(move), color: move.color };
  });
  return { history: verified, initialFen: start, positions };
}
function validateHistory(history, initialFen) { return prepare(history, initialFen).history; }

function buildReview(prepared, evaluations, settings, version) {
  const { history, initialFen } = prepared;
  const wins = evaluations.map(e => winPercent(scoreToCentipawns(e.score)));
  const summaryCounts = { white: Object.fromEntries(CLASSIFICATIONS.map(c => [c, 0])), black: Object.fromEntries(CLASSIFICATIONS.map(c => [c, 0])) };
  const moves = history.map((move, index) => {
    const before = evaluations[index], after = evaluations[index + 1];
    const sign = move.color === 'w' ? 1 : -1;
    const beforeWin = move.color === 'w' ? wins[index] : 100 - wins[index];
    const afterWin = move.color === 'w' ? wins[index + 1] : 100 - wins[index + 1];
    const loss = Math.max(0, beforeWin - afterWin);
    const equivalentCheckmate = after.terminal === 'checkmate' && new Chess(move.after).isCheckmate();
    const classification = classifyMove(loss, equivalentCheckmate || Boolean(before.bestMove && before.bestMove === move.uci), settings.thresholds);
    const side = move.color === 'w' ? 'white' : 'black';
    summaryCounts[side][classification]++;
    let bestMoveSan = null;
    if (before.bestMove) {
      const suggestion = new Chess(move.before);
      bestMoveSan = suggestion.move({ from: before.bestMove.slice(0, 2), to: before.bestMove.slice(2, 4), promotion: before.bestMove[4] }).san;
    }
    const evalBefore = scoreToCentipawns(before.score) * sign || 0, evalAfter = scoreToCentipawns(after.score) * sign || 0;
    return { ...move, fenBefore: move.before, fenAfter: move.after, moveNumber: Number(move.before.split(' ')[5]), player: side === 'white' ? 'White' : 'Black',
      classification, equivalentCheckmate, exactEnginePick: before.bestMove === move.uci, badgeColor: BADGE_COLORS[classification], evalBefore, evalAfter, evalScore: after.score,
      evaluation: { before: before.score, after: after.score, white: after.score, playerBefore: evalBefore, playerAfter: evalAfter },
      analysis: {before,after}, winLoss: loss, accuracy: moveAccuracy(beforeWin, afterWin), bestMove: before.bestMove || null, bestMoveSan, source: before.source || 'native' };
  });
  const accuracy = gameAccuracy(wins, history.map(m => m.color));
  return { initialFen, whiteAccuracy: accuracy.w, blackAccuracy: accuracy.b, summaryCounts, moves,
    engineMode: `${version} NNUE · ${settings.nodes ? `${settings.nodes.toLocaleString('en-US')} nodes/position` : `Depth ${settings.depth}`} · critical ${settings.nodes ? '4× nodes' : `depth ${settings.criticalDepth}`}`,
    engineVersion: version, settings, total: history.length, analysed: history.length, evaluations,
    whiteWinPercents: wins, algorithm: 'Lichess accuracy (2026-12-01)' };
}

async function analyzeGameMoves(history, options = {}) {
  const settings = options.settings || analysisSettings();
  const prepared = prepare(history, options.initialFen);
  const engine = options.evaluate ? null : new NativeAnalysisEngine(settings);
  const evaluations = [];
  try {
    if (engine && history.length) await engine.start(options.signal);
    const evaluate = options.evaluate || ((position, limits) => engine.evaluate(position, limits));
    if (!history.length) return buildReview(prepared, [prepared.positions[0].terminal || { score: { type: 'cp', value: 0 } }], settings, 'Stockfish 19');
    for (let i = 0; i < prepared.positions.length; i++) {
      options.signal?.throwIfAborted();
      const position = prepared.positions[i];
      const context = { initialFen: prepared.initialFen, moves: prepared.history.slice(0, i).map(m => m.uci), fen: position.fen };
      let result = position.terminal || await evaluate(context, { signal: options.signal, critical: false });
      scoreToCentipawns(result.score);
      const unstable = result.previousScore && Math.abs(winPercent(scoreToCentipawns(result.previousScore)) - winPercent(scoreToCentipawns(result.score))) > 3;
      if (!position.terminal && (unstable || result.score.type === 'mate')) result = await evaluate(context, { signal: options.signal, critical: true });
      evaluations.push(result);
      if (i > 0) options.onProgress?.({ current: i, total: history.length, phase: 'analysing' });
    }
    const criticalPositions = new Set();
    for (let i = 0; i < history.length; i++) {
      const a = winPercent(scoreToCentipawns(evaluations[i].score)), b = winPercent(scoreToCentipawns(evaluations[i + 1].score));
      const sign = prepared.history[i].color === 'w' ? 1 : -1;
      // Large losses and apparent improvements can both be search-horizon effects.
      if ((a - b) * sign > settings.thresholds.good || (b - a) * sign > 3) { criticalPositions.add(i); criticalPositions.add(i + 1); }
    }
    for (const i of criticalPositions) {
      if (prepared.positions[i].terminal || evaluations[i].critical) continue;
      options.onProgress?.({ current: history.length, total: history.length, phase: 'verifying critical positions' });
      evaluations[i] = await evaluate({ initialFen: prepared.initialFen, moves: prepared.history.slice(0, i).map(m => m.uci), fen: prepared.positions[i].fen }, { signal: options.signal, critical: true });
    }
    return buildReview(prepared, evaluations, settings, engine?.version || 'Stockfish 19');
  } finally { engine?.close(); }
}

module.exports = { analyzeGameMoves, buildReview, prepare, validateHistory, fensEquivalent, terminalEvaluation, CLASSIFICATIONS, BADGE_COLORS };
