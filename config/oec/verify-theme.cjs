'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright-core');
const base = 'http://127.0.0.1:8081/cgi-bin/luci/';

async function verifyLeaseActions(page, table) {
    const content = page.locator('.ag-content-scroll');
    const previousTop = await content.evaluate(el => el.scrollTop);
    const row = table.locator('tr').filter({ has: page.getByText(process.env.OEC_TEST_LEASE, { exact: true }) });
    const reserve = row.getByRole('button', { name: '设为静态' });
    await reserve.waitFor();
    assert.ok(await reserve.isEnabled());
    await row.getByRole('button', { name: '释放租约' }).click();
    const dialog = page.locator('#modal_overlay .modal');
    await dialog.getByText('释放 DHCP 租约', { exact: true }).waitFor();
    await dialog.getByRole('button', { name: /取消|Cancel/ }).click();
    await dialog.waitFor({ state: 'hidden' });
    await content.evaluate((el, top) => el.scrollTo({ top, behavior: 'instant' }), previousTop);
}

(async () => {
    const password = fs.readFileSync(0, 'utf8');
    const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    const errors = [];
    const shots = process.env.OEC_UI_SHOTS;
    if (shots) fs.mkdirSync(shots, { recursive: true });
    let page;
    try {
        page = await browser.newPage({ viewport: { width: 1320, height: 820 }, colorScheme: 'light' });
        page.setDefaultTimeout(35000);
        page.on('pageerror', (e) => errors.push(e.message));
        await page.goto(base + 'admin/status/overview');
        assert.equal(await page.locator('body.ag-auth').count(), 1);
        assert.equal(await page.locator('link[rel=stylesheet][href*="/argon/"]').count(), 0);
        const wallpaperLoaded = await page.evaluate(async () => {
            const background = getComputedStyle(document.body, '::before').backgroundImage;
            const url = background.match(/url\("([^"]+\/apioai-wrt-ui\/login-background\.png)"\)/)?.[1];
            if (!url) return false;
            const image = new Image();
            image.src = url;
            await image.decode();
            return image.naturalWidth > 0;
        });
        assert.ok(wallpaperLoaded, 'Login wallpaper must load from the firmware');
        assert.ok(await page.locator('.ag-login img').evaluate(async img => { await img.decode(); return img.naturalWidth > 0; }));
        const loginPassword = page.locator('[name=luci_password]');
        await loginPassword.focus();
        assert.deepEqual(await loginPassword.evaluate(el => [
            getComputedStyle(el.closest('label')).outlineStyle, getComputedStyle(el).outlineStyle
        ]), ['none', 'solid']);
        if (shots) await page.screenshot({ path: path.join(shots, 'login.png') });
        await page.locator('[name=luci_username]').fill('root');
        await page.locator('[name=luci_password]').fill(password);
        await page.locator('form button[type=submit]').click();
        const dashboard = page.locator('#ag-dashboard');
        await dashboard.locator('.ag-hero-facts').getByText('192.168.1.1', { exact: true }).waitFor();
        assert.equal(await page.locator('.ag-heading h1').innerText(), '状态总览');
        const sidebar = page.locator('.ag-sidebar');
        await sidebar.locator('.ag-nav-group h2').first().waitFor();
        assert.deepEqual(await sidebar.evaluate(el => ['.ag-nav-group h2', '.ag-nav-group li > a'].map(selector =>
            getComputedStyle(el.querySelector(selector)).fontSize)), ['16px', '15px']);
        const edges = await sidebar.evaluate((el) => {
            const rect = el.getBoundingClientRect();
            return [rect.top, innerHeight - rect.bottom];
        });
        assert.ok(edges.every((gap) => gap >= 12 && gap <= 28), 'Desktop sidebar should fill the viewport');
        assert.equal(await sidebar.getByText('apioai-wrt-ui', { exact: true }).count(), 0);
        await dashboard.getByText('下游 DHCP 已启用').waitFor();
        await dashboard.locator('.ag-hero .ag-resource-list meter').first().waitFor();
        const summary = dashboard.locator(':scope > .ag-hero');
        assert.equal(await sidebar.getByRole('link', { name: '主题设置', exact: true }).count(), 1);
        assert.equal(await sidebar.locator('a[href*="/amlogic"]').count(), 0);
        const wear = await page.evaluate(async () => {
            const health = await L.require('apioai.emmc');
            const panel = health.render([{ a: '0x03', b: '0x0b', pre_eol: '0x01' }, { measure: 'remaining', percent: 12 }]);
            return [...panel.querySelectorAll('.ag-wear')].map(row => [row.querySelector('strong').textContent,
                row.querySelector('.ag-wear-track').style.getPropertyValue('--wear-end')]);
        });
        assert.deepEqual(wear, [['20–30%', '30%'], ['超过额定寿命', '100%'], ['88%', '88%']]);
        await summary.locator(':scope > .ag-resources > .ag-accelerators').waitFor({ state: 'attached' });
        const summaryBorders = async el => {
            const resources = el.querySelector(':scope > .ag-resources');
            const existing = el.querySelector(':scope > .ag-emmc');
            // The CI guest usually has no eMMC. Exercise the same optional panel as the real board.
            const health = existing || (await L.require('apioai.emmc')).render([{ name: 'eMMC', a: '0x02' }]);
            if (!existing) resources.before(health);
            try {
                return [health, resources].map(node => {
                    const css = getComputedStyle(node);
                    return [css.borderInlineStartWidth, css.borderBlockStartWidth];
                });
            } finally {
                if (!existing) health.remove();
            }
        };
        assert.deepEqual(await summary.evaluate(summaryBorders), [['1px', '0px'], ['1px', '0px']]);
        await dashboard.locator('#status_leases').getByText(process.env.OEC_TEST_LEASE, { exact: true }).waitFor();
        await verifyLeaseActions(page, dashboard.locator('#status_leases'));
        await dashboard.locator('[data-module="10_system"] .table').waitFor();
        assert.ok(await dashboard.evaluate(el => {
            const heading = document.querySelector('.ag-heading');
            const fadeEnd = heading.getBoundingClientRect().bottom - parseFloat(getComputedStyle(heading, '::before').bottom);
            return el.getBoundingClientRect().top >= fadeEnd + 6;
        }));
        assert.equal(await page.getByRole('link', { name: '系统详情', exact: true }).count(), 0);
        await dashboard.locator('[data-module="30_network"] .ag-status-strip').waitFor();
        await dashboard.locator('[data-module="80_upnp"] .ag-status-body').waitFor();
        const overview = await dashboard.evaluate(el => {
            const panel = id => el.querySelector('[data-module="' + id + '"]');
            const rect = node => node.getBoundingClientRect();
            const sameRow = (left, right) => {
                const a = rect(left), b = rect(right);
                return a.left < b.left && Math.abs(a.width - b.width) <= 1 &&
                    Math.abs(a.top - b.top) <= 1 && Math.abs(a.bottom - b.bottom) <= 1;
            };
            const net = panel('30_network'), upnp = panel('80_upnp'), lease = panel('40_dhcp');
            const first = el.querySelector('.ag-overview-grid > :first-child');
            const second = el.querySelector('.ag-overview-grid > :nth-child(2)');
            return sameRow(panel('10_system'), panel('25_storage')) && sameRow(net, upnp) &&
                Math.abs(rect(first).left - rect(net).left) <= 1 && Math.abs(rect(second).left - rect(upnp).left) <= 1 &&
                rect(lease).top > rect(upnp).bottom && Math.abs(rect(lease).width - rect(el).width) <= 1;
        });
        assert.ok(overview, 'Status cards share columns, row heights and a full-width lease list');
        await page.locator('#ag-nav a[href$="/admin/network/network"]').waitFor();
        await page.getByRole('button', { name: '6 小时', exact: true }).click();
        assert.equal(
            await page.getByRole('button', { name: '6 小时', exact: true }).getAttribute('aria-pressed'),
            'true'
        );
        await dashboard.getByText(/已采样/).waitFor();
        const shell = () => page.evaluate(() => ['.ag-sidebar', '.ag-heading', '.ag-content-scroll'].map(selector => {
            const rect = document.querySelector(selector).getBoundingClientRect();
            return [rect.left, rect.top, rect.width, rect.height];
        }));
        const original = await shell();
        await page.locator('.ag-content-scroll').evaluate(el => { el.scrollTop = 180; });
        assert.deepEqual(await shell(), original);
        assert.ok(await page.locator('.ag-content-scroll').evaluate(el => el.scrollTop > 0 && window.scrollY === 0));
        assert.ok(await page.locator('.ag-heading').evaluate(el => {
            const glass = getComputedStyle(el, '::before');
            return glass.backgroundImage === getComputedStyle(document.body, '::before').backgroundImage &&
                glass.maskImage.includes('linear-gradient') && glass.backdropFilter.includes('blur');
        }));
        await page.evaluate(async () => (await L.require('ui')).changes.displayStatus('notice', E('p', 'Configuration changes applied.')));
        const notice = page.locator('#modal_overlay > .modal.alert-message');
        await notice.waitFor();
        assert.ok(await notice.evaluate(el => {
            const r = el.getBoundingClientRect();
            return Math.abs(r.left + r.width / 2 - innerWidth / 2) <= 1 && Math.abs(r.top + r.height / 2 - innerHeight / 2) <= 1;
        }));
        await page.evaluate(async () => (await L.require('ui')).changes.displayStatus());
        await dashboard.getByRole('button', { name: /USB WAN/ }).click();
        const details = page.locator('#modal_overlay .ag-port-dialog');
        await details.getByText('usb0', { exact: true }).waitFor();
        assert.deepEqual(await shell(), original);
        assert.ok(await details.locator('.ag-port-facts > div').first().evaluate(el =>
            getComputedStyle(el).display === 'grid' && getComputedStyle(el).gridTemplateColumns.split(' ').length === 2));
        if (shots) await page.screenshot({ path: path.join(shots, 'port-dialog.png') });
        await page.getByRole('button', { name: '关闭', exact: true }).click();
        assert.deepEqual(await shell(), original);
        const menu = page.locator('#ag-nav');
        const dockerman = menu.locator('a[href$="/admin/services/dockerman"]');
        await dockerman.waitFor({ state: 'visible' });
        assert.equal(await menu.locator('a[href*="/dockerman/"], a[href*="/easytier/"]').count(), 0);
        const detailLink = menu.locator('a[href$="/admin/system/startup"]');
        await detailLink.hover();
        assert.deepEqual(await detailLink.evaluate(el => {
            const css = getComputedStyle(el);
            return [css.outlineStyle, css.textDecorationLine, css.boxShadow];
        }), ['none', 'none', 'none']);
        assert.equal(await menu.locator('details, dialog').count(), 0);
        assert.equal(await menu.locator('[aria-current=page]').count(), 1);
        const gaps = await dashboard.evaluate(el => {
            const [hero, middle, details] = Array.from(el.children, e => e.getBoundingClientRect());
            return [middle.top - hero.bottom, details.top - middle.bottom];
        });
        assert.ok(gaps.every(px => px >= 12), 'Dashboard card rows must stay separated');
        if (shots) await page.screenshot({ path: path.join(shots, 'desktop.png') });
        await page.setViewportSize({ width: 390, height: 844 });
        assert.deepEqual(await summary.evaluate(summaryBorders), [['0px', '1px'], ['0px', '1px']]);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        assert.ok(await sidebar.evaluate(el => el.offsetHeight < innerHeight / 2));
        assert.ok(await menu.locator('.ag-nav-scroll').evaluate(el => el.scrollHeight > el.clientHeight));
        await menu.locator('.ag-nav-index a[href$="-services"]').click();
        await dockerman.click();
        await page.locator('#ag-tabs a[href$="/admin/services/dockerman/compose"]').click();
        await page.getByRole('textbox', { name: 'Compose YAML' }).waitFor();
        await menu.locator('a[href$="/admin/status/overview"]').click();
        await page.locator('#ag-dashboard').waitFor();
        if (shots) await page.screenshot({ path: path.join(shots, 'mobile.png') });
        await page.locator('#ag-nav a[href$="/admin/system/apioai"]').click();
        await page.locator('#ag-look').selectOption('dark');
        await page.locator('#ag-reduce').check();
        await page.reload();
        assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
        assert.equal(await page.locator('html').getAttribute('data-solid'), 'true');
        await page.setViewportSize({ width: 1320, height: 820 });
        await menu.locator('a[href$="/admin/system/startup"]').click();
        const headerTabs = page.locator('.ag-heading #ag-tabs');
        await headerTabs.getByRole('button', { name: '启动脚本', exact: true }).waitFor();
        assert.equal(await page.getByRole('heading', { name: '启动项', exact: true }).count(), 1);
        await menu.locator('a[href$="/admin/status/routesj"]').click();
        await headerTabs.getByRole('button', { name: 'IPv6 路由', exact: true }).click();
        await page.locator('[data-tab=ipv6routing][data-tab-active=true]').waitFor();
        assert.ok(await headerTabs.evaluate(tabs => {
            const rail = tabs.getBoundingClientRect(), head = tabs.closest('header').getBoundingClientRect();
            const title = tabs.closest('header').querySelector('h1').getBoundingClientRect();
            return Math.abs(rail.height - title.height) <= 1 && Math.abs(rail.left + rail.width / 2 - head.left - head.width / 2) <= 1;
        }));
        await menu.locator('a[href$="/admin/system/system"]').click();
        const system = page.locator('#cbi-system-system');
        await headerTabs.getByRole('button', { name: '时间同步', exact: true }).click();
        await system.locator('[data-tab=timesync][data-tab-active=true]').waitFor();
        const originalTabs = system.locator(':scope > .cbi-tabmenu');
        assert.equal(await originalTabs.isVisible(), false);
        assert.deepEqual(await headerTabs.getByRole('button').allTextContents(), await originalTabs.locator('li[data-tab] > a').allTextContents());
        await headerTabs.getByRole('button', { name: '通用设置', exact: true }).click();
        await system.locator('#localtime').waitFor();
        for (const width of [1320, 390]) {
            await page.setViewportSize({ width, height: 820 });
            assert.ok(await system.locator('#localtime').evaluate(el => el.value.length > 0 && el.scrollWidth <= el.clientWidth + 1));
            assert.ok(await headerTabs.evaluate(el => {
                const rail = el.getBoundingClientRect(), head = el.closest('header').getBoundingClientRect();
                return Math.abs(rail.left + rail.width / 2 - head.left - head.width / 2) <= 1;
            }));
        }
        await page.setViewportSize({ width: 1320, height: 820 });
        for (const [name, series] of [['load', 3], ['bandwidth', 2], ['connections', 3]]) {
            await page.goto(base + 'admin/status/realtime/' + name);
            const plot = page.locator('.ag-rt-plot:visible').first();
            await plot.waitFor();
            await page.waitForFunction(() => Array.from(document.querySelectorAll('.ag-rt-plot')).some(el =>
                el.offsetWidth > 0 && el.querySelector('.ag-rt-trace')?.points.numberOfItems > 2));
            assert.equal(await plot.locator('.ag-rt-trace').count(), series);
            assert.equal(await plot.locator('..').locator('.ag-rt-stats tr').count(), series);
        }
        await page.goto(base + 'admin/system/admin/sshkeys');
        const keyRow = page.locator('#view .cbi-dynlist > .add-item');
        await keyRow.waitFor();
        for (const width of [1320, 320]) {
            await page.setViewportSize({ width, height: 820 });
            assert.ok(await keyRow.evaluate(el => {
                const field = el.querySelector('input').getBoundingClientRect(), button = el.querySelector('button');
                const action = button.getBoundingClientRect();
                return Math.abs(field.top - action.top) <= 1 && field.right < action.left &&
                    action.right <= el.getBoundingClientRect().right + 1 && getComputedStyle(button).whiteSpace === 'nowrap';
            }));
        }
        await page.setViewportSize({ width: 1320, height: 820 });
        await menu.locator('a[href$="/admin/network/dhcp"]').click();
        await verifyLeaseActions(page, page.locator('#lease_status_table'));
        await page.locator('#cbi-dhcp-host .table').waitFor();
        assert.ok(await page.locator('#cbi-dhcp-host').evaluate(el =>
            Math.abs(el.offsetWidth - el.parentElement.clientWidth) <= 1));
        await page.goto(base + 'admin/system/ttyd/config');
        const command = page.locator('input[id$=".command"]').first();
        await command.waitFor();
        assert.equal(await command.inputValue(), '/bin/login -f root');
        await menu.getByRole('link', { name: '软件包', exact: true }).click();
        await page.getByText('已安装', { exact: true }).first().waitFor();
        assert.equal(await page.locator('.ag-heading h1').innerText(), '软件包');
        await page.getByRole('button', { name: /上传软件包/ }).waitFor();
        await menu.locator('a[href$="/admin/network/network"]').click();
        await headerTabs.getByRole('button', { name: '接口', exact: true }).click();
        const lan = page.locator('#cbi-network-lan');
        await lan.waitFor();
        assert.equal(await lan.evaluate(el => getComputedStyle(el).display), 'grid');
        assert.equal(await page.locator('link[rel=stylesheet][href*="/argon/"]').count(), 0);
        await lan.locator('.cbi-button-edit').click();
        await page.locator('#modal_overlay .modal .cbi-value:visible').first().waitFor();
        await page.locator('#modal_overlay').getByRole('button', { name: /取消|关闭|Dismiss|Cancel/ }).last().click();
        if (shots) await page.screenshot({ path: path.join(shots, 'interfaces.png') });
        await page.locator('#ag-nav a[href$="/admin/network/oecmode"]').click();
        assert.ok(await page.locator('form:has(#oec-mode-role)').evaluate(el => getComputedStyle(el).display === 'grid'));
        await page.locator('#oec-mode-routerIp').fill('192.168.22.1');
        await page.locator('#oec-mode-routerMask').fill('255.255.255.128');
        await page.locator('#oec-mode-start').fill('192.168.22.11');
        await page.locator('#oec-mode-end').fill('192.168.22.29');
        await page.getByRole('button', { name: '保存并应用' }).click();
        await page.getByText('已保存，8 秒后应用。', { exact: false }).waitFor();
        assert.deepEqual(errors, []);
        console.log(
            'Verified real LuCI login, dashboard telemetry and history, plugin navigation, mobile appearance and routing form'
        );
    } catch (error) {
        if (page) {
            console.error('LuCI page', new URL(page.url()).pathname, 'browser errors', errors);
            console.error((await page.locator('body').innerText({ timeout: 3000 }).catch(() => '')).slice(0, 1600));
            if (shots) await page.screenshot({ path: path.join(shots, 'failure.png'), timeout: 3000 }).catch(() => {});
        }
        throw error;
    } finally {
        await browser.close();
    }
})().catch((e) => {
    console.error(e);
    process.exitCode = 1;
});
