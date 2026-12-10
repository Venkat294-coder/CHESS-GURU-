const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async function ({a, page, evaluate:ev, command, until, pause, origin, folder}) {
  fs.mkdirSync(folder, {recursive:true});
  const results = [];
  const check = async (ids, name, run) => {
    if(process.env.MOMENTIC_FINDINGS && !ids.some(id=>process.env.MOMENTIC_FINDINGS.split(',').includes(String(id)))) return;
    try { await run(); results.push({ids,name,passed:true}); }
    catch (error) { results.push({ids,name,passed:false,error:error.message}); }
  };
  const reload = async s => {
    await command('Page.reload', {}, s);
    await until(()=>ev(s,"typeof GuruUI!=='undefined' && socket.connected"),'page ready');
  };
  const bot = async () => { await reload(a); await ev(a,"document.getElementById('mode-robot').click();document.getElementById('start-match-btn').click()"); };
  const resign = s => ev(s,"document.getElementById('quit-match-btn').click();document.getElementById('confirm-quit-btn').click()");
  const completed = s => until(()=>ev(s,'reviewCompleted && gameReview!==null'),'review ready',60000);
  await check([1], 'Quit after closing resignation exits', async()=>{
    await bot(); await resign(a);
    await ev(a,"document.getElementById('close-result-btn').click()"); await pause(260);
    await ev(a,"document.getElementById('quit-match-btn').click()");
    assert.equal(await ev(a,"document.querySelector('.screen.active').id"),'modes-screen');
  });
  await check([2], 'Finished resignation has a final status', async()=>{
    await bot(); await ev(a,"document.getElementById('game-status').textContent='Your turn!'"); await resign(a);
    assert.match(await ev(a,"document.getElementById('game-status').textContent"),/Resignation/i);
  });
  await check([3], 'New board cannot reopen old results', async()=>{
    await bot(); await resign(a); await completed(a);
    await ev(a,"document.getElementById('endgame-menu-btn').click();document.getElementById('mode-robot').click()");
    assert.equal(await ev(a,"document.getElementById('show-result-btn').hidden"),true);
    await ev(a,"document.getElementById('show-result-btn').click()");
    assert.equal(await ev(a,"document.getElementById('endgame-overlay').hidden"),true);
    assert.equal(await ev(a,'gameReview'),null);
  });
  await check([4], 'Checkmate replaces thinking status and clears confirmation', async()=>{
    await bot(); await ev(a,"document.getElementById('game-status').textContent='Robot is thinking...';for(const san of ['f3','e5','g4','Qh4#'])game.move(san);finishGame()");
    assert.match(await ev(a,"document.getElementById('game-status').textContent"),/Checkmate/i);
  });
  const b = await page(origin+'/chess/index.html');
  const room = async () => {
    await reload(a); await reload(b);
    await ev(a,"document.getElementById('mode-custom').click();document.getElementById('create-room-btn').click()");
    await until(()=>ev(a,'Boolean(currentRoomCode)'),'created room');
    const code=await ev(a,'currentRoomCode');
    await ev(b,`document.getElementById('mode-custom').click();document.getElementById('room-code-input').value=${JSON.stringify(code)};document.getElementById('join-room-btn').click()`);
    await until(()=>ev(b,'Boolean(currentRoomCode)'),'joined room');
    await until(()=>ev(a,"!document.getElementById('start-room-match-btn').hidden"),'both connected');
  };
  await check([5], 'Finished host can create a room while guest keeps result', async()=>{
    await room(); await ev(a,"document.getElementById('start-room-match-btn').click()");
    await until(()=>ev(b,'matchStarted'),'room started'); await resign(a);
    await until(()=>ev(b,'gameEndHandled'),'guest result');
    await pause(1100); // Respect the existing room-creation rate limit.
    await ev(a,"document.getElementById('endgame-menu-btn').click();document.getElementById('mode-custom').click();document.getElementById('create-room-btn').click()");
    await until(()=>ev(a,'Boolean(currentRoomCode)'),'new independent room',3000);
    assert.equal(await ev(b,"document.getElementById('endgame-overlay').hidden"),false);
  });
  await check([6], 'Guest leaving lobby clears connected panel', async()=>{
    await room(); await ev(b,"document.getElementById('lobby-back-btn').click();document.getElementById('mode-custom').click()");
    assert.equal(await ev(b,"document.getElementById('room-lobby-panel').classList.contains('hidden')"),true);
  });
  await check([7,8], 'Closed lobby has no connected host or obsolete actions', async()=>{
    await room(); await ev(a,'socket.disconnect();void 0');
    await until(()=>ev(b,"document.getElementById('room-status').textContent.includes('host left')"),'host departed');
    assert.equal(await ev(b,"document.getElementById('room-lobby-panel').classList.contains('hidden')"),true);
    assert.equal(await ev(b,"document.getElementById('host-player-status').textContent.includes('Connected')"),false);
    assert.equal(await ev(b,"document.getElementById('start-room-match-btn').hidden"),true);
  });
  await check([9], 'Authoritative result dismisses stale resign confirmation', async()=>{
    await room(); await ev(a,"document.getElementById('start-room-match-btn').click()");
    await until(()=>ev(b,'matchStarted'),'room started');
    await ev(b,"document.getElementById('quit-match-btn').click()"); await resign(a);
    await until(()=>ev(b,'gameEndHandled'),'authoritative result');
    assert.equal(await ev(b,"document.getElementById('quit-confirm-overlay').hidden"),true);
    await ev(b,"document.getElementById('confirm-quit-btn').click()");
    assert.equal(await ev(b,"document.querySelector('.screen.active').id"),'game-screen');
  });
  await check([10], 'Board Studio padding stays open, real backdrop closes', async()=>{
    await reload(a); await ev(a,"document.querySelector('[data-open-studio]').click()");
    const rect = await ev(a,"(()=>{const r=document.getElementById('board-studio').getBoundingClientRect();return {x:r.x+5,y:r.y+5}})()");
    for(const type of ['mousePressed','mouseReleased']) await command('Input.dispatchMouseEvent',{type,...rect,button:'left',clickCount:1},a);
    assert.equal(await ev(a,"document.getElementById('board-studio').open"),true);
    for(const type of ['mousePressed','mouseReleased']) await command('Input.dispatchMouseEvent',{type,x:1,y:1,button:'left',clickCount:1},a);
    assert.equal(await ev(a,"document.getElementById('board-studio').open"),false);
  });
  await check([11], 'Older tab preference update merges latest palette', async()=>{
    await reload(a); await reload(b);
    await ev(b,"ChessAppearance.update('theme','amethyst');ChessAppearance.update('pieces','atelier')");
    await ev(a,"ChessAppearance.update('sound',false)");
    assert.equal(await ev(a,"JSON.parse(localStorage.getItem('arcade-chess-appearance-v1')).theme"),'amethyst');
    await until(()=>ev(a,"ChessAppearance.value.theme==='amethyst' && ChessAppearance.value.pieces==='atelier'"),'cross-tab controls');
    assert.equal(await ev(a,"document.getElementById('studio-pieces').value"),'atelier');
  });
  await check([12], 'Volume arrow key does not navigate review', async()=>{
    await bot(); await ev(a,"for(const s of ['e4','e5','Nf3'])game.move(s)"); await resign(a); await completed(a);
    await ev(a,"document.getElementById('open-review-btn').click();document.querySelector('#review-screen [data-open-studio]').click();document.getElementById('studio-volume').focus()");
    const step=await ev(a,'reviewStep');
    await command('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowLeft',code:'ArrowLeft',windowsVirtualKeyCode:37},a);
    await command('Input.dispatchKeyEvent',{type:'keyUp',key:'ArrowLeft',code:'ArrowLeft',windowsVirtualKeyCode:37},a);
    assert.equal(await ev(a,'reviewStep'),step);
  });
  await check([13], 'Played engine pick has one consistent colour', async()=>{
    await bot(); await ev(a,"for(const s of ['f3','e5','g4','Qh4#'])game.move(s);finishGame()"); await completed(a);
    const overlapping = await ev(a,"document.getElementById('open-review-btn').click();setReviewStep(gameReview.moves.findIndex(m=>m.bestMove===m.uci)+1);document.querySelectorAll('#board .review-played-square.review-best-square').length");
    assert.equal(overlapping,0);
    assert.ok(await ev(a,'reviewStep>0'));
    assert.equal(await ev(a,"document.querySelectorAll('#board .review-played-square.review-best-square').length"),0);
    assert.equal(await ev(a,"document.querySelectorAll('#review-arrows line').length"),1);
  });
  await check([14], 'Practice move and deselection clear legal hints and labels', async()=>{
    await bot(); await ev(a,"for(const s of ['f3','e5','g4','Qh4#'])game.move(s);finishGame()"); await completed(a);
    await ev(a,"document.getElementById('open-review-btn').click();setReviewStep(1);GuruUI.state;document.getElementById('guru-try').click()");
    assert.equal(await ev(a,"GuruUI.state?.mode"),'practice');
    await ev(a,"document.querySelector('#board .square-e2').click();document.querySelector('#board .square-e4').click()");
    assert.equal(await ev(a,"document.querySelectorAll('#board .legal-move,#board .selected-square').length"),0);
    assert.equal(await ev(a,"document.querySelectorAll('#board [aria-label*=\"legal destination\"]').length"),0);
    assert.equal(await ev(a,"document.getElementById('guru-promotion-label').hidden"),true);
    await ev(a,"document.getElementById('guru-retry').click();document.querySelector('#board .square-e2').click();document.querySelector('#board .square-a3').click()");
    assert.equal(await ev(a,"document.querySelectorAll('#board .legal-move,#board .selected-square').length"),0);
  });
  if(process.env.MOMENTIC_BEFORE !== 'true') {
    await check([15], 'Delayed robot reply cannot enter a replacement match', async()=>{
      await bot();
      await ev(a,"game.move('e4');pendingRobotRequestId='delayed';socket.listeners('robot-move')[0]({requestId:'delayed',bestMove:'e7e5'});returnToModeSelection();document.getElementById('mode-robot').click();document.getElementById('start-match-btn').click();game.move('e4')");
      await pause(1700);
      assert.equal(await ev(a,'game.history().length'),1);
      assert.equal(await ev(a,'game.turn()'),'b');
    });
    await check([16], 'Deep Review cancels, retries, caches, and preserves Standard separately', async()=>{
      await bot(); await ev(a,"for(const s of ['e4','e5','Nf3'])game.move(s)"); await resign(a); await completed(a);
      await ev(a,"document.getElementById('open-review-btn').click();window.savedStandard=gameReview;window.deepCount=0;const originalEmit=socket.emit.bind(socket);socket.emit=function(event,...args){if(event==='chess:request-review')window.deepCount++;return originalEmit(event,...args)}");
      await pause(1100);
      await ev(a,"document.getElementById('deep-review-btn').click();document.getElementById('deep-review-btn').click();if(gameReview!==savedStandard)throw Error('Standard changed during Deep');document.getElementById('deep-cancel-btn').click()");
      assert.equal(await ev(a,'gameReview===savedStandard'),true);
      assert.equal(await ev(a,'deepCount'),1);
      assert.match(await ev(a,"document.getElementById('deep-review-status').textContent"),/cancelled/i);
      await pause(1100);
      await ev(a,"document.getElementById('deep-review-btn').click()");
      await until(()=>ev(a,"reviewCompleted && gameReview?.reviewMode==='deep'"),'deep completed',60000);
      assert.equal(await ev(a,'reviewReports.standard===savedStandard'),true);
      await ev(a,"document.getElementById('standard-review-btn').click()");
      assert.equal(await ev(a,'gameReview===savedStandard'),true);
      await ev(a,"document.getElementById('deep-review-btn').click()");
      assert.equal(await ev(a,'deepCount'),2,'cached Deep never repeats a request');
      assert.equal(await ev(a,'gameReview.reviewMode'),'deep');
      for(const [width,height] of [[1440,900],[390,844]]) {
        await command('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<600},a);await pause(300);
        assert.equal(await ev(a,'document.documentElement.scrollWidth<=innerWidth'),true);
        const {data}=await command('Page.captureScreenshot',{format:'png',captureBeyondViewport:true},a);
        fs.writeFileSync(path.join(folder,`deep-review-${width}.png`),Buffer.from(data,'base64'));
      }
    });
    await check([18], 'Server checkmate flushes a queued final move and dismisses confirmation', async()=>{
      await room(); await ev(a,"document.getElementById('start-room-match-btn').click()");
      await until(()=>ev(b,'matchStarted'),'room started');
      for(const [s,san,count,other] of [[a,'f3',1,b],[b,'e5',2,a],[a,'g4',3,b]]) {
        await ev(s,`game.move('${san}');handlePlayerMove()`);
        await until(()=>ev(other,`game.history().length===${count}`),'legal move received');await pause(120);
      }
      await ev(a,"document.getElementById('quit-match-btn').click()");
      await ev(b,"game.move('Qh4#');handlePlayerMove()");
      await until(()=>ev(a,'gameEndHandled'),'authoritative checkmate');
      assert.equal(await ev(a,'game.history().length'),4);
      assert.equal(await ev(a,"document.getElementById('quit-confirm-overlay').hidden"),true);
      assert.equal(await ev(a,"document.getElementById('endgame-reason').textContent"),'Checkmate');
      await completed(a);assert.equal(await ev(a,'gameReview.moves.length'),4);
    });
    await check([17], 'Practice promotion and reset clear choices and preserve the original game', async()=>{
      await bot(); await ev(a,"game.load('7k/P7/8/8/8/8/8/6K1 w - - 0 1');initialGameFen=game.fen();liveGameId='';game.move('a8=N');finishGame()"); await completed(a);
      await ev(a,"document.getElementById('open-review-btn').click();setReviewStep(1);window.originalPracticeHistory=JSON.stringify(game.history());document.getElementById('guru-try').click();document.querySelector('#board .square-a7').click()");
      assert.equal(await ev(a,"document.getElementById('guru-promotion-label').hidden"),false);
      await ev(a,"document.getElementById('guru-promotion').value='n';document.querySelector('#board .square-h3').click()");
      assert.equal(await ev(a,"document.getElementById('guru-promotion-label').hidden"),true);
      await ev(a,"document.getElementById('guru-retry').click()");
      assert.equal(await ev(a,"document.getElementById('guru-promotion').value"),'q');
      assert.equal(await ev(a,'JSON.stringify(game.history())===originalPracticeHistory'),true);
    });
  }
  fs.writeFileSync(path.join(folder,process.env.MOMENTIC_BEFORE==='true'?'before.json':'after.json'),JSON.stringify(results,null,2));
  console.log(JSON.stringify(results,null,2));
  if(process.env.MOMENTIC_BEFORE!=='true') assert.ok(results.every(r=>r.passed),'Momentic regressions failed');
};
