'use strict';
'require baseclass';
'require form';

const LEDSlider = form.Value.extend({
	renderWidget(sectionId, optionIndex, cfgvalue) {
		const frame = form.Value.prototype.renderWidget.call(this, sectionId, optionIndex, cfgvalue);
		const slider = frame.querySelector('input');
		const value = slider.value;
		slider.min = 0;
		slider.max = 255;
		slider.type = 'range';
		slider.value = value;
		slider.classList.remove('cbi-input-text');
		frame.classList.add('oec-led-control');
		const output = E('output', { for: slider.id });
		frame.append(' ', output);
		const update = () => {
			const level = Number(slider.value);
			output.value = this.option === 'brightness' ? Number((level * 100 / 255).toFixed(1)) + '%' : slider.value;
			slider.setAttribute('aria-valuetext', output.value);
		};
		slider.addEventListener('input', update);
		slider.addEventListener('change', update);
		update();
		return frame;
	}
});

return baseclass.extend({
	trigger: _('Always on (kernel: default-on)'),
	description: _('The LED is always in default state on.'),
	kernel: true,

	addFormOptions: function(section) {
		const channels = [
			['color_red', _('Red'), '255'], ['color_green', _('Green'), '137'],
			['color_blue', _('Blue'), '143'], ['brightness', _('Brightness'), '255']
		];
		for (const [key, label, initial] of channels) {
			const option = section.option(LEDSlider, key, label);
			option.depends({ trigger: 'default-on', sysfs: 'oec:rgb:status' });
			option.default = initial;
			option.datatype = 'and(uinteger,range(0,255))';
			option.retain = true;
			option.rmempty = false;
		}
	}
});
