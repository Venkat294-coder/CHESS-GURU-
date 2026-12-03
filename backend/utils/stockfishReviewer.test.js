const assert = require('node:assert/strict');
const test = require('node:test');
const { Chess, DEFAULT_POSITION } = require('chess.js');
const { analyzeGameMoves, prepare } = require('./stockfishReviewer');
const { analysisSettings, normalizeScore, NativeAnalysisEngine } = require('./nativeAnalysisEngine');
const { winPercent, moveAccuracy, gameAccuracy, classifyMove } = require('./chessAccuracy');
const { AnalysisService } = require('./analysisService');

function createHistory(moves, initialFen = DEFAULT_POSITION) {
  const game = new Chess(initialFen);
  return moves.map(uci => {
    const before = game.fen();
    const move = game.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    return { before, after: game.fen(), san: move.san, uci, color: move.color };
  });
}
const settings = analysisSettings({ ANALYSIS_DEPTH: '8', ANALYSIS_CRITICAL_DEPTH: '10', ANALYSIS_THREADS: '1', ANALYSIS_HASH_MB: '16' });
const zero = async () => ({ score: { type: 'cp', value: 0 } });
const closeTo = (a, b) => assert.ok(Math.abs(a - b) < 1e-10, `${a} != ${b}`);

test('matches official constants, caps scores and includes uncertainty adjustment', () => {
  closeTo(winPercent(0), 50);
  closeTo(winPercent(100), 59.102589719161294);
  closeTo(winPercent(10000), winPercent(1000));
  closeTo(moveAccuracy(50, 40), 64.57982845372067);
  assert.equal(moveAccuracy(50, 50), 100);
  assert.equal(moveAccuracy(50, 70), 100);
  assert.equal(moveAccuracy(100, 0), 0);
});

test('game aggregation uses padded population-volatility weights and floored harmonic mean', () => {
  const wins = Array.from({ length: 61 }, (_, i) => [50, 48, 70, 30, 45, 52, 49][i % 7]);
  const colors = Array.from({ length: 60 }, (_, i) => i % 2 ? 'b' : 'w');
  // Separately calculate the window assigned to each move, without reusing production weighting.
  for (const color of ['w', 'b']) {
    const pairs = colors.flatMap((mover, index) => {
      if (mover !== color) return [];
      const start = Math.max(0, index - 4);
      const values = wins.slice(start, start + 6);
      const mean = values.reduce((a, b) => a + b) / 6;
      const weight = Math.max(.5, Math.min(12, Math.sqrt(values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / 6)));
      const sign = color === 'w' ? 1 : -1;
      const loss = (wins[index] - wins[index + 1]) * sign;
      const accuracy = loss <= 0 ? 100 : Math.min(100, Math.max(0, 103.1668100711649 * Math.exp(-.04354415386753951 * loss) - 2.166924740191411));
      return [[accuracy, weight]];
    });
    const weighted = pairs.reduce((sum, [a, w]) => sum + a * w, 0) / pairs.reduce((sum, [, w]) => sum + w, 0);
    const harmonic = pairs.length / pairs.reduce((sum, [a]) => sum + 1 / Math.max(1, a), 0);
    closeTo(gameAccuracy(wins, colors)[color], (weighted + harmonic) / 2);
  }
  assert.deepEqual(gameAccuracy([50], []), { w: null, b: null });
  assert.deepEqual(gameAccuracy([100, 0], ['w']), { w: .5, b: null });
  closeTo(gameAccuracy([50, 40], ['b']).b, 100);
});

test('normalizes centipawns, mates and mate zero for either side to move', () => {
  assert.deepEqual(normalizeScore('cp', 200, 'b'), { type: 'cp', value: -200 });
  assert.deepEqual(normalizeScore('cp', 200, 'w'), { type: 'cp', value: 200 });
  assert.deepEqual(normalizeScore('mate', -3, 'b'), { type: 'mate', value: 3 });
  assert.deepEqual(normalizeScore('mate', 0, 'w'), { type: 'cp', value: -1000 });
  assert.deepEqual(normalizeScore('mate', 0, 'b'), { type: 'cp', value: 1000 });
});

test('Best requires an actual best-move match; all other thresholds are exclusive categories', () => {
  assert.equal(classifyMove(0, false, settings.thresholds), 'Excellent');
  assert.equal(classifyMove(0, true, settings.thresholds), 'Best');
  assert.deepEqual([2, 5, 10, 20, 21].map(loss => classifyMove(loss, false, settings.thresholds)), ['Excellent', 'Good', 'Inaccuracy', 'Mistake', 'Blunder']);
  assert.throws(() => analysisSettings({ ANALYSIS_GOOD_LOSS: '1' }));
});

test('replays repetition, castling, en passant and promotions, including a Black initial turn', () => {
  const repetition = createHistory(['g1f3', 'g8f6', 'f3g1', 'f6g8', 'g1f3', 'g8f6', 'f3g1', 'f6g8']);
  assert.equal(prepare(repetition).positions.at(-1).terminal.terminal, 'draw');
  const castling = createHistory(['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'g8f6', 'e1g1']);
  assert.match(prepare(castling).positions.at(-1).fen, / b kq /);
  const enPassant = createHistory(['e2e4', 'a7a6', 'e4e5', 'd7d5', 'e5d6']);
  assert.equal(prepare(enPassant).history.at(-1).san, 'exd6');
  const initialFen = '7k/8/8/8/8/8/p6K/8 b - - 0 16';
  assert.equal(prepare(createHistory(['a2a1q'], initialFen), initialFen).history[0].san, 'a1=Q');
  assert.throws(() => prepare([{ ...repetition[0], after: repetition[0].before }]));
  assert.throws(() => prepare([], DEFAULT_POSITION + '\nquit'));
});

test('full history determines terminal scores and progress counts half-moves', async () => {
  const history = createHistory(['f2f3', 'e7e5', 'g2g4', 'd8h4']);
  const progress = [];
  const review = await analyzeGameMoves(history, { settings, evaluate: zero, onProgress: p => progress.push(p) });
  assert.equal(review.moves.at(-1).evaluation.playerAfter, 1000);
  assert.equal(review.evaluations.at(-1).terminal, 'checkmate');
  assert.equal(review.analysed, 4);
  assert.deepEqual(progress.filter(p => p.phase === 'analysing').map(p => p.current), [1, 2, 3, 4]);
  for (const side of ['white', 'black']) assert.equal(Object.values(review.summaryCounts[side]).reduce((a, b) => a + b), 2);
  const repeated = createHistory(['g1f3', 'g8f6', 'f3g1', 'f6g8', 'g1f3', 'g8f6', 'f3g1', 'f6g8']);
  const draw = await analyzeGameMoves(repeated, { settings, evaluate: zero });
  assert.equal(draw.evaluations.at(-1).terminal, 'draw');
  assert.equal(draw.moves.at(-1).evalAfter, 0);
});

test('empty and one-ply resigned games do not fabricate unplayed-side accuracy', async () => {
  const empty = await analyzeGameMoves([], { settings, evaluate: zero });
  assert.equal(empty.whiteAccuracy, null); assert.equal(empty.blackAccuracy, null);
  const one = await analyzeGameMoves(createHistory(['e2e4']), { settings, evaluate: zero });
  assert.equal(one.whiteAccuracy, 100); assert.equal(one.blackAccuracy, null);
});

test('critical verification reanalyses both sides of a suspicious move; errors propagate', async () => {
  const calls = [];
  const review = await analyzeGameMoves(createHistory(['e2e4']), { settings, evaluate: async (context, limits) => {
    calls.push([context.moves.length, limits.critical]);
    return { bestMove: context.moves.length ? 'e7e5' : 'd2d4', score: { type: 'cp', value: context.moves.length ? -500 : 0 } };
  } });
  assert.equal(review.moves[0].classification, 'Blunder');
  assert.deepEqual(calls, [[0, false], [1, false], [0, true], [1, true]]);
  await assert.rejects(analyzeGameMoves(createHistory(['e2e4']), { settings, evaluate: async () => { throw new Error('engine failed'); } }), /engine failed/);
  await assert.rejects(analyzeGameMoves(createHistory(['e2e4']), { settings, evaluate: async () => ({}) }), /invalid engine evaluation/);
});

test('deduplicates subscribers, caches complete history and serializes distinct jobs', async () => {
  let count = 0, running = 0, maximum = 0;
  const service = new AnalysisService({ settings, analyze: async history => {
    count++; running++; maximum = Math.max(maximum, running);
    await new Promise(resolve => setTimeout(resolve, 5)); running--;
    return { count, length: history.length };
  } });
  const h = createHistory(['e2e4']);
  const [a, b] = await Promise.all([service.request(h), service.request(h), service.request(createHistory(['d2d4']))]);
  assert.strictEqual(a, b); assert.equal(count, 2); assert.equal(maximum, 1);
  assert.strictEqual(await service.request(h), a); assert.equal(count, 2);
  service.close();
});

test('cancellation detaches one subscriber and only kills a job when none remain', async () => {
  let release, jobSignal;
  const service = new AnalysisService({ settings, analyze: async (_, { signal }) => {
    jobSignal = signal; return new Promise(resolve => { release = resolve; });
  } });
  const controller = new AbortController(), history = createHistory(['e2e4']);
  const a = service.request(history, { signal: controller.signal });
  const b = service.request(history);
  controller.abort(); await assert.rejects(a, /cancelled/); assert.equal(jobSignal.aborted, false);
  release({ done: true }); assert.deepEqual(await b, { done: true }); service.close();
});

test('queue capacity rejects extra work and shutdown cancels queued subscribers', async () => {
  const service = new AnalysisService({ settings, maxQueue: 1, analyze: async (_, { signal }) => new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('cancelled')))) });
  const a = service.request(createHistory(['e2e4']));
  const b = service.request(createHistory(['d2d4']));
  await assert.rejects(service.request(createHistory(['c2c4'])), /queue is full/);
  service.close(); await assert.rejects(a, /cancelled/); await assert.rejects(b, /cancelled/);
});

test('native Stockfish 19 UCI produces reproducible fixed-node results and cleans up', { timeout: 60000 }, async () => {
  const config = { ...settings, nodes: 20000 };
  const engine = new NativeAnalysisEngine(config);
  try {
    await engine.start(); assert.match(engine.version, /^Stockfish 19/);
    const position = { initialFen: DEFAULT_POSITION, moves: [], fen: DEFAULT_POSITION };
    const a = await engine.evaluate(position), b = await engine.evaluate(position);
    assert.deepEqual(a.score, b.score); assert.equal(a.bestMove, b.bestMove);
    assert.ok(a.depth > 0);
    const report = await analyzeGameMoves(createHistory(['f2f3', 'e7e5', 'g2g4', 'd8h4']), { settings: config });
    assert.equal(report.moves.length, 4); assert.ok(report.whiteAccuracy < report.blackAccuracy);
    assert.equal(report.evaluations.at(-1).terminal, 'checkmate');
  } finally { engine.close(); }
  assert.equal(engine.child, null);
});

test('native cancellation, missing executable and search timeout never return a report', { timeout: 30000 }, async () => {
  const missing = new NativeAnalysisEngine(settings, 'does-not-exist.exe');
  try { await assert.rejects(missing.start()); } finally { missing.close(); }
  const engine = new NativeAnalysisEngine({ ...settings, depth: 60, nodes: 0, timeoutMs: 100 });
  try {
    await engine.start();
    await assert.rejects(engine.evaluate({ initialFen: DEFAULT_POSITION, moves: [], fen: DEFAULT_POSITION }), /timed out/);
    assert.equal(engine.child, null);
  } finally { engine.close(); }
  const cancelled = new NativeAnalysisEngine({ ...settings, depth: 60, nodes: 0 });
  const controller = new AbortController();
  try {
    await cancelled.start();
    const pending = cancelled.evaluate({ initialFen: DEFAULT_POSITION, moves: [], fen: DEFAULT_POSITION }, { signal: controller.signal });
    setTimeout(() => controller.abort(), 25);
    await assert.rejects(pending, /cancelled/); assert.equal(cancelled.child, null);
  } finally { cancelled.close(); }
});
