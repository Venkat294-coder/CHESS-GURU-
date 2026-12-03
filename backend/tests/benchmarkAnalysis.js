const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { monitorEventLoopDelay } = require('node:perf_hooks');
const { Chess } = require('chess.js');
const { analyzeGameMoves } = require('../utils/stockfishReviewer');
const { analysisSettings } = require('../utils/nativeAnalysisEngine');
const { LiveAnalysisService } = require('../utils/liveAnalysisService');
const { AnalysisPool, liveSettings } = require('../utils/analysisPool');
const { scoreToCentipawns, winPercent } = require('../utils/chessAccuracy');

const fixtures = [
  { name: 'Fools mate', moves: ['f3', 'e5', 'g4', 'Qh4#'] },
  { name: 'Ruy Lopez opening resigned after 3 moves', moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6'] }
];
function history(moves) {
  const game = new Chess();
  return moves.map(san => {
    const before = game.fen(), move = game.move(san);
    return { before, after: game.fen(), san: move.san, uci: move.from + move.to + (move.promotion || ''), color: move.color };
  });
}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const rounded = n => Math.round(n * 1000) / 1000;

async function optimized(h, settings, thinkMs) {
  const pool = new AnalysisPool({ settings }), service = new LiveAnalysisService({ settings, pool });
  const lag = monitorEventLoopDelay({ resolution: 10 }); lag.enable();
  try {
    const start = performance.now(); await service.warm();
    const startupMs = performance.now() - start;
    let session;
    if (thinkMs) {
      session = service.createSession(); await wait(thinkMs);
      for (let i = 1; i <= h.length; i++) {
        service.observe(session, h.slice(0, i));
        if (i < h.length) await wait(thinkMs);
      }
    }
    const atEnd = performance.now();
    const cachedAtEnd = session ? session.positions.filter((position, i) => position.terminal || service.cache.get(`base:${session.keys[i]}`)?.value).length : 0;
    const report = await service.request(h, { session });
    return { report, postGameMs: rounded(performance.now() - atEnd), startupMs: rounded(startupMs),
      cachedAtEnd, positions: h.length + 1, workers: pool.slots.length, metrics: { ...pool.metrics }, eventLoopMaxMs: rounded(lag.max / 1e6) };
  } finally { lag.disable(); service.close(); }
}

async function main() {
  const baselineSettings = analysisSettings({ ANALYSIS_THREADS: '4', ANALYSIS_HASH_MB: '512' });
  const settings = liveSettings({});
  const thinkMs = Number(process.env.BENCHMARK_THINK_MS || 500);
  if (!Number.isInteger(thinkMs) || thinkMs < 1 || thinkMs > 10000) throw new Error('Invalid BENCHMARK_THINK_MS.');
  const summary = { measuredAt: new Date().toISOString(), hardware: { cpu: os.cpus()[0].model, availableParallelism: os.availableParallelism(),
    memoryGB: rounded(os.totalmem() / 2 ** 30), node: process.version, platform: process.platform },
    baselineSettings, optimizedSettings: settings, simulatedThinkMsPerPly: thinkMs, cases: [],
    limitations: 'Two short fixtures, one trial per condition. Background pacing is simulated, not a production load or a statistical latency guarantee. Different search budgets can change evaluations, best moves and classifications.' };
  const artifacts = path.resolve(__dirname, '../../.qa'); fs.mkdirSync(artifacts, { recursive: true });
  const output = path.resolve(__dirname, '../analysis-benchmark.json');
  const reuse = process.argv.includes('--reuse-baselines');
  const previous = reuse && fs.existsSync(output) ? JSON.parse(fs.readFileSync(output, 'utf8')) : null;
  for (const [caseIndex, fixture] of fixtures.entries()) {
    const h = history(fixture.moves);
    console.log(`${fixture.name}: measuring original depth-25/32 sequential review...`);
    const deepFile = path.join(artifacts, `deep-baseline-${caseIndex + 1}.json`);
    const oldFile = path.join(artifacts, `benchmark-${caseIndex + 1}.json`);
    let recorded = reuse && fs.existsSync(deepFile) ? JSON.parse(fs.readFileSync(deepFile, 'utf8')) : null;
    if (!recorded && reuse && previous?.cases[caseIndex] && fs.existsSync(oldFile)) {
      const old = JSON.parse(fs.readFileSync(oldFile, 'utf8'));
      if (JSON.stringify(old.fixture.moves) === JSON.stringify(fixture.moves)) recorded = { report: old.baseline, postGameMs: previous.cases[caseIndex].baseline.postGameMs, fixture };
    }
    if (recorded && JSON.stringify(recorded.fixture.moves) !== JSON.stringify(fixture.moves)) throw new Error('Baseline fixture mismatch.');
    const start = performance.now();
    const baseline = recorded?.report || await analyzeGameMoves(h, { settings: baselineSettings, onProgress: p => console.log(`Deep baseline: ${p.current}/${p.total} ${p.phase}`) });
    const baselineMs = recorded?.postGameMs ?? performance.now() - start;
    fs.writeFileSync(deepFile, JSON.stringify({ fixture, report: baseline, postGameMs: baselineMs, measuredAt: recorded?.measuredAt || new Date().toISOString() }, null, 2));
    console.log(`${fixture.name}: original ${rounded(baselineMs)} ms; measuring persistent workers without pre-analysis...`);
    const cold = await optimized(h, settings, 0);
    console.log(`${fixture.name}: measuring background analysis with ${thinkMs} ms between moves...`);
    const warm = await optimized(h, settings, thinkMs);
    console.log(`${fixture.name}: measuring a 2-second-per-move background game...`);
    const human = await optimized(h, settings, 2000);
    const difference = report => ({ whitePercentagePoints: rounded(report.whiteAccuracy - baseline.whiteAccuracy),
      blackPercentagePoints: rounded(report.blackAccuracy - baseline.blackAccuracy),
      changedClassifications: report.moves.filter((m, i) => m.classification !== baseline.moves[i].classification).length,
      changedBestMoves: report.moves.filter((m, i) => m.bestMove !== baseline.moves[i].bestMove).length,
      meanAbsoluteWinChanceDifference: rounded(report.evaluations.reduce((sum, e, i) => sum + Math.abs(winPercent(scoreToCentipawns(e.score)) - winPercent(scoreToCentipawns(baseline.evaluations[i].score))), 0) / report.evaluations.length) });
    const compact = ({ report, ...measurements }) => ({ ...measurements, whiteAccuracy: report.whiteAccuracy, blackAccuracy: report.blackAccuracy,
      counts: report.summaryCounts, differenceFromDeep: difference(report) });
    const result = { name: fixture.name, halfMoves: h.length, baseline: { postGameMs: rounded(baselineMs),
      whiteAccuracy: baseline.whiteAccuracy, blackAccuracy: baseline.blackAccuracy, counts: baseline.summaryCounts },
      optimizedWithoutPreanalysis: compact(cold), optimizedBackground: compact(warm), optimizedTwoSecondPace: compact(human) };
    summary.cases.push(result);
    fs.writeFileSync(path.join(artifacts, `benchmark-${summary.cases.length}.json`), JSON.stringify({ fixture, baseline, cold, warm, human }, null, 2));
    fs.writeFileSync(output, JSON.stringify(summary, null, 2) + '\n');
    console.log(JSON.stringify(result));
  }
  console.log(`Measured results saved to ${output}`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
