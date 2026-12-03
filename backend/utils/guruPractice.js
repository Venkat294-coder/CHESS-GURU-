const { Chess } = require('chess.js');
const Guru = require('../../frontend/chess/guru-engine')(Chess);

function compareScores(best, attempted, color, tolerance = 30) {
  if (!best?.score || !attempted?.score) throw new Error('No verified practice evaluation.');
  const a = best.score, b = attempted.score, sign = color === 'w' ? 1 : -1;
  if (![a,b].every(s => ['cp','mate'].includes(s.type) && Number.isFinite(s.value))) throw new Error('Invalid practice evaluation.');
  if (a.type === 'cp' && b.type === 'cp') return { accepted: sign*(a.value-b.value) <= tolerance, lossCp: Math.max(0,sign*(a.value-b.value)) };
  if (b.type === 'mate' && sign*b.value > 0) return { accepted:true, lossCp:null };
  if (a.type === 'mate' && b.type === 'mate' && sign*a.value < 0 && sign*b.value < 0) return { accepted:Math.abs(b.value)>=Math.abs(a.value), lossCp:null };
  return { accepted:false, lossCp:null };
}

async function verifyPractice(service, report, index, uci, signal) {
  if (!Number.isInteger(index) || index < 0 || index >= report.moves.length) throw new Error('Invalid selected move.');
  const move = report.moves[index];
  if (!['Inaccuracy','Mistake','Blunder'].includes(move.classification) || !move.bestMove) throw new Error('This move has no practice exercise.');
  const g = new Chess(move.before);
  if (!Guru.play(g,uci)) throw new Error('Try a legal move.');
  if (uci === move.bestMove || g.isCheckmate()) return { accepted:true, method:uci===move.bestMove?'cached-recommendation':'legal-checkmate', nodes:0 };
  service.practiceCache ||= new WeakMap();
  let cache = service.practiceCache.get(report);
  if (!cache) { cache = new Map(); service.practiceCache.set(report,cache); }
  const key = `${index}:${uci}`;
  if (cache.has(key)) return cache.get(key);
  const { AnalysisPool } = require('./analysisPool');
  service.practicePool ||= new AnalysisPool({ settings:service.settings, workers:1, maxQueue:8 });
  service.practicePool.setPaused(Boolean(service.pool.paused));
  const context = { initialFen:report.initialFen, fen:move.before, moves:report.moves.slice(0,index).map(m=>m.uci) };
  const bestKey = `${index}:best`;
  let best = cache.get(bestKey);
  if (!best) { best = await service.practicePool.run(context,{ searchMove:move.bestMove, priority:2, signal }); cache.set(bestKey,best); }
  const attempted = await service.practicePool.run(context,{ searchMove:uci, priority:2, signal });
  signal?.throwIfAborted();
  const result = { ...compareScores(best,attempted,move.color), method:'same-root-comparison', toleranceCp:30,
    nodes:service.settings.nodes, best:best.score, attempted:attempted.score, uncertain:Boolean(best.uncertain || attempted.uncertain) };
  if (cache.size>=128) cache.clear();
  cache.set(key,result); return result;
}
module.exports = { compareScores, verifyPractice };
