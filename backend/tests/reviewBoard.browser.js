// Optional real-browser integration check using installed Edge and the existing ws dependency.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const WebSocket = require('ws');

process.env.PORT = '0';
process.env.ANALYSIS_NODES = process.env.REVIEW_BOARD_NODES || '20000';
process.env.ANALYSIS_THREADS = '1';
process.env.ANALYSIS_HASH_MB = '64';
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
  await until(async () => evaluate(sessionId, "(()=>{try{return typeof resetResultAnalysis === 'function' && typeof socket !== 'undefined' && socket.connected && typeof GuruUI !== 'undefined'}catch{return false}})()"), 'page dependencies and socket');
  return sessionId;
}

(async () => {
  try {
    await require('./browserStartup')(server);
    const origin = `http://127.0.0.1:${server.address().port}`;
    await until(() => fs.existsSync(path.join(profile, 'DevToolsActivePort')), 'Edge debugger');
    const [port,browserPath]=fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').trim().split(/\r?\n/);
    ws=new WebSocket(`ws://127.0.0.1:${port}${browserPath}`);
    ws.on('message',data=>{const m=JSON.parse(data);if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.text);const p=pending.get(m.id);if(p){pending.delete(m.id);if(m.error)p.reject(new Error(m.error.message));else p.resolve(m.result);}});
    await once(ws,'open');
    const a=await page(origin+'/chess/index.html'),folder=path.join(screenshots,'review-board');fs.mkdirSync(folder,{recursive:true});
    if(process.env.MOMENTIC_TEST==='true'){
      await require('./momenticChecks')({a,page,evaluate,command,until,pause,origin,folder:path.join(screenshots,'momentic')});assert.deepEqual(errors,[]);return;
    }
    if(process.env.MOMENTIC_DESKTOP==='true'){
      fs.mkdirSync(path.join(screenshots,'momentic','desktop'),{recursive:true});
      await require('./desktopPreservationChecks')({a,evaluate,command,until,pause,origin,folder:path.join(screenshots,'momentic','desktop'),baseline:path.join(screenshots,'momentic','baseline','frontend'),allowAnalysisChanges:true});assert.deepEqual(errors,[]);return;
    }
    if(process.env.DESKTOP_PRESERVATION==='true'){
      const desktopFolder=path.join(screenshots,'desktop-preservation');fs.mkdirSync(desktopFolder,{recursive:true});
      await require('./desktopPreservationChecks')({a,evaluate,command,until,pause,folder:desktopFolder,origin});assert.deepEqual(errors,[]);return;
    }
    if(process.env.MOBILE_TEST==='true'){
      const mobileFolder=path.join(screenshots,'mobile');fs.mkdirSync(mobileFolder,{recursive:true});
      await require('./mobileChecks')({a,evaluate,command,until,pause,folder:mobileFolder,origin});assert.deepEqual(errors,[]);return;
    }
    if(process.env.GURU_TEST==='true'){
      const guruFolder=path.join(screenshots,process.env.REVIEW_BOARD_NODES==='800000'?'guru-production':'guru');fs.mkdirSync(guruFolder,{recursive:true});
      await require('./guruChecks')({a,evaluate,command,until,pause,folder:guruFolder});assert.deepEqual(errors,[]);return;
    }
    if(process.env.APPEARANCE_TEST==='true'){
      const appearanceFolder=path.join(screenshots,'appearance');fs.mkdirSync(appearanceFolder,{recursive:true});
      await require('./appearanceChecks')({a,evaluate,command,until,pause,folder:appearanceFolder});assert.deepEqual(errors,[]);return;
    }
    if(process.env.REVIEW_REFERENCE_PREVIEW==='true'){
      await command('Emulation.setDeviceMetricsOverride',{width:1191,height:900,deviceScaleFactor:1,mobile:false},a);
      await evaluate(a,"document.getElementById('mode-robot').click();document.getElementById('start-match-btn').click();for(const san of ['e4','e5','Nf3'])game.move(san);document.getElementById('quit-match-btn').click();document.getElementById('confirm-quit-btn').click();");
      await until(async()=>evaluate(a,'reviewCompleted && gameReview?.moves.length===3'),'genuine reference preview',60000);
      await evaluate(a,"document.getElementById('open-review-btn').click()");await pause(400);
      await until(async()=>evaluate(a,"[...document.querySelectorAll('#board img')].every(i=>i.complete&&i.naturalWidth>0)"),'preview pieces');
      assert.equal(await evaluate(a,'reviewStep'),3);
      const {data}=await command('Page.captureScreenshot',{format:'png'},a);fs.writeFileSync(path.join(folder,'reference-preview.png'),Buffer.from(data,'base64'));
      console.log('Reference preview saved with genuine e4 e5 Nf3 review.');return;
    }
    await evaluate(a,`document.getElementById('mode-robot').click();document.getElementById('start-match-btn').click();for(const san of ['f3','e5','g4','Qh4#'])game.move(san);window.boardAuditVisible=null;const auditComplete=completeGameReview;completeGameReview=function(...args){auditComplete(...args);requestAnimationFrame(()=>requestAnimationFrame(()=>{window.boardAuditVisible=performance.now()-window.boardAuditStart;}));};window.boardAuditStart=performance.now();finishGame();`);
    await until(async()=>evaluate(a,'reviewCompleted && gameReview!==null && window.boardAuditVisible!==null'),'real native review',60000);
    const reportLatencyMs=await evaluate(a,'window.boardAuditVisible');
    await evaluate(a,`window.reviewRequests=0;const auditEmit=socket.emit.bind(socket);socket.emit=function(name,...args){if(name==='chess:request-review')window.reviewRequests++;return auditEmit(name,...args);};document.getElementById('open-review-btn').click();`);
    const settings=await (await fetch(origin+'/api/analysis/config')).json();
    if(!process.argv.includes('--before')){
      const review=await evaluate(a,'gameReview');
      for(let i=0;i<review.moves.length;i++){
        await evaluate(a,`document.querySelector('.review-move-cell[data-ply="${i}"]').click()`);
        assert.equal(await evaluate(a,'board.fen()'),review.moves[i].after.split(' ')[0]);
        assert.ok((await evaluate(a,"document.getElementById('review-selected-san').textContent")).includes(review.moves[i].san));
        assert.ok((await evaluate(a,"document.getElementById('review-selected-classification').textContent")).includes(review.moves[i].classification==='Best'?'Best move':review.moves[i].classification));
        assert.ok((await evaluate(a,"document.getElementById('review-step-details').textContent")).includes(review.moves[i].classification));
      }
      await evaluate(a,"document.getElementById('review-first-btn').click()");assert.equal(await evaluate(a,'board.fen()'),review.initialFen.split(' ')[0]);
      await evaluate(a,"document.getElementById('review-last-btn').click()");assert.equal(await evaluate(a,'reviewStep'),review.moves.length);
      assert.ok((await evaluate(a,"document.getElementById('review-step-details').textContent")).includes('Checkmate'));
      await evaluate(a,"document.getElementById('review-prev-btn').click()");assert.equal(await evaluate(a,'reviewStep'),review.moves.length-1);
      assert.equal(await evaluate(a,"formatEvaluation({type:'mate',value:-3})"),'-M3');
      await evaluate(a,"document.getElementById('review-next-btn').click()");assert.equal(await evaluate(a,'reviewStep'),review.moves.length);
      await evaluate(a,"document.querySelector('.review-move-cell[data-ply=\"0\"]').click()");
    }
    const arrowCheck=async()=>evaluate(a,`(()=>{const svg=document.getElementById('review-arrows');if(!svg)return false;const r=svg.getBoundingClientRect();return [...svg.querySelectorAll('line')].every(l=>{const a=document.querySelector('#board .square-'+l.dataset.from).getBoundingClientRect(),b=document.querySelector('#board .square-'+l.dataset.to).getBoundingClientRect();return Math.abs(Number(l.getAttribute('x1'))-(a.x+a.width/2-r.x))<1&&Math.abs(Number(l.getAttribute('y1'))-(a.y+a.height/2-r.y))<1&&Math.abs(Number(l.getAttribute('x2'))-(b.x+b.width/2-r.x))<1&&Math.abs(Number(l.getAttribute('y2'))-(b.y+b.height/2-r.y))<1;});})()`);
    const measurements=[];
    for(const [width,height] of [[320,844],[390,844],[768,1024],[1024,768],[1440,900],[1440,650]]){
      await command('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<600},a);await pause(300);
      await until(async()=>evaluate(a,`[...document.querySelectorAll('#board img')].every(i=>i.complete && i.naturalWidth>0)`),'piece images loaded');
      const geometry=await evaluate(a,`(()=>{const host=document.getElementById('review-board-host'),wrap=document.querySelector('.board-wrapper'),inner=document.querySelector('#board .board-b72b1'),sq=[...document.querySelectorAll('#board .square-55d63')];const r=e=>{const b=e.getBoundingClientRect();return {x:b.x,y:b.y,w:b.width,h:b.height,right:b.right,bottom:b.bottom};};return {host:r(host),wrapper:r(wrap),inner:r(inner),squares:sq.length,coords:document.querySelectorAll('#board .notation-322f9').length,first:r(sq[0]),last:r(sq.at(-1)),overflow:getComputedStyle(wrap).overflow,documentWidth:document.documentElement.scrollWidth,viewport:innerWidth};})()`);
      measurements.push({width,height,...geometry});
      const {data}=await command('Page.captureScreenshot',{format:'png',captureBeyondViewport:true},a);fs.writeFileSync(path.join(folder,`${process.argv.includes('--before')?'before':settings.standard.nodes===800000?'production':'after'}-${width}-${height}.png`),Buffer.from(data,'base64'));
      if(!process.argv.includes('--before')){
        assert.equal(geometry.squares,64);assert.equal(geometry.coords,16);
        assert.ok(Math.abs(geometry.wrapper.w-geometry.wrapper.h)<1);
        assert.ok(geometry.inner.y>=0&&geometry.inner.bottom<=height,`entire board in viewport: ${JSON.stringify(geometry)}`);
        assert.ok(await arrowCheck(),'arrows align with square centers');
        assert.equal(await evaluate(a,'document.querySelectorAll(\"#review-arrows line\").length'),2);
        assert.ok(Math.abs(geometry.inner.w-geometry.inner.h)<=1,JSON.stringify(geometry));
        assert.ok(geometry.last.bottom<=geometry.wrapper.bottom+1,`board clipped ${JSON.stringify(geometry)}`);
        assert.ok(geometry.inner.right<=geometry.wrapper.right+1);
        assert.ok(geometry.documentWidth<=width);
      }
    }
    if(!process.argv.includes('--before')){
      const initial=await evaluate(a,"document.querySelector('#board .square-55d63').getBoundingClientRect().width");
      await evaluate(a,"document.querySelector('.review-board-panel').style.width='260px'");
      await until(async()=>await evaluate(a,"document.querySelector('#board .square-55d63').getBoundingClientRect().width")<initial,'container-only resize');
      await pause(100);assert.ok(await arrowCheck());
      await evaluate(a,"document.querySelector('.review-board-panel').style.width='';gameMode='online';onlineColor='b';setReviewStep(1)");await pause(200);assert.ok(await arrowCheck());
      assert.equal(await evaluate(a,"board.orientation()"),'black');
      assert.ok((await evaluate(a,"document.getElementById('review-top-name').textContent")).includes('White'));
      const blackShot=await command('Page.captureScreenshot',{format:'png'},a);fs.writeFileSync(path.join(folder,'black-orientation.png'),Buffer.from(blackShot.data,'base64'));
      await evaluate(a,"gameMode='robot';onlineColor=null;setReviewStep(1)");
      assert.equal(await evaluate(a,'window.reviewRequests'),0);
    }
    if(!process.argv.includes('--before') && settings.standard.nodes===20000){
      const sans=require('./optimizationFixtures').fixtures[0].history.slice(0,40).map(m=>m.san);
      await evaluate(a,`document.getElementById('review-new-game-btn').click();document.getElementById('start-match-btn').click();for(const san of ${JSON.stringify(sans)})game.move(san);document.getElementById('quit-match-btn').click();document.getElementById('confirm-quit-btn').click();`);
      await until(async()=>evaluate(a,'reviewCompleted && gameReview?.moves.length===40'),'long genuine native review',60000);
      await evaluate(a,"document.getElementById('open-review-btn').click();window.reviewRequests=0;");
      const moves=await evaluate(a,'gameReview.moves');
      for(let i=0;i<moves.length;i++){
        await evaluate(a,`document.querySelector('.review-move-cell[data-ply="${i}"]').click()`);
        assert.equal(await evaluate(a,'board.fen()'),moves[i].after.split(' ')[0]);
      }
      for(const [width,height] of [[390,844],[768,1024],[1440,900]]){
        await command('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<600},a);await pause(300);
        await evaluate(a,"document.getElementById('review-last-btn').click()");
        assert.ok(await evaluate(a,"(()=>{const r=document.querySelector('.review-move-row.selected').getBoundingClientRect(),l=document.getElementById('review-moves-list').getBoundingClientRect();return r.top>=l.top-1&&r.bottom<=l.bottom+1;})()"));
        assert.ok(await evaluate(a,"(()=>{const b=document.querySelector('#board .board-b72b1').getBoundingClientRect(),l=document.getElementById('review-moves-list');return (matchMedia('(max-width:900px)').matches ? getComputedStyle(l).overflowY==='visible' : l.scrollHeight>l.clientHeight) && b.width===b.height && b.bottom<=document.querySelector('.board-wrapper').getBoundingClientRect().bottom;})()"));
        assert.ok(await arrowCheck());
        const {data}=await command('Page.captureScreenshot',{format:'png',captureBeyondViewport:true},a);fs.writeFileSync(path.join(folder,`history-${width}-${height}.png`),Buffer.from(data,'base64'));
      }
      assert.equal(await evaluate(a,'window.reviewRequests'),0);
    }
    fs.writeFileSync(path.join(folder,process.argv.includes('--before')?'before.json':settings.standard.nodes===800000?'production.json':'after.json'),JSON.stringify({settings,reportLatencyMs,measurements,errors},null,2));
    await evaluate(a,"document.getElementById('review-back-btn').click()");assert.equal(await evaluate(a,"document.querySelector('.screen.active').id"),'modes-screen');
    assert.deepEqual(errors,[]);console.log('Review board measurements saved',reportLatencyMs,measurements.map(x=>[x.width,x.wrapper.h,x.inner.h]));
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
