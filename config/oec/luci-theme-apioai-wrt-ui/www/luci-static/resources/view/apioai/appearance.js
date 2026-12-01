'use strict';
'require view';
return view.extend({
    render() {
        const prefs = window.apioaiAppearance;
        if (!prefs) return E('p', {}, ['请在 LuCI 的系统设置中选用 apioai-wrt-ui。']);
        const select = E('select', { id: 'ag-look' }, [
            E('option', { value: 'auto' }, ['跟随系统']),
            E('option', { value: 'light' }, ['浅色']),
            E('option', { value: 'dark' }, ['深色'])
        ]);
        const check = E('input', { id: 'ag-reduce', type: 'checkbox' });
        function update() {
            const s = prefs.get();
            select.value = s.mode;
            check.checked = s.solid;
        }
        const change = () => prefs.set(select.value, check.checked);
        select.addEventListener('change', change);
        check.addEventListener('change', change);
        window.addEventListener('apioai-appearance', update);
        update();
        return E('section', { class: 'ag-panel ag-glass' }, [
            E('div', { class: 'ag-card-head' }, [E('h2', {}, ['apioai-wrt-ui'])]),
            E('div', { class: 'ag-setting-row' }, [E('label', { for: 'ag-look' }, ['外观模式']), select]),
            E('div', { class: 'ag-setting-row' }, [E('label', { for: 'ag-reduce' }, ['降低透明度']), check]),
            E('div', { class: 'ag-setting-row' }, [
                E('strong', {}, ['主题配色']),
                E('span', { class: 'ag-swatch' }, [E('b'), '#F4B9BD'])
            ]),
            E('p', { class: 'ag-note' }, ['外观偏好保存在当前浏览器。'])
        ]);
    },
    handleSaveApply: null,
    handleSave: null,
    handleReset: null
});
