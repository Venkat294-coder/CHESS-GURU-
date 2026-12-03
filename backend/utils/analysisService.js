const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { analysisSettings } = require('./nativeAnalysisEngine');
const { prepare, analyzeGameMoves } = require('./stockfishReviewer');

class AnalysisService {
  constructor({ settings = analysisSettings(), analyze = analyzeGameMoves, maxQueue = 8, maxCache = 32 } = {}) {
    this.settings = settings; this.analyze = analyze; this.maxQueue = maxQueue; this.maxCache = maxCache;
    this.jobs = new Map(); this.cache = new Map(); this.queue = []; this.active = null; this.closed = false;
  }
  request(history, { initialFen, onProgress = () => {}, signal } = {}) {
    if (this.closed) return Promise.reject(new Error('Analysis service is shutting down.'));
    signal?.throwIfAborted();
    const prepared = prepare(history, initialFen);
    const executable = path.resolve(process.env.STOCKFISH_ANALYSIS_PATH || path.join(__dirname, '../engines/stockfish/stockfish.exe'));
    const stat = fs.existsSync(executable) ? fs.statSync(executable) : null;
    const key = createHash('sha256').update(JSON.stringify({ initialFen: prepared.initialFen, moves: prepared.history.map(m => m.uci),
      engine: ['Stockfish 19', executable, stat?.size, stat?.mtimeMs], settings: this.settings, algorithm: '2026-12-01' })).digest('hex');
    if (this.cache.has(key)) return Promise.resolve(this.cache.get(key));
    let job = this.jobs.get(key);
    if (!job) {
      if (this.jobs.size >= this.maxQueue + 1) return Promise.reject(new Error('The analysis queue is full. Please retry shortly.'));
      job = { key, prepared, subscribers: new Set(), controller: new AbortController(), progress: { current: 0, total: history.length, phase: 'queued' } };
      this.jobs.set(key, job); this.queue.push(job);
    }
    return new Promise((resolve, reject) => {
      const subscriber = { onProgress, resolve, reject, signal };
      subscriber.abort = () => {
        job.subscribers.delete(subscriber); signal?.removeEventListener('abort', subscriber.abort);
        reject(new Error('Analysis cancelled.'));
        if (!job.subscribers.size) {
          job.controller.abort();
          if (this.jobs.get(key) === job) this.jobs.delete(key);
          this.queue = this.queue.filter(item => item !== job);
        }
      };
      job.subscribers.add(subscriber); signal?.addEventListener('abort', subscriber.abort, { once: true });
      onProgress(job.progress); this.drain();
    });
  }
  async drain() {
    if (this.active || this.closed || !this.queue.length) return;
    const job = this.queue.shift(); this.active = job;
    let report, error;
    const timer = setTimeout(() => job.controller.abort(), 6 * 60 * 60 * 1000);
    try {
      report = await this.analyze(job.prepared.history, { initialFen: job.prepared.initialFen, settings: this.settings, signal: job.controller.signal,
        onProgress: progress => { job.progress = progress; for (const s of job.subscribers) s.onProgress(progress); } });
      job.controller.signal.throwIfAborted();
      this.cache.set(job.key, report);
      if (this.cache.size > this.maxCache) this.cache.delete(this.cache.keys().next().value);
    } catch (e) { error = e; }
    finally {
      clearTimeout(timer);
      for (const s of job.subscribers) { s.signal?.removeEventListener('abort', s.abort); if (error) s.reject(error); else s.resolve(report); }
      if (this.jobs.get(job.key) === job) this.jobs.delete(job.key);
      this.active = null; this.drain();
    }
  }
  close() {
    this.closed = true;
    for (const job of [...this.jobs.values()]) {
      job.controller.abort();
      for (const s of [...job.subscribers]) s.abort();
    }
    this.queue = [];
  }
}

module.exports = { AnalysisService };
