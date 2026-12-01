'use strict';
(() => {
    const key = 'apioai-wrt-ui.appearance';
    let settings = {};
    try {
        settings = JSON.parse(localStorage.getItem(key)) || {};
    } catch (_) {}
    const system = matchMedia('(prefers-color-scheme: dark)');
    const options = ['auto', 'light', 'dark'];
    let mode = options.includes(settings.mode) ? settings.mode : 'auto';
    let solid = settings.solid === true;
    function paint() {
        const dark = mode === 'auto' ? system.matches : mode === 'dark';
        document.documentElement.dataset.theme = dark ? 'dark' : 'light';
        document.documentElement.dataset.solid = String(solid);
        const sheet = document.getElementById('ag-base-dark');
        if (sheet) sheet.media = dark ? 'all' : 'not all';
        window.dispatchEvent(new Event('apioai-appearance'));
    }
    window.apioaiAppearance = {
        get() {
            return { mode, solid };
        },
        set(next, reduced) {
            if (options.includes(next)) mode = next;
            solid = reduced === true;
            try {
                localStorage.setItem(key, JSON.stringify({ mode, solid }));
            } catch (_) {}
            paint();
        }
    };
    system.addEventListener('change', paint);
    paint();
})();
