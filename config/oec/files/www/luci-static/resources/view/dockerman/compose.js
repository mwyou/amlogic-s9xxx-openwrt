'use strict';
'require view';
'require rpc';
'require poll';

const api = {};
for (const [method, params] of Object.entries({
	projects: [], read: ['project'], status: ['project'], ps: ['project'],
	validate: ['project', 'yaml'], save: ['project', 'yaml', 'revision'],
	deploy: ['project', 'revision'], stop: ['project', 'revision']
})) {
	api[method] = rpc.declare({ object: 'oecwrt.compose', method, params });
}

async function call(method, ...params) {
	const reply = await api[method](...params);
	if (reply.error)
		throw new Error(reply.error);
	return reply;
}

return view.extend({
	load() {
		return call('projects');
	},

	render(data) {
		if (data.storage_ready === false || data.storage_ready === 0)
			return E('div', { class: 'cbi-map' }, [
				E('h2', {}, '编排'),
				E('p', { class: 'cbi-section-descr' }, '请将硬盘接到 OEC 的 SATA 口并挂载，再启动 Docker。多个分区时，将选用的分区挂载到 /mnt/oec-sata。')
			]);
		const project = E('select', { class: 'cbi-input-select', 'aria-label': '编排项目' });
		const name = E('input', { type: 'text', class: 'cbi-input-text', maxlength: 63,
			placeholder: '例如 my-app', 'aria-label': '新项目名称' });
		const yaml = E('textarea', { class: 'cbi-input-textarea', rows: 17, wrap: 'off',
			spellcheck: 'false', style: 'width:100%;font-family:monospace', 'aria-label': 'Compose YAML',
			placeholder: 'services:\n  web:\n    image: nginx:alpine' });
		const notice = E('p', { role: 'status', 'aria-live': 'polite' });
		const output = E('pre', { style: 'white-space:pre-wrap;overflow-wrap:anywhere' });
		const controls = {};
		const writable = L.hasViewPermission();
		let selected = '', original = '', revision = '', waiting = false, running = false, epoch = 0;

		function refresh() {
			const valid = /^[a-z0-9][a-z0-9_-]{0,62}$/.test(selected || name.value);
			const editable = writable && !waiting && !running;
			project.disabled = waiting;
			name.disabled = !editable;
			name.hidden = !!selected;
			yaml.readOnly = !editable;
			controls.validate.disabled = controls.deploy.disabled = !(editable && valid && yaml.value.trim());
			controls.save.disabled = controls.deploy.disabled || (selected && original === yaml.value);
			controls.stop.disabled = !(editable && selected && original === yaml.value);
			controls.ps.disabled = waiting || !selected;
			output.hidden = !output.textContent;
		}

		function fillProjects(entries) {
			project.replaceChildren(E('option', { value: '' }, '新建项目…'),
				...entries.map(value => E('option', { value }, value)));
			project.value = selected;
		}

		const labels = { running: '进行中', done: '完成', failed: '失败', interrupted: '中断' };
		async function showJob(current, id) {
			const job = await call('status', current);
			if (id !== epoch) return;
			running = job.state === 'running';
			if (job.state !== 'idle') {
				notice.textContent = (job.operation === 'stop' ? '停止' : '部署') + (labels[job.state] || job.state);
				output.textContent = job.log || '';
			}
			refresh();
		}

		async function choose(switchTo) {
			const id = ++epoch;
			waiting = true;
			running = false;
			selected = switchTo;
			project.value = switchTo;
			name.value = original = yaml.value = revision = notice.textContent = output.textContent = '';
			refresh();
			try {
				if (switchTo) {
					const entry = await call('read', switchTo);
					if (id !== epoch) return;
					yaml.value = original = entry.yaml;
					revision = entry.revision;
					await showJob(switchTo, id);
				}
			} catch (error) {
				if (id === epoch) notice.textContent = error.message;
			} finally {
				if (id === epoch) { waiting = false; refresh(); }
			}
		}

		project.addEventListener('change', () => {
			const next = project.value;
			if (yaml.value !== original && !window.confirm('放弃当前未保存的 YAML？')) {
				project.value = selected;
				return;
			}
			choose(next);
		});
		name.addEventListener('input', refresh);
		yaml.addEventListener('input', refresh);

		async function action(method) {
			const current = selected || name.value;
			const id = ++epoch;
			waiting = true;
			notice.textContent = output.textContent = '';
			refresh();
			try {
				if (method === 'validate') {
					await call('validate', current, yaml.value);
					notice.textContent = 'YAML 校验通过';
				} else if (method === 'ps') {
					const reply = await call('ps', current);
					output.textContent = reply.output || '暂无容器';
				} else {
					if (method === 'save' || (method === 'deploy' && (!selected || yaml.value !== original))) {
						const reply = await call('save', current, yaml.value, revision);
						revision = reply.revision;
						original = yaml.value;
						if (!selected) {
							selected = current;
							fillProjects((await call('projects')).projects);
						}
						notice.textContent = 'YAML 已保存';
					}
					if (method === 'deploy' || method === 'stop') {
						await call(method, current, revision);
						running = true;
						await showJob(current, id);
					}
				}
			} catch (error) {
				notice.textContent = error.message;
			} finally {
				waiting = false;
				refresh();
			}
		}

		function button(key, text, primary) {
			return controls[key] = E('button', { type: 'button',
				class: primary ? 'btn cbi-button cbi-button-apply' : 'btn cbi-button',
				click: () => action(key) }, text);
		}

		const page = E('div', { class: 'cbi-map' }, [
			E('h2', {}, '编排'),
			E('div', { class: 'cbi-section' }, [
				E('div', { class: 'cbi-value' }, [E('label', { class: 'cbi-value-title' }, '项目'),
					E('div', { class: 'cbi-value-field' }, [project, ' ', name])]),
				E('label', {}, 'Compose YAML'), yaml,
				E('div', { class: 'cbi-page-actions' }, [
					button('validate', '校验'), ' ', button('save', '保存'), ' ', button('deploy', '部署', true),
					' ', button('stop', '停止'), ' ', button('ps', '服务状态')
				]),
				notice, output
			])
		]);
		fillProjects(data.projects);
		choose(data.projects[0] || '');
		poll.add(() => {
			if (document.contains(page) && running && !waiting && selected)
				return showJob(selected, epoch).catch(error => { notice.textContent = error.message; });
		}, 3);
		return page;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
