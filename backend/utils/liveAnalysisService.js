const { Chess, DEFAULT_POSITION } = require('chess.js');
const { createHash } = require('node:crypto');
const { AnalysisPool, liveSettings } = require('./analysisPool');
const { prepare, fensEquivalent, terminalEvaluation, buildReview } = require('./stockfishReviewer');
const { scoreToCentipawns, winPercent } = require('./chessAccuracy');
const { experimentalQuality } = require('./experimentalQuality');
const digest = value => createHash('sha256').update(value).digest('hex');

class LiveAnalysisService {
  constructor({ settings = liveSettings(), pool = new AnalysisPool({ settings }), maxCache = 4096, maxGames = 64 } = {}) {
    this.settings = settings; this.pool = pool; this.maxCache = maxCache; this.maxGames = maxGames;
    this.deepPool = null;
    this.refinementPool = null;
    this.cache = new Map(); this.sessions = new Set(); this.closed = false;
    this.configuration = require('./engineIdentity').analysisIdentity(settings,pool.slots?.length || 1,{maxCache,maxGames});
    this.identity = JSON.stringify(this.configuration);
  }
  warm() { return this.pool.warm(); }
  createSession(initialFen = DEFAULT_POSITION) {
    if (this.closed) throw new Error('Analysis service is closed.');
    if (this.sessions.size >= this.maxGames) throw new Error('Too many games are being reviewed. Retry shortly.');
    const prepared = prepare([], initialFen);
    const session = { initialFen: prepared.initialFen, game: new Chess(prepared.initialFen), history: [], positions: prepared.positions,
      keys: [digest(this.identity + prepared.initialFen)], entries: new Set(), moveReviews: [], refinements: new Map(), refinementIndices: new Set(), refinementAttempts: 0,
      progressListeners: {standard:new Set(),deep:new Set()}, progress: {},
      refinementController: new AbortController(), ended: false, disposed: false, leases: 0, reportPromise: null, deepReportPromise: null };
    this.sessions.add(session); this.schedule(session, 0); return session;
  }
  observe(session, history, initialFen = session.initialFen) {
    if (session.disposed || this.closed) throw new Error('Analysis session is closed.');
    if (!fensEquivalent(initialFen, session.initialFen) || !Array.isArray(history) || history.length > 1000 ||
      history.length < session.history.length || session.history.some((move, i) => move.uci !== history[i]?.uci)) {
      throw new Error('The submitted history does not extend this game.');
    }
    if (session.ended && history.length !== session.history.length) throw new Error('The review game has already ended.');
    const previousLength = session.history.length;
    let applied = 0;
    try {
      for (const item of history.slice(previousLength)) {
        if (!item || typeof item.uci !== 'string' || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(item.uci) ||
          item.color !== session.game.turn() || !fensEquivalent(item.before, session.game.fen()) || session.game.isGameOver()) throw new Error('Invalid game history.');
        const before = session.game.fen();
        const move = session.game.move({ from: item.uci.slice(0, 2), to: item.uci.slice(2, 4), promotion: item.uci[4] }); applied++;
        if (move.san !== item.san || !fensEquivalent(item.after, session.game.fen())) throw new Error('Invalid game history.');
        session.history.push({ before, after: session.game.fen(), san: move.san, uci: item.uci, color: move.color });
        session.positions.push({ fen: session.game.fen(), terminal: terminalEvaluation(session.game) });
        session.keys.push(digest(session.keys.at(-1) + item.uci));
      }
    } catch (error) {
      while (applied-- > 0) session.game.undo();
      session.history.length = previousLength; session.positions.length = previousLength + 1; session.keys.length = previousLength + 1;
      throw error;
    }
    for (let i = previousLength + 1; i < session.positions.length; i++) this.schedule(session, i);
  }
  entry(session, index, critical = false, priority = session.ended ? 0 : 1) {
    const terminal = session.positions[index].terminal;
    if (terminal) return { value: terminal, promise: Promise.resolve(terminal), done: true };
    const key = `${critical ? 'deep' : 'base'}:${session.keys[index]}`;
    let entry = this.cache.get(key);
    if (entry) { this.pool.metrics.cacheHits++; if (!priority) (critical ? this.deepPool : this.pool)?.promote(key); }
    else {
      this.trim(this.maxCache-1);
      if(this.cache.size>=this.maxCache)throw new Error('Analysis cache capacity reached; retry after another game completes.');
      entry = { key, owners: new Set(), controller: new AbortController(), done: false, value: null };
      this.cache.set(key, entry);
      const context = { initialFen: session.initialFen, moves: session.history.slice(0, index).map(m => m.uci), fen: session.positions[index].fen };
      if (critical && !this.deepPool) {
        this.deepPool = new AnalysisPool({ settings: this.settings, workers: 1 });
        this.deepPool.setPaused(Boolean(this.pool.paused));
      }
      entry.promise = (critical ? this.deepPool : this.pool).run(context, { key, critical, priority, signal: entry.controller.signal }).then(value => {
        scoreToCentipawns(value.score); entry.value = value; entry.done = true; this.trim(); return value;
      }).catch(error => { entry.done = true; if (this.cache.get(key) === entry) this.cache.delete(key); throw error; });
      entry.promise.catch(() => {});
    }
    entry.owners.add(session); session.entries.add(entry); return entry;
  }
  schedule(session, index) {
    this.entry(session, index).promise.then(() => {
      if (session.disposed || this.closed) return;
      for (const moveIndex of [index - 1, index]) {
        const move = session.history[moveIndex];
        if (!move || session.moveReviews[moveIndex]) continue;
        const before = session.positions[moveIndex].terminal || this.cache.get('base:' + session.keys[moveIndex])?.value;
        const after = session.positions[moveIndex + 1].terminal || this.cache.get('base:' + session.keys[moveIndex + 1])?.value;
        if (before && after) session.moveReviews[moveIndex] = buildReview({ history: [move], initialFen: move.before },
          [before, after], this.settings, this.pool.version).moves[0];
        if (before && after) this.refine(session, moveIndex, before, after);
      }
    }).catch(() => {});
  }
  refine(session,index,before,after) {
    // Experimental opt-in until quality/throughput are calibrated on a larger corpus.
    const loss = (winPercent(scoreToCentipawns(before.score))-winPercent(scoreToCentipawns(after.score)))*(session.history[index].color === 'w' ? 1 : -1);
    const nearThreshold = Object.values(this.settings.thresholds).some(threshold => Math.abs(loss-threshold) <= .5);
    if (process.env.ANALYSIS_ADAPTIVE !== 'true' || session.ended || session.disposed || session.refinementIndices.has(index) || session.refinementAttempts>=2 ||
        this.pool.paused || this.pool.queue?.length || !before.bestMove || before.bestMove===session.history[index].uci ||
        !(nearThreshold || before.uncertain || after.uncertain || before.scoreRepaired || after.scoreRepaired || before.score.type==='mate' || Math.abs(scoreToCentipawns(before.score)-scoreToCentipawns(after.score))>=200)) return;
    session.refinementAttempts++;
    session.refinementIndices.add(index);
    this.refinementPool ||= new AnalysisPool({settings:this.settings,workers:1,maxQueue:16});
    const context={initialFen:session.initialFen,fen:session.positions[index].fen,moves:session.history.slice(0,index).map(m=>m.uci)};
    const options={critical:true,priority:2,signal:session.refinementController.signal};
    Promise.all([this.refinementPool.run(context,{...options,searchMove:before.bestMove}),
      this.refinementPool.run(context,{...options,searchMove:session.history[index].uci})]).then(([best,played])=>{
        if (!session.ended && !session.disposed) session.refinements.set(index,{best,played});
      }).catch(()=>{});
  }
  async complete(session, mode = 'standard') {
    let current = 0;
    const total = session.positions.length;
    const progress = () => {
      session.progress[mode] = {current,total,phase:'analysing positions',mode};
      for (const listener of session.progressListeners[mode]) listener(session.progress[mode]);
    };
    progress();
    const evaluations = !session.history.length
      ? [session.positions[0].terminal || { score: { type: 'cp', value: 0 } }]
      : await Promise.all(session.positions.map((_, index) => this.entry(session, index, mode === 'deep', 0).promise.then(value => { current++; progress(); return value; })));
    if (session.disposed || this.closed) throw new Error('Analysis cancelled.');
    const report = buildReview(session, evaluations, this.settings, this.pool.version);
    report.experimentalQuality = experimentalQuality(report,session.refinements);
    report.reviewMode = mode;
    report.engineMode = `${this.pool.version} NNUE - ${mode === 'deep' ? 'Deep Review' : 'Standard Review'} - ${(this.settings.nodes * (mode === 'deep' ? 4 : 1)).toLocaleString('en-US')} nodes/position`;
    return report;
  }
  setPaused(paused) { this.pool.setPaused(paused); this.deepPool?.setPaused(paused); this.refinementPool?.setPaused(paused); this.practicePool?.setPaused(paused); }
  request(history, { session, initialFen, signal, mode = 'standard', onProgress = () => {} } = {}) {
    if (!['standard', 'deep'].includes(mode)) return Promise.reject(new Error('Invalid review mode.'));
    signal?.throwIfAborted();
    const owned = !session;
    session ||= this.createSession(initialFen);
    try { this.observe(session, history, initialFen || session.initialFen); }
    catch (error) { if (owned) this.dispose(session); return Promise.reject(error); }
    session.ended = true;
    session.refinementController.abort();
    session.progressListeners[mode].add(onProgress);
    if (session.progress[mode]) onProgress(session.progress[mode]);
    const reportKey = mode === 'deep' ? 'deepReportPromise' : 'reportPromise';
    if (!session[reportKey]) {
      session[reportKey] = this.complete(session, mode).catch(error => { session[reportKey] = null; throw error; });
      session[reportKey].catch(() => {});
    }
    session.leases++;
    const result = new Promise((resolve, reject) => {
      const abort = () => reject(new Error('Analysis cancelled.'));
      signal?.addEventListener('abort', abort, { once: true });
      session[reportKey].then(resolve, reject).finally(() => signal?.removeEventListener('abort', abort));
    });
    return result.finally(() => {
      session.progressListeners[mode].delete(onProgress);
      session.leases--;
      if (owned || session.releaseRequested) this.dispose(session);
    });
  }
  trim(limit = this.maxCache) {
    for (const [key, entry] of this.cache) {
      if (this.cache.size <= limit) break;
      if (entry.done && !entry.owners.size) this.cache.delete(key);
    }
  }
  dispose(session, force = false) {
    if (!session || session.disposed) return;
    if (session.leases && !force) { session.releaseRequested = true; return; }
    session.disposed = true; this.sessions.delete(session);
    session.refinementController.abort();
    for (const entry of session.entries) {
      entry.owners.delete(session);
      if (!entry.done && !entry.owners.size) { entry.controller.abort(); if (this.cache.get(entry.key) === entry) this.cache.delete(entry.key); }
    }
    session.entries.clear(); this.trim();
  }
  close() { this.closed = true; for (const session of [...this.sessions]) this.dispose(session, true); this.pool.close(); this.deepPool?.close(); this.refinementPool?.close(); this.practicePool?.close(); this.cache.clear(); }
}

module.exports = { LiveAnalysisService };
