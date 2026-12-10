const test = require('node:test');
const assert = require('node:assert/strict');
const { Chess } = require('chess.js');
const { LiveAnalysisService } = require('./liveAnalysisService');
const { AnalysisPool, liveSettings } = require('./analysisPool');
const { NativeAnalysisEngine } = require('./nativeAnalysisEngine');
const register = require('../sockets/chessSocket');

function history(sans, initialFen) {
  const game = initialFen ? new Chess(initialFen) : new Chess();
  return sans.map(san => {
    const before = game.fen(), move = game.move(san);
    return { before, after: game.fen(), san: move.san, uci: move.from + move.to + (move.promotion || ''), color: move.color };
  });
}
const tick = () => new Promise(resolve => setImmediate(resolve));
function fakePool(evaluate = async () => ({ score: { type: 'cp', value: 0 } })) {
  return { version: 'Stockfish 19', metrics: { searches: 0, cacheHits: 0 }, warm: async () => {}, promote: () => {}, close: () => {},
    run: function(position, limits) { this.metrics.searches++; return evaluate(position, limits); } };
}

test('live defaults use 800,000 nodes, low thread count and bounded hash', () => {
  const settings = liveSettings({});
  assert.equal(settings.nodes, 800000); assert.equal(settings.threads, 1); assert.equal(settings.hash, 64);
  assert.throws(() => new AnalysisPool({ settings, workers: 0 }));
});

test('a fixed-node stop retains a real completed score for the chosen move and marks it uncertain', async () => {
  const engine = new NativeAnalysisEngine(liveSettings({}));
  engine.send = () => {};
  engine.command = async (command, accept) => {
    if (command === 'isready') return accept('readyok');
    accept('info depth 10 score cp 12 pv d2d4 d7d5');
    accept('info depth 11 score cp 40 pv g1f3 g8f6');
    return accept('bestmove d2d4');
  };
  const game = new Chess();
  const result = await engine.evaluate({ initialFen: game.fen(), moves: [], fen: game.fen() });
  assert.deepEqual(result.score, { type: 'cp', value: 12 });
  assert.equal(result.depth, 10); assert.equal(result.bestMove, 'd2d4'); assert.equal(result.uncertain, true);
});

test('an unresolved fixed-node result gets one bounded genuine root-score repair, not a fabricated score', async () => {
  const engine = new NativeAnalysisEngine(liveSettings({ ANALYSIS_NODES: '100000' }));
  const goCommands = []; engine.send = () => {};
  engine.command = async (command, accept) => {
    if (command === 'isready') return accept('readyok');
    goCommands.push(command);
    if (command.includes('searchmoves')) accept('info depth 12 score cp 31 pv d2d4');
    else accept('info depth 12 score cp 99 pv g1f3');
    return accept('bestmove d2d4');
  };
  const game = new Chess(), result = await engine.evaluate({ initialFen: game.fen(), fen: game.fen(), moves: [] });
  assert.deepEqual(result.score, { type: 'cp', value: 31 }); assert.equal(result.scoreRepaired, true);
  assert.deepEqual(goCommands, ['go nodes 100000', 'go nodes 100000 searchmoves d2d4']);
});

test('preanalyses completed positions and reuses every adjacent evaluation at finish', async () => {
  const pool = fakePool(), service = new LiveAnalysisService({ pool }), session = service.createSession();
  const h = history(['e4', 'e5', 'Nf3', 'Nc6']);
  for (let i = 1; i <= h.length; i++) { service.observe(session, h.slice(0, i)); await tick(); }
  assert.equal(pool.metrics.searches, 5);
  const report = await service.request(h, { session });
  assert.equal(pool.metrics.searches, 5); assert.equal(report.moves.length, 4);
  assert.deepEqual(session.moveReviews, report.moves);
  assert.equal(report.whiteAccuracy, 100); assert.equal(report.blackAccuracy, 100);
  const same = await service.request(h, { session }); assert.strictEqual(same, report);
  service.close();
});

test('cached positions include repetition history, not just equal board layouts', async () => {
  const pool = fakePool(), service = new LiveAnalysisService({ pool }), session = service.createSession();
  const h = history(['Nf3', 'Nf6', 'Ng1', 'Ng8', 'Nf3', 'Nf6', 'Ng1', 'Ng8']);
  service.observe(session, h); await tick();
  const report = await service.request(h, { session });
  assert.equal(report.evaluations.at(-1).terminal, 'draw');
  assert.notEqual(session.keys[0], session.keys[4]);
  assert.notEqual(session.keys[4], session.keys[8]); service.close();
});

test('Standard Review never schedules blanket deep verification, even after a blunder', async () => {
  const pool = fakePool(async position => ({ bestMove: position.moves.length ? 'e7e5' : 'd2d4',
    score: { type: 'cp', value: position.moves.length ? -500 : 0 } }));
  const service = new LiveAnalysisService({ pool }), session = service.createSession(), h = history(['e4']);
  service.observe(session, h); await tick();
  const report = await service.request(h, { session });
  assert.equal(pool.metrics.searches, 2); assert.equal(service.deepPool, null);
  assert.equal(report.reviewMode, 'standard'); assert.equal(report.moves[0].classification, 'Blunder'); service.close();
});

test('optional Deep Review uses separate work and cannot block a complete Standard Review', async () => {
  const releases = [], pool = fakePool(), deep = fakePool(async () => new Promise(resolve => releases.push(resolve)));
  const service = new LiveAnalysisService({ pool }); service.deepPool = deep;
  const session = service.createSession(), h = history(['e4']);
  const pending = service.request(h, { session, mode: 'deep' });
  await tick(); assert.equal(deep.metrics.searches, 2);
  const standard = await service.request(h, { session });
  assert.equal(standard.reviewMode, 'standard'); assert.equal(standard.moves.length, 1);
  assert.equal(pool.metrics.searches, 2);
  for (const release of releases) release({ score: { type: 'cp', value: 0 } });
  const report = await pending; assert.equal(report.reviewMode, 'deep');
  assert.match(report.engineMode, /Deep Review/); assert.match(standard.engineMode, /Standard Review/);
  assert.strictEqual(await service.request(h, { session }), standard);
  await assert.rejects(service.request(h, { session, mode: 'bogus' }), /Invalid review mode/); service.close();
});

test('leaving a finished room does not cancel another participant waiting for its shared report', async () => {
  const releases = [];
  const service = new LiveAnalysisService({ pool: fakePool(async () => new Promise(resolve => { releases.push(resolve); })) });
  const session = service.createSession(), h = history(['e4']), controller = new AbortController();
  const a = service.request(h, { session, signal: controller.signal });
  const b = service.request(h, { session });
  controller.abort(); service.dispose(session); await assert.rejects(a, /cancelled/);
  assert.equal(session.disposed, false);
  for (const release of releases) release({ score: { type: 'cp', value: 0 } });
  const result = await b; assert.equal(result.moves.length, 1); assert.equal(session.disposed, true); service.close();
});

test('failed background work is retried and persistent failures never generate numbers', async () => {
  let fail = true;
  const pool = fakePool(async () => { if (fail) throw new Error('engine failed'); return { score: { type: 'cp', value: 0 } }; });
  const service = new LiveAnalysisService({ pool }), session = service.createSession(), h = history(['e4']);
  service.observe(session, h); await tick();
  await assert.rejects(service.request(h, { session }), /engine failed/);
  fail = false;
  const report = await service.request(h, { session }); assert.equal(report.moves.length, 1); service.close();
});

test('incremental histories reject changed prefixes, illegal moves and FEN injection without corrupting state', async () => {
  const service = new LiveAnalysisService({ pool: fakePool() }), session = service.createSession(), h = history(['e4', 'e5']);
  service.observe(session, h.slice(0, 1));
  assert.throws(() => service.observe(session, [{ ...h[0], uci: 'd2d4' }]));
  assert.throws(() => service.observe(session, [h[0], { ...h[1], after: h[1].before }]));
  assert.equal(session.history.length, 1); assert.equal(session.game.fen(), h[0].after);
  assert.throws(() => service.createSession(h[0].before + '\nquit'));
  service.observe(session, h); const report = await service.request(h, { session }); assert.equal(report.moves.length, 2); service.close();
});

test('custom Black-to-move promotion games retain the initial FEN and correct player perspective', async () => {
  const initialFen = '7k/8/8/8/8/8/p6K/8 b - - 0 16';
  const service = new LiveAnalysisService({ pool: fakePool() }), session = service.createSession(initialFen);
  const h = history(['a1=Q'], initialFen);
  service.observe(session, h);
  const result = await service.request(h, { session });
  assert.equal(result.initialFen, initialFen); assert.equal(result.moves[0].player, 'Black');
  assert.equal(result.moves[0].moveNumber, 16); assert.equal(result.whiteAccuracy, null); assert.equal(result.blackAccuracy, 100); service.close();
});

test('unfinished private tracking emits no evaluations and active-room tracking cannot access the service', async () => {
  const handlers = new Map(), emitted = [], rooms = new Map();
  const service = new LiveAnalysisService({ pool: fakePool() });
  const socket = { id: 'player', on: (name, handler) => handlers.set(name, handler), emit: (...args) => emitted.push(args) };
  register(socket, { reviewService: service, rooms, allowSocketEvent: () => true });
  let response;
  handlers.get('chess:track-game')({ gameId: 'bot-1', history: history(['e4']) }, result => { response = result; });
  await tick(); assert.deepEqual(response, { accepted: true }); assert.deepEqual(emitted, []);
  assert.equal(service.sessions.size, 1);
  rooms.set('ROOM1', { hostId: 'player', started: true, ended: false });
  handlers.get('chess:track-game')({ gameId: 'bypass', history: history(['d4']) });
  assert.equal(service.sessions.size, 1); assert.deepEqual(emitted, []);
  handlers.get('disconnect')(); assert.equal(service.sessions.size, 0); service.close();
});

test('pool waits for initialization, serializes each worker, prioritizes finished jobs and pauses for bot searches', async () => {
  const order = []; let start, finish;
  const engine = { child: null, version: 'Stockfish 19', start: function() {
    this.child = {}; return new Promise(resolve => { start = resolve; });
  }, evaluate: async position => { order.push(position.id); if (position.id === 1) await new Promise(resolve => { finish = resolve; }); return {}; }, close: function() { this.child = null; } };
  const pool = new AnalysisPool({ workers: 1, engineFactory: () => engine });
  const warm = pool.warm();
  const a = pool.run({ id: 1 }); await tick(); assert.deepEqual(order, []);
  start(); await warm; await tick(); assert.deepEqual(order, [1]);
  const b = pool.run({ id: 2 }, { priority: 1 }), c = pool.run({ id: 3 }, { priority: 0 });
  pool.setPaused(true); finish(); await a; await tick(); assert.deepEqual(order, [1]);
  pool.setPaused(false); await Promise.all([b, c]); assert.deepEqual(order, [1, 3, 2]); assert.equal(pool.metrics.starts, 1); pool.close();
});

test('bounded pool queues support cancellation and reject pending tasks on shutdown', async () => {
  const pool = new AnalysisPool({ workers: 1, maxQueue: 1 }); pool.setPaused(true);
  const controller = new AbortController();
  const a = pool.run({}, { signal: controller.signal });
  await assert.rejects(pool.run({}), /queue is full/);
  controller.abort(); await assert.rejects(a, /cancelled/); assert.equal(pool.queue.length, 0);
  const b = pool.run({}); pool.close(); await assert.rejects(b, /closed/);
  assert.equal(pool.metrics.starts, 0);
});

test('a failed worker is replaced for the next task, without returning a substitute evaluation', async () => {
  let attempts = 0;
  const pool = new AnalysisPool({ workers: 1, engineFactory: () => ({ child: null, version: 'Stockfish 19',
    async start() { if (++attempts === 1) throw new Error('worker failed'); this.child = {}; },
    async evaluate() { return { score: { type: 'cp', value: 17 } }; }, close() { this.child = null; } }) });
  try {
    await assert.rejects(pool.run({}), /worker failed/);
    const result = await pool.run({}); assert.equal(result.score.value, 17); assert.equal(pool.metrics.starts, 2);
  } finally { pool.close(); }
});

test('native workers remain alive across games and all clients receive the identical complete report', { timeout: 60000 }, async () => {
  const settings = liveSettings({ ANALYSIS_NODES: '20000' });
  const pool = new AnalysisPool({ settings, workers: 2 }), service = new LiveAnalysisService({ settings, pool });
  try {
    await service.warm(); const starts = pool.metrics.starts;
    const session = service.createSession(), h = history(['f3', 'e5', 'g4', 'Qh4#']);
    service.observe(session, h);
    const [a, b] = await Promise.all([service.request(h, { session }), service.request(h, { session })]);
    assert.strictEqual(a, b); assert.equal(a.moves.length, 4); assert.ok(a.whiteAccuracy < a.blackAccuracy);
    const second = await service.request(history(['e4'])); assert.equal(second.moves.length, 1);
    const standardSearches = pool.metrics.searches;
    const deep = await service.request(history(['e4']), { mode: 'deep' });
    assert.equal(deep.reviewMode, 'deep'); assert.equal(deep.moves.length, 1);
    assert.equal(pool.metrics.searches, standardSearches);
    assert.equal(service.deepPool.slots.length, 1);
    assert.equal(pool.metrics.starts, starts); assert.ok(pool.slots.every(slot => slot.engine.child));
  } finally { service.close(); }
  assert.ok(pool.slots.every(slot => !slot.engine.child));
});

test('hash retention keeps full UCI history and clears on unrelated branches', async () => {
  const engine = new NativeAnalysisEngine({ ...liveSettings({}), retainHash: true });
  const commands = [];
  engine.send = command => commands.push(command);
  engine.command = async (command, accept) => command === 'isready' ? accept('readyok') : (accept('info depth 12 score cp 20 pv g1f3'), accept('bestmove g1f3'));
  const h = history(['e4', 'e5']);
  await engine.evaluate({ initialFen: h[0].before, moves: [], fen: h[0].before });
  await engine.evaluate({ initialFen: h[0].before, moves: ['e2e4'], fen: h[0].after });
  await engine.evaluate({ initialFen: h[0].before, moves: ['e2e4','e7e5'], fen: h[1].after });
  await engine.evaluate({ initialFen: h[0].before, moves: ['d2d4'], fen: history(['d4'])[0].after });
  assert.equal(commands.filter(c => c === 'ucinewgame').length, 2);
  assert.ok(commands.some(c => c.endsWith('moves e2e4 e7e5')));
});

test('read-only build identity is stable for a running build and contains no game data', () => {
  const { reviewIdentity } = require('./reviewIdentity');
  const service = { settings: liveSettings({}), pool: { version: 'Stockfish 19', slots: [{ engine: { child: {} } }] } };
  const read = reviewIdentity(service), a = read(), b = read();
  assert.equal(a.buildId,b.buildId); assert.equal(a.startedAt,b.startedAt);
  assert.equal(a.implementation,'standard-review-v2'); assert.equal(a.deep.optional,true);
  for(const key of ['fen','history','evaluations','bestMove','whiteAccuracy']) assert.equal(JSON.stringify(a).includes('"'+key+'"'),false);
});

test('adaptive same-root verification is bounded, private and never awaited at game end', async () => {
  const old=process.env.ANALYSIS_ADAPTIVE;process.env.ANALYSIS_ADAPTIVE='true';
  const calls=[],releases=[];
  const pool=fakePool(async p=>({bestMove:p.moves.length?'e7e5':'d2d4',score:{type:'cp',value:p.moves.length?-600:0},uncertain:true}));
  const service=new LiveAnalysisService({pool});
  service.refinementPool={...fakePool(),setPaused:()=>{},run:async(p,o)=>{calls.push({p,o});return new Promise(resolve=>releases.push(resolve));}};
  try {
    const session=service.createSession(),h=history(['e4']);service.observe(session,h);await tick();
    assert.equal(calls.length,2);assert.deepEqual(calls.map(c=>c.o.searchMove),['d2d4','e2e4']);
    assert.deepEqual(calls[0].p,calls[1].p);assert.ok(calls.every(c=>c.o.critical));
    const report=await service.request(h,{session});assert.equal(report.moves.length,1);
    assert.equal(report.experimentalQuality.summary.w.verifiedMoves,0);assert.equal(calls[0].o.signal.aborted,true);
    releases.forEach(r=>r({score:{type:'cp',value:0}}));await tick();assert.equal(session.refinements.size,0);
  }finally{service.close();if(old===undefined)delete process.env.ANALYSIS_ADAPTIVE;else process.env.ANALYSIS_ADAPTIVE=old;}
});

test('engine preserves full PV and score-frame metadata and rejects restricted-root injection',async()=>{
  const engine=new NativeAnalysisEngine(liveSettings({}));engine.send=()=>{};
  engine.command=async(command,accept)=>command==='isready'?accept('readyok'):(
    accept('info depth 15 seldepth 20 nodes 712345 nps 1000000 hashfull 12 time 712 score cp 44 pv e2e4 e7e5 g1f3'),accept('bestmove e2e4'));
  const game=new Chess(),position={initialFen:game.fen(),fen:game.fen(),moves:[]};
  const r=await engine.evaluate(position,{searchMove:'e2e4'});
  assert.deepEqual(r.pv,['e2e4','e7e5','g1f3']);assert.equal(r.metadata.nodes,712345);
  assert.equal(r.search.nodesBudget,800000);assert.equal(r.search.searchMove,'e2e4');
  await assert.rejects(engine.evaluate(position,{searchMove:'e2e4\nquit'}),/Invalid restricted/);
});

test('cache capacity rejects pinned growth but evicts completed unowned entries for new work',async()=>{
 const service=new LiveAnalysisService({pool:fakePool(),maxCache:1});const session=service.createSession();await tick();
 assert.throws(()=>service.observe(session,history(['e4'])),/capacity/);assert.equal(service.cache.size,1);service.dispose(session);await tick();
 const g=new Chess();g.move('d4');const replacement=service.createSession(g.fen());await tick();assert.equal(service.cache.size,1);assert.equal(replacement.entries.size,1);service.close();
});

test('Deep progress is per subscriber and cancellation preserves Standard and shared Deep results',async()=>{
 const settings=liveSettings({ANALYSIS_NODES:'5000'}),pool=new AnalysisPool({settings,workers:1}),service=new LiveAnalysisService({settings,pool});
 try{
  const h=history(['e4','e5']),session=service.createSession(),standard=await service.request(h,{session});
  const controller=new AbortController(),updatesA=[],updatesB=[];
  const a=service.request(h,{session,mode:'deep',signal:controller.signal,onProgress:p=>updatesA.push(p)});
  const b=service.request(h,{session,mode:'deep',onProgress:p=>updatesB.push(p)});
  controller.abort();await assert.rejects(a,/cancelled/);
  const deep=await b;assert.equal(deep.reviewMode,'deep');assert.equal(standard.reviewMode,'standard');
  assert.equal(await service.request(h,{session}),standard);
  assert.equal(await service.request(h,{session,mode:'deep'}),deep);
  assert.equal(updatesB.at(-1).current,h.length+1);assert.equal(updatesB.at(-1).total,h.length+1);
  assert.equal(updatesA.length,1);assert.equal(session.progressListeners.deep.size,0);
 }finally{service.close();}
});
