const test=require('node:test'),assert=require('node:assert/strict');
const {regret,experimentalQuality}=require('./experimentalQuality');
const {winPercent,moveAccuracy}=require('./chessAccuracy');
test('uncapped regret detects losses hidden by Lichess saturation for either color',()=>{
  assert.equal(moveAccuracy(winPercent(-1200),winPercent(-2200)),100);
  assert.equal(regret({type:'cp',value:-1200},{type:'cp',value:-2200},'w').cpLoss,1000);
  assert.equal(regret({type:'cp',value:1200},{type:'cp',value:2200},'b').cpLoss,1000);
  assert.equal(regret({type:'cp',value:0},{type:'cp',value:20},'w').cpLoss,0);
});
test('mates stay separate from centipawns and only same-root confirmations count as verified errors',()=>{
  const best={score:{type:'mate',value:1}},played={score:{type:'cp',value:300}};
  const report={moves:[{color:'w'}],evaluations:[best,played]};
  const a=experimentalQuality(report),b=experimentalQuality(report,new Map([[0,{best,played}]]));
  assert.equal(a.summary.w.verifiedTacticalErrors,0);assert.equal(b.summary.w.verifiedTacticalErrors,1);
  assert.equal(b.summary.w.meanCpRegret,null);assert.equal(b.summary.b.meanCpRegret,null);
  assert.equal(b.moves[0].missedMateInOne,true);assert.equal(b.experimental,true);
});

test('a missed immediate mate is detectable even when adjacent mate scores stay saturated',()=>{
  const {Chess}=require('chess.js'),fen='7k/5Q2/6K1/8/8/8/8/8 w - - 0 1';
  const best=new Chess(fen),played=new Chess(fen);best.move('Qg7#');played.move('Qe7');
  assert.equal(best.isCheckmate(),true);assert.equal(played.isCheckmate(),false);
  const report={moves:[{color:'w'}],evaluations:[{score:{type:'mate',value:1}},{score:{type:'mate',value:1}}]};
  assert.equal(experimentalQuality(report).moves[0].missedMateInOne,true);
  report.evaluations[1]={score:{type:'cp',value:1000},terminal:'checkmate'};
  const q=experimentalQuality(report);assert.equal(q.moves[0].missedMateInOne,false);assert.equal(q.moves[0].cpLoss,null);
});
test('material ledger records captures without assigning a penalty to sacrifices',()=>{
  const {Chess}=require('chess.js'),g=new Chess(),moves=[],evaluations=[{score:{type:'cp',value:0}}];
  for(const san of ['e4','d5','exd5']){const before=g.fen(),m=g.move(san);moves.push({before,color:m.color,uci:m.from+m.to});evaluations.push({score:{type:'cp',value:0}});}
  const q=experimentalQuality({moves,evaluations});assert.equal(q.summary.b.piecesLost.p,1);assert.equal(q.summary.w.piecesLost.p,0);
  assert.equal(q.summary.w.meanCpRegret,0);
});
