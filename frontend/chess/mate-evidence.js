(function (factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory;
    else window.MateEvidence = factory(window.Chess);
})(function (Chess) {
    const mate = g => typeof g.isCheckmate === 'function' ? g.isCheckmate() : g.in_checkmate();
    const draw = g => typeof g.isDraw === 'function' ? g.isDraw() : g.in_draw();
    // UCI mate counts are moves by the winning side. Compare at one root in half-moves.
    function rootPlies(score, turn, offset = 0) {
        if (score?.type !== 'mate' || !Number.isInteger(score.value) || !score.value) return null;
        const winner = score.value > 0 ? 'w' : 'b';
        return 2 * Math.abs(score.value) - (winner === turn ? 1 : 0) + offset;
    }
    function shortest(fen, firstMove, {maxPlies = 5, maxNodes = 1500, initialFen, history = []} = {}) {
        if (![1,3,5].includes(maxPlies) || !Number.isInteger(maxNodes) || maxNodes < 1 || maxNodes > 100000) throw Error('Invalid mate proof budget.');
        const game = new Chess(initialFen || fen);
        for (const uci of history) game.move({from:uci.slice(0,2),to:uci.slice(2,4),promotion:uci[4]});
        if (game.fen().split(' ').some((field,i) => i !== 3 && field !== fen.split(' ')[i])) throw Error('Mate proof history does not match its root.');
        const attacker = game.turn();
        let nodes = 0;
        const exhausted = {};
        function solve(left) {
            if (++nodes > maxNodes) throw exhausted;
            if (mate(game)) return game.turn() !== attacker;
            if (!left || draw(game)) return false;
            const attacking = game.turn() === attacker;
            for (const move of game.moves({verbose:true})) {
                game.move({from:move.from,to:move.to,promotion:move.promotion});
                let wins;
                try { wins = solve(left - 1); } finally { game.undo(); }
                if (attacking && wins) return true;
                if (!attacking && !wins) return false;
            }
            return !attacking;
        }
        try {
            if (firstMove) {
                if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(firstMove)) throw Error('Invalid proof move.');
                const moved = game.move({from:firstMove.slice(0,2),to:firstMove.slice(2,4),promotion:firstMove[4]});
                if (!moved) throw Error('Illegal proof move.');
            }
            for (let plies = 1; plies <= maxPlies; plies += 2) {
                if (solve(plies - (firstMove ? 1 : 0))) return {proven:true,plies,nodes};
            }
            return {proven:true,plies:null,nodes};
        } catch (error) {
            if (error !== exhausted) throw error;
            return {proven:false,plies:null,nodes};
        }
    }
    function faster(move, context = {}) {
        const before = move.analysis?.before?.score, after = move.analysis?.after?.score;
        const sign = move.color === 'w' ? 1 : -1;
        if (before?.type !== 'mate' || after?.type !== 'mate' || sign*before.value <= 0 || sign*after.value <= 0 ||
            !move.bestMove || move.bestMove === move.uci) return null;
        const bestPlies = rootPlies(before,move.color), playedPlies = rootPlies(after,move.color === 'w' ? 'b' : 'w',1);
        if (bestPlies > 3 || playedPlies <= bestPlies) return null;
        const best = shortest(move.fenBefore || move.before,move.bestMove,{...context,maxPlies:bestPlies});
        if (!best.proven || !best.plies) return null;
        const played = shortest(move.fenBefore || move.before,move.uci,{...context,maxPlies:best.plies});
        if (!played.proven || played.plies !== null) return null;
        return {best,played,text:`${move.bestMoveSan || move.bestMove} forces checkmate within ${best.plies} half-moves. Exhaustive legal replies show that the played move cannot force mate within that limit. Accuracy is unchanged.`};
    }
    return {rootPlies,shortest,faster};
});
