'use strict';
'require view';
'require rpc';
'require fs';
'require ui';
'require uci';
'require poll';

const boardCall = rpc.declare({ object: 'system', method: 'board' });
const infoCall = rpc.declare({ object: 'system', method: 'info' });
const cpuCall = rpc.declare({ object: 'luci', method: 'getCPUUsage' });
const interfacesCall = rpc.declare({
    object: 'network.interface',
    method: 'dump',
    expect: { interface: [] }
});
const modeCall = rpc.declare({ object: 'oecwrt.mode', method: 'read' });
const leasesCall = rpc.declare({ object: 'luci-rpc', method: 'getDHCPLeases' });
const optional = (request, fallback) => L.resolveDefault(request, fallback);
const icon = (name) => E('i', { class: 'ag-icon i-' + name, 'aria-hidden': 'true' });
const panel = (title, content, right) =>
    E('section', { class: 'ag-panel ag-glass' }, [
        E('div', { class: 'ag-card-head' }, [E('h2', {}, [title]), right || E('span')]),
        ...content
    ]);
const blank = '—';
const historyFile = '/tmp/apioai-traffic/history';
function snapshot() {
    return Promise.all([
        optional(infoCall(), {}),
        optional(cpuCall(), {}),
        optional(interfacesCall(), []),
        optional(modeCall(), {})
    ]);
}
function bytes(value) {
    if (!Number.isFinite(value)) return blank;
    if (value >= 1073741824) return (value / 1073741824).toFixed(1) + ' GiB';
    return Math.round(value / 1048576) + ' MiB';
}
function address(iface) {
    return iface?.['ipv4-address']?.[0]?.address;
}
function gateway(iface) {
    return iface?.route?.find((route) => route.target === '0.0.0.0' && +route.mask === 0)?.nexthop;
}
function leaseTime(seconds) {
    if (seconds === false) return '永久';
    const minutes = Math.ceil(seconds / 60);
    const hours = Math.floor(minutes / 60);
    return hours ? hours + ' 小时 ' + (minutes % 60) + ' 分' : minutes + ' 分';
}
function leaseTable(leases) {
    const headings = ['主机名 / MAC', 'IPv4 地址', '剩余时间'];
    const rows = leases.map((lease) => {
        const host = lease.hostname && lease.hostname !== '*' ? lease.hostname : lease.macaddr || blank;
        return E('tr', {}, [host, lease.ipaddr, leaseTime(lease.expires)].map((text) => E('td', {}, [text])));
    });
    return E('table', { class: 'ag-lease-table', 'aria-label': 'IPv4 DHCP 租约' }, [
        E('thead', {}, [E('tr', {}, headings.map((text) => E('th', { scope: 'col' }, [text])))]),
        E('tbody', {}, rows)
    ]);
}
function duration(s) {
    if (!Number.isFinite(s)) return blank;
    return (
        Math.floor(s / 86400) +
        ' 天 ' +
        (Math.floor(s / 3600) % 24) +
        ' 小时 ' +
        (Math.floor(s / 60) % 60) +
        ' 分'
    );
}
function fraction(used, total) {
    return Number.isFinite(used) && total > 0 ? Math.max(0, Math.min(100, (100 * used) / total)) : NaN;
}
function makeChart() {
    let hours = 1,
        role = '',
        uptime = 0,
        records = [];
    const down = E('strong'),
        up = E('strong'),
        note = E('p', { class: 'ag-note' });
    const canvas = E('canvas', { role: 'img', 'aria-label': '当前上游接口的收发速率' });
    const ranges = E('div', {
        class: 'ag-segmented ag-periods',
        role: 'group',
        'aria-label': '流量时间范围'
    });
    function metric(label, kind, node) {
        return E('div', {}, [
            E('small', {}, [E('b', { class: 'ag-key ag-' + kind }), label]),
            node,
            E('em', {}, ['Mbps'])
        ]);
    }
    function draw() {
        for (const button of ranges.children)
            button.setAttribute('aria-pressed', String(Number(button.dataset.hours) === hours));
        const width = canvas.clientWidth,
            height = canvas.clientHeight;
        if (!width || !height) return;
        const n = 60,
            span = hours * 3600,
            start = uptime - span,
            step = span / n;
        const bins = Array.from({ length: n }, () => ({ t: 0, rx: 0, tx: 0 }));
        let sumRX = 0,
            sumTX = 0,
            covered = 0;
        for (const [end, dt, source, rx, tx] of records) {
            if (source !== role || end <= start || end - dt >= uptime) continue;
            const from = Math.max(start, end - dt),
                to = Math.min(end, uptime);
            for (
                let i = Math.max(0, Math.floor((from - start) / step));
                i < n && start + i * step < to;
                i++
            ) {
                const t = Math.min(to, start + (i + 1) * step) - Math.max(from, start + i * step);
                if (t <= 0) continue;
                bins[i].t += t;
                bins[i].rx += t * rx;
                bins[i].tx += t * tx;
                covered += t;
                sumRX += t * rx;
                sumTX += t * tx;
            }
        }
        down.textContent = covered ? (sumRX / covered / 1e6).toFixed(2) : blank;
        up.textContent = covered ? (sumTX / covered / 1e6).toFixed(2) : blank;
        note.textContent = covered
            ? '已采样 ' +
              (covered < 60 ? Math.round(covered) + ' 秒' : Math.round(covered / 60) + ' 分钟') +
              ' · 重启后重新累计'
            : '等待上游接口采样';
        const css = getComputedStyle(document.documentElement),
            ink = (k) => css.getPropertyValue(k).trim();
        const ratio = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(height * ratio);
        const c = canvas.getContext('2d');
        c.scale(ratio, ratio);
        const left = 38,
            right = width - 5,
            top = 8,
            bottom = height - 21;
        const peak = Math.max(1, ...bins.filter((b) => b.t).map((b) => Math.max(b.rx, b.tx) / b.t / 1e6));
        const magnitude = 10 ** Math.floor(Math.log10(peak)),
            ceil = Math.ceil(peak / magnitude) * magnitude;
        c.font = '10px sans-serif';
        c.fillStyle = ink('--muted');
        c.strokeStyle = ink('--chart-grid');
        c.setLineDash([2, 4]);
        for (const part of [0, 0.5, 1]) {
            const y = bottom - (bottom - top) * part;
            c.beginPath();
            c.moveTo(left, y);
            c.lineTo(right, y);
            c.stroke();
            c.fillText(String(ceil * part), 0, y + 3);
        }
        c.setLineDash([]);
        c.fillText('−' + hours + ' 小时', left, height - 4);
        c.textAlign = 'right';
        c.fillText('现在', right, height - 4);
        for (const [field, color] of [
            ['rx', '--key'],
            ['tx', '--lilac']
        ]) {
            let prev = null;
            c.strokeStyle = ink(color);
            c.fillStyle = ink(color);
            c.lineWidth = 2;
            bins.forEach((b, i) => {
                if (!b.t) {
                    prev = null;
                    return;
                }
                const x = left + ((i + 0.5) / n) * (right - left),
                    y = bottom - (b[field] / b.t / 1e6 / ceil) * (bottom - top);
                if (prev) {
                    c.beginPath();
                    c.moveTo(prev[0], prev[1]);
                    c.lineTo(x, y);
                    c.stroke();
                } else {
                    c.beginPath();
                    c.arc(x, y, 1.8, 0, 2 * Math.PI);
                    c.fill();
                }
                prev = [x, y];
            });
        }
    }
    for (const h of [1, 6, 24]) {
        const button = E('button', { type: 'button', 'data-hours': String(h) }, [h + ' 小时']);
        button.addEventListener('click', () => {
            hours = h;
            draw();
        });
        ranges.append(button);
    }
    const node = panel(
        '网络流量',
        [
            E('div', { class: 'ag-rates' }, [metric('平均下载', 'down', down), metric('平均上传', 'up', up)]),
            E('div', { class: 'ag-plot' }, [canvas]),
            note
        ],
        ranges
    );
    new ResizeObserver(draw).observe(canvas.parentElement);
    window.addEventListener('apioai-appearance', draw);
    return {
        node,
        select(source, time) {
            role = source;
            uptime = time || 0;
            draw();
        },
        data(text) {
            records = String(text || '')
                .trim()
                .split('\n')
                .map((line) => {
                    const [end, dt, source, rx, tx] = line.trim().split(/\s+/);
                    return [Number(end), Number(dt), source, Number(rx), Number(tx)];
                })
                .filter(
                    ([t, dt, r, rx, tx]) =>
                        Number.isFinite(t) &&
                        dt > 0 &&
                        dt <= 125 &&
                        ['wan', 'oec_home'].includes(r) &&
                        rx >= 0 &&
                        tx >= 0 &&
                        Number.isFinite(rx + tx)
                );
            draw();
        }
    };
}
return view.extend({
    load() {
        return Promise.all([
            optional(boardCall(), {}),
            snapshot(),
            optional(fs.read(historyFile), ''),
            optional(leasesCall(), null),
            optional(uci.load('dhcp'), null)
        ]);
    },
    render([board, initial, history, initialLeases]) {
        const chart = makeChart(),
            ip = E('strong'),
            modeName = E('strong'),
            age = E('strong'),
            foot = E('span'),
            nextHop = E('dd'),
            dns = E('dd');
        function fact(label, value) {
            return E('div', {}, [E('small', {}, [label]), value]);
        }
        const identity = E('div', { class: 'ag-hero-content' }, [
            E('h2', {}, [board.hostname || blank]),
            E('p', {}, [[board.model, board.kernel].filter(Boolean).join(' · ')]),
            E('div', { class: 'ag-hero-facts' }, [
                fact('管理地址', ip),
                fact('工作模式', modeName),
                fact('运行时间', age)
            ])
        ]);
        const state = {};
        function port(key, title, glyph, tint) {
            const sub = E('small'),
                badge = E('span', { class: 'ag-state' });
            const row = E('button', { type: 'button', class: 'ag-iface-row' }, [
                E('span', { class: 'ag-tile ag-' + tint }, [icon(glyph)]),
                E('span', { class: 'ag-row-text' }, [E('strong', {}, [title]), sub]),
                badge
            ]);
            state[key] = { sub, badge };
            row.addEventListener('click', () => {
                const ifc = state[key].iface;
                const entries = [
                    ['接口', ifc?.interface],
                    ['网络设备', ifc?.l3_device || ifc?.device],
                    ['协议', ifc?.proto],
                    ['IPv4', address(ifc)],
                    ['网关', gateway(ifc)]
                ];
                ui.showModal(title, [
                    E(
                        'dl',
                        {},
                        entries.flatMap(([k, v]) => [E('dt', {}, [k]), E('dd', {}, [v || blank])])
                    ),
                    E('div', { class: 'right' }, [
                        E('button', { type: 'button', class: 'btn', click: ui.hideModal }, ['关闭'])
                    ])
                ]);
            });
            return row;
        }
        const ports = panel('网络接口', [
            port('wan', 'USB WAN', 'usb-symbol', 'mint'),
            port('lan', '有线 LAN', 'ethernet', 'lilac'),
            E('dl', { class: 'ag-upstream' }, [E('dt', {}, ['上游网关']), nextHop, E('dt', {}, ['DNS']), dns]),
            E('div', { class: 'ag-card-foot' }, [icon('hdd-network'), foot])
        ]);
        ports.classList.add('ag-ports');
        const meters = {};
        function resource(name, label, glyph) {
            const value = E('strong'),
                bar = E('meter', { min: 0, max: 100, 'aria-label': label });
            meters[name] = { value, bar };
            return E('div', {}, [E('span', {}, [icon(glyph), label]), value, bar]);
        }
        const resources = E('section', { class: 'ag-resources', 'aria-label': '设备资源' }, [
            E('div', { class: 'ag-card-head' }, [
                E('h3', {}, ['设备资源']),
                E('a', { href: L.url('admin', 'status', 'oecdetails'), class: 'ag-resources-link' }, ['系统详情 ›'])
            ]),
            E('div', { class: 'ag-resource-list' }, [
                resource('cpu', 'CPU 使用率', 'cpu'),
                resource('mem', '内存', 'memory'),
                resource('root', '系统存储', 'device-ssd')
            ])
        ]);
        const hero = E('article', { class: 'ag-hero ag-glass' }, [identity, resources]);
        const leaseBody = E('div'), leaseCount = E('span', { class: 'ag-muted' });
        const leasesPanel = panel('IPv4 DHCP 租约', [leaseBody], leaseCount);
        function showLeases(result) {
            const raw = result?.dhcp_leases;
            if (!Array.isArray(raw)) {
                leaseCount.textContent = '';
                leaseBody.replaceChildren(E('p', { class: 'ag-note' }, ['暂时无法读取租约']));
                return;
            }
            const activeLeases = raw.filter((lease) => lease.ipaddr && (lease.expires === false || lease.expires > 0));
            leaseCount.textContent = activeLeases.length + ' 条';
            if (!activeLeases.length) {
                leaseBody.replaceChildren(E('p', { class: 'ag-note' }, ['当前没有有效的 IPv4 租约']));
                return;
            }
            leaseBody.replaceChildren(leaseTable(activeLeases.slice(0, 3)));
            if (activeLeases.length > 3) {
                const more = E('button', { class: 'ag-more', type: 'button' }, ['查看全部租约']);
                more.addEventListener('click', () => ui.showModal('IPv4 DHCP 租约', [
                    leaseTable(activeLeases),
                    E('div', { class: 'right' }, [E('button', { type: 'button', class: 'btn', click: ui.hideModal }, ['关闭'])])
                ]));
                leaseBody.append(more);
            }
        }
        function meter(key, text, percent) {
            const m = meters[key];
            m.value.textContent = text;
            m.bar.hidden = !Number.isFinite(percent);
            if (!m.bar.hidden) m.bar.value = percent;
        }
        function update([info, cpu, net, mode]) {
            const known = ['router', 'static', 'dhcp'].includes(mode.mode),
                router = mode.mode === 'router';
            const iface = (name) => net.find((x) => x.interface === name);
            const wan = iface('wan'),
                lan = known ? iface(router ? 'lan' : 'oec_home') : null;
            ip.textContent = mode.current || address(lan) || blank;
            modeName.textContent = known
                ? router
                    ? '主路由'
                    : mode.mode === 'dhcp'
                      ? '旁路由 · DHCP'
                      : '旁路由 · 固定 IP'
                : blank;
            age.textContent = duration(info.uptime);
            for (const [key, port] of [
                ['wan', wan],
                ['lan', lan]
            ]) {
                const s = state[key];
                s.iface = port;
                s.sub.textContent = [port?.l3_device || port?.device, address(port)].filter(Boolean).join(' · ') || blank;
                s.badge.textContent =
                    key === 'wan' && known && !router ? '未启用' : port?.up ? '在线' : '未连接';
                s.badge.classList.toggle('ag-idle', s.badge.textContent !== '在线');
            }
            const dhcp = uci.get('dhcp', 'lan');
            const upstream = router ? wan : lan;
            nextHop.textContent = gateway(upstream) || blank;
            dns.textContent = upstream?.['dns-server']?.join(' · ') || blank;
            leasesPanel.hidden = !router || !dhcp || dhcp.ignore === '1';
            foot.textContent =
                !known || !dhcp
                    ? '下游 DHCP 状态未知'
                    : router && dhcp.ignore !== '1'
                      ? '下游 DHCP 已启用'
                      : '下游 DHCP 已关闭';
            const mem = info.memory || {},
                used = mem.total - (mem.available ?? mem.free + (mem.buffered || 0) + (mem.cached || 0));
            const cpuPct = parseFloat(cpu.cpuusage),
                disk = info.root || {};
            meter('cpu', Number.isFinite(cpuPct) ? cpuPct + '%' : blank, cpuPct);
            meter(
                'mem',
                Number.isFinite(used) ? bytes(used) + ' / ' + bytes(mem.total) : blank,
                fraction(used, mem.total)
            );
            meter(
                'root',
                disk.total ? bytes(disk.used * 1024) + ' / ' + bytes(disk.total * 1024) : blank,
                fraction(disk.used, disk.total)
            );
            chart.select(known ? (router ? 'wan' : 'oec_home') : '', info.uptime);
        }
        chart.data(history);
        update(initial);
        showLeases(initialLeases);
        poll.add(() => snapshot().then(update), 10);
        poll.add(() => optional(fs.read(historyFile), '').then(chart.data), 60);
        poll.add(() => leasesPanel.hidden ? Promise.resolve() : optional(leasesCall(), null).then(showLeases), 60);
        return E('div', { id: 'ag-dashboard', class: 'ag-dashboard' }, [
            hero,
            E('div', { class: 'ag-overview-grid' }, [chart.node, ports]),
            leasesPanel
        ]);
    },
    handleSaveApply: null,
    handleSave: null,
    handleReset: null
});
