const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

function reviewIdentity(service) {
  const files = ['server.js', 'sockets/chessSocket.js', 'utils/reviewIdentity.js', 'utils/liveAnalysisService.js',
    'utils/analysisPool.js', 'utils/engineIdentity.js', '../frontend/chess/mate-evidence.js', 'utils/nativeAnalysisEngine.js', 'utils/chessAccuracy.js', 'utils/experimentalQuality.js', 'utils/stockfishReviewer.js', 'utils/securityPolicy.js',
    '../frontend/chess/index.html', '../frontend/chess/script.js', '../frontend/chess/review-ui.js', '../frontend/chess/review.css', '../frontend/chess/style.css', '../frontend/chess/appearance.js', '../frontend/chess/appearance.css', '../frontend/chess/guru-engine.js', '../frontend/chess/guru-ui.js', '../frontend/chess/guru.css', '../frontend/chess/mobile.css', '../frontend/chess/mobile.js', 'utils/guruPractice.js'];
  const hash = createHash('sha256');
  for (const file of files) hash.update(file).update(fs.readFileSync(path.resolve(__dirname, '..', file)));
  const buildId = hash.digest('hex').slice(0, 16), startedAt = new Date().toISOString();
  return () => ({ implementation: 'standard-review-v2', buildId, startedAt,
    engine: { ...service.configuration?.engine, name: service.pool.version, readyWorkers: service.pool.slots.filter(s => s.engine?.child && !s.starting).length },
    standard: { nodes: service.settings.nodes, workers: service.pool.slots.length, threadsPerWorker: service.settings.threads,
      hashMBPerWorker: service.settings.hash, retainRelatedHash: service.settings.retainHash },
    deep: { optional: true, separatePool: true, nodes: service.settings.nodes * 4, workers: 1 },
    adaptive: { experimental: true, enabled: process.env.ANALYSIS_ADAPTIVE==='true', maxMovesPerGame:2, nodesPerRoot:service.settings.nodes*4 },
    accuracy: 'lichess-2026-12-01', privacy: 'completed-games-only' });
}

module.exports = { reviewIdentity };
