// Research diagnostics, never an alternate production accuracy percentage.
const {Chess}=require('chess.js');
const {rootPlies}=require('../../frontend/chess/mate-evidence')(Chess);
function regret(before, after, color, sameRoot = false) {
  const sign=color==='w'?1:-1;
  const cpLoss=before.type==='cp'&&after.type==='cp'?Math.max(0,sign*(before.value-after.value)):null;
  const missedMate=before.type==='mate'&&before.value*sign>0&&!(after.type==='mate'&&after.value*sign>0);
  const missedMateInOne=before.type==='mate'&&before.value*sign===1&&!(after.type==='mate'&&after.value*sign===1);
  const bestPlies=rootPlies(before,color), playedPlies=rootPlies(after,sameRoot?color:(color==='w'?'b':'w'),sameRoot?0:1);
  const missedFasterMate=before.type==='mate'&&after.type==='mate'&&before.value*sign>0&&after.value*sign>0&&playedPlies>bestPlies;
  const hastenedMate=before.type==='mate'&&after.type==='mate'&&before.value*sign<0&&after.value*sign<0&&playedPlies<bestPlies;
  const allowedMate=after.type==='mate'&&after.value*sign<0&&!(before.type==='mate'&&before.value*sign<0);
  return {cpLoss,rawDeltaCp:cpLoss===null?null:sign*(before.value-after.value),missedMate,missedMateInOne,missedFasterMate,hastenedMate,allowedMate,bestPlies,playedPlies};
}
function experimentalQuality(report, verifications=new Map()) {
  const moves=report.moves.map((move,index)=>{
    const verified=verifications.get(index), pair=verified || {best:report.evaluations[index],played:report.evaluations[index+1]};
    const loss=regret(pair.best.score,pair.played.score,move.color,Boolean(verified));
    if (!verified && pair.best.score.type==='mate' && pair.best.score.value*(move.color==='w'?1:-1)===1 && pair.played.terminal!=='checkmate') loss.missedMateInOne=true;
    if (!verified && pair.played.terminal==='checkmate') {
      loss.missedMate=false;loss.missedMateInOne=false;loss.missedFasterMate=false;loss.cpLoss=null;loss.rawDeltaCp=null;
      loss.allowedMate=pair.played.score.value*(move.color==='w'?1:-1)<0;
    }
    let captured=null;
    if(move.before&&move.uci){const g=new Chess(move.before);captured=g.move({from:move.uci.slice(0,2),to:move.uci.slice(2,4),promotion:move.uci[4]}).captured||null;}
    return {index,...loss,captured,verifiedSameRoot:Boolean(verified),
      verification:verified||null};
  });
  const summary=Object.fromEntries(['w','b'].map(color=>{
    const a=moves.filter((m,i)=>report.moves[i].color===color),cp=a.filter(m=>m.cpLoss!==null);
    return [color,{meanCpRegret:cp.length?cp.reduce((s,m)=>s+m.cpLoss,0)/cp.length:null,cpSamples:cp.length,
      mateSamples:a.length-cp.length,verifiedMoves:a.filter(m=>m.verifiedSameRoot).length,
      verifiedTacticalErrors:a.filter(m=>m.verifiedSameRoot&&(m.missedMate||m.missedMateInOne||m.allowedMate)).length,
      verifiedLargeLosses:a.filter(m=>m.verifiedSameRoot&&m.cpLoss>=200).length,
      verifiedMateAccelerations:a.filter(m=>m.verifiedSameRoot&&m.hastenedMate).length,
      piecesLost:Object.fromEntries(['p','n','b','r','q'].map(piece=>[piece,moves.filter((m,i)=>report.moves[i].color!==color&&m.captured===piece).length])),
      missedMateCandidates:a.filter(m=>m.missedMate).length}];
  }));
  return {experimental:true,version:'raw-regret-v1',unit:'centipawns; lower is better',
    warning:'Uncalibrated diagnostic. Adjacent evaluations may disagree; only verifiedSameRoot records use equal-budget restricted searches. Mate samples are reported separately.',moves,summary};
}
module.exports={regret,experimentalQuality};
