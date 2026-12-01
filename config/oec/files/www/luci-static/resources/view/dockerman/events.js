'use strict';
'require fs';
'require dockerman.common as dm';

return dm.dv.extend({
	render() {
		let events = [], pending = false;
		const option = (value, label) => E('option', { value }, [label]);
		const type = E('select', { class: 'cbi-input-select', id: 'event-type-filter' }, [option('', _('All Types'))]);
		const action = E('select', { class: 'cbi-input-select', id: 'event-subtype-filter' });
		const from = E('input', { type: 'datetime-local', id: 'event-from-date', step: 1 });
		const to = E('input', { type: 'datetime-local', id: 'event-to-date', step: 1 });
		const status = E('span', { role: 'status', 'aria-live': 'polite' });
		const rows = E('tbody');
		const raw = E('textarea', { readonly: true, rows: 12, style: 'width:100%;font-family:monospace' });
		const refresh = E('button', { type: 'button', class: 'btn cbi-button', click: reload }, [_('Refresh')]);
		const cell = value => E('td', { class: 'td' }, [String(value ?? '')]);

		const filter = () => {
			const start = from.value ? new Date(from.value).getTime() / 1000 : -Infinity;
			const end = to.value ? new Date(to.value).getTime() / 1000 : Infinity;
			const visible = events.filter(event => (!type.value || event.Type === type.value) &&
				(!action.value || event.Action?.split(':')[0] === action.value) && event.time >= start && event.time <= end);
			rows.replaceChildren(...visible.map(event => E('tr', { class: 'tr' }, [
				cell(new Date(event.time * 1000).toLocaleString()), cell(dm.Types[event.Type]?.i18n || event.Type),
				cell(event.Action), cell(this.objectToText(event.Actor)), cell(event.scope)
			])));
			if (!visible.length)
				rows.appendChild(E('tr', { class: 'tr' }, [E('td', { class: 'td', colspan: 5 }, [_('No events found')])]));
			raw.value = JSON.stringify(visible, null, 2);
		};

		function updateActions() {
			const known = dm.Types[type.value]?.sub || {};
			const names = new Set(Object.keys(known));
			for (const event of events)
				if (event.Type === type.value && event.Action) names.add(event.Action.split(':')[0]);
			const selected = action.value;
			action.disabled = !type.value;
			action.replaceChildren(option('', type.value ? _('All Subtypes') : _('Select Type First')),
				...Array.from(names, name => option(name, known[name]?.i18n || name)));
			action.value = names.has(selected) ? selected : '';
		}

		async function reload() {
			if (pending) return;
			pending = refresh.disabled = true;
			status.textContent = _('Loading…');
			try {
				const reply = await fs.exec('/usr/libexec/oec-docker-events');
				if (reply.code !== 0) throw new Error(reply.stderr?.trim() || _('Docker request failed'));
				const lines = (reply.stdout || '').split('\n').map(line => line.replace(/^\x1e/, '').trim());
				const history = lines.filter(Boolean).map(line => JSON.parse(line));
				const selected = type.value;
				events = history;
				const names = new Set([...Object.keys(dm.Types), ...events.map(event => event.Type).filter(Boolean)]);
				type.replaceChildren(option('', _('All Types')), ...Array.from(names, name => option(name, dm.Types[name]?.i18n || name)));
				type.value = names.has(selected) ? selected : '';
				updateActions();
				filter();
				status.textContent = '';
			} catch (error) {
				status.textContent = _('Failed to load events: %s').format(error.message);
			} finally {
				pending = refresh.disabled = false;
			}
		}

		type.addEventListener('change', () => { updateActions(); filter(); });
		for (const field of [action, from, to]) field.addEventListener('change', filter);
		function field(label, control, ...buttons) {
			return E('div', { class: 'cbi-value' }, [E('label', { class: 'cbi-value-title', for: control.id }, [label]),
				E('div', { class: 'cbi-value-field' }, [control, ...buttons])]);
		}
		function timeButton(control, label, pick) {
			return E('button', { type: 'button', class: 'btn cbi-button', click: () => {
				const date = pick();
				control.value = new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
				filter();
			} }, [label]);
		}
		updateActions();
		const view = E('div', { class: 'cbi-map' }, [E('h2', {}, [_('Docker - Events')]),
			E('div', { class: 'cbi-section' }, [field(_('Type'), type), field(_('Subtype'), action),
				field(_('From'), from, timeButton(from, _('Now'), () => new Date()), timeButton(from, '0', () => new Date(0))),
				field(_('To'), to, timeButton(to, _('Now'), () => new Date())), refresh, ' ', status]),
			E('div', { class: 'cbi-section' }, [E('table', { class: 'table' }, [E('thead', {}, [E('tr', { class: 'tr' },
				[_('Time'), _('Type'), _('Action'), _('Actor'), _('Scope')].map(label => E('th', { class: 'th' }, [label])))]), rows])]),
			E('div', { class: 'cbi-section' }, [E('h3', {}, [_('Operational Output')]), raw])
		]);
		reload();
		return view;
	},
	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
