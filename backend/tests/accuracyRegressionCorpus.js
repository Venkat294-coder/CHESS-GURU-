const {Chess} = require('chess.js');
function history(sans,initialFen) {
  const game = new Chess(initialFen);
  return sans.map(san=>{const before=game.fen(),m=game.move(san);return {before,after:game.fen(),san:m.san,uci:m.from+m.to+(m.promotion||''),color:m.color};});
}
function mirror(fen) {
  const fields=fen.split(' ');
  fields[0]=fields[0].split('/').reverse().join('/').replace(/[a-z]/gi,c=>c===c.toLowerCase()?c.toUpperCase():c.toLowerCase());
  fields[1]=fields[1]==='w'?'b':'w';
  if(fields[2]!=='-' || fields[3]!=='-') throw Error('Corpus mirror requires no castling or en passant rights.');
  return fields.join(' ');
}
const mateFen='7k/8/8/5K2/6Q1/8/8/8 w - - 0 1';
const specifications=[
  {name:'White mate in two played mate in three',initialFen:mateFen,sans:['Ke6'],tactical:{fasterMate:true,best:'f5f6',bestPlies:3,playedPlies:5}},
  {name:'Black mate in two played mate in three',initialFen:mirror(mateFen),sans:['Ke3'],tactical:{fasterMate:true,best:'f4f3',bestPlies:3,playedPlies:5}},
  {name:'White equivalent immediate mate',initialFen:'7k/5Q2/6K1/8/8/8/8/8 w - - 0 1',sans:['Qf8#'],tactical:{missedMate:false,fasterMate:false}},
  {name:'Black equivalent immediate mate',initialFen:mirror('7k/5Q2/6K1/8/8/8/8/8 w - - 0 1'),sans:['Qf1#'],tactical:{missedMate:false,fasterMate:false}},
  {name:'White misses immediate mate',initialFen:'7k/5Q2/6K1/8/8/8/8/8 w - - 0 1',sans:['Qe7'],tactical:{missedMate:true}},
  {name:'Black misses immediate mate',initialFen:mirror('7k/5Q2/6K1/8/8/8/8/8 w - - 0 1'),sans:['Qe2'],tactical:{missedMate:true}},
  {name:'Only legal defence',initialFen:'7k/8/5QK1/8/8/8/8/8 b - - 0 1',sans:['Kg8']},
  {name:'Already lost, queen captured',initialFen:'r5k1/8/8/8/8/8/q7/Q5K1 w - - 0 1',sans:['Kf1','Qxa1+']},
  {name:'Queen down, additional pieces lost',initialFen:'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNB1KBNR w KQkq - 0 1',sans:['Nf3','e5','Ng5','Qxg5','Nc3','a6','Nb5','axb5','d3','d5','e4','Qxg2']},
  {name:'Queen promotion',initialFen:'7k/P7/8/8/8/8/8/6K1 w - - 0 1',sans:['a8=Q+']},
  {name:'Knight underpromotion',initialFen:'7k/P7/8/8/8/8/8/6K1 w - - 0 1',sans:['a8=N']},
  {name:'Stalemate',initialFen:'7k/5Q2/6K1/8/8/8/8/8 w - - 0 1',sans:['Qe6']},
  {name:'Insufficient material',initialFen:'7k/8/8/8/8/8/6n1/2b3K1 w - - 0 1',sans:['Kxg2']},
  {name:'Fifty move adjudication',initialFen:'7k/8/8/8/8/8/8/R5K1 w - - 99 1',sans:['Ra2']},
  {name:'Repetition keeps complete history',sans:['Nf3','Nf6','Ng1','Ng8','Nf3','Nf6','Ng1','Ng8']},
  {name:'Resignation preserves partial history',sans:['e4','e5','Nf3'],termination:'resignation'},
  {name:'Timeout preserves partial history',sans:['d4','d5','c4'],termination:'timeout'},
  {name:'Ordinary opening',sans:['e4','e5','Nf3','Nc6','Bc4','Nf6']}
];
const corpus=specifications.map(spec=>({...spec,history:history(spec.sans,spec.initialFen)}));
module.exports={corpus,history,mirror,mateFen};
