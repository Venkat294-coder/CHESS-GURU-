window.MobileChess = (() => {
    const media = matchMedia('(max-width: 900px)');
    const review = document.getElementById('review-screen');
    const tabs = [...document.querySelectorAll('[data-review-tab]')];
    let wasMobile = null, previousDetailsOpen = false;
    function select(name, focus = false) {
        review.dataset.tab = name;
        tabs.forEach(tab => {
            const active = tab.dataset.reviewTab === name;
            tab.setAttribute('aria-selected', String(active)); tab.tabIndex = active ? 0 : -1;
            if (active && focus) tab.focus();
        });
    }
    tabs.forEach((tab, index) => {
        tab.addEventListener('click', () => { select(tab.dataset.reviewTab); if (media.matches) tab.parentElement.scrollIntoView({block:'start'}); });
        tab.addEventListener('keydown', event => {
            let next;
            if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
            if (event.key === 'ArrowLeft') next = (index + tabs.length - 1) % tabs.length;
            if (event.key === 'Home') next = 0;
            if (event.key === 'End') next = tabs.length - 1;
            if (next !== undefined) { event.preventDefault(); select(tabs[next].dataset.reviewTab, true); }
        });
    });
    function layout() {
        const details = document.getElementById('review-statistics');
        if (wasMobile !== media.matches) {
            if (media.matches) { previousDetailsOpen = details.open; details.open = true; }
            else if (wasMobile !== null) details.open = previousDetailsOpen;
            for (const tab of tabs) {
                const panel = document.getElementById(tab.getAttribute('aria-controls'));
                if (media.matches) { panel.setAttribute('role','tabpanel'); panel.setAttribute('aria-labelledby',tab.id); }
                else { panel.removeAttribute('role'); panel.removeAttribute('aria-labelledby'); }
            }
            wasMobile = media.matches;
        }
        if (!board || !document.getElementById('game-screen').classList.contains('active')) return;
        const white = document.getElementById('player-clock-box'), black = document.getElementById('bot-clock-box');
        const targets = media.matches
            ? [[board.orientation() === 'white' ? black : white, 'mobile-top-clock'], [board.orientation() === 'white' ? white : black, 'mobile-bottom-clock']]
            : [[black, 'timers-section'], [white, 'timers-section']];
        for (const [box,id] of targets) if (box.parentElement.id !== id) document.getElementById(id).append(box);
        updateClockDisplay();
    }
    media.addEventListener('change', () => { layout(); queueBoardResize(); });
    window.visualViewport?.addEventListener('resize', queueBoardResize);
    select('moves'); layout();
    function pickPromotion() {
        if (!media.matches) return Promise.resolve('q');
        const dialog = document.getElementById('promotion-picker');
        return new Promise(resolve => {
            dialog.returnValue = 'cancel';
            dialog.addEventListener('close', () => resolve(['q','r','b','n'].includes(dialog.returnValue) ? dialog.returnValue : null), { once:true });
            dialog.showModal();
        });
    }
    return { layout, select, pickPromotion };
})();
