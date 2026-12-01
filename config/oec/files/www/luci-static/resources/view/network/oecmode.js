'use strict';
'require view';
'require rpc';

const read = rpc.declare({ object: 'oecwrt.mode', method: 'read' });
const apply = rpc.declare({
	object: 'oecwrt.mode', method: 'apply',
	params: ['mode', 'ip', 'mask', 'gateway', 'dns', 'start', 'end', 'revision']
});

function addressNumber(ip) {
	const octets = ip.split('.');
	return octets.length === 4 && octets.every(s => /^(0|[1-9]\d{0,2})$/.test(s) && +s < 256)
		? octets.reduce((n, s) => n * 256 + Number(s), 0) : NaN;
}

function dotted(n) {
	return [24, 16, 8, 0].map(bits => (n >>> bits) & 255).join('.');
}

return view.extend({
	load: read,
	render(data) {
		const canWrite = L.hasViewPermission();
		const labels = { router: '主路由', dhcp: '旁路由（自动获取 IP）', static: '旁路由（固定 IP）' };
		const form = E('form', { class: 'cbi-section' });
		const notice = E('p', { role: 'status', 'aria-live': 'polite' });
		const hint = E('p');
		const fields = {};
		const rows = {};
		function row(key, label, input) {
			input.id = 'oec-mode-' + key;
			fields[key] = input;
			rows[key] = E('div', { class: 'cbi-value' }, [
				E('label', { class: 'cbi-value-title', for: input.id }, label),
				E('div', { class: 'cbi-value-field' }, input)
			]);
			form.appendChild(rows[key]);
			return input;
		}
		function select(key, label, choices, initial) {
			const el = row(key, label, E('select', { class: 'cbi-input-select' },
				choices.map(([value, title]) => E('option', { value }, title))));
			el.value = initial;
			return el;
		}
		function input(key, label, value, placeholder) {
			const el = row(key, label, E('input', { type: 'text', class: 'cbi-input-text',
				autocomplete: 'off', spellcheck: 'false', placeholder: placeholder || '' }));
			el.value = value || '';
			el.required = key !== 'dns';
			if (key !== 'dns') el.inputMode = 'decimal';
			return el;
		}
		const role = select('role', '工作模式', [['router', '主路由'], ['home', '旁路由']], data.mode === 'router' ? 'router' : 'home');
		const method = select('method', '旁路由管理地址', [['dhcp', '自动获取（DHCP）'], ['static', '固定 IP']], data.mode === 'static' ? 'static' : 'dhcp');
		input('routerIp', 'OEC 管理 IP／下游网关', data.router.ip);
		input('routerMask', '子网掩码', data.router.mask);
		input('start', 'DHCP 起始地址', data.router.start);
		input('end', 'DHCP 结束地址', data.router.end);
		input('homeIp', 'OEC 管理 IP', data.static.ip, '主路由 LAN 网段内的空闲地址');
		input('homeMask', '子网掩码', data.static.mask || '255.255.255.0');
		input('gateway', '上游网关', data.static.gateway, '家中主路由的 LAN 地址');
		input('dns', 'DNS 服务器（可选）', data.static.dns, '默认使用网关，多个地址用空格分开');
		// When moving an intact pool to a different subnet of the same size,
		// carry its host offsets across. Leave manually entered ranges editable.
		let oldRouterIP = data.router.ip;
		fields.routerIp.addEventListener('change', () => {
			const mask = addressNumber(fields.routerMask.value), size = 4294967296 - mask;
			const oldBase = Math.floor(addressNumber(oldRouterIP) / size) * size;
			const base = Math.floor(addressNumber(fields.routerIp.value) / size) * size;
			if (Number.isFinite(base) && Number.isFinite(oldBase) && oldBase !== base) {
				for (const key of ['start', 'end']) {
					const offset = addressNumber(fields[key].value) - oldBase;
					if (offset > 0 && offset < size - 1) fields[key].value = dotted(base + offset);
				}
			}
			oldRouterIP = fields.routerIp.value;
		});
		const submit = E('button', { class: 'btn cbi-button cbi-button-apply', type: 'submit' }, '保存并应用');
		let busy = false;
		const mode = () => role.value === 'router' ? 'router' : method.value;
		function refresh() {
			const selected = mode();
			for (const key of Object.keys(fields)) {
				const visible = key === 'role' || (key === 'method' ? role.value === 'home' :
					['routerIp', 'routerMask', 'start', 'end'].includes(key) ? selected === 'router' : selected === 'static');
				rows[key].style.display = visible ? '' : 'none';
				fields[key].disabled = !visible || !canWrite || busy;
			}
			submit.disabled = busy || !canWrite;
			hint.textContent = selected === 'router'
				? '原生网口向下游提供 DHCP。应用后有 8 秒可将网线换接到电脑或独立交换机。'
				: '将原生网口接到家中主路由的 LAN。OEC 会关闭下游 DHCP 和 IPv6 路由通告。' +
					(selected === 'dhcp' ? '应用后请在主路由的 DHCP 客户端列表中查找 OECWRT。' : '');
		}
		role.addEventListener('change', refresh);
		method.addEventListener('change', refresh);
		form.append(hint, E('div', { class: 'cbi-page-actions' }, submit), notice);
		form.addEventListener('submit', async ev => {
			ev.preventDefault();
			if (busy || !canWrite || !form.reportValidity()) return;
			const selected = mode(), primary = selected === 'router';
			const address = selected === 'dhcp' ? '' : fields[primary ? 'routerIp' : 'homeIp'].value.trim();
			busy = true;
			refresh();
			notice.textContent = '正在校验并保存…';
			try {
				const result = await apply(selected, address, fields[primary ? 'routerMask' : 'homeMask'].value.trim(),
					fields.gateway.value.trim(), fields.dns.value.trim(), fields.start.value.trim(), fields.end.value.trim(), data.revision);
				if (!result.accepted) throw new Error(result.error || '切换失败。');
				notice.textContent = '已保存，8 秒后应用。';
				if (result.address) {
					const url = new URL(window.location.href);
					url.hostname = result.address;
					notice.append('请重新连接后打开 ', E('a', { href: url.href }, result.address), '。');
				} else {
					notice.append('请在家中主路由的 DHCP 客户端列表查找 OECWRT，用分配到的 IP 重新登录。');
				}
			} catch (e) {
				notice.textContent = e.message;
				busy = false;
				refresh();
			}
		});
		refresh();
		return E('div', { class: 'cbi-map' }, [E('h2', {}, '工作模式'),
			E('p', {}, '当前模式：' + labels[data.mode] + '　管理地址：' + (data.current || '等待网络地址')), form]);
	},
	handleSaveApply: null, handleSave: null, handleReset: null
});
