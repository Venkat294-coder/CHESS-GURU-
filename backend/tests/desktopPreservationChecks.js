const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
module.exports=async function({a,evaluate,command,until,pause,folder,origin,baseline,allowAnalysisChanges=false}) {
 const app=require('../server').app;
 const source=baseline || path.resolve(__dirname,'../../.qa/mobile-before/frontend');
 app.get('/before-mobile/chess/index.html',(req,res)=>res.type('html').send(fs.readFileSync(path.join(source,'chess/index.html'),'utf8').replace('https://code.jquery.com/jquery-3.5.1.min.js','/vendor/jquery-3.7.1.min.js').replace('https://unpkg.com/@chrisoakman/chessboardjs@1.0.0/dist/chessboard-1.0.0.min.js','/vendor/chessboard-1.0.0.min.js').replace('https://unpkg.com/@chrisoakman/chessboardjs@1.0.0/dist/chessboard-1.0.0.min.css','/vendor/chessboard-1.0.0.min.css').replace('https://cdnjs.cloudflare.com/ajax/libs/chess.js/0.10.3/chess.min.js','/vendor/chess-0.10.3.min.js').replace('https://cdn.socket.io/4.7.5/socket.io.min.js','/socket.io/socket.io.min.js')));
 app.use('/before-mobile/vendor',require('express').static(path.resolve(__dirname,'../../frontend/vendor')));
 app.use('/before-mobile',require('express').static(source));const beforeOrigin=origin+'/before-mobile';
 const {targetId}=await command('Target.createTarget',{url:'about:blank',newWindow:true});
 const {sessionId:b}=await command('Target.attachToTarget',{targetId,flatten:true});await command('Runtime.enable',{},b);await command('Page.navigate',{url:beforeOrigin+'/chess/index.html'},b);
 await until(async()=>evaluate(b,"(()=>{try{return socket.connected&&typeof GuruUI!=='undefined'&&typeof gameMode==='string'}catch{return false}})()"),'baseline page');
 await evaluate(a,"document.getElementById('mode-robot').click();document.getElementById('start-match-btn').click();for(const san of ['f3','e5','g4','Qh4#'])game.move(san);finishGame()");
 await until(async()=>evaluate(a,'reviewCompleted&&gameReview!==null'),'genuine screenshot fixture',60000);
 const report=await evaluate(a,'gameReview');
 const images=[], geometry={};
 for(const [w,h] of [[1024,768],[1440,900]]){
  for(const [session,label] of [[b,'before'],[a,'after']]){
   await command('Emulation.setDeviceMetricsOverride',{width:w,height:h,deviceScaleFactor:1,mobile:false},session);
   await evaluate(session,`gameMode='robot';initialGameFen=${JSON.stringify(report.initialFen)};gameReview=${JSON.stringify(report)};reviewCompleted=true;gameEndHandled=true;hideEndGame();document.getElementById('show-result-btn').hidden=true;document.activeElement.blur();showScreen('modes-screen')`);await pause(500);
   for(const screen of ['modes','game','result','review']){
    if(screen==='game')await evaluate(session,"returnBoardToGame();document.getElementById('mode-robot').click();board.position('start',false)");
    if(screen==='result')await evaluate(session,`completeGameReview(${JSON.stringify(report)});document.getElementById('endgame-title').textContent='Black wins!';document.getElementById('endgame-reason').textContent='Checkmate';document.getElementById('endgame-overlay').hidden=false`);
    if(screen==='review')await evaluate(session,"document.getElementById('open-review-btn').click();document.activeElement.blur()");
    await pause(400);await until(async()=>evaluate(session,"[...document.querySelectorAll('#board img')].every(i=>i.complete&&i.naturalWidth>0)"),'desktop piece images');
    const {data}=await command('Page.captureScreenshot',{format:'png'},session);
    geometry[`${label}-${screen}-${w}`]=await evaluate(session,"[...document.querySelectorAll('h1,h2,.mode-card,.game-control-panel,.board-wrapper,.review-controls,.accuracy-card,.endgame-dialog,.studio-open,.hub-link')].filter(e=>e.getClientRects().length).map(e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return {tag:e.tagName,id:e.id,cls:e.className,x:r.x,y:r.y,w:r.width,h:r.height,font:s.fontFamily,size:s.fontSize,weight:s.fontWeight,color:s.color,background:s.backgroundColor,padding:s.padding,gap:s.gap}})");
    const file=`${label}-${screen}-${w}.png`;fs.writeFileSync(path.join(folder,file),Buffer.from(data,'base64'));images.push(file);
   }
  }
 }
 const differences=[];
 for(const file of images.filter(f=>f.startsWith('before-'))){
  const x='data:image/png;base64,'+fs.readFileSync(path.join(folder,file)).toString('base64'),y='data:image/png;base64,'+fs.readFileSync(path.join(folder,file.replace('before-','after-'))).toString('base64');
  const changed=await evaluate(a,`(async()=>{const load=src=>new Promise(resolve=>{const i=new Image();i.onload=()=>resolve(i);i.src=src});const [x,y]=await Promise.all([load(${JSON.stringify(x)}),load(${JSON.stringify(y)})]);const c=document.createElement('canvas');c.width=x.width;c.height=x.height;const ctx=c.getContext('2d');ctx.drawImage(x,0,0);const first=ctx.getImageData(0,0,c.width,c.height).data;ctx.clearRect(0,0,c.width,c.height);ctx.drawImage(y,0,0);const second=ctx.getImageData(0,0,c.width,c.height).data;let n=0;for(let i=0;i<first.length;i+=4)if(first[i]!==second[i]||first[i+1]!==second[i+1]||first[i+2]!==second[i+2])n++;return n})()`);
  const sameGeometry=JSON.stringify(geometry[file.slice(0,-4)])===JSON.stringify(geometry[file.replace('before-','after-').slice(0,-4)]);differences.push({before:file,after:file.replace('before-','after-'),changedPixels:changed,identical:changed===0,sameGeometryAndStyles:sameGeometry});
 }
 fs.writeFileSync(path.join(folder,'comparison.json'),JSON.stringify(differences,null,2));console.log(differences);fs.writeFileSync(path.join(folder,'geometry.json'),JSON.stringify(geometry,null,2));assert.ok(differences.filter(d=>!allowAnalysisChanges || /-(modes|game)-/.test(d.before)).every(d=>d.sameGeometryAndStyles && d.changedPixels<3000),'Desktop layout/style change detected');
 await command('Target.closeTarget',{targetId});console.log('Desktop before/after screenshots captured',images.length);
};
