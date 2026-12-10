const RESULT_COLORS = ['#4ade80', '#22d3ee', '#60a5fa', '#facc15', '#fb923c', '#f87171'];
const RESULT_ICONS = ['☆', '⊙', '✓', 'ⓘ', '△', '⊗'];
const RESULT_LABELS = ['Best moves', 'Excellent', 'Good', 'Inaccuracies', 'Mistakes', 'Blunders'];
let resultReturnFocus = null;

function cancelGameReview() {
    if (activeReviewRequestId && !reviewCompleted) emitSocket('chess:cancel-review', { requestId: activeReviewRequestId });
    activeReviewRequestId = null;
}

function resetAccuracyRings() {
    for (const side of ['white', 'black']) {
        document.getElementById(`${side}-accuracy`).textContent = '—';
        document.getElementById(`${side}-ring`).style.strokeDashoffset = '100';
    }
}

function renderResultCounts(counts) {
    const host = document.getElementById('result-classifications');
    host.replaceChildren();
    REVIEW_CATEGORIES.forEach((category, i) => {
        const row = document.createElement('div');
        row.className = 'result-stat';
        row.style.setProperty('--stat-color', RESULT_COLORS[i]);
        const white = document.createElement('strong');
        white.textContent = counts ? String(counts.white[category]) : '—';
        white.setAttribute('aria-label', `White ${RESULT_LABELS[i]}: ${white.textContent}`);
        const label = document.createElement('span');
        label.className = 'result-stat-label';
        const icon = document.createElement('span');
        icon.className = 'stat-icon'; icon.setAttribute('aria-hidden', 'true'); icon.textContent = RESULT_ICONS[i];
        label.append(icon, document.createTextNode(RESULT_LABELS[i]));
        const black = document.createElement('strong');
        black.textContent = counts ? String(counts.black[category]) : '—';
        black.setAttribute('aria-label', `Black ${RESULT_LABELS[i]}: ${black.textContent}`);
        row.append(white, label, black); host.append(row);
    });
}

function resetResultAnalysis() {
    resetAccuracyRings();
    renderResultCounts(null);
    document.getElementById('analysis-state').textContent = 'ANALYSING';
    document.getElementById('review-status').textContent = 'Finishing your game review...';
    document.getElementById('review-status').classList.remove('is-error');
    document.getElementById('analysis-progress').hidden = true;
    document.getElementById('analysis-progress').value = 0;
    document.getElementById('review-engine-mode').textContent = 'Stockfish 19 NNUE · Standard Review';
    document.getElementById('open-review-btn').disabled = true;
    document.getElementById('retry-review-btn').hidden = true;
    document.getElementById('cancel-review-btn').hidden = false;
}

function displayAccuracy(side, value) {
    document.getElementById(`${side}-accuracy`).textContent = formatAccuracy(value);
    document.getElementById(`${side}-ring`).style.strokeDashoffset = String(Number.isFinite(value) ? 100 - value : 100);
}

function renderEvaluationGraph() {
    const host = document.getElementById('evaluation-graph'); host.replaceChildren();
    if (!gameReview?.moves.length) return;
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 600 130'); svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'White winning chances, from 0 to 100 percent, across all played moves');
    const line = document.createElementNS(ns, 'path');
    const values = gameReview.whiteWinPercents;
    const points = values.map((value, i) => [10 + i / Math.max(1, values.length - 1) * 580, 120 - value * 1.1]);
    const baseline = document.createElementNS(ns, 'path');
    baseline.setAttribute('d', 'M10 65H590'); baseline.setAttribute('stroke', '#71819e'); baseline.setAttribute('stroke-dasharray', '4 4');
    line.setAttribute('d', points.map(([x, y], i) => `${i ? 'L' : 'M'}${x} ${y}`).join(' '));
    line.setAttribute('fill', 'none'); line.setAttribute('stroke', '#45d5b4'); line.setAttribute('stroke-width', '2');
    svg.append(baseline, line);
    points.forEach(([x, y], i) => {
        const dot = document.createElementNS(ns, 'circle');
        dot.setAttribute('cx', x); dot.setAttribute('cy', y); dot.setAttribute('r', '7'); dot.setAttribute('class', 'graph-point');
        dot.setAttribute('tabindex', '0'); dot.setAttribute('role', 'button');
        dot.setAttribute('aria-label', `Position ${i}, White winning chances ${values[i].toFixed(1)} percent`);
        const title = document.createElementNS(ns, 'title'); title.textContent = `Position ${i}: ${values[i].toFixed(1)}% White winning chances`;
        dot.append(title); dot.addEventListener('click', () => setReviewStep(i));
        dot.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setReviewStep(i); } });
        svg.append(dot);
    });
    const caption = document.createElement('p'); caption.textContent = 'White winning chances · dashed line = equal · select a point to review';
    host.append(svg, caption);
}

document.getElementById('close-result-btn').addEventListener('click', () => {
    hideEndGame(); document.getElementById('show-result-btn').focus();
});
document.getElementById('show-result-btn').addEventListener('click', () => {
    if (!gameEndHandled) return;
    resultReturnFocus = document.activeElement;
    const overlay = document.getElementById('endgame-overlay');
    overlay.classList.remove('is-dismissing'); overlay.hidden = false;
    document.querySelector('.endgame-dialog').focus({ preventScroll: true });
    overlay.scrollTop = 0;
});
document.getElementById('retry-review-btn').addEventListener('click', () => requestGameReview());
document.getElementById('cancel-review-btn').addEventListener('click', () => handleReviewFailure('Analysis cancelled. Retry whenever you are ready.'));
document.addEventListener('keydown', event => {
    const overlay = document.getElementById('endgame-overlay');
    if (overlay.hidden) return;
    if (event.key === 'Escape') { hideEndGame(); (resultReturnFocus || document.getElementById('show-result-btn')).focus(); }
    if (event.key !== 'Tab') return;
    const buttons = [...overlay.querySelectorAll('button:not(:disabled)')].filter(button => !button.hidden && button.offsetParent !== null);
    const first = buttons[0], last = buttons.at(-1);
    if (event.shiftKey && (document.activeElement === first || document.activeElement === document.querySelector('.endgame-dialog'))) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
});

