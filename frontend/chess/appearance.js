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
    function validate(saved, base = defaults) {
        const result = { ...base };
        if (!saved || typeof saved !== 'object') return result;
        if (Object.hasOwn(themes, saved.theme)) result.theme = saved.theme;
        if (['classic', 'atelier'].includes(saved.pieces)) result.pieces = saved.pieces;
        if (['auto', 'white', 'black'].includes(saved.orientation)) result.orientation = saved.orientation;
        for (const name of ['sound', 'motion']) if (typeof saved[name] === 'boolean') result[name] = saved[name];
        if (Number.isFinite(saved.volume)) result.volume = Math.max(0, Math.min(100, saved.volume));
        return result;
    }
    function stored(fallback = defaults) {
        try { return validate(JSON.parse(localStorage.getItem(key))); } catch (_) { return { ...fallback }; }
    }
    const value = stored();
    function syncControls() {
        document.querySelectorAll?.('#studio-themes [data-theme]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.theme === value.theme)));
        for (const name of ['pieces', 'orientation', 'sound', 'volume', 'motion']) {
            const input = document.getElementById?.('studio-' + name);
            if (!input) continue;
            if (input.type === 'checkbox') input.checked = value[name]; else input.value = value[name];
        }
        const output = document.getElementById?.('studio-volume-value');
        if (output) output.value = value.volume + '%';
    }
    function apply(next) {
        const changed = Object.keys(defaults).filter(name => value[name] !== next[name]);
        Object.assign(value, next);
        paint(); syncControls();
        for (const name of changed) window.dispatchEvent(new CustomEvent('chess:appearance', { detail: name }));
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
        if (!Object.hasOwn(defaults, name)) return;
        const merged = validate({ [name]: next }, stored(value));
        try { localStorage.setItem(key, JSON.stringify(merged)); } catch (_) {}
        apply(merged);
    }
    window.addEventListener('storage', event => { if (event.key === key || event.key === null) apply(stored()); });
    paint();
    reduced.addEventListener('change', () => { paint(); window.dispatchEvent(new CustomEvent('chess:appearance', { detail: 'motion' })); });
    document.addEventListener('DOMContentLoaded', () => {
        const dialog = document.getElementById('board-studio');
        let opener;
        document.querySelectorAll('[data-open-studio]').forEach(button => button.addEventListener('click', () => {
            opener = button; dialog.showModal();
        }));
        dialog.addEventListener('close', () => opener?.focus());
        dialog.addEventListener('click', event => {
            const rect = dialog.getBoundingClientRect();
            if (event.target === dialog && (event.clientX < rect.left || event.clientX > rect.right ||
                event.clientY < rect.top || event.clientY > rect.bottom)) dialog.close();
        });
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
