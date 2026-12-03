const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
module.exports=async function({a,evaluate,command,until,pause,folder}) {
  const shot=async name=>{const {data}=await command('Page.captureScreenshot',{format:'png',captureBeyondViewport:true},a);fs.writeFileSync(path.join(folder,name+'.png'),Buffer.from(data,'base64'));};
  await evaluate(a,"document.getElementById('mode-robot').click();document.getElementById('start-match-btn').click();for(const san of ['f3','e5','g4','Qh4#'])game.move(san);window.guruVisible=null;const guruComplete=completeGameReview;completeGameReview=function(...args){guruComplete(...args);requestAnimationFrame(()=>requestAnimationFrame(()=>{window.guruVisible=performance.now()-window.guruEnd}))};window.guruEnd=performance.now();finishGame()");
  await until(async()=>evaluate(a,'reviewCompleted && gameReview!==null && guruVisible!==null'),'native completed Guru review',60000);
  const latency=await evaluate(a,'guruVisible');
  await evaluate(a,"document.getElementById('open-review-btn').click();window.MobileChess?.select('guru');window.guruOriginal=JSON.stringify(gameReview);window.guruGameFen=game.fen();window.guruHistory=JSON.stringify(game.history());window.guruRequests=0;const savedEmit=socket.emit.bind(socket);socket.emit=function(name,...args){if(name==='chess:request-review')window.guruRequests++;return savedEmit(name,...args)}");
  const times=await evaluate(a,"(()=>{const times=[];for(let i=0;i<gameReview.moves.length;i++){const start=performance.now();document.querySelector('.review-move-cell[data-ply=\"'+i+'\"]').click();times.push(performance.now()-start);if(!document.getElementById('guru-move').textContent.includes(gameReview.moves[i].san))throw Error('Guru selection mismatch');}return times})()");
  const index=await evaluate(a,"gameReview.moves.findIndex(m=>['Mistake','Blunder','Inaccuracy'].includes(m.classification)&&m.bestMove!==m.uci)");assert.ok(index>=0);
  await evaluate(a,`setReviewStep(${index+1});document.getElementById('guru-show').click()`);
  assert.equal(await evaluate(a,'board.fen()'),await evaluate(a,`gameReview.moves[${index}].fenBefore.split(' ')[0]`));
  assert.equal(await evaluate(a,"document.querySelector('#review-arrows line').getAttribute('stroke')"),'#34d399');
  const frames=await evaluate(a,'GuruUI.state.frames');assert.ok(frames.length>1);
  for(let i=1;i<frames.length;i++){await evaluate(a,"document.getElementById('guru-pv-next').click()");assert.equal(await evaluate(a,'board.fen()'),frames[i].fen.split(' ')[0]);}
  await evaluate(a,"document.getElementById('guru-return').click()");assert.equal(await evaluate(a,'board.fen()'),await evaluate(a,`gameReview.moves[${index}].fenAfter.split(' ')[0]`));
  await evaluate(a,"document.getElementById('guru-try').click();document.getElementById('guru-hint').click()");
  await command('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false},a);
  await evaluate(a,"document.getElementById('guru-practice').scrollIntoView({block:'end'})");
  await pause(250);await shot('practice-desktop');
  await evaluate(a,`(()=>{const u=gameReview.moves[${index}].bestMove;document.querySelector('#board .square-'+u.slice(0,2)).click();document.querySelector('#board .square-'+u.slice(2,4)).click()})()`);
  await until(async()=>evaluate(a,"document.getElementById('guru-feedback').textContent.includes('verified solution')"),'cached practice solution');
  await pause(800);
  await evaluate(a,"document.getElementById('guru-retry').click()");
  const alternative=await evaluate(a,"(()=>{const m=GuruUI.state.game.moves({verbose:true}).find(m=>m.from+m.to+(m.promotion||'')!==gameReview.moves[reviewFocusIndex].bestMove);return m.from+m.to+(m.promotion||'')})()");
  const started=Date.now();
  await evaluate(a,`document.querySelector('#board .square-${alternative.slice(0,2)}').click();document.querySelector('#board .square-${alternative.slice(2,4)}').click()`);
  await until(async()=>evaluate(a,"!document.getElementById('guru-feedback').textContent.includes('Checking your move')"),'targeted genuine practice comparison',60000);
  const practiceMs=Date.now()-started,feedback=await evaluate(a,"document.getElementById('guru-feedback').textContent");
  assert.match(feedback,/Good alternative|equal-budget comparison/);
  assert.equal(await evaluate(a,'game.fen()===guruGameFen && JSON.stringify(game.history())===guruHistory && JSON.stringify(gameReview)===guruOriginal'),true);
  await evaluate(a,"document.getElementById('guru-return').click();ChessAppearance.update('orientation','black');ChessAppearance.update('pieces','atelier');ChessAppearance.update('theme','royal');document.getElementById('guru-show').click()");
  const measurements=[];
  for(const [width,height] of [[390,844],[768,1024],[1440,900]]) {
    await command('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<600},a);await pause(250);
    await evaluate(a,"document.getElementById('review-screen').scrollTop=0");
    await until(async()=>evaluate(a,"[...document.querySelectorAll('#board img')].every(i=>i.complete&&i.naturalWidth>0)"),'local pieces in Guru');
    const geo=await evaluate(a,"(()=>{const r=document.querySelector('#board .board-b72b1').getBoundingClientRect();return {w:r.width,h:r.height,bottom:r.bottom,squares:document.querySelectorAll('#board .square-55d63').length,coords:document.querySelectorAll('#board .notation-322f9').length,overflow:document.documentElement.scrollWidth>innerWidth}})()");
    assert.equal(geo.squares,64);assert.equal(geo.coords,16);assert.ok(Math.abs(geo.w-geo.h)<1);assert.ok(geo.bottom<=height);assert.equal(geo.overflow,false);
    assert.equal(await evaluate(a,'board.orientation()'),'black');
    assert.equal(await evaluate(a,"(()=>{const l=document.querySelector('#review-arrows line'),r=document.getElementById('review-arrows').getBoundingClientRect(),s=document.querySelector('#board .square-'+l.dataset.from).getBoundingClientRect();return Math.abs(Number(l.getAttribute('x1'))-(s.x+s.width/2-r.x))<1 && Math.abs(Number(l.getAttribute('y1'))-(s.y+s.height/2-r.y))<1})()"),true);
    await shot('board-'+width);
    await evaluate(a,"document.getElementById('chess-guru').scrollIntoView({block:'start'})");await pause(100);await shot('coach-'+width);
    measurements.push({width,height,...geo});
  }
  assert.equal(await evaluate(a,'guruRequests'),0);
  await evaluate(a,"document.getElementById('guru-return').click();setReviewStep(1)");assert.equal(await evaluate(a,'GuruUI.state'),null);
  const results={passed:true,testNodes:await evaluate(a,'gameReview.settings.nodes'),gameOverToVisibleMs:latency,selectionMs:times,practiceMs,feedback,measurements,wholeGameRequestsDuringGuru:0};
  fs.writeFileSync(path.join(folder,'results.json'),JSON.stringify(results,null,2));console.log('Chess Guru browser checks passed',results);
};
