const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {gameAccuracy,winPercent,scoreToCentipawns}=require('../utils/chessAccuracy');
const root=path.resolve(__dirname,'../../.qa/accuracy-quality');
const rows=[];const start=performance.now();
function arithmetic(report){return ['w','b'].map(c=>{const a=report.moves.filter(m=>m.color===c).map(m=>Math.max(0,Math.min(100,103.1668*Math.exp(-.04354*Math.max(0,m.winLoss))-3.1669)));return a.length?a.reduce((s,x)=>s+x,0)/a.length:null;});}
for(let i=0;i<9;i++){
 const data=JSON.parse(fs.readFileSync(path.join(root,`case-${i}.json`)));const a=data.standard.report,b=data.reference.report;
 assert.equal(a.moves.length,b.moves.length);assert.deepEqual(a.moves.map(m=>m.uci),b.moves.map(m=>m.uci));
 for(const r of [a,b]){const recompute=gameAccuracy(r.evaluations.map(e=>winPercent(scoreToCentipawns(e.score))),r.moves.map(m=>m.color));assert.ok(Math.abs(recompute.w-r.whiteAccuracy)<1e-9);assert.ok(Math.abs(recompute.b-r.blackAccuracy)<1e-9);}
 const ca=arithmetic(a),cb=arithmetic(b);
 rows.push({name:data.fixture.name,plies:a.moves.length,official800K:[a.whiteAccuracy,a.blackAccuracy],official3200K:[b.whiteAccuracy,b.blackAccuracy],arithmetic800K:ca,arithmetic3200K:cb,officialDepthDelta:[a.whiteAccuracy-b.whiteAccuracy,a.blackAccuracy-b.blackAccuracy],arithmeticDepthDelta:ca.map((x,i)=>x-cb[i]),arithmeticVsOfficial:ca.map((x,i)=>x-[a.whiteAccuracy,a.blackAccuracy][i]),classificationAgreement:a.moves.filter((m,j)=>m.classification===b.moves[j].classification).length/a.moves.length,largeLossHighAccuracy:a.moves.filter(m=>m.evaluation.before.type==='cp'&&m.evaluation.after.type==='cp'&&(m.color==='w'?1:-1)*(m.evaluation.before.value-m.evaluation.after.value)>=200&&m.accuracy>=99).length});
}
const flat=key=>rows.flatMap(r=>r[key]).map(Math.abs);
const stat=a=>({mean:a.reduce((s,x)=>s+x,0)/a.length,max:Math.max(...a)});
const output={method:'Independent arithmetic aggregation/rounded move transform comparison using identical cached evaluations. Not execution of upstream code. Reference searches are existing uniform 3.2M results, not fresh searches or professional ground truth.',cases:rows,plies:rows.reduce((s,r)=>s+r.plies,0),officialDepthDifference:stat(flat('officialDepthDelta')),arithmeticDepthDifference:stat(flat('arithmeticDepthDelta')),arithmeticVsOfficial:stat(flat('arithmeticVsOfficial')),calculationMs:performance.now()-start,engineSearches:0};
fs.writeFileSync(path.resolve(__dirname,'../professional-analysis-benchmarks.json'),JSON.stringify(output,null,2));console.log(JSON.stringify(output,null,2));
