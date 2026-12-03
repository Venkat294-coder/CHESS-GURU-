const {test} = require('node:test');
const assert = require('node:assert/strict');
const {Chess} = require('chess.js');
const Guru = require('../../frontend/chess/guru-engine')(Chess);
const {compareScores,verifyPractice} = require('./guruPractice');
function move(fen,san,best) {
  const g = new Chess(fen), before=g.fen(), m=g.move(san);
  return {before,fenBefore:before,after:g.fen(),fenAfter:g.fen(),san:m.san,uci:m.from+m.to+(m.promotion||''),color:m.color,
    bestMove:best || m.from+m.to+(m.promotion||''),bestMoveSan:san,classification:'Mistake',accuracy:70,
    evaluation:{before:{type:'cp',value:120},after:{type:'cp',value:-200}},analysis:{before:{pv:[]},after:{pv:[]}}};
}
const kinds = m => Guru.facts(m).map(f=>f.kind);
test('Guru verifies development, centre control, captures, castling and promotion',()=>{
  assert.ok(kinds(move(undefined,'Nf3')).includes('development'));
  assert.ok(kinds(move(undefined,'e4')).includes('centre'));
  assert.ok(kinds(move('4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 1','exd5')).includes('capture'));
  assert.ok(kinds(move('4k3/8/8/8/8/8/8/4K2R w K - 0 1','O-O')).includes('castling'));
  assert.ok(kinds(move('7k/P7/8/8/8/8/8/4K3 w - - 0 1','a8=Q+')).includes('promotion'));
});
test('Guru verifies forks, absolute pins, king skewers and discovered attacks',()=>{
  assert.ok(kinds(move('8/8/4k3/1q6/8/8/2N5/K7 w - - 0 1','Nd4')).includes('fork'));
  assert.ok(kinds(move('4k3/4r3/8/8/8/8/8/K2R4 w - - 0 1','Rd1e1')).includes('pin'));
  assert.ok(kinds(move('4r3/4k3/8/8/8/8/8/K2R4 w - - 0 1','Rd1e1+')).includes('skewer'));
  assert.ok(kinds(move('4q2k/8/8/8/8/8/4B3/K3R3 w - - 0 1','Bd3')).includes('discovered'));
});
test('Guru verifies missed mate and answers to checks without inventing hanging-piece wins',()=>{
  assert.ok(kinds(move('7k/8/5KQ1/8/8/8/8/8 w - - 0 1','Qg5')).includes('missed-mate'));
  assert.ok(kinds(move('4k3/8/8/8/8/8/4r3/4K3 w - - 0 1','Kxe2')).includes('defence'));
  const m=move('4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 1','exd5');
  assert.ok(!kinds(m).includes('unrecaptured'));
});
test('Guru validates and truncates principal variations at the first illegal move',()=>{
  const m=move(undefined,'d4','e2e4');m.analysis.before.pv=['e2e4','e7e5','g1f3','a1a8','b8c6'];
  assert.equal(Guru.continuation(m).length,4);
  m.analysis.before.pv=['d2d4','d7d5'];assert.equal(Guru.continuation(m).length,2);
  m.bestMove='a1a8';assert.equal(Guru.continuation(m).length,1);
});
test('Guru reports only legal cached capture consequences and exchanges',()=>{
  const loose=move('3r2k1/8/8/8/3Q4/8/8/6K1 w - - 0 1','Qd5+');
  loose.analysis.after.pv=['d8d5','g1f2'];
  assert.ok(kinds(loose).includes('unrecaptured'));assert.ok(kinds(loose).includes('material-line'));
  loose.analysis.after.pv=['a8a1'];assert.ok(!kinds(loose).includes('unrecaptured'));
  const exchange=move('3q2k1/8/8/3p4/4P3/8/8/6K1 w - - 0 1','exd5');
  exchange.analysis.after.pv=['d8d5'];assert.ok(kinds(exchange).includes('exchange'));
});
test('Guru normalizes Black explanations, discloses saturation and never rewards high accuracy alone',()=>{
  const m=move('4k3/8/8/8/8/8/8/4K2R b - - 0 1','Kd7');
  m.evaluation={before:{type:'cp',value:-900},after:{type:'cp',value:-500}};m.accuracy=100;
  const explanation=Guru.explain(m);assert.match(explanation.text,/falls by 4.00/);assert.match(explanation.text,/one-sided/);
});
test('practice accepts equivalent same-root CP and mate alternatives for both colors',()=>{
  const cp=value=>({score:{type:'cp',value}}), mate=value=>({score:{type:'mate',value}});
  assert.equal(compareScores(cp(100),cp(80),'w').accepted,true);
  assert.equal(compareScores(cp(100),cp(40),'w').accepted,false);
  assert.equal(compareScores(cp(-100),cp(-80),'b').accepted,true);
  assert.equal(compareScores(cp(-100),cp(-40),'b').accepted,false);
  assert.equal(compareScores(mate(3),mate(5),'w').accepted,true);
  assert.equal(compareScores(mate(-3),mate(-5),'b').accepted,true);
  assert.equal(compareScores(mate(-3),mate(-5),'w').accepted,true);
  assert.equal(compareScores(mate(3),cp(900),'w').accepted,false);
});
test('practice is legal, history-aware, isolated, cached and only searches selected roots',async()=>{
  const m=move(undefined,'d4','e2e4'), report={initialFen:m.before,moves:[m]}, snapshot=JSON.stringify(report), calls=[];
  const service={settings:{nodes:800000},pool:{paused:false},practicePool:{setPaused(){},async run(position,options){calls.push({position,options});return {score:{type:'cp',value:options.searchMove==='e2e4'?100:90}};}}};
  assert.equal((await verifyPractice(service,report,0,'e2e4')).method,'cached-recommendation');assert.equal(calls.length,0);
  assert.equal((await verifyPractice(service,report,0,'g1f3')).accepted,true);assert.equal(calls.length,2);
  assert.equal(calls[0].position.initialFen,m.before);assert.deepEqual(calls[0].position.moves,[]);
  await verifyPractice(service,report,0,'g1f3');assert.equal(calls.length,2);assert.equal(JSON.stringify(report),snapshot);
  await assert.rejects(verifyPractice(service,report,0,'a1a8'),/legal/);
  await assert.rejects(verifyPractice(service,report,-1,'e2e4'),/selected/);
});

