const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
module.exports=async function({a,evaluate,command,until,pause,folder,origin}) {
 const size=async(width,height)=>{await command('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<901},a);await command('Emulation.setTouchEmulationEnabled',{enabled:width<901},a);await pause(150);};
 const shot=async name=>{const {data}=await command('Page.captureScreenshot',{format:'png',captureBeyondViewport:true},a);fs.writeFileSync(path.join(folder,name+'.png'),Buffer.from(data,'base64'));};
 const tap=async selector=>{const point=await evaluate(a,`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);await command('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point]},a);await command('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]},a);};
 for(const [w,h] of [[320,568],[390,844],[768,1024],[1440,900]]){await size(w,h);assert.equal(await evaluate(a,'document.documentElement.scrollWidth<=innerWidth'),true);await shot('modes-'+w);}
 await size(390,844);await tap('#mode-robot');await until(async()=>evaluate(a,'backendEngineReady'),'bot ready');await tap('#start-match-btn');await pause(200);
 assert.equal(await evaluate(a,"document.querySelector('#mobile-top-clock .clock-box').id"),'bot-clock-box');
 for(const [w,h] of [[390,844],[768,1024],[1440,900]]){await size(w,h);await shot('game-'+w);}
 await size(390,844);await tap('#board .square-e2');assert.equal(await evaluate(a,'selectedSquare'),'e2');
 await size(430,900);assert.equal(await evaluate(a,"document.querySelectorAll('#board .legal-move').length>0"),true);
 await tap('#board .square-e4');await until(async()=>evaluate(a,'game.history().length>=2'),'touch move and actual bot reply');
 assert.equal(await evaluate(a,"document.querySelectorAll('#board [role=button][data-square]').length"),64);
 assert.equal(await evaluate(a,"document.querySelector('#board .square-e4').getAttribute('aria-label')"),'e4, White pawn');
 await evaluate(a,"document.querySelector('#board .square-g1').focus()");
 for(const [key,code] of [['Enter',13],['ArrowUp',38],['ArrowUp',38],['ArrowLeft',37],['Enter',13]]){
  await command('Input.dispatchKeyEvent',{type:'keyDown',key,windowsVirtualKeyCode:code},a);
  await command('Input.dispatchKeyEvent',{type:'keyUp',key,windowsVirtualKeyCode:code},a);
 }
 await until(async()=>evaluate(a,"game.history().length>=4 && game.get('f3')?.type==='n'"),'keyboard knight move and actual bot reply');
 assert.equal(await evaluate(a,"document.querySelectorAll('#board .square-55d63[tabindex=\"0\"]').length"),1);
 await evaluate(a,"document.getElementById('quit-match-btn').click();document.getElementById('confirm-quit-btn').click()");
 await until(async()=>evaluate(a,'reviewCompleted && gameReview!==null'),'native result',60000);
 for(const [w,h] of [[320,568],[390,844],[768,1024],[1440,900]]){await size(w,h);await shot('result-'+w);assert.equal(await evaluate(a,'document.documentElement.scrollWidth<=innerWidth'),true);}
 await evaluate(a,"document.getElementById('open-review-btn').click();window.mobileReport=JSON.stringify(gameReview);window.mobileFen=board.fen();window.mobileRequests=0;const oldEmit=socket.emit.bind(socket);socket.emit=function(name,...args){if(name==='chess:request-review')window.mobileRequests++;return oldEmit(name,...args)}");
 const rows=[];
 for(const [w,h] of [[320,568],[360,800],[390,844],[430,932],[480,900],[600,960],[768,1024],[820,1180],[844,390],[1024,768],[1440,900]]){
  await size(w,h);await evaluate(a,"document.getElementById('review-screen').scrollTop=0;MobileChess.select('moves')");await pause(120);
  const g=await evaluate(a,"(()=>{const r=document.querySelector('#board .board-b72b1').getBoundingClientRect(),wrap=document.querySelector('.board-wrapper').getBoundingClientRect();return {w:r.width,h:r.height,bottom:r.bottom,hostBottom:wrap.bottom,squares:document.querySelectorAll('#board .square-55d63').length,coords:document.querySelectorAll('#board .notation-322f9').length,pageOverflow:document.documentElement.scrollWidth>innerWidth}})()");
  assert.equal(g.squares,64);assert.equal(g.coords,16);assert.ok(Math.abs(g.w-g.h)<1);assert.ok(g.bottom<=g.hostBottom+1);assert.equal(g.pageOverflow,false);rows.push({width:w,height:h,...g});await shot('review-moves-'+w);
  if([390,768,1440].includes(w))for(const tab of ['guru','statistics']){await evaluate(a,`document.getElementById('tab-${tab}').click()`);if(w<901)assert.equal(await evaluate(a,`getComputedStyle(document.getElementById('${tab==='guru'?'chess-guru':'review-statistics'}')).display!=='none'`),true);await shot('review-'+tab+'-'+w);}
 }
 await size(390,844);await evaluate(a,"MobileChess.select('guru');window.beforeTabFen=board.fen();document.getElementById('tab-moves').click();document.getElementById('tab-statistics').click()");
 assert.equal(await evaluate(a,'board.fen()===beforeTabFen && JSON.stringify(gameReview)===mobileReport && mobileRequests===0'),true);
 await evaluate(a,"document.querySelector('#review-screen [data-open-studio]').click()");await shot('studio-390');await evaluate(a,"document.querySelector('.studio-close').click()");
 await evaluate(a,"document.getElementById('review-back-btn').click();document.getElementById('mode-custom').click();document.getElementById('create-room-btn').click()");await until(async()=>evaluate(a,'currentRoomCode.length===10'),'room created');await shot('room-lobby-390');
 const code=await evaluate(a,'currentRoomCode');const {targetId}=await command('Target.createTarget',{url:'about:blank',newWindow:true});const {sessionId:b}=await command('Target.attachToTarget',{targetId,flatten:true});await command('Runtime.enable',{},b);await command('Page.navigate',{url:origin+'/chess/index.html'},b);
 await until(async()=>evaluate(b,"(()=>{try{return socket.connected&&typeof MobileChess!=='undefined'}catch{return false}})()"),'guest connected');
 await evaluate(b,`document.getElementById('mode-custom').click();document.getElementById('room-code-input').value='${code}';document.getElementById('join-room-btn').click()`);
 await until(async()=>evaluate(a,"!document.getElementById('start-room-match-btn').disabled"),'guest joined');await evaluate(a,"document.getElementById('start-room-match-btn').click()");await until(async()=>evaluate(a,'matchStarted'),'multiplayer started');await pause(200);await shot('multiplayer-390');
 assert.equal(await evaluate(a,"document.querySelector('#mobile-bottom-clock .clock-box').id"),'player-clock-box');
 await evaluate(a,"ChessAppearance.update('orientation','black')");await pause(150);assert.equal(await evaluate(a,"document.querySelector('#mobile-top-clock .clock-box').id"),'player-clock-box');
 await command('Target.closeTarget',{targetId});
 await command('Page.navigate',{url:origin+'/index.html'},a);await until(async()=>evaluate(a,"document.querySelector('.welcome')!==null"),'landing');
 for(const [w,h] of [[390,844],[768,1024],[1440,900]]){await size(w,h);await shot('landing-'+w);}
 await command('Page.navigate',{url:origin+'/chess/index.html'},a);await until(async()=>evaluate(a,"typeof MobileChess!=='undefined' && typeof board!=='undefined'"),'promotion page');
 await size(390,844);await evaluate(a,"document.getElementById('mode-robot').click();game=new Chess('7k/P7/8/8/8/8/8/4K3 w - - 0 1');board.position(game.fen(),false);matchStarted=true;handlePlayerMove=function(){};");
 await pause(150);await tap('#board .square-a7');await tap('#board .square-a8');
 assert.equal(await evaluate(a,"document.getElementById('promotion-picker').open"),true);await shot('promotion-390');await tap('#promotion-picker button[value=n]');
 await until(async()=>evaluate(a,"game.get('a8')?.type==='n'"),'underpromotion');
 fs.writeFileSync(path.join(folder,'results.json'),JSON.stringify({passed:true,touch:'CDP touchscreen taps, e2-e4 and native bot reply',multiplayer:'Two connected pages, start and oriented live clock rails',wholeGameRequestsDuringTabs:0,measurements:rows},null,2));console.log('Mobile checks passed',rows);
};
