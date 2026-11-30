'use strict';
'require baseclass';
'require form';

return baseclass.extend({
	trigger: _('Always on (kernel: default-on)'),
	description: _('The LED is always in default state on.'),
	kernel: true,

	addFormOptions: function(section) {
		const channels = { color_red: _('Red'), color_green: _('Green'), color_blue: _('Blue') };
		for (const [key, label] of Object.entries(channels)) {
			const option = section.option(form.Value, key, label);
			option.depends({ trigger: 'default-on', sysfs: 'oec:rgb:status' });
			option.datatype = 'and(uinteger,range(0,255))';
			option.retain = true;
			option.rmempty = false;
		}
	}
});
