const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {monitorEventLoopDelay} = require('node:perf_hooks');
const {corpus,history} = require('./accuracyRegressionCorpus');
const {AnalysisPool,liveSettings} = require('../utils/analysisPool');
const {LiveAnalysisService} = require('../utils/liveAnalysisService');
const {analysisIdentity} = require('../utils/engineIdentity');
const {prepare,buildReview} = require('../utils/stockfishReviewer');
const Guru = require('../../frontend/chess/guru-engine')(require('chess.js').Chess);
const folder=path.resolve(__dirname,'../../.qa/momentic');fs.mkdirSync(folder,{recursive:true});
const standardNodes=Number(process.env.BENCHMARK_STANDARD_NODES || 800000),referenceNodes=Number(process.env.BENCHMARK_REFERENCE_NODES || standardNodes*4);
const cases=[...corpus];
if(process.env.ACCURACY_DATASET) {
  const data=JSON.parse(fs.readFileSync(path.resolve(process.env.ACCURACY_DATASET),'utf8'));
  if(!data.license || !data.source || !Array.isArray(data.games)) throw Error('External datasets require license, source and games metadata.');
  for(const g of data.games) cases.push({name:g.name,initialFen:g.initialFen,history:history(g.sans,g.initialFen),external:true});
}
function statistics(values) {
  const sorted=[...values].sort((a,b)=>a-b),absolute=values.map(Math.abs).sort((a,b)=>a-b);
  const at=(a,q)=>a.length?a[Math.min(a.length-1,Math.ceil(q*a.length)-1)]:null;
  return {samples:values.length,meanAbsolute:values.length?absolute.reduce((a,b)=>a+b,0)/values.length:null,
    medianAbsolute:at(absolute,.5),p95Absolute:at(absolute,.95),maximumAbsolute:absolute.at(-1)??null,
    signedBias:values.length?values.reduce((a,b)=>a+b,0)/values.length:null,minimum:sorted[0]??null,maximum:sorted.at(-1)??null};
}
function resources(pool) {
  if(process.platform!=='win32') return {available:false};
  const ids=pool.slots.map(s=>s.engine?.child?.pid).filter(Boolean);
  if(!ids.length)return {available:false};
  try {
    const output=execFileSync('powershell.exe',['-NoProfile','-Command',`Get-Process -Id ${ids.join(',')} | Select-Object Id,@{n='cpuMs';e={$_.TotalProcessorTime.TotalMilliseconds}},WorkingSet64 | ConvertTo-Json -Compress`],{windowsHide:true,encoding:'utf8',timeout:10000});
    const raw=JSON.parse(output),workers=Array.isArray(raw)?raw:[raw];
    return {available:true,cpuMs:workers.reduce((n,p)=>n+p.cpuMs,0),workingSetBytes:workers.reduce((n,p)=>n+p.WorkingSet64,0),workers};
  }catch{return {available:false};}
}
async function batch(nodes,mode) {
  const settings=liveSettings({ANALYSIS_NODES:String(nodes),ANALYSIS_TIMEOUT_MS:'60000'}),pool=new AnalysisPool({settings});
  const identity=analysisIdentity(settings,pool.slots.length,{positionCache:false,retainHash:settings.retainHash,mode});
  const records=[];
  try {
    const startup=performance.now();await pool.warm();const startupMs=performance.now()-startup;
    for(const c of cases) {
      const prepared=prepare(c.history,c.initialFen),t=performance.now();
      const evaluations=await Promise.all(prepared.positions.map((p,i)=>p.terminal||pool.run({initialFen:prepared.initialFen,fen:p.fen,moves:prepared.history.slice(0,i).map(m=>m.uci)})));
      const elapsedMs=performance.now()-t,report=buildReview(prepared,evaluations,settings,pool.version);
      const cacheIdentity={initialFen:prepared.initialFen,moves:prepared.history.map(m=>m.uci),...identity};
      records.push({name:c.name,elapsedMs,cacheIdentity,report});
      console.log(mode,c.name,Math.round(elapsedMs)+'ms');
    }
    return {identity,startupMs,records,resourceSnapshot:resources(pool)};
  }finally{pool.close();}
}
async function latency() {
  const settings=liveSettings({ANALYSIS_NODES:String(standardNodes),ANALYSIS_TIMEOUT_MS:'60000'}),pool=new AnalysisPool({settings}),service=new LiveAnalysisService({settings,pool});
  const short=cases.find(c=>c.name==='Resignation preserves partial history'),other=cases.find(c=>c.name==='Timeout preserves partial history');
  const lag=monitorEventLoopDelay({resolution:10});
  try {
    const t=performance.now();await service.request(short.history,{initialFen:short.initialFen});const coldMs=performance.now()-t;
    const w=performance.now();await service.request(short.history,{initialFen:short.initialFen});const warmMs=performance.now()-w;
    const before=resources(pool);lag.enable();const c=performance.now();
    await Promise.all([service.request(short.history),service.request(other.history)]);const concurrentMs=performance.now()-c;lag.disable();const after=resources(pool);
    return {coldMs,warmMs,concurrentMs,eventLoopP99Ms:lag.percentile(99)/1e6,before,after,
      childCpuMs:before.available&&after.available?after.cpuMs-before.cpuMs:null,
      memory:'Sum of worker working sets at the sampled instants; not a peak or unique physical memory measurement.',
      requests:'Two independent review sessions, one already cached; subscriber isolation is covered separately by regression tests.'};
  }finally{service.close();}
}
async function refinement(standard) {
  const settings=liveSettings({ANALYSIS_NODES:String(standardNodes),ANALYSIS_TIMEOUT_MS:'60000'}),pool=new AnalysisPool({settings,workers:1});
  const candidates=standard.records.flatMap(record=>record.report.moves.map((move,index)=>({record,move,index})))
    .filter(c=>c.move.bestMove && c.move.bestMove!==c.move.uci)
    .sort((a,b)=>{const priority=c=>(c.move.analysis.before.score.type==='cp' && c.move.evalBefore<=-800?10000:0)+Math.abs(c.move.evalBefore);return priority(b)-priority(a);}).slice(0,2);
  const results=[];
  try {
    await pool.warm();
    for(const {record,move,index} of candidates) {
      const context={initialFen:record.report.initialFen,fen:move.before,moves:record.report.moves.slice(0,index).map(m=>m.uci)},start=performance.now();
      const best=await pool.run(context,{critical:true,searchMove:move.bestMove});
      const played=await pool.run(context,{critical:true,searchMove:move.uci});
      results.push({name:record.name,index,elapsedMs:performance.now()-start,best,played});
    }
    return {enabledByDefault:false,maximumMovesPerGame:2,results,
      conclusion:'Resource-bounded experiment only. These finite same-root comparisons do not validate a new scoring model or justify enabling background refinement by default.'};
  }finally{pool.close();}
}
(async()=>{
  const standard=await batch(standardNodes,'standard'),reference=await batch(referenceNodes,'finite-reference');
  const perMove=[],perGame=[],confusion={},recommended={agree:0,total:0},warnings={};
  for(let i=0;i<cases.length;i++) {
    const a=standard.records[i].report,b=reference.records[i].report;
    for(const color of ['white','black']) if(Number.isFinite(a[color+'Accuracy'])&&Number.isFinite(b[color+'Accuracy'])) perGame.push({name:cases[i].name,color,difference:a[color+'Accuracy']-b[color+'Accuracy']});
    for(let j=0;j<a.moves.length;j++) {
      const x=a.moves[j],y=b.moves[j],key=x.classification+' -> '+y.classification;
      confusion[key]=(confusion[key]||0)+1;
      if(x.bestMove&&y.bestMove){recommended.total++;if(x.bestMove===y.bestMove)recommended.agree++;}
      perMove.push({name:cases[i].name,index:j,accuracyDifference:x.accuracy-y.accuracy,standard:x.classification,reference:y.classification,recommendedAgreement:x.bestMove===y.bestMove});
    }
    const label=cases[i].tactical;
    if(label) {
      const kinds=Guru.facts(a.moves[0]).map(f=>f.kind);
      for(const [kind,field] of [['missed-mate','missedMate'],['faster-mate','fasterMate']]) {
        if(typeof label[field]!=='boolean')continue;
        const counts=warnings[kind]||={tp:0,fp:0,tn:0,fn:0};
        counts[kinds.includes(kind)?label[field]?'tp':'fp':label[field]?'fn':'tn']++;
      }
    }
  }
  for(const values of Object.values(warnings)) {
    values.precision=values.tp+values.fp?values.tp/(values.tp+values.fp):null;
    values.recall=values.tp+values.fn?values.tp/(values.tp+values.fn):null;
  }
  const result={method:'Constructed deterministic smoke corpus. Agreement with a deeper finite search is not absolute correctness. No thresholds are fitted.',
    productionStrength:standardNodes===800000&&referenceNodes===3200000,externalDatasetIncluded:Boolean(process.env.ACCURACY_DATASET),
    standard,reference,recommendedMoveAgreement:{...recommended,ratio:recommended.total?recommended.agree/recommended.total:null},
    categoryAgreement:perMove.filter(m=>m.standard===m.reference).length/perMove.length,confusion,
    perMoveDifferences:statistics(perMove.map(m=>m.accuracyDifference)),perGameDifferences:statistics(perGame.map(m=>m.difference)),
    perMove,perGame,tacticalWarnings:warnings,latency:await latency(),refinement:await refinement(standard),
    limitations:['Smoke corpus is deliberately small and is not a held-out rated cohort.','Material-line and opportunity-line feedback has no independent annotated precision/recall dataset.','Browser end-to-end paint latency is measured by the separate browser suite.']};
  fs.writeFileSync(path.join(folder,'accuracy-quality-benchmark.json'),JSON.stringify(result,null,2));
  console.log(JSON.stringify({productionStrength:result.productionStrength,recommendedMoveAgreement:result.recommendedMoveAgreement,categoryAgreement:result.categoryAgreement,perMove:result.perMoveDifferences,perGame:result.perGameDifferences,tacticalWarnings:warnings,latency:result.latency},null,2));
})().catch(error=>{console.error(error);process.exitCode=1;});
