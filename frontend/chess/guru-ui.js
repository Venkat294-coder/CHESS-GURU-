window.GuruUI = (() => {
    let state = null, generation = 0;
    const cache = new WeakMap();
    const el = id => document.getElementById('guru-' + id);
    const selected = () => reviewFocusIndex === null ? null : gameReview?.moves[reviewFocusIndex];
    function reset() {
        generation++; state = null;
        clearSelection();
        el('replay').hidden = true; el('practice').hidden = true;
    }
    function clearSelection() {
        if (state) state.selected = null;
        clearMoveHints();
        el('promotion-label').hidden = true;
        el('promotion').value = 'q';
    }
    function evaluation(score, color, terminal) {
        if (terminal === 'checkmate') return 'Checkmate';
        if (terminal === 'draw') return 'Draw';
        if (!score) return 'Unavailable';
        const value = score.value * (color === 'w' ? 1 : -1);
        if (score.type === 'mate') return `${value < 0 ? '−' : ''}M${Math.abs(value)}`;
        return `${value >= 0 ? '+' : '−'}${(Math.abs(value)/100).toFixed(2)}`;
    }
    function update() {
        const m = selected();
        if (!m) {
            el('classification').textContent = 'Starting position'; el('accuracy').textContent = '';
            el('explanation').textContent = 'Select a played move to explore its evaluation and verified board facts.';
            el('move').textContent = ''; el('before').textContent = '—'; el('after').textContent = '—';
            el('recommendation').hidden = true; el('try').hidden = true; return;
        }
        let info = cache.get(m);
        if (!info) {
            try { info = ChessGuru.explain(m,{initialFen:gameReview.initialFen,history:gameReview.moves.slice(0,reviewFocusIndex).map(move=>move.uci)}); } catch (_) { info = { text:'This position could not be validated. The original review remains available.', frames:[] }; }
            cache.set(m,info);
        }
        el('insight').style.setProperty('--guru-accent', m.badgeColor || '#e6bb63');
        el('classification').textContent = `${({Best:'★',Excellent:'✓',Good:'✓',Inaccuracy:'?!',Mistake:'?',Blunder:'??'})[m.classification] || ''} ${m.classification}${['Best','Excellent','Good'].includes(m.classification) ? ' move' : ''}`;
        el('accuracy').textContent = formatAccuracy(m.accuracy);
        el('explanation').textContent = info.text;
        el('move').textContent = `${m.player} · ${m.moveNumber}${m.color === 'b' ? '...' : '.'} ${m.san} · ${gameReview.engineVersion}`;
        el('before').textContent = evaluation(m.evaluation?.before,m.color,m.analysis?.before?.terminal);
        el('after').textContent = evaluation(m.evaluation?.after,m.color,m.analysis?.after?.terminal);
        el('recommendation').hidden = info.frames.length < 2;
        el('alternative').textContent = m.equivalentCheckmate && !m.exactEnginePick ? 'Your move is a verified checkmate. The engine picked a different, equally terminal checkmate.' : `${m.bestMoveSan === m.san ? 'You found the engine recommendation' : 'Explore '+(m.bestMoveSan || 'the recommendation')}. ${Math.max(0,info.frames.length-1)} legal cached continuation move(s) available.`;
        el('show').textContent = m.bestMoveSan === m.san ? 'Explore Best Continuation' : 'Show Better Move';
        el('try').hidden = !['Inaccuracy','Mistake','Blunder'].includes(m.classification) || info.frames.length < 2;
    }
    function display() {
        if (!state) return;
        board.position(state.game ? state.game.fen() : state.frames[state.step].fen, false);
        updateSquareAccessibility();
        renderReviewMarks();
        el('pv-prev').disabled = state.mode === 'practice' || state.step === 0;
        el('pv-next').disabled = state.mode === 'practice' || state.step >= state.frames.length-1;
        el('replay-label').textContent = state.mode === 'practice' ? 'Practice board · original game preserved' : state.step === 0 ? 'Before the selected move · green arrow shows the recommendation' : `Recommended line · ${state.step}/${state.frames.length-1}: ${state.frames[state.step].san}`;
        el('pv-line').textContent = state.frames.slice(1).map(f => f.san).join(' \u2192 ');
        el('replay').hidden = false; el('practice').hidden = state.mode !== 'practice';
        document.getElementById('review-step-label').textContent = state.mode === 'practice' ? 'Practice position' : 'Recommended continuation';
    }
    function begin(mode) {
        const m = selected(); if (!m) return;
        reset();
        const frames = ChessGuru.continuation(m); if (frames.length < 2) return;
        state = { mode, frames, step:0, game:mode==='practice'?new Chess(m.fenBefore):null, selected:null, busy:false, hint:false, index:reviewFocusIndex };
        el('feedback').textContent = 'Choose a better legal move on the board. Alternative moves receive a targeted engine check.';
        el('promotion-label').hidden = true;
        el('hint').textContent = 'Show a hint';
        display();
    }
    function handleSquare(event) {
        if (!document.getElementById('review-screen').classList.contains('active')) return false;
        if (!state || state.mode !== 'practice') return true;
        const target = event.target.closest('.square-55d63');
        if (!target || state.busy) return true;
        const match = [...target.classList].find(c => /^square-[a-h][1-8]$/.test(c)); if (!match) return true;
        const square = match.slice(7), piece = state.game.get(square);
        const moves = state.selected ? state.game.moves({square:state.selected,verbose:true}).filter(m=>m.to===square) : [];
        if (moves.length) {
            const promotion = moves.some(m=>m.promotion) ? el('promotion').value : '';
            const uci = state.selected+square+promotion;
            if (!ChessGuru.play(state.game,uci)) return true;
            const exercise = state, token = generation;
            clearSelection(); exercise.busy = true; exercise.hint = false; display();
            el('feedback').textContent = 'Checking your move against the cached recommendation…';
            socket.timeout(45000).emit('chess:guru-practice', { reviewId:reviewReportIds[gameReview.reviewMode || 'standard'] || activeReviewRequestId,index:exercise.index,uci }, (error,result) => {
                if (generation !== token || state !== exercise) return;
                if (error || !result?.success) el('feedback').textContent = result?.message || 'Verification unavailable. Reset and try again; no result has been assumed.';
                else el('feedback').textContent = result.accepted ? result.method==='same-root-comparison' ? `Good alternative: within ${(result.toleranceCp/100).toFixed(2)} pawns of the same-root recommendation at ${result.nodes.toLocaleString()} nodes.${result.uncertain ? ' Search uncertainty remains.' : ''}` : 'You found a verified solution. Well done!' : 'The equal-budget comparison favours another move. Reset the exercise or use the hint.';
                // Keep the attempted position visible until reset/return; never change the completed game.
            });
            return true;
        }
        clearSelection();
        if (piece?.color === state.game.turn()) {
            state.selected = square;
            target.classList.add('selected-square');
            const legal = state.game.moves({square,verbose:true});
            legal.forEach(m=>document.querySelector('#board .square-'+m.to)?.classList.add('legal-move'));
            el('promotion-label').hidden = !legal.some(m=>m.promotion);
        }
        updateSquareAccessibility();
        return true;
    }
    el('show').addEventListener('click',()=>begin('line'));
    el('try').addEventListener('click',()=>begin('practice'));
    el('retry').addEventListener('click',()=>begin('practice'));
    el('return').addEventListener('click',()=>setReviewStep(reviewStep));
    el('pv-prev').addEventListener('click',()=>{ if (state?.mode==='line') { state.step=Math.max(0,state.step-1);display(); } });
    el('pv-next').addEventListener('click',()=>{ if (state?.mode==='line') { state.step=Math.min(state.frames.length-1,state.step+1);display(); } });
    el('hint').addEventListener('click',()=>{ if (state?.mode==='practice') { begin('practice'); state.hint=true; display();el('hint').textContent='Hint: '+selected().bestMoveSan; } });
    function restoreHighlights() {
        if (state?.mode !== 'practice' || !state.selected) return;
        document.querySelector('#board .square-'+state.selected)?.classList.add('selected-square');
        state.game.moves({square:state.selected,verbose:true}).forEach(m=>document.querySelector('#board .square-'+m.to)?.classList.add('legal-move'));
        updateSquareAccessibility();
    }
    return { reset, update, handleSquare, restoreHighlights, get state() { return state; } };
})();
