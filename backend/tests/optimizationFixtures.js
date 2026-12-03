const { Chess } = require('chess.js');

function fromSan(name, sans) {
  const game = new Chess();
  const history = sans.split(/\s+/).map(san => {
    const before = game.fen(), move = game.move(san);
    return { before, after: game.fen(), san: move.san, uci: move.from + move.to + (move.promotion || ''), color: move.color };
  });
  return { name, history, pgn: game.pgn() };
}
function synthetic() {
  const game = new Chess(), history = []; let seed = 1;
  while (history.length < 120 && !game.isGameOver()) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    const legal = game.moves({ verbose: true }), next = legal[seed % legal.length], before = game.fen();
    const move = game.move({ from: next.from, to: next.to, promotion: next.promotion });
    history.push({ before, after: game.fen(), san: move.san, uci: move.from + move.to + (move.promotion || ''), color: move.color });
  }
  if (history.length !== 120) throw new Error('Synthetic fixture ended early.');
  return { name: 'Seed-1 synthetic rapid game', history, pgn: game.pgn() };
}
const fixtures = [synthetic(),
  fromSan('Morphy consultation (Opera Game)', 'e4 e5 Nf3 d6 d4 Bg4 dxe5 Bxf3 Qxf3 dxe5 Bc4 Nf6 Qb3 Qe7 Nc3 c6 Bg5 b5 Nxb5 cxb5 Bxb5+ Nbd7 O-O-O Rd8 Rxd7 Rxd7 Rd1 Qe6 Bxd7+ Nxd7 Qb8+ Nxb8 Rd8#'),
  fromSan('Anderssen-Kieseritzky (Immortal Game)', 'e4 e5 f4 exf4 Bc4 Qh4+ Kf1 b5 Bxb5 Nf6 Nf3 Qh6 d3 Nh5 Nh4 Qg5 Nf5 c6 g4 Nf6 Rg1 cxb5 h4 Qg6 h5 Qg5 Qf3 Ng8 Bxf4 Qf6 Nc3 Bc5 Nd5 Qxb2 Bd6 Bxg1 e5 Qxa1+ Ke2 Na6 Nxg7+ Kd8 Qf6+ Nxf6 Be7#'),
  // Main line checked against Tal's contemporary annotations, translated by Douglas Griffin.
  fromSan('Fischer-Spassky 1972 game 6', 'c4 e6 Nf3 d5 d4 Nf6 Nc3 Be7 Bg5 O-O e3 h6 Bh4 b6 cxd5 Nxd5 Bxe7 Qxe7 Nxd5 exd5 Rc1 Be6 Qa4 c5 Qa3 Rc8 Bb5 a6 dxc5 bxc5 O-O Ra7 Be2 Nd7 Nd4 Qf8 Nxe6 fxe6 e4 d4 f4 Qe7 e5 Rb8 Bc4 Kh8 Qh3 Nf8 b3 a5 f5 exf5 Rxf5 Nh7 Rcf1 Qd8 Qg3 Re7 h4 Rbb7 e6 Rbc7 Qe5 Qe8 a4 Qd8 R1f2 Qe8 R2f3 Qd8 Bd3 Qe8 Qe4 Nf6 Rxf6 gxf6 Rxf6 Kg8 Bc4 Kh8 Qf4')];
module.exports = { fixtures };
