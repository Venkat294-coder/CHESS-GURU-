const assert = require('node:assert/strict');
const test = require('node:test');
const { Chess } = require('chess.js');
const registerChessSocket = require('./chessSocket');
const { getVerifiedRoomHistory } = registerChessSocket;
const { AnalysisService } = require('../utils/analysisService');

function socket(id = 'white') {
  const handlers = new Map(), emitted = [];
  return { id, emitted, emit: (event, payload) => emitted.push({ event, payload }),
    on: (event, handler) => handlers.set(event, handler), call: (event, ...args) => handlers.get(event)(...args) };
}
function history() { const game = new Chess(); game.move('e4'); return getVerifiedRoomHistory({ game }); }
function register(s, analyze, rooms = new Map()) {
  registerChessSocket(s, { rooms, allowSocketEvent: () => true, reviewService: { request: analyze } });
}

test('Guru practice requires the same completed authorized review and blocks active-room bypasses', async () => {
  const s=socket(), rooms=new Map();
  const h=history(), report={initialFen:h[0].before,moves:h.map(m=>({...m,classification:'Mistake',bestMove:m.uci}))};
  register(s,async()=>report,rooms);
  let answer;
  await s.call('chess:guru-practice',{reviewId:'done',index:0,uci:'e2e4'},r=>answer=r);assert.equal(answer.success,false);
  await s.call('chess:request-review',{requestId:'done',history:h});
  await s.call('chess:guru-practice',{reviewId:'wrong',index:0,uci:'e2e4'},r=>answer=r);assert.equal(answer.success,false);
  await s.call('chess:guru-practice',{reviewId:'done',index:0,uci:'e2e4'},r=>answer=r);assert.equal(answer.accepted,true);
  rooms.set('ABCDE',{started:true,ended:false,hostId:s.id,guestId:'black'});
  await s.call('chess:guru-practice',{reviewId:'done',index:0,uci:'e2e4'},r=>answer=r);assert.equal(answer.success,false);
});

test('Guru withholds a targeted result when a multiplayer game starts mid-check', async () => {
  const s=socket(), rooms=new Map(), h=history();let finish;
  const service={request:async()=>({initialFen:h[0].before,moves:[{...h[0],classification:'Mistake',bestMove:'e2e4'}]}),settings:{nodes:800000},pool:{paused:false},
    practicePool:{setPaused(){},run:()=>new Promise(resolve=>{finish=resolve;})}};
  registerChessSocket(s,{rooms,allowSocketEvent:()=>true,reviewService:service});
  await s.call('chess:request-review',{requestId:'done',history:h});let answer;
  const pending=s.call('chess:guru-practice',{reviewId:'done',index:0,uci:'g1f3'},r=>answer=r);
  rooms.set('ABCDE',{started:true,ended:false,hostId:s.id,guestId:'black'});
  finish({score:{type:'cp',value:0}});await new Promise(resolve=>setImmediate(resolve));
  finish({score:{type:'cp',value:0}});await pending;assert.equal(answer.success,false);assert.equal(answer.best,undefined);
});

test('acknowledges acceptance promptly and emits only one complete report', async () => {
  const s = socket(); let acknowledged;
  register(s, async h => { assert.equal(acknowledged.accepted, true); return { moves: h }; });
  await s.call('chess:request-review', { requestId: '1', history: history() }, result => { acknowledged = result; });
  assert.deepEqual(s.emitted.map(e => e.event), ['chess:review-ready']);
});
test('failure emits no accuracy report', async () => {
  const s = socket(); register(s, async () => { throw new Error('Stockfish unavailable.'); });
  await s.call('chess:request-review', { requestId: '2', history: history() });
  assert.deepEqual(s.emitted.map(e => e.event), ['chess:review-error']);
  assert.equal(s.emitted[0].payload.message, 'Stockfish unavailable.');
});
test('active room analysis is blocked, including attempts to omit roomCode', async () => {
  const room = { game: new Chess(), started: true, ended: false, hostId: 'white', guestId: 'black' };
  const s = socket(); register(s, async () => assert.fail('must not analyse'), new Map([['ABCDE', room]]));
  await s.call('chess:request-review', { requestId: '1', history: history(), roomCode: 'ABCDE' });
  await s.call('chess:request-review', { requestId: '2', history: history() });
  assert.equal(s.emitted.length, 2); assert.ok(s.emitted.every(e => e.event === 'chess:review-error'));
});
test('both room participants share one report from authoritative history; outsiders cannot read it', async () => {
  const game = new Chess(); game.move('e4');
  const rooms = new Map([['ABCDE', { game, started: true, ended: true, hostId: 'white', guestId: 'black' }]]);
  let searches = 0;
  const service = new AnalysisService({ analyze: async h => { searches++; await new Promise(resolve => setTimeout(resolve, 5)); return { moves: h }; } });
  const w = socket(), b = socket('black'), outsider = socket('outsider');
  for (const s of [w, b, outsider]) registerChessSocket(s, { rooms, allowSocketEvent: () => true, reviewService: service });
  await Promise.all([w, b, outsider].map(s => s.call('chess:request-review', { requestId: '1', roomCode: 'ABCDE', history: [] })));
  assert.equal(searches, 1);
  assert.deepEqual(w.emitted.at(-1).payload.review, b.emitted.at(-1).payload.review);
  assert.equal(w.emitted.at(-1).payload.review.moves[0].san, 'e4');
  assert.equal(outsider.emitted.at(-1).event, 'chess:review-error'); service.close();
});
test('disconnect cancels the subscription without emitting a misleading error or completion', async () => {
  const s = socket(); let release, signal;
  register(s, async (_, options) => { signal = options.signal; return new Promise(resolve => { release = resolve; }); });
  const pending = s.call('chess:request-review', { requestId: '1', history: history() });
  s.call('disconnect'); assert.equal(signal.aborted, true); release({}); await pending;
  assert.deepEqual(s.emitted, []);
});
test('invalid histories and command injection are rejected before the service', async () => {
  const s = socket(); register(s, async () => assert.fail('must not analyse'));
  await s.call('chess:request-review', { requestId: '1', history: [{ ...history()[0], uci: 'e2e4\nquit' }] });
  await s.call('chess:request-review', { requestId: '2', history: history(), initialFen: 'bad\nquit' });
  assert.ok(s.emitted.every(e => e.event === 'chess:review-error'));
});

test('a report started earlier cannot be exposed after a multiplayer match starts', async () => {
  const s = socket(), rooms = new Map(); let release;
  register(s, async () => new Promise(resolve => { release = resolve; }), rooms);
  const pending = s.call('chess:request-review', { requestId: '1', history: history() });
  rooms.set('ABCDE', { hostId: 'white', guestId: 'black', started: true, ended: false });
  release({ whiteAccuracy: 99 }); await pending;
  assert.deepEqual(s.emitted, []);
});

test('completed room review is withheld if membership disappears while analysis is pending',async()=>{
 const s=socket(),h=history(),room={started:true,ended:true,hostId:s.id,guestId:'black',reviewHistory:h},rooms=new Map([['ROOM',room]]);let release;
 register(s,async()=>new Promise(resolve=>{release=resolve}),rooms);
 const pending=s.call('chess:request-review',{requestId:'owned',roomCode:'ROOM'});rooms.delete('ROOM');release({moves:h});await pending;
 assert.ok(!s.emitted.some(e=>e.event==='chess:review-ready'));
});

test('explicit departure retains completed review authorization after room deletion',async()=>{
  const s=socket(),h=history(),room={started:true,ended:true,hostId:s.id,guestId:'black',reviewHistory:h},rooms=new Map([['ROOM',room]]);
  const cleanup=registerChessSocket(s,{rooms,allowSocketEvent:()=>true,reviewService:{request:async moves=>({initialFen:h[0].before,moves:moves.map(m=>({...m,classification:'Mistake',bestMove:m.uci}))})}});
  cleanup.retainRoom('ROOM',room);rooms.delete('ROOM');
  await s.call('chess:request-review',{requestId:'standard',roomCode:'ROOM'});
  assert.equal(s.emitted.at(-1).event,'chess:review-ready');
  await s.call('chess:request-review',{requestId:'deep',roomCode:'ROOM',mode:'deep'});
  let result;await s.call('chess:guru-practice',{reviewId:'standard',index:0,uci:'e2e4'},r=>result=r);
  assert.equal(result.success,true,'standard practice survives a separate deep report');
  const outsider=socket('outsider');register(outsider,async()=>assert.fail('must not analyse'),rooms);
  await outsider.call('chess:request-review',{requestId:'stolen',roomCode:'ROOM'});
  assert.equal(outsider.emitted.at(-1).event,'chess:review-error');
});
