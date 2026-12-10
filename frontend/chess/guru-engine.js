(function (factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory;
    else window.ChessGuru = factory(window.Chess);
})(function (Chess) {
    const mateEvidence = typeof module === 'object' && module.exports ? require('./mate-evidence')(Chess) : window.MateEvidence;
    const names = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
    const worth = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };
    const square = (x, y) => 'abcdefgh'[x] + (y + 1);
    const coords = s => [s.charCodeAt(0) - 97, Number(s[1]) - 1];
    function all(g) {
        const result = [];
        for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
            const s = square(x, y), p = g.get(s); if (p) result.push({ ...p, square: s });
        }
        return result;
    }
    function play(g, uci) {
        if (typeof uci !== 'string' || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) return null;
        try { return g.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }); } catch (_) { return null; }
    }
    const check = g => typeof g.isCheck === 'function' ? g.isCheck() : g.in_check();
    const mate = g => typeof g.isCheckmate === 'function' ? g.isCheckmate() : g.in_checkmate();
    function attacks(g, from, to) {
        const p = g.get(from); if (!p || from === to) return false;
        const [x,y] = coords(from), [a,b] = coords(to), dx = a-x, dy = b-y;
        if (p.type === 'n') return Math.abs(dx)*Math.abs(dy) === 2;
        if (p.type === 'p') return Math.abs(dx) === 1 && dy === (p.color === 'w' ? 1 : -1);
        if (p.type === 'k') return Math.max(Math.abs(dx),Math.abs(dy)) === 1;
        if (!((['b','q'].includes(p.type) && Math.abs(dx) === Math.abs(dy)) || (['r','q'].includes(p.type) && (!dx || !dy)))) return false;
        const sx = Math.sign(dx), sy = Math.sign(dy);
        for (let i=x+sx,j=y+sy;i!==a||j!==b;i+=sx,j+=sy) if (g.get(square(i,j))) return false;
        return true;
    }
    function continuation(move) {
        const g = new Chess(move.fenBefore || move.before), frames = [{ fen: g.fen(), san: 'Before move', uci: null }];
        const raw = move.analysis?.before?.pv;
        const pv = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.trim().split(/\s+/) : [];
        const line = pv[0] === move.bestMove ? pv : move.bestMove ? [move.bestMove] : [];
        for (const uci of line.slice(0, 20)) {
            const m = play(g, uci); if (!m) break;
            frames.push({ fen: g.fen(), san: m.san, uci });
        }
        return frames;
    }
    function facts(move, context) {
        const before = new Chess(move.fenBefore || move.before), after = new Chess(before.fen());
        const m = play(after, move.uci); if (!m) return [];
        const list = [], add = (kind, text) => list.push({ kind, text });
        if (mate(after)) add('checkmate', `${m.san} is checkmate: the king has no legal escape.`);
        else if (check(after)) add('check', 'This move gives check, so your opponent must respond to the king threat.');
        if (m.flags.includes('k') || m.flags.includes('q')) add('castling', 'You castle, moving your king and rook together. King safety still depends on the surrounding position.');
        if (m.promotion) add('promotion', `Your pawn promotes to a ${names[m.promotion]}.`);
        if (m.captured) add('capture', `Your ${names[m.piece]} captures a ${names[m.captured]}${m.flags.includes('e') ? ' en passant' : ''}. This alone does not prove the exchange is favourable.`);
        if (check(before) && !check(after)) add('defence', 'This legal move answers the check against your king.');
        const previousAttackers = all(before).filter(p=>p.color!==m.color && attacks(before,p.square,m.from));
        const currentAttackers = all(after).filter(p=>p.color!==m.color && attacks(after,p.square,m.to));
        if (m.piece !== 'k' && previousAttackers.length && !currentAttackers.length) add('defence', `Your ${names[m.piece]} moves out of a direct attack to a square with no geometric enemy attack. This does not rule out a later tactic.`);
        if (['n','b'].includes(m.piece) && Number(before.fen().split(' ')[5]) <= 10 && m.from[1] === (m.color === 'w' ? '1' : '8') && m.to[1] !== m.from[1]) add('development', `Your ${names[m.piece]} leaves the back rank and enters the game.`);
        const centres = ['d4','e4','d5','e5'].filter(s => attacks(after,m.to,s) && !attacks(before,m.from,s));
        if (centres.length) add('centre', `The moved piece now attacks ${centres.join(' and ')} in the centre.`);
        const enemies = all(after).filter(p => p.color !== m.color);
        const targets = enemies.filter(p => p.type !== 'p' && attacks(after,m.to,p.square));
        if (targets.length >= 2) add('fork', `Your ${names[m.promotion || m.piece]} attacks ${targets.map(p => `${names[p.type]} on ${p.square}`).join(' and ')} at once. This is a geometric fork; it does not by itself prove a material win.`);
        for (const attacker of all(after).filter(p => p.color === m.color && ['b','r','q'].includes(p.type))) {
            const [x,y] = coords(attacker.square);
            const dirs = attacker.type === 'b' ? [[1,1],[1,-1],[-1,1],[-1,-1]] : attacker.type === 'r' ? [[1,0],[-1,0],[0,1],[0,-1]] : [[1,1],[1,-1],[-1,1],[-1,-1],[1,0],[-1,0],[0,1],[0,-1]];
            for (const [dx,dy] of dirs) {
                const hit = [];
                for (let a=x+dx,b=y+dy;a>=0&&a<8&&b>=0&&b<8;a+=dx,b+=dy) {
                    const p = after.get(square(a,b)); if (p) hit.push({ ...p, square:square(a,b) }); if (hit.length === 2) break;
                }
                if (hit.length !== 2 || hit.some(p => p.color === m.color)) continue;
                if (attacker.square !== m.to && attacks(before,attacker.square,hit[0].square)) continue;
                if (hit[1].type === 'k' && hit[0].type !== 'k') add('pin', `The ${names[hit[0].type]} on ${hit[0].square} is pinned to its king by your ${names[attacker.type]}. It cannot expose the king.`);
                if (hit[0].type === 'k') add('skewer', `Your ${names[attacker.type]} checks the king along a line with the ${names[hit[1].type]} on ${hit[1].square} behind it. This is a king skewer; winning that piece is not guaranteed.`);
            }
            if (attacker.square !== m.to) for (const enemy of enemies) {
                if (attacks(after,attacker.square,enemy.square) && !attacks(before,attacker.square,enemy.square)) add('discovered', `Moving your ${names[m.piece]} opens your ${names[attacker.type]}'s attack on ${enemy.square}.`);
            }
        }
        // Verify an immediate mate opportunity directly, rather than inferring it from saturated CP scores.
        const mates = before.moves({ verbose:true }).filter(candidate => {
            const g = new Chess(before.fen()); play(g, candidate.from+candidate.to+(candidate.promotion || '')); return mate(g);
        });
        if (!mate(after) && mates.length) add('missed-mate', `You had checkmate in one with ${mates[0].san}, but the played move did not deliver it.`);
        const faster = mateEvidence.faster(move,context);
        if (faster) add('faster-mate', faster.text);
        const frames = continuation(move);
        if (m.captured && frames.length > 2) add('line', `Compare the capture with the cached recommendation ${frames[1].san}; a capture alone is not an evaluation.`);
        const response = move.analysis?.after?.pv;
        const line = Array.isArray(response) ? response : typeof response === 'string' ? response.split(/\s+/) : [];
        const witness = new Chess(after.fen());
        let material = 0, legalPlies = 0, firstCapture = null;
        for (const uci of line.slice(0,6)) {
            const reply = play(witness,uci); if (!reply) break;
            legalPlies++;
            if (reply.promotion) material += (reply.color===m.color?1:-1)*(worth[reply.promotion]-1);
            if (reply.captured) {
                material += (reply.color===m.color?1:-1)*worth[reply.captured];
                if (legalPlies===1) {
                    const recaptures = witness.moves({verbose:true}).filter(r=>r.to===reply.to && r.captured);
                    firstCapture = {reply,recaptures};
                }
            }
        }
        if (firstCapture && !firstCapture.recaptures.length) add('unrecaptured', `In the cached reply ${firstCapture.reply.san}, your ${names[firstCapture.reply.captured]} is captured with no immediate legal recapture on that square. This is evidence of a loose piece in that line, not proof that all tactical defences fail.`);
        if (m.captured && firstCapture?.reply.to===m.to) add('exchange', `The cached reply ${firstCapture.reply.san} recaptures on ${m.to}, exchanging the capturing piece.`);
        if (material < 0) add('material-line', `Across ${legalPlies} legal half-moves of the cached reply line, your side loses ${Math.abs(material)} material point(s) after this move. This finite line is evidence, not a forced-win proof.`);
        if (line.length && legalPlies && mate(witness)) add('mate-line', 'The validated cached reply line ends in checkmate. Explore it alongside the recommended alternative.');
        if (move.bestMove && move.bestMove !== move.uci) {
            const alternative = new Chess(before.fen()), best = play(alternative,move.bestMove);
            if (best) {
                const choices = all(alternative).filter(p=>p.color!==m.color && p.type!=='p' && attacks(alternative,best.to,p.square));
                if (choices.length>=2 && !list.some(f=>f.kind==='fork')) add('missed-fork', `The recommended ${best.san} attacks ${choices.map(p=>`${names[p.type]} on ${p.square}`).join(' and ')} together. Whether it wins material depends on the reply.`);
            }
        }
        if (move.bestMove && move.bestMove !== move.uci && frames.length > 1 && !mate(after)) {
            const recommended = new Chess(before.fen());
            let gain = 0, count = 0;
            for (const frame of frames.slice(1,7)) {
                const step = play(recommended,frame.uci); if (!step) break;
                count++;
                const sign = step.color === m.color ? 1 : -1;
                if (step.captured) gain += sign*worth[step.captured];
                if (step.promotion) gain += sign*(worth[step.promotion]-1);
            }
            if (gain >= 3 && gain > material + (m.captured ? worth[m.captured] : 0)) add('opportunity-line', `The legal cached recommendation beginning ${frames[1].san} gains ${gain} material points across ${count} half-moves in that line. This is a finite search opportunity, not proof against every defence.`);
        }
        return list;
    }
    function explain(move, context) {
        const evidence = facts(move, context), sign = move.color === 'w' ? 1 : -1;
        const a = move.evaluation?.before || move.analysis?.before?.score;
        const b = move.evaluation?.after || move.analysis?.after?.score;
        const delta = a?.type === 'cp' && b?.type === 'cp' ? sign*(a.value-b.value) : null;
        const paragraphs = [];
        if (delta !== null) paragraphs.push(delta > 30 ? `The cached evaluation falls by ${(delta/100).toFixed(2)} pawns from your side. ${move.bestMoveSan ? `Compare it with ${move.bestMoveSan}.` : ''}` : delta < -30 ? 'The adjacent searches rate the position more favourably after this move. Different search horizons can cause this change.' : 'The cached evaluations stay close before and after this move.');
        else paragraphs.push('Mate and terminal evaluations are shown separately from ordinary pawn scores.');
        if (a?.type === 'cp' && Math.abs(a.value) >= 800) paragraphs.push('This position was already very one-sided. High Lichess accuracy here means preserving winning chances, not necessarily precise play.');
        if (move.analysis?.before?.uncertain || move.analysis?.after?.uncertain) paragraphs.push('The stored search is marked uncertain; treat small evaluation differences cautiously.');
        const priority = ['checkmate','missed-mate','faster-mate','mate-line','unrecaptured','material-line','opportunity-line','missed-fork','promotion','pin','fork','skewer','discovered','exchange','defence','check','capture','castling','development','centre','line'];
        const sorted = [...evidence].sort((x,y) => priority.indexOf(x.kind)-priority.indexOf(y.kind));
        return { facts:evidence, text:[...sorted.slice(0,3).map(f=>f.text),...paragraphs].join(' '), frames:continuation(move) };
    }
    return { play, attacks, facts, explain, continuation, worth };
});
