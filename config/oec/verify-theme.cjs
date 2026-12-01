'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright-core');
const base = 'http://127.0.0.1:8081/cgi-bin/luci/';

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
        const wallpaperLoaded = await page.evaluate(async () => {
            const background = getComputedStyle(document.body, '::before').backgroundImage;
            const url = background.match(/url\("([^"]+\/wallhaven-e8r75w\.png)"\)/)?.[1];
            if (!url) return false;
            const image = new Image();
            image.src = url;
            await image.decode();
            return image.naturalWidth > 0;
        });
        assert.ok(wallpaperLoaded, 'Login wallpaper must load from the firmware');
        if (shots) await page.screenshot({ path: path.join(shots, 'login.png') });
        await page.locator('[name=luci_username]').fill('root');
        await page.locator('[name=luci_password]').fill(password);
        await page.locator('form button[type=submit]').click();
        const dashboard = page.locator('#ag-dashboard');
        await dashboard.getByText('192.168.1.1', { exact: true }).waitFor();
        assert.equal(await page.locator('.ag-heading h1').innerText(), '状态总览');
        const sidebar = page.locator('.ag-sidebar');
        const edges = await sidebar.evaluate((el) => {
            const rect = el.getBoundingClientRect();
            return [rect.top, innerHeight - rect.bottom];
        });
        assert.ok(edges.every((gap) => gap >= 12 && gap <= 28), 'Desktop sidebar should fill the viewport');
        assert.equal(await sidebar.getByText('apioai-wrt-ui', { exact: true }).count(), 0);
        await dashboard.getByText('下游 DHCP 已启用').waitFor();
        await dashboard.locator('.ag-hero .ag-resource-list meter').first().waitFor();
        await dashboard.locator('.ag-lease-table').getByText(process.env.OEC_TEST_LEASE, { exact: true }).waitFor();
        await page.locator('#ag-nav a[href$="/admin/network/network"]').waitFor();
        await page.getByRole('button', { name: '6 小时', exact: true }).click();
        assert.equal(
            await page.getByRole('button', { name: '6 小时', exact: true }).getAttribute('aria-pressed'),
            'true'
        );
        await dashboard.getByText(/已采样/).waitFor();
        await dashboard.getByRole('button', { name: /USB WAN/ }).click();
        await page.locator('#modal_overlay').getByText('usb0', { exact: true }).waitFor();
        await page.getByRole('button', { name: '关闭', exact: true }).click();
        await page.locator('#ag-nav button').click();
        const menu = page.locator('#ag-menu-dialog');
        assert.ok(await menu.locator('a[href$="/admin/services/dockerman/compose"]').count());
        await page.keyboard.press('Escape');
        if (shots) await page.screenshot({ path: path.join(shots, 'desktop.png') });
        await page.setViewportSize({ width: 390, height: 844 });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        assert.ok(await sidebar.evaluate((el) => el.offsetHeight < 90 && innerHeight - el.getBoundingClientRect().bottom < 20));
        if (shots) await page.screenshot({ path: path.join(shots, 'mobile.png') });
        await page.locator('#ag-nav a[href$="/admin/system/apioai"]').click();
        await page.locator('#ag-look').selectOption('dark');
        await page.locator('#ag-reduce').check();
        await page.reload();
        assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
        assert.equal(await page.locator('html').getAttribute('data-solid'), 'true');
        await page.locator('#ag-nav a[href$="/admin/network/oecmode"]').click();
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
