const { spawn } = require('node:child_process');
const readline = require('node:readline');
const path = require('node:path');
const os = require('node:os');

function integer(env, fallback, min, max) {
  const value = Number(env ?? fallback);
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error('Invalid analysis engine configuration.');
  return value;
}

function analysisSettings(env = process.env) {
  const threads = integer(env.ANALYSIS_THREADS, Math.min(4, os.availableParallelism()), 1, 64);
  const depth = integer(env.ANALYSIS_DEPTH, 25, 1, 60);
  const settings = {
    threads, hash: integer(env.ANALYSIS_HASH_MB, 512, 16, 4096), depth,
    criticalDepth: integer(env.ANALYSIS_CRITICAL_DEPTH, Math.max(depth, 32), depth, 60),
    nodes: integer(env.ANALYSIS_NODES, 0, 0, 1e12),
    timeoutMs: integer(env.ANALYSIS_TIMEOUT_MS, 300000, 100, 3600000),
    thresholds: {
      excellent: integer(env.ANALYSIS_EXCELLENT_LOSS, 2, 0, 100),
      good: integer(env.ANALYSIS_GOOD_LOSS, 5, 0, 100),
      inaccuracy: integer(env.ANALYSIS_INACCURACY_LOSS, 10, 0, 100),
      mistake: integer(env.ANALYSIS_MISTAKE_LOSS, 20, 0, 100)
    }
  };
  const limits = Object.values(settings.thresholds);
  if (limits.some((n, i) => i > 0 && n < limits[i - 1])) throw new Error('Analysis classification thresholds must be increasing.');
  return Object.freeze({ ...settings, thresholds: Object.freeze(settings.thresholds) });
}

function normalizeScore(type, value, turn) {
  if (!['cp', 'mate'].includes(type) || !Number.isFinite(value)) throw new Error('Stockfish returned an invalid evaluation.');
  // UCI scores belong to the side to move. Store every score from White's view.
  if (type === 'mate' && value === 0) return { type: 'cp', value: turn === 'w' ? -1000 : 1000 };
  return { type, value: value * (turn === 'w' ? 1 : -1) };
}

function normalizeWdl(raw, turn) {
  if (!Array.isArray(raw) || raw.length !== 3 || raw.some(x => !Number.isInteger(x) || x < 0) || raw.reduce((a,b)=>a+b,0) !== 1000 || !['w','b'].includes(turn)) throw new Error('Invalid engine WDL.');
  return turn === 'w' ? [...raw] : [...raw].reverse();
}

class NativeAnalysisEngine {
  constructor(settings, executable = process.env.STOCKFISH_ANALYSIS_PATH || path.join(__dirname, '../engines/stockfish/stockfish.exe'), lowPriority = false) {
    this.settings = settings;
    this.executable = path.resolve(executable);
    this.pending = null;
    this.child = null;
    this.version = null;
    this.lowPriority = lowPriority;
  }

  async start(signal) {
    signal?.throwIfAborted();
    const child = spawn(this.executable, [], { cwd: path.dirname(this.executable), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.child = child;
    if (this.lowPriority && child.pid) {
      try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (_) { /* CPU limits still apply when OS priority changes are unavailable. */ }
    }
    child.on('error', error => this.fail(error));
    child.on('exit', () => this.fail(new Error('The analysis engine exited unexpectedly.')));
    child.stdin.on('error', error => this.fail(error));
    child.stderr.on('data', () => {});
    this.output = readline.createInterface({ input: child.stdout });
    this.output.on('line', line => {
      if (line.startsWith('id name ')) this.version = line.slice(8);
      if (line.includes('CRITICAL ERROR')) return this.fail(new Error('Stockfish rejected the position.'));
      this.pending?.line(line);
    });
    await this.command('uci', line => line === 'uciok', signal, 15000);
    if (!/^Stockfish 19(?:\b|\.)/.test(this.version || '')) throw new Error('The analysis service requires native Stockfish 19.');
    for (const [name, value] of Object.entries({ Threads: this.settings.threads, Hash: this.settings.hash,
      'Skill Level': 20, UCI_LimitStrength: false, MultiPV: 1 })) this.send(`setoption name ${name} value ${value}`);
    if (this.settings.showWdl) this.send('setoption name UCI_ShowWDL value true');
    await this.command('isready', line => line === 'readyok', signal, 15000);
  }

  send(command) {
    if (!this.child?.stdin.writable) throw new Error('The analysis engine is unavailable.');
    this.child.stdin.write(`${command}\n`);
  }

  command(command, accept, signal, timeoutMs = this.settings.timeoutMs) {
    signal?.throwIfAborted();
    if (this.pending) throw new Error('Concurrent UCI commands are not supported.');
    return new Promise((resolve, reject) => {
      const finish = (error, result) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        this.pending = null;
        if (error) reject(error); else resolve(result);
      };
      const abort = () => this.fail(new Error('Analysis cancelled.'));
      const timer = setTimeout(() => this.fail(new Error(`Stockfish analysis timed out during ${command.split(' ')[0]} after ${timeoutMs} ms; no accuracy report was produced.`)), timeoutMs);
      signal?.addEventListener('abort', abort, { once: true });
      this.pending = { reject: error => finish(error), line: line => {
        try { const result = accept(line); if (result) finish(null, result); } catch (error) { this.fail(error); }
      } };
      try { this.send(command); } catch (error) { this.fail(error); }
    });
  }

  async evaluate({ initialFen, moves, fen }, { critical = false, signal, searchMove } = {}) {
    if (searchMove && !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(searchMove)) throw new Error('Invalid restricted root move.');
    let last = null;
    let previous = null;
    const exactByMove = new Map();
    const related = this.lastPosition?.initialFen === initialFen && this.lastPosition.moves.every((move, i) => moves[i] === move);
    if (!this.settings.retainHash || !related) this.send('ucinewgame');
    await this.command('isready', line => line === 'readyok', signal, 15000);
    this.send(`position fen ${initialFen}${moves.length ? ` moves ${moves.join(' ')}` : ''}`);
    const nodes = this.settings.nodes * (critical ? 4 : 1);
    const depth = critical ? this.settings.criticalDepth : this.settings.depth;
    const go = nodes ? `go nodes ${nodes}` : `go depth ${depth}`;
    const result = await this.command(go + (searchMove ? ` searchmoves ${searchMove}` : ''), line => {
      if (line.startsWith('info ') && !/\b(?:lowerbound|upperbound)\b/.test(line)) {
        const score = /\bscore (cp|mate) (-?\d+)/.exec(line);
        const pv = /\bpv ([a-h][1-8][a-h][1-8][qrbn]?)(?:\s|$)/.exec(line);
        const d = /\bdepth (\d+)/.exec(line);
        if (score && pv && d && (!last || Number(d[1]) >= last.depth)) {
          if (last && Number(d[1]) > last.depth) previous = last;
          const metadata = Object.fromEntries(['seldepth','nodes','nps','time','hashfull','tbhits'].flatMap(name => {
            const match = new RegExp('\\b' + name + ' (\\d+)').exec(line); return match ? [[name,Number(match[1])]] : [];
          }));
          last = { score: normalizeScore(score[1], Number(score[2]), fen.split(' ')[1]), depth: Number(d[1]), bestMove: pv[1],
            pv: line.split(' pv ')[1]?.trim().split(/\s+/) || [], metadata };
          const wdl = /\bwdl (\d+) (\d+) (\d+)/.exec(line);
          if (wdl) {
            const raw = wdl.slice(1).map(Number);
            last.wdl = normalizeWdl(raw, fen.split(' ')[1]);
          }
          exactByMove.set(pv[1], last);
        }
      }
      if (!line.startsWith('bestmove ')) return false;
      const bestMove = line.split(/\s+/)[1];
      if (searchMove && bestMove !== searchMove) throw new Error('Stockfish returned a different restricted root move.');
      if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(bestMove)) throw new Error('Stockfish did not return a complete evaluation.');
      const uncertain = !last || last.bestMove !== bestMove;
      // A node limit may interrupt an aspiration search. Use an actual completed score for the chosen root move.
      if (uncertain) last = exactByMove.get(bestMove);
      if (!last) {
        if (nodes && !searchMove) return { repairMove: bestMove };
        throw new Error('Stockfish returned an unresolved search bound. Please retry analysis.');
      }
      if (!nodes && last.depth < depth && last.score.type !== 'mate') throw new Error('Stockfish stopped before the requested depth.');
      return { ...last, bestMove, previousScore: previous?.score || null, source: 'native', critical, uncertain,
        search: { nodesBudget: nodes, requestedDepth: nodes ? null : depth, threads: this.settings.threads, hashMB: this.settings.hash, searchMove: searchMove || null } };
    }, signal);
    if (result.repairMove) {
      const repaired = await this.evaluate({ initialFen, moves, fen }, { critical, signal, searchMove: result.repairMove });
      return { ...repaired, scoreRepaired: true, additionalSearches: 1 };
    }
    this.lastPosition = { initialFen, moves: [...moves] };
    return result;
  }

  fail(error) {
    this.pending?.reject(error);
    this.close();
  }

  close() {
    this.pending?.reject(new Error('Analysis engine closed.'));
    this.output?.close();
    const child = this.child;
    this.child = null;
    if (child && child.exitCode === null) child.kill();
  }
}

module.exports = { NativeAnalysisEngine, analysisSettings, normalizeScore, normalizeWdl };
