/* Shared presentation preferences; never changes game or engine state. */
window.ChessAppearance = (() => {
    const defaults = { theme: 'heritage', pieces: 'classic', sound: true, volume: 65, motion: true, orientation: 'auto' };
    const themes = {
        heritage: ['Heritage', '#f0dbb7', '#7e9773'],
        royal: ['Royal Navy', '#f5e8cb', '#536580'],
        amethyst: ['Amethyst', '#f4efff', '#8580be'],
        rose: ['Rose Quartz', '#fae9ee', '#c98eab']
    };
    const key = 'arcade-chess-appearance-v1';
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    let saved;
    try { saved = JSON.parse(localStorage.getItem(key)); } catch (_) {}
    const value = { ...defaults };
    if (saved && typeof saved === 'object') {
        if (Object.hasOwn(themes, saved.theme)) value.theme = saved.theme;
        if (['classic', 'atelier'].includes(saved.pieces)) value.pieces = saved.pieces;
        if (['auto', 'white', 'black'].includes(saved.orientation)) value.orientation = saved.orientation;
        for (const name of ['sound', 'motion']) if (typeof saved[name] === 'boolean') value[name] = saved[name];
        if (Number.isFinite(saved.volume)) value.volume = Math.max(0, Math.min(100, saved.volume));
    }
    function paint() {
        const [, light, dark] = themes[value.theme];
        document.documentElement.style.setProperty('--board-light', light);
        document.documentElement.style.setProperty('--board-dark', dark);
        document.documentElement.dataset.boardTheme = value.theme;
        document.documentElement.dataset.pieces = value.pieces;
        document.documentElement.dataset.motion = value.motion && !reduced.matches ? 'on' : 'off';
    }
    function update(name, next) {
        value[name] = next;
        try { localStorage.setItem(key, JSON.stringify(value)); } catch (_) {}
        paint();
        window.dispatchEvent(new CustomEvent('chess:appearance', { detail: name }));
    }
    paint();
    reduced.addEventListener('change', () => { paint(); window.dispatchEvent(new CustomEvent('chess:appearance', { detail: 'motion' })); });
    document.addEventListener('DOMContentLoaded', () => {
        const dialog = document.getElementById('board-studio');
        let opener;
        document.querySelectorAll('[data-open-studio]').forEach(button => button.addEventListener('click', () => {
            opener = button; dialog.showModal();
        }));
        dialog.addEventListener('close', () => opener?.focus());
        dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
        for (const [id, [label, light, dark]] of Object.entries(themes)) {
            const button = document.createElement('button');
            button.type = 'button'; button.className = 'theme-choice'; button.dataset.theme = id;
            const swatch=document.createElement('span'),caption=document.createElement('span');
            swatch.className='theme-swatch';swatch.style.setProperty('--light',light);swatch.style.setProperty('--dark',dark);swatch.setAttribute('aria-hidden','true');caption.textContent=label;button.append(swatch,caption);
            button.setAttribute('aria-pressed', String(value.theme === id));
            button.addEventListener('click', () => {
                update('theme', id);
                dialog.querySelectorAll('[data-theme]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.theme === id)));
            });
            document.getElementById('studio-themes').append(button);
        }
        for (const name of ['pieces', 'orientation', 'sound', 'volume', 'motion']) {
            const input = document.getElementById('studio-' + name);
            if (input.type === 'checkbox') input.checked = value[name]; else input.value = value[name];
            input.addEventListener(input.type === 'range' ? 'input' : 'change', () => {
                update(name, input.type === 'checkbox' ? input.checked : input.type === 'range' ? Number(input.value) : input.value);
                document.getElementById('studio-volume-value').value = value.volume + '%';
            });
        }
        document.getElementById('studio-volume-value').value = value.volume + '%';
        document.getElementById('studio-flip').addEventListener('click', () => window.dispatchEvent(new Event('chess:flip')));
    });
    return {
        value, update,
        orientation: auto => value.orientation === 'auto' ? auto : value.orientation,
        boardOptions: () => ({
            pieceTheme: `../assets/chesspieces/${value.pieces}/{piece}.${value.pieces === 'classic' ? 'png' : 'svg'}`,
            moveSpeed: value.motion && !reduced.matches ? 180 : 0,
            appearSpeed: value.motion && !reduced.matches ? 150 : 0,
            trashSpeed: 0
        })
    };
})();
