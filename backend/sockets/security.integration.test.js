const test=require('node:test'),assert=require('node:assert/strict'),{once}=require('node:events'),WebSocket=require('ws');
process.env.PORT='0';process.env.ANALYSIS_NODES='5000';process.env.ANALYSIS_WORKERS='1';
const {server,shutdown}=require('../server');
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function client(origin){const ws=new WebSocket(origin.replace('http','ws')+'/socket.io/?EIO=4&transport=websocket');let next=0;const pending=new Map(),events=[];let ready;const opened=new Promise(r=>ready=r);ws.on('message',data=>{const s=data.toString();if(s.startsWith('0'))ws.send('40');else if(s==='2')ws.send('3');else if(s.startsWith('40'))ready();else if(s.startsWith('43')){const m=/^43(\d+)(.*)$/.exec(s);pending.get(Number(m[1]))?.(JSON.parse(m[2])[0]);pending.delete(Number(m[1]));}else if(s.startsWith('42'))events.push(JSON.parse(s.slice(2)));});await opened;return {ws,events,emit:(name,payload)=>ws.send('42'+JSON.stringify([name,payload])),ack:(name,payload)=>new Promise((resolve,reject)=>{const id=++next,t=setTimeout(()=>reject(Error('Socket acknowledgement timeout')),5000);pending.set(id,value=>{clearTimeout(t);resolve(value)});ws.send('42'+id+JSON.stringify(payload===undefined?[name]:[name,payload]));})};}
test('local negative security checks cover origins, static paths, membership, moves and forged timeouts',async()=>{let clients=[];try{
if(!server.listening)await once(server,'listening');const origin='http://127.0.0.1:'+server.address().port;
const denied=await fetch(origin+'/index.html',{headers:{Origin:'https://evil.example'}});assert.equal(denied.status,403);
for(const target of ['/backend/server.js','/.env','/.git/config','/%2e%2e/backend/server.js','/script.js']){const r=await fetch(origin+target);assert.ok([403,404].includes(r.status),target);}
const html=await fetch(origin+'/chess/index.html');assert.match(html.headers.get('content-security-policy'),/script-src 'self'/);assert.equal(html.headers.get('x-frame-options'),'DENY');assert.ok(!(await html.text()).includes('onclick='));
const malformed=await fetch(origin+'/%E0%A4%A');assert.ok([400,404].includes(malformed.status));assert.ok(!(await malformed.text()).includes('URIError'));
for(const asset of ['/vendor/jquery-3.7.1.min.js','/vendor/chess-0.10.3.min.js','/socket.io/socket.io.min.js'])assert.equal((await fetch(origin+asset)).status,200);
const a=await client(origin),b=await client(origin),outsider=await client(origin);clients=[a,b,outsider];
const cancelFen='rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
a.emit('request-robot-move',{requestId:'cancel-check',fen:cancelFen});a.emit('cancel-robot-move',{requestId:'cancel-check'});await pause(500);
assert.ok(!a.events.some(e=>['robot-move','robot-move-error'].includes(e[0])&&e[1].requestId==='cancel-check'),'cancelled search must not emit a fallback');
const created=await a.ack('create-room');assert.equal(created.success,true);assert.match(created.roomCode,/^[A-Z][A-Z0-9]{9}$/);const code=created.roomCode;
await pause(1050);assert.equal((await a.ack('create-room')).success,false);
assert.equal((await b.ack('join-room',{roomCode:code})).success,true);assert.equal((await outsider.ack('join-room',{roomCode:code})).success,false);
a.emit('start-room-match',{roomCode:code});await pause(300);
a.emit('make-move',{roomCode:code,move:{from:'e2',to:'e5'}});await pause(100);assert.ok(a.events.some(e=>e[0]==='move-rejected'));
outsider.emit('chess:end-room-game',{roomCode:code,color:'w',reason:'Resignation'});a.emit('chess:end-room-game',{roomCode:code,color:'w',reason:'Time ran out'});await pause(150);assert.ok(!a.events.some(e=>e[0]==='chess:room-game-ended'));
outsider.emit('make-move',{roomCode:code,move:{from:'e2',to:'e4'}});b.emit('make-move',{roomCode:code,move:{from:'e7',to:'e5'}});await pause(150);assert.ok(b.events.some(e=>e[0]==='move-rejected'));assert.ok(!a.events.some(e=>e[0]==='opponent-move'));
a.emit('make-move',{roomCode:code,move:{from:'e2',to:'e4'}});await pause(150);assert.ok(b.events.some(e=>e[0]==='opponent-move'&&e[1].san==='e4'));
assert.equal((await a.ack('chess:request-review',{requestId:'active',history:[]})).success,false);
a.emit('request-robot-move',{requestId:'blocked',fen:'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1'});await pause(100);assert.ok(a.events.some(e=>e[0]==='robot-move-error'&&e[1].requestId==='blocked'));
await pause(500);a.emit('chess:end-room-game',{roomCode:code,color:'w',reason:'Resignation'});await pause(150);assert.ok(b.events.some(e=>e[0]==='chess:room-game-ended'&&e[1].winner==='b'));
const oversized=await client(origin);clients.push(oversized);const closed=once(oversized.ws,'close');oversized.emit('chess:track-game',{gameId:'oversized',padding:'x'.repeat(530000)});await Promise.race([closed,pause(5000).then(()=>{throw Error('Oversized socket payload was not rejected')})]);
}finally{for(const c of clients)c.ws.close();await shutdown();}});
