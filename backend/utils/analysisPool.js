const os = require('node:os');
const { NativeAnalysisEngine, analysisSettings } = require('./nativeAnalysisEngine');

function liveSettings(env = process.env) {
  if (!['true', 'false', undefined].includes(env.ANALYSIS_RETAIN_HASH)) throw new Error('ANALYSIS_RETAIN_HASH must be true or false.');
  return Object.freeze({ ...analysisSettings({ ...env, ANALYSIS_THREADS: env.ANALYSIS_THREADS ?? '1',
    ANALYSIS_HASH_MB: env.ANALYSIS_HASH_MB ?? '64', ANALYSIS_NODES: env.ANALYSIS_NODES ?? '800000',
    ANALYSIS_TIMEOUT_MS: env.ANALYSIS_TIMEOUT_MS ?? '15000' }), retainHash: env.ANALYSIS_RETAIN_HASH === 'true' });
}

class AnalysisPool {
  constructor({ settings = liveSettings(), workers = Number(process.env.ANALYSIS_WORKERS ?? 4),
    maxQueue = 2048, engineFactory = () => new NativeAnalysisEngine(settings, undefined, true) } = {}) {
    if (!Number.isInteger(workers) || workers < 1 || workers > 8) throw new Error('ANALYSIS_WORKERS must be between 1 and 8.');
    if (!settings.nodes) throw new Error('Live review requires a positive ANALYSIS_NODES budget.');
    // Reserve CPU capacity for the playing engine and the server whenever hardware permits.
    const capacity = Math.max(1, Math.floor((os.availableParallelism() - 2) / settings.threads));
    this.slots = Array.from({ length: Math.min(workers, capacity) }, () => ({ engine: null, busy: false, starting: null }));
    this.settings = settings; this.engineFactory = engineFactory; this.maxQueue = maxQueue;
    this.queue = []; this.closed = false; this.version = 'Stockfish 19';
    this.metrics = { starts: 0, searches: 0, cacheHits: 0, searchMs: 0 };
  }
  async ready(slot) {
    if (!slot.starting && slot.engine?.child) return;
    if (!slot.starting) {
      slot.engine = this.engineFactory(); this.metrics.starts++;
      slot.starting = slot.engine.start().then(() => { this.version = slot.engine.version; })
        .catch(error => { slot.engine.close(); throw error; }).finally(() => { slot.starting = null; });
    }
    await slot.starting;
    if (this.closed) { slot.engine.close(); throw new Error('Analysis pool is closed.'); }
  }
  warm() { return Promise.all(this.slots.map(slot => this.ready(slot))); }
  promote(key) { for (const task of this.queue) if (task.key === key) task.priority = 0; }
  setPaused(paused) { this.paused = paused; if (!paused) this.drain(); }
  run(position, { key, critical = false, priority = 1, signal, searchMove } = {}) {
    if (this.closed) return Promise.reject(new Error('Analysis pool is closed.'));
    if (this.queue.length >= this.maxQueue) return Promise.reject(new Error('Analysis queue is full. Retry shortly.'));
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
      const task = { position, key, critical, priority, signal, searchMove, resolve, reject };
      task.abort = () => {
        const index = this.queue.indexOf(task);
        if (index >= 0) { this.queue.splice(index, 1); signal.removeEventListener('abort', task.abort); reject(new Error('Analysis cancelled.')); }
      };
      signal?.addEventListener('abort', task.abort, { once: true });
      this.queue.push(task); this.drain();
    });
  }
  drain() {
    if (this.closed || this.paused) return;
    for (const slot of this.slots) {
      if (slot.busy || !this.queue.length) continue;
      this.queue.sort((a, b) => a.priority - b.priority);
      const task = this.queue.shift(); slot.busy = true;
      (async () => {
        try {
          await this.ready(slot); task.signal?.throwIfAborted();
          const start = performance.now(); this.metrics.searches++;
          const result = await slot.engine.evaluate(task.position, { critical: task.critical, signal: task.signal, searchMove: task.searchMove });
          this.metrics.searches += result.additionalSearches || 0;
          this.metrics.searchMs += performance.now() - start;
          task.resolve(result);
        } catch (error) { task.reject(error); }
        finally { task.signal?.removeEventListener('abort', task.abort); slot.busy = false; this.drain(); }
      })();
    }
  }
  close() {
    this.closed = true;
    for (const task of this.queue.splice(0)) {
      task.signal?.removeEventListener('abort', task.abort); task.reject(new Error('Analysis pool closed.'));
    }
    for (const slot of this.slots) slot.engine?.close();
  }
}

module.exports = { AnalysisPool, liveSettings };
