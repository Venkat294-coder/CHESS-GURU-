// Optional real-browser integration check using installed Edge and the existing ws dependency.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const WebSocket = require('ws');

process.env.PORT = '0';
// Use the selected production defaults for latency measurements.
const traces=[];
const { LiveAnalysisService }=require('../utils/liveAnalysisService');
const request=LiveAnalysisService.prototype.request;
LiveAnalysisService.prototype.request=function(history,options={}) {
  const started=performance.now(),result=request.call(this,history,options),session=options.session;
  const row={moves:history.length,mode:options.mode||'standard',searchesAtRequest:this.pool.metrics.searches,
    refinementAttempts:session?.refinementAttempts,completedRefinements:session?.refinements.size,
    remaining:session?.positions.filter((p,i)=>!p.terminal&&!this.cache.get('base:'+session.keys[i])?.value).length};
  traces.push(row);
  return result.then(report=>{row.backendMs=performance.now()-started;row.searchesAtReady=this.pool.metrics.searches;return report;});
};
const { server, shutdown } = require('../server');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'chess-review-'));
const screenshots = path.resolve(__dirname, '../../.qa');
const edge = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const browser = spawn(edge, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
  '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
let ws, sequence = 0;
const pending = new Map(), errors = [];
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function until(check, description, timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (await check()) return; await pause(100); }
  throw new Error(`Timed out: ${description}`);
}
function command(method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, method === 'Page.captureScreenshot' ? 30000 : 15000);
    pending.set(id, { resolve: result => { clearTimeout(timer); resolve(result); }, reject: error => { clearTimeout(timer); reject(error); } });
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
}
async function evaluate(session, expression) {
  const result = await command('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, session);
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result.value;
}
async function page(url) {
  const { targetId } = await command('Target.createTarget', { url: 'about:blank', newWindow: true });
  const { sessionId } = await command('Target.attachToTarget', { targetId, flatten: true });
  await command('Runtime.enable', {}, sessionId);
  await command('Page.navigate', { url }, sessionId);
  await until(async () => evaluate(sessionId, "typeof resetResultAnalysis === 'function' && typeof socket !== 'undefined' && socket.connected"), 'page dependencies and socket');
  return sessionId;
}

(async () => {
  try {
    if (!server.listening) await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}`;
    assert.equal((await fetch(`${origin}/chess/index.html`)).status, 200);
    await until(() => fs.existsSync(path.join(profile, 'DevToolsActivePort')), 'Edge debugger');
    const [port, browserPath] = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').trim().split(/\r?\n/);
    ws = new WebSocket(`ws://127.0.0.1:${port}${browserPath}`);
    ws.on('message', data => {
      const message = JSON.parse(data);
      if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
      const waiter = pending.get(message.id);
      if (!waiter) return;
      pending.delete(message.id);
      if (message.error) waiter.reject(new Error(message.error.message)); else waiter.resolve(message.result);
    });
    await once(ws, 'open');
    const { fixtures } = require('./optimizationFixtures');
    const response=await fetch(origin+'/api/analysis/config');
    assert.match(response.headers.get('cache-control'),/no-store/);
    const identity=await response.json();
    assert.equal(identity.implementation,'standard-review-v2');assert.equal(identity.standard.nodes,800000);
    assert.equal(identity.engine.readyWorkers,identity.standard.workers);
    assert.ok(!JSON.stringify(identity).includes('evaluations'));
    const paceMs=Number(process.env.QUALITY_ROOM_PACE_MS||250);
    assert.ok(Number.isInteger(paceMs)&&paceMs>=0&&paceMs<=5000);
    const results = { roomPaceMs:paceMs, method: 'Real Edge + real Node backend; showEndGame to two animation-frame callbacks after completeGameReview. endToVisibleMs also includes resignation action and server end notification; two frames approximate visible paint, not physical screen presentation.', bot: [], rooms: [], identity };
    const save = () => fs.writeFileSync(path.resolve(__dirname, process.env.ANALYSIS_ADAPTIVE==='true'?'../adaptive-browser-results.json':'../optimization-browser-results.json'), JSON.stringify({...results,traces},null,2));
    async function instrument(session) {
      await evaluate(session, `window.auditReview = null; window.auditEndAction=null; window.auditEarly = []; const auditShow=showEndGame, auditComplete=completeGameReview;
        showEndGame=function(...args){ window.auditStarted=performance.now(); return auditShow(...args); };
        completeGameReview=function(...args){ auditComplete(...args); const sync=performance.now()-window.auditStarted; requestAnimationFrame(()=>requestAnimationFrame(()=>{window.auditReview={latencyMs:performance.now()-window.auditStarted,endToVisibleMs:window.auditEndAction===null?null:Date.now()-window.auditEndAction,throughDomMs:sync,moves:gameReview.moves.length,white:gameReview.whiteAccuracy,black:gameReview.blackAccuracy,mode:gameReview.reviewMode,counts:gameReview.summaryCounts};})); };
        socket.onAny((name,payload)=>{if(name==='chess:review-ready'&&matchStarted)window.auditEarly.push(name);}); void 0;`);
    }
    const a = await page(origin+'/chess/index.html'); await instrument(a);
    for (const turns of (process.env.QUALITY_BROWSER_QUICK==='true'?[4]:[4,6,8])) {
      const botTurns=[];
      await evaluate(a, `document.getElementById('mode-robot').click(); document.getElementById('start-match-btn').click(); window.auditReview=null;`);
      for(let i=0;i<turns;i++) {
        if(await evaluate(a,'gameEndHandled'))break;
        await until(async()=>evaluate(a, "gameEndHandled || (matchStarted && game.turn()==='w')"),'bot completed a legal move',15000);
        if(await evaluate(a,'gameEndHandled'))break;
        const preferred=['e4','Nf3','Bc4','d3','Nc3','O-O','Re1','a3','h3','Bd2'];
        const move=await evaluate(a, `(() => {const m=game.moves({verbose:true});const preferred=${JSON.stringify(preferred)};return m.find(x=>preferred.includes(x.san))||m[${i}%m.length];})()`);
        const moved=Date.now();
        await evaluate(a, `document.querySelector('#board .square-${move.from}').click(); document.querySelector('#board .square-${move.to}').click();`);
        await until(async()=>evaluate(a,"gameEndHandled || game.turn()==='w'"),'real bot reply',15000);
        botTurns.push(Date.now()-moved);
      }
      if(!await evaluate(a,'gameEndHandled')) await evaluate(a,"document.getElementById('quit-match-btn').click(); window.auditEndAction=Date.now(); document.getElementById('confirm-quit-btn').click();");
      await until(async()=>evaluate(a,'window.auditReview !== null'),'bot visible full review',120000);
      const result=await evaluate(a,'window.auditReview');results.bot.push({...result,botTurnMs:botTurns});save();console.log('BOT VISIBLE',JSON.stringify(result));
      assert.equal(result.mode,'standard');assert.ok(result.moves>0);
      assert.equal(Object.values(result.counts.white).reduce((a,b)=>a+b,0)+Object.values(result.counts.black).reduce((a,b)=>a+b,0),result.moves);
      await evaluate(a,"document.getElementById('endgame-menu-btn').click();");
    }
    const b=await page(origin+'/chess/index.html');await instrument(b);
    for(const length of (process.env.QUALITY_BROWSER_QUICK==='true'?[40]:[40,80,120])) {
      await evaluate(a,"document.getElementById('mode-custom').click(); document.getElementById('create-room-btn').click();");
      await until(async()=>evaluate(a,'currentRoomCode.length===10'),'create room');
      const code=await evaluate(a,'currentRoomCode');
      await evaluate(b, `document.getElementById('mode-custom').click(); document.getElementById('room-code-input').value=${JSON.stringify(code)}; document.getElementById('join-room-btn').click();`);
      await until(async()=>evaluate(a,"!document.getElementById('start-room-match-btn').disabled"),'join room');
      await evaluate(a,"window.auditReview=null; document.getElementById('start-room-match-btn').click();");await evaluate(b,'window.auditReview=null;');
      await until(async()=>(await evaluate(a,'matchStarted'))&&(await evaluate(b,'matchStarted')),'room running');
      for(let i=0;i<length;i++) {
        const mover=i%2?b:a, other=i%2?a:b, move=fixtures[0].history[i];
        await evaluate(mover,`document.querySelector('#board .square-${move.uci.slice(0,2)}').click(); document.querySelector('#board .square-${move.uci.slice(2,4)}').click();`);
        await until(async()=>evaluate(other,`game.history().length===${i+1}`),'room move delivery');
        await pause(paceMs);
      }
      const endAction=Date.now();
      await evaluate(a,`window.auditEndAction=${endAction}`);
      await evaluate(b,`document.getElementById('quit-match-btn').click(); window.auditEndAction=${endAction}; document.getElementById('confirm-quit-btn').click();`);
      try {
        await until(async()=>(await evaluate(a,'window.auditReview!==null'))&&(await evaluate(b,'window.auditReview!==null')),'both visible full room reviews',120000);
      } catch(error) {
        for(const client of [a,b])console.error('ROOM STATE',await evaluate(client,"({ready:reviewCompleted,report:gameReview!==null,status:document.getElementById('review-status').textContent,ended:gameEndHandled,active:matchStarted,visible:document.visibilityState,audit:window.auditReview})"));
        throw error;
      }
      const white=await evaluate(a,'window.auditReview'),black=await evaluate(b,'window.auditReview');
      assert.deepEqual(await evaluate(a,'gameReview'),await evaluate(b,'gameReview'));
      assert.equal(white.moves,length);assert.equal(black.moves,length);
      assert.deepEqual(await evaluate(a,'window.auditEarly'),[]);assert.deepEqual(await evaluate(b,'window.auditEarly'),[]);
      results.rooms.push({length,white,black,note:`${paceMs}ms pacing plus delivery polling; shared opening prefixes can reuse previous game cache`});save();console.log('ROOM VISIBLE',length,white.latencyMs,black.latencyMs);
      for(const client of [a,b]) await evaluate(client,"document.getElementById('endgame-menu-btn').click();");
      await pause(1100);
    }
    assert.deepEqual(errors,[]); results.errors=errors;save();console.log('All real bot and two-client latency tests passed.');
  } finally {
    if (ws?.readyState === WebSocket.OPEN) { try { await command('Browser.close'); } catch (_) {} ws.close(); }
    browser.kill();
    await shutdown();
    // Resolve and verify the exact temporary directory before deleting a browser profile.
    const resolved = path.resolve(profile), root = path.resolve(os.tmpdir()) + path.sep;
    if (resolved.startsWith(root) && path.basename(resolved).startsWith('chess-review-')) {
      await pause(500);
      try { fs.rmSync(resolved, { recursive: true, force: true }); } catch (_) {}
    }
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
