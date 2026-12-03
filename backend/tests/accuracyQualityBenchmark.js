const fs=require('node:fs'),path=require('node:path'),{Chess}=require('chess.js');
const {fixtures}=require('./optimizationFixtures');
const {AnalysisPool,liveSettings}=require('../utils/analysisPool');
const {NativeAnalysisEngine}=require('../utils/nativeAnalysisEngine');
const {prepare,buildReview}=require('../utils/stockfishReviewer');
const {experimentalQuality}=require('../utils/experimentalQuality');
function san(name,moves,initialFen){const g=new Chess(initialFen),history=moves.split(' ').map(s=>{const before=g.fen(),m=g.move(s);return {before,after:g.fen(),san:m.san,color:m.color,uci:m.from+m.to+(m.promotion||'')};});return {name,history,initialFen:g.header?history[0].before:initialFen};}
const cases=[{name:'Beginner proxy: random legal play with repeated losses',history:fixtures[0].history.slice(0,64)},
  san('Intermediate proxy: coherent club opening (constructed)','e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6 c3 O-O h3 Nb8 d4 Nbd7'),
  {...fixtures[1],name:'Advanced human tactical play: Opera Game'},
  san('Missed mate in one (constructed)','Qe7 Kg8','7k/5Q2/6K1/8/8/8/8/8 w - - 0 1'),
  {name:'Prolonged losing-position continuation (constructed start)',history:fixtures[0].history.slice(40,64),initialFen:fixtures[0].history[40].before},
  san('Already queen down: repeated further material losses (constructed)','Nf3 e5 Ng5 Qxg5 Nc3 a6 Nb5 axb5 d3 d5 e4 Qxg2','rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNB1KBNR w KQkq - 0 1')];
for(const rated of require('./ratedQualityFixtures.json')) cases.push({...san(rated.name,rated.sans),sample:rated});
const folder=path.resolve(__dirname,'../../.qa/accuracy-quality');fs.mkdirSync(folder,{recursive:true});
const output=path.resolve(__dirname,'../accuracy-quality-benchmarks.json');
async function evaluate(prepared,nodes){const settings=liveSettings({ANALYSIS_NODES:String(nodes),ANALYSIS_TIMEOUT_MS:'120000'}),pool=new AnalysisPool({settings,workers:4,engineFactory:()=>new NativeAnalysisEngine(settings)});
  const {createHash}=require('node:crypto');
  const binary=fs.readFileSync(process.env.STOCKFISH_ANALYSIS_PATH||path.resolve(__dirname,'../engines/stockfish/stockfish.exe'));
  const key=createHash('sha256').update(binary).update(JSON.stringify([prepared.initialFen,prepared.history.map(m=>m.uci),settings])).digest('hex');
  const cacheFile=path.join(folder,`positions-${key}.json`),completed=fs.existsSync(cacheFile)?JSON.parse(fs.readFileSync(cacheFile)):[];
  const resumedPositions=completed.filter(Boolean).length;
  try{const t=performance.now();await pool.warm();const startupMs=performance.now()-t,start=performance.now();
    const evaluations=await Promise.all(prepared.positions.map((p,i)=>p.terminal||completed[i]||pool.run({initialFen:prepared.initialFen,fen:p.fen,moves:prepared.history.slice(0,i).map(m=>m.uci)}).then(value=>{
      completed[i]=value;fs.writeFileSync(cacheFile+'.tmp',JSON.stringify(completed));fs.renameSync(cacheFile+'.tmp',cacheFile);return value;
    }).catch(error=>{
      if(error.message!=='Analysis engine closed.')fs.appendFileSync(path.join(folder,'failures.jsonl'),JSON.stringify({nodes,index:i,fen:p.fen,error:error.message})+'\n');throw error;})));
    return {report:buildReview(prepared,evaluations,settings,pool.version),startupMs,analysisMs:performance.now()-start,searches:pool.metrics.searches,resumedPositions};
  }finally{pool.close();}}
(async()=>{
 const results=fs.existsSync(output)?JSON.parse(fs.readFileSync(output)):{method:'One fresh clear-hash four-worker trial per budget/case. Skill-level proxies are not Elo-calibrated human cohorts. Finite 3.2M reference, not ground truth.',cases:[]};
 for(let n=0;n<cases.length;n++){
  const c=cases[n],prepared=prepare(c.history,c.initialFen);console.log('COMPARE',c.name);
  if(results.cases.some(r=>r.name===c.name))continue;
  const file=path.join(folder,`case-${n}.json`),cached=fs.existsSync(file)?JSON.parse(fs.readFileSync(file)):null;
  const standard=cached?.standard||await evaluate(prepared,800000),reference=cached?.reference||await evaluate(prepared,3200000);
  fs.writeFileSync(file,JSON.stringify({fixture:c,standard,reference},null,2));
  const diagnostic=experimentalQuality(reference.report),verified=new Map();
  const verificationErrors=[];
  const pool=new AnalysisPool({settings:liveSettings({}),workers:1});
  try{
   const rank=m=>(m.missedMateInOne||m.missedMate?100000:0)+(reference.report.moves[m.index].accuracy>=99?50000:0)+(m.cpLoss||0);
   const candidates=diagnostic.moves.filter(m=>m.cpLoss>=200||m.missedMate||m.missedMateInOne||m.allowedMate).sort((a,b)=>rank(b)-rank(a)).slice(0,6);
   for(const m of candidates){const i=m.index,before=reference.report.evaluations[i],move=c.history[i];if(!before.bestMove||before.bestMove===move.uci)continue;
    const context={initialFen:prepared.initialFen,fen:prepared.positions[i].fen,moves:prepared.history.slice(0,i).map(m=>m.uci)};
    console.log('VERIFY',c.name,i,before.bestMove,move.uci);
    try{const best=await pool.run(context,{critical:true,searchMove:before.bestMove}),played=await pool.run(context,{critical:true,searchMove:move.uci});verified.set(i,{best,played});}
    catch(error){verificationErrors.push({index:i,candidateBest:before.bestMove,played:move.uci,error:error.message});}
   }
  }finally{pool.close();}
  const experimental=experimentalQuality(reference.report,verified),a=standard.report,b=reference.report;
  const record={name:c.name,plies:c.history.length,verificationErrors,standardMs:standard.analysisMs,referenceMs:reference.analysisMs,
   standardAccuracy:[a.whiteAccuracy,a.blackAccuracy],referenceAccuracy:[b.whiteAccuracy,b.blackAccuracy],
   whiteDelta:a.whiteAccuracy-b.whiteAccuracy,blackDelta:a.blackAccuracy-b.blackAccuracy,
   classificationAgreement:a.moves.filter((m,i)=>m.classification===b.moves[i].classification).length/a.moves.length,
   significantDisagreements:a.moves.filter((m,i)=>m.classification!==b.moves[i].classification&&[m.classification,b.moves[i].classification].some(c=>['Mistake','Blunder'].includes(c))).length,
   saturationLosses:diagnostic.moves.filter((m,i)=>m.cpLoss>=200&&b.moves[i].accuracy>=99).length,
   apparentImprovements:diagnostic.moves.filter(m=>m.rawDeltaCp!==null&&m.rawDeltaCp < -100).length,experimental:experimental.summary,
   standardSearches:standard.searches,referenceSearches:reference.searches};
  fs.writeFileSync(path.join(folder,`case-${n}.json`),JSON.stringify({fixture:c,standard,reference,experimental},null,2));
  results.cases.push(record);fs.writeFileSync(output,JSON.stringify(results,null,2));console.log(JSON.stringify(record));
 }
})().catch(e=>{console.error(e);process.exitCode=1});
