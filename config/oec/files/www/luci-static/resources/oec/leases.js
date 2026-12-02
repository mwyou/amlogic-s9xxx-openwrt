'use strict';
'require baseclass';
'require rpc';
'require uci';
'require ui';
'require validation';

const access = rpc.declare({ object: 'session', method: 'access', params: ['scope','object','function'], expect: { access: false } });
const expire = rpc.declare({ object: 'oecwrt.leases', method: 'expire', params: ['family','ip','mac','duid','iaid'], expect: { result: 'failed' }, reject: true });
const pending = new Set();
let reservations = Promise.resolve();
let canReserve = false, canExpire = false, permissions;
const lower = value => String(value ?? '').toLowerCase();
const iaidHex = value => (typeof value === 'number' ? value.toString(16) : lower(value)).replace(/^0x/, '').replace(/^0+(?=.)/, '');
const duidHex = value => lower(value).replace(/:/g, '');

function leaseInfo(lease, v6) {
	const mac = lower(lease.macaddr), duid = duidHex(lease.duid), iaid = iaidHex(lease.iaid);
	const addresses = L.toArray(lease.ip6addrs || lease.ip6addr);
	const ip = v6 ? (addresses.find(v => !v.includes('/') || v.endsWith('/128')) || '').replace(/\/128$/, '') : lease.ipaddr;
	const words = v6 && ip ? validation.parseIPv6(ip) : null;
	const hostid = words ? (words[6] * 65536 + words[7]).toString(16) : '';
	return { family: v6 ? '6' : '4', ip, mac, duid, iaid, hostid, name: lease.hostname,
		valid: v6 ? Boolean(words && duid) : Boolean(ip && validation.parseIPv4(ip) && /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac)) };
}
function reservation(info) {
	let conflict = false;
	for (const host of uci.sections('dhcp', 'host')) {
		if (info.family === '4') {
			if (L.toArray(host.mac).some(mac => lower(mac) === info.mac))
				return L.toArray(host.ip).includes(info.ip) ? '已设为静态' : '已有静态绑定';
			if (L.toArray(host.ip).includes(info.ip)) conflict = true;
		} else {
			if (L.toArray(host.duid).some(entry => {
				const [duid, iaid] = String(entry).split('%');
				return duidHex(duid) === info.duid && (!iaid || iaidHex(iaid) === info.iaid);
			})) return iaidHex(host.hostid) === info.hostid ? '已设为静态' : '已有静态绑定';
			if (host.hostid && iaidHex(host.hostid) === info.hostid) conflict = true;
		}
	}
	return conflict ? '地址已保留' : '';
}
function note(text) { ui.addNotification(null, E('p', {}, [text])); }
async function stageReservation(info) {
	if (reservation(info)) return;
	let id;
	try {
		id = uci.add('dhcp', 'host');
		if (info.name) uci.set('dhcp', id, 'name', info.name);
		if (info.family === '4') {
			uci.set('dhcp', id, 'mac', [info.mac]); uci.set('dhcp', id, 'ip', info.ip);
		} else {
			uci.set('dhcp', id, 'duid', [info.duid + (info.iaid ? '%' + info.iaid : '')]);
			uci.set('dhcp', id, 'hostid', info.hostid);
		}
		await uci.save();
	} catch (err) {
		if (id) uci.remove('dhcp', id);
		note('静态租约保存失败。' + err.message);
		return;
	}
	await ui.changes.init();
	ui.changes.displayChanges();
}
function reserve(info, key, button) {
	if (pending.has(key) || reservation(info)) return;
	pending.add(key);
	button.disabled = true;
	// LuCI saves all locally staged sections together. Serialize clicks on different rows.
	reservations = reservations.then(() => stageReservation(info)).catch(err => {
		note('待应用配置列表刷新失败。' + err.message);
	}).finally(() => {
		pending.delete(key);
		const label = reservation(info);
		button.textContent = label || '设为静态';
		button.disabled = Boolean(label);
	});
	return reservations;
}
function confirmExpiry(info, key) {
	const yes = E('button', { type: 'button', class: 'btn cbi-button-negative' }, ['释放租约']);
	const cancel = E('button', { type: 'button', class: 'btn', click: () => ui.hideModal() }, [_('Cancel')]);
	yes.addEventListener('click', async () => {
		if (pending.has(key)) return;
		pending.add(key); yes.disabled = true; cancel.disabled = true;
		const messages = {
			released: '服务端租约已释放。', stale: '这条租约已过期或已变化，请查看刷新后的列表。',
			busy: '另一次租约操作正在进行，请稍后重试。', ambiguous: '多个 DHCP 实例记录了同一租约，无法确定所属实例。',
			still_active: '服务端仍报告这条租约，设备可能已重新续租。', unavailable: '当前无法读取提供这条租约的 DHCP 服务。'
		};
		try {
			const result = await expire(info.family, info.ip, info.mac, info.duid, info.iaid);
			ui.hideModal(); note(messages[result] || '释放失败，请刷新后重试。');
		} catch (err) { ui.hideModal(); note('释放失败。' + err.message); }
		finally { pending.delete(key); }
	});
	ui.showModal('释放 DHCP 租约', [
		E('p', {}, [info.name ? info.name + ' · ' + info.ip : info.ip]),
		E('p', {}, ['释放路由器上的这条租约后，在线设备可能继续使用当前地址或再次申请。静态绑定会保留。']),
		E('div', { class: 'right' }, [cancel, yes])
	]);
}
return baseclass.extend({
	load() {
		if (!permissions) permissions = Promise.all([
			L.resolveDefault(access('uci', 'dhcp', 'write'), false),
			L.resolveDefault(access('ubus', 'oecwrt.leases', 'expire'), false)
		]).then(([reserve, release]) => { canReserve = reserve; canExpire = release; });
		return permissions;
	},
	available() { return L.hasViewPermission() && (canReserve || canExpire); },
	actions(lease, v6) {
		const info = leaseInfo(lease, v6);
		const key = [info.family, info.ip, info.mac, info.duid, info.iaid].join('/');
		const controls = [];
		if (canReserve) {
			const label = reservation(info);
			controls.push(E('button', { type: 'button', class: 'cbi-button cbi-button-apply',
				disabled: label || !info.valid || pending.has(key) ? 'disabled' : null,
				click: ev => reserve(info, key, ev.currentTarget) }, [label || '设为静态']));
		}
		if (canExpire) controls.push(E('button', { type: 'button', class: 'cbi-button cbi-button-negative',
			disabled: !info.valid || (v6 && !info.iaid) || pending.has(key) ? 'disabled' : null,
			click: () => confirmExpiry(info, key) }, ['释放租约']));
		return E('div', { class: 'control-group', style: 'flex-wrap:wrap;gap:5px' }, controls);
	}
});
