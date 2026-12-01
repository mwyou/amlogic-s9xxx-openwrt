'use strict';
'require baseclass';
'require ui';

const shortcuts = [
    ['admin/status/overview', 'grid-1x2', '状态总览'],
    ['admin/network/network', 'diagram-3', '网络接口'],
    ['admin/network/oecmode', 'arrow-left-right', '工作模式'],
    ['admin/system/apioai', 'palette', '外观设置']
];
const icon = (name) => E('i', { class: 'ag-icon i-' + name, 'aria-hidden': 'true' });
const url = (parts) => L.url(...parts);
// LuCI resolves aliases for navigation. Walk the original children so sibling
// tabs remain reachable and an alias cannot recursively reintroduce its parent.
const children = (node) => node ? ui.menu.getChildren(node).map((item) => node.children[item.name]) : [];
const current = L.env.dispatchpath.join('/');
function at(tree, parts) {
    let node = tree;
    for (const part of parts) node = children(node).find((child) => child.name === part);
    return node;
}
function link(path, label, glyph) {
    return E(
        'a',
        { href: url(path), 'aria-current': path.join('/') === current ? 'page' : null },
        glyph ? [icon(glyph), E('span', {}, [label])] : [label]
    );
}
function branch(node, path) {
    const items = children(node);
    if (!items.length) return link(path, _(node.title));
    const group = E('details', {}, [E('summary', {}, [_(node.title)])]);
    group.open = current === path.join('/') || current.startsWith(path.join('/') + '/');
    if (node.action && !['firstchild', 'alias'].includes(node.action.type))
        group.append(link(path, _(node.title)));
    for (const child of items) group.append(branch(child, [...path, child.name]));
    return group;
}
return baseclass.extend({
    __init__() {
        const toggle = document.getElementById('ag-toggle-look');
        toggle.addEventListener('click', () => {
            const theme = document.documentElement.dataset.theme;
            window.apioaiAppearance.set(
                theme === 'dark' ? 'light' : 'dark',
                window.apioaiAppearance.get().solid
            );
        });
        ui.menu.load().then((tree) => {
            const nav = document.getElementById('ag-nav');
            for (const [path, glyph, title] of shortcuts) {
                const parts = path.split('/');
                if (at(tree, parts)) nav.append(link(parts, title, glyph));
            }
            const dialog = document.getElementById('ag-menu-dialog');
            const open = E('button', { type: 'button', 'aria-haspopup': 'dialog' }, [
                icon('grid'),
                E('span', {}, ['全部菜单'])
            ]);
            nav.append(open);
            open.addEventListener('click', () => {
                const menu = document.getElementById('ag-tree');
                if (!menu.childElementCount) {
                    for (const top of children(tree)) {
                        if (top.name === 'admin') {
                            for (const item of children(top)) menu.append(branch(item, ['admin', item.name]));
                        } else {
                            menu.append(branch(top, [top.name]));
                        }
                    }
                }
                dialog.showModal();
            });
            dialog.querySelector('button').addEventListener('click', () => dialog.close());
            const tabs = document.getElementById('ag-tabs');
            // Third-level pages such as Dockerman expose their children as LuCI tabs.
            for (let depth = 3; depth <= L.env.dispatchpath.length; depth++) {
                const parts = L.env.dispatchpath.slice(0, depth);
                for (const item of children(at(tree, parts)))
                    tabs.append(link([...parts, item.name], _(item.title)));
            }
            tabs.hidden = !tabs.childElementCount;
        });
    }
});
