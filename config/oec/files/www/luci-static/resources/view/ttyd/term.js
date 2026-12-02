'use strict';
'require view';
'require uci';
'require rpc';

const ticket = rpc.declare({ object: 'oecwrt.terminal', method: 'ticket', expect: { ticket: '' } });
const warning = text => E('div', { class: 'alert-message warning' }, [text]);

return view.extend({
	load() { return uci.load('ttyd'); },
	async render() {
		const config = uci.sections('ttyd', 'ttyd')[0] || {};
		const port = config.port || '7681';
		if (port === '0') return warning(_('Random ttyd port (port=0) is not supported.'));
		const proto = config.ssl === '1' ? 'https:' : 'http:';
		const url = new URL(config.url_override || proto + '//' + location.hostname + ':' + port, location.href);
		if (!['http:', 'https:'].includes(url.protocol)) return warning('终端地址需要使用 HTTP 或 HTTPS。');
		if (String(config.command || '').trim().replace(/\s+/g, ' ') === '/bin/login -f root') {
			if (url.hostname !== location.hostname || (url.origin !== location.origin && (url.protocol !== proto || (url.port || (proto === 'https:' ? '443' : '80')) !== String(port))))
				return warning('管理员终端需要使用路由器本机的 ttyd 地址或同源代理。');
			if (location.protocol === 'https:' && url.protocol !== 'https:')
				return warning('当前使用 HTTPS 管理，请在终端配置中启用 SSL 或填写同源 HTTPS 代理地址。');
			try {
				const value = await ticket();
				if (!/^[0-9a-f]{32}$/.test(value)) throw new Error();
				url.searchParams.set('arg', value);
			} catch (_) { return warning('请使用已登录的 LuCI 管理员账号重新打开终端。'); }
		}
		return E('iframe', { src: url.href, title: _('Terminal'), referrerpolicy: 'no-referrer',
			style: 'width:100%;min-height:500px;border:0;border-radius:3px;resize:vertical' });
	},
	handleSaveApply: null, handleSave: null, handleReset: null
});
