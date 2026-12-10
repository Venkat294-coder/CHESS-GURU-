const test=require('node:test'),assert=require('node:assert/strict');
const {Chess}=require('chess.js');
const Mate=require('../../frontend/chess/mate-evidence')(Chess);
const Guru=require('../../frontend/chess/guru-engine')(Chess);
const {corpus,mateFen,mirror}=require('../tests/accuracyRegressionCorpus');
const {prepare,buildReview}=require('./stockfishReviewer');
const {liveSettings}=require('./analysisPool');
const {regret}=require('./experimentalQuality');
const {compareScores}=require('./guruPractice');

test('public deterministic corpus preserves every move and adjudicates terminal positions',()=>{
  for(const c of corpus) {
    const prepared=prepare(c.history,c.initialFen);
    assert.equal(prepared.history.length,c.sans.length,c.name);
    assert.equal(prepared.positions.length,c.sans.length+1,c.name);
    if(/Stalemate|Insufficient|Fifty|Repetition/.test(c.name)) assert.equal(prepared.positions.at(-1).terminal?.terminal,'draw',c.name);
    if(c.termination) assert.equal(prepared.positions.at(-1).terminal,null,c.name);
  }
  const forced=corpus.find(c=>c.name==='Only legal defence');
  assert.equal(new Chess(forced.initialFen).moves().length,1);
});
test('exhaustive proofs distinguish mate in two and mate in three for both colours',()=>{
  for(const [fen,best,played] of [[mateFen,'f5f6','f5e6'],[mirror(mateFen),'f4f3','f4e3']]) {
    assert.equal(Mate.shortest(fen,best).plies,3);
    assert.equal(Mate.shortest(fen,played).plies,5);
    assert.deepEqual(Mate.shortest(fen,played,{maxPlies:3}).plies,null);
    assert.equal(Mate.shortest(fen,best,{maxNodes:1}).proven,false);
  }
});
test('adjacent UCI mate distances use one root, including losing-side comparisons',()=>{
  for(const color of ['w','b']) {
    const sign=color==='w'?1:-1,m=n=>({type:'mate',value:n*sign});
    assert.equal(Mate.rootPlies(m(2),color),3);
    assert.equal(Mate.rootPlies(m(1),color==='w'?'b':'w',1),3);
    assert.equal(regret(m(2),m(1),color).missedFasterMate,false);
    assert.equal(regret(m(2),m(2),color).missedFasterMate,true);
    assert.equal(regret(m(2),m(3),color,true).missedFasterMate,true);
    assert.equal(regret(m(-3),m(-3),color).hastenedMate,false);
    assert.equal(regret(m(-3),m(-2),color).hastenedMate,true);
    assert.equal(compareScores({score:m(2)},{score:m(3)},color).accepted,true,'ordinary winning practice accepts a slower mate');
  }
});
test('Guru faster-mate claims require legal exhaustive proof and do not change accuracy',()=>{
  for(const c of corpus.filter(c=>c.tactical?.fasterMate)) {
    const m=c.history[0],sign=m.color==='w'?1:-1;
    const move={...m,fenBefore:m.before,bestMove:c.tactical.best,bestMoveSan:m.color==='w'?'Kf6':'Kf3',accuracy:100,
      analysis:{before:{score:{type:'mate',value:sign*2}},after:{score:{type:'mate',value:sign*2}}}};
    assert.equal(Mate.faster(move).best.plies,3);
    assert.ok(Guru.facts(move).some(f=>f.kind==='faster-mate'));
    assert.equal(move.accuracy,100);
    move.analysis.after.score.value=sign;
    assert.equal(Mate.faster(move),null,'equal root distance is not slower');
  }
});
test('equivalent immediate checkmates earn Best without pretending to be the exact engine pick',()=>{
  for(const c of corpus.filter(c=>c.name.includes('equivalent'))) {
    const prepared=prepare(c.history,c.initialFen),m=prepared.history[0],game=new Chess(c.initialFen);
    const alternative=game.moves({verbose:true}).find(move=>move.san.endsWith('#')&&move.san!==m.san);
    assert.ok(alternative);
    const report=buildReview(prepared,[{score:{type:'mate',value:m.color==='w'?1:-1},bestMove:alternative.from+alternative.to},prepared.positions[1].terminal],liveSettings({}),'Stockfish 19');
    assert.equal(report.moves[0].classification,'Best');assert.equal(report.moves[0].exactEnginePick,false);assert.equal(report.moves[0].equivalentCheckmate,true);
    assert.ok(!Guru.facts(report.moves[0]).some(f=>['missed-mate','faster-mate'].includes(f.kind)));
  }
});
test('material opportunities are described as legal finite lines, never a forced win',()=>{
  const c=corpus.find(c=>c.name.includes('Already lost')),m=c.history[1];
  const root=new Chess(m.before),alt=root.moves({verbose:true}).find(x=>!x.captured);
  const move={...m,uci:alt.from+alt.to,san:alt.san,bestMove:m.uci,analysis:{before:{pv:[m.uci]},after:{pv:[]}}};
  const facts=Guru.facts(move);assert.ok(facts.some(f=>f.kind==='opportunity-line'&&f.text.includes('not proof')));
  move.analysis.before.pv=['a8a1'];move.bestMove='a8a1';
  assert.ok(!Guru.facts(move).some(f=>f.kind==='opportunity-line'));
});
