import { expect, test, type Locator } from '@playwright/test';
import { login } from './helpers/login';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const sample = JSON.parse(readFileSync(process.env.SMOKE_MANIFEST!, 'utf8'));
const report = process.env.SMOKE_REPORT_DIR!;
const name = '隔离工单系统';
const roleName = '外链验收读者';
const url = `${process.env.SMOKE_BACKEND_URL}/__browser_smoke__/${process.env.SMOKE_RUN_ID}?view=mine#tickets`;

async function expectTouchTarget(control: Locator) {
  await expect(control).toBeVisible();
  // 弹层入场时有缩放动画，等待控件达到可操作尺寸。
  await expect.poll(async () => {
    const box = await control.boundingBox();
    return box ? Math.min(box.width, box.height) : 0;
  }).toBeGreaterThanOrEqual(36);
}

test('设置菜单外链并推送，桌面和手机打开时重新核验角色', async ({ page: admin, browser }) => {
  await login(admin, sample.settings.username, sample.password);
  const token = await admin.evaluate(() => localStorage.getItem('accessToken'));
  const headers = { Authorization: `Bearer ${token}` };
  const role = await admin.request.post('/api/account/roles/', { headers, data: { name: roleName, code: 'external_reader' } });
  expect(role.ok()).toBeTruthy();
  const roleId = (await role.json()).data.id;
  const actor = await admin.request.post('/api/account/users/', {
    headers, data: { username: 'external_reader', password: sample.password, role_ids: [roleId] },
  });
  expect(actor.ok()).toBeTruthy();

  await admin.goto('/system/configs');
  const card = admin.getByRole('region', { name: '菜单外链' });
  await card.getByRole('button', { name: '新增外链' }).click();
  const dialog = admin.getByRole('dialog');
  await dialog.getByLabel('菜单名称').fill(name);
  const initialUrl = url.replace('view=mine', 'view=all');
  await dialog.getByLabel('外链地址').fill(initialUrl);
  await dialog.getByRole('combobox').click();
  await admin.getByText(roleName, { exact: true }).last().click();
  await dialog.getByLabel('菜单名称').click();
  const created = admin.waitForResponse(response => response.url().endsWith('/api/system/external-links/') && response.request().method() === 'POST');
  await dialog.getByRole('button', { name: /保\s*存/ }).click();
  const linkId = (await (await created).json()).data.id;
  await expect(dialog).toHaveCount(0);
  await expect(card.getByText(initialUrl, { exact: true })).toBeVisible();
  await card.getByRole('button', { name: /编\s*辑/ }).click();
  await expect(dialog.getByLabel('菜单名称')).toHaveValue(name);
  await expect(dialog.getByLabel('外链地址')).toHaveValue(initialUrl);
  await expect(dialog.getByText(roleName, { exact: true })).toBeVisible();
  await admin.setViewportSize({ width: 375, height: 812 });
  expect(await admin.evaluate(() => [innerWidth, innerHeight])).toEqual([375, 812]);
  for (const control of [
    dialog.getByRole('switch'), dialog.locator('.ant-modal-close'),
    dialog.getByRole('button', { name: /保\s*存/ }), dialog.getByRole('button', { name: /取\s*消/ }),
  ]) await expectTouchTarget(control);
  await admin.screenshot({ animations: 'disabled', path: path.join(report, 'external-editor-375.png') });
  await dialog.getByLabel('外链地址').fill(url);
  await dialog.getByRole('button', { name: /保\s*存/ }).click();
  await expect(card.getByText(url, { exact: true })).toBeVisible();
  for (const width of [375, 1440]) {
    await admin.setViewportSize({ width, height: width === 375 ? 812 : 1000 });
    expect(await admin.evaluate(() => innerWidth)).toEqual(width);
    expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth)).toBeTruthy();
    if (width === 375) {
      for (const operation of [/推\s*送/, /删\s*除/]) {
        await card.getByRole('button', { name: operation }).click();
        await expectTouchTarget(admin.getByRole('button', { name: /确\s*定/ }));
        const cancel = admin.getByRole('button', { name: /取\s*消/ });
        await expectTouchTarget(cancel);
        await cancel.click();
        await expect(cancel).toBeHidden();
      }
    }
    await card.screenshot({ path: path.join(report, `external-settings-${width}.png`) });
  }
  await card.getByRole('button', { name: /推\s*送/ }).click();
  await admin.getByRole('button', { name: /确\s*定/ }).click();
  await expect(admin.getByText(/已推送给 \d+ 位用户/)).toBeVisible();

  const reader = await browser.newPage({ baseURL: process.env.SMOKE_BASE_URL });
  try {
    await login(reader, 'external_reader', sample.password);
    await reader.goto('/notifications');
    await expect(reader.getByText(`菜单外链 · ${name}`, { exact: true }).filter({ visible: true })).toBeVisible();
    for (const width of [1440, 375]) {
      await reader.setViewportSize({ width, height: width === 375 ? 812 : 1000 });
      if (width === 375) await reader.getByRole('button', { name: '打开导航菜单' }).click();
      const entry = reader.getByRole('link', { name: /隔离工单系统.*新标签页/ });
      await expect(entry).toBeVisible();
      await entry.scrollIntoViewIfNeeded();
      await expect(entry).toBeInViewport({ ratio: 1 });
      const dashboard = reader.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '工作台' });
      await expect(entry).toHaveCSS('color', await dashboard.evaluate(el => getComputedStyle(el).color));
      expect(await reader.evaluate(() => innerWidth)).toEqual(width);
      expect(await reader.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await reader.screenshot({ animations: 'disabled', path: path.join(report, `external-menu-${width}.png`) });
      const popup = reader.waitForEvent('popup');
      await entry.click();
      const target = await popup;
      await expect(target).toHaveURL(url);
      await expect(target.locator('body')).toContainText(process.env.SMOKE_RUN_ID!);
      if (width === 1440) {
        const renamed = await admin.request.patch(`/api/system/external-links/${linkId}/`, { headers, data: { name: `${name}（新版）` } });
        expect(renamed.ok()).toBeTruthy();
      }
      await target.close();
      await reader.bringToFront();
      // 无头浏览器可能始终报告可见，显式触发恢复可见事件，等待真实菜单请求。
      const refreshed = reader.waitForResponse(response => response.url().endsWith('/api/auth/menus/') && response.ok());
      await reader.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await refreshed;
      if (width === 1440) await expect(reader.getByRole('link', { name: /隔离工单系统（新版）.*新标签页/ })).toBeVisible();
    }

    await reader.reload();
    await expect(reader).toHaveURL(/\/notifications$/);
    await reader.getByText(`菜单外链 · ${name}`, { exact: true }).filter({ visible: true }).click();
    const notice = reader.getByRole('link', { name: '打开外链' });
    for (const width of [1440, 375]) {
      const height = width === 375 ? 812 : 1000;
      await reader.setViewportSize({ width, height });
      expect(await reader.evaluate(() => [innerWidth, innerHeight])).toEqual([width, height]);
      await reader.mouse.move(0, 0);
      await expect(notice).toHaveCSS('color', 'rgb(255, 255, 255)');
      await notice.scrollIntoViewIfNeeded();
      await reader.screenshot({ animations: 'disabled', path: path.join(report, `external-notice-${width}.png`) });
      await notice.hover();
      await expect(notice).toHaveCSS('color', 'rgb(255, 255, 255)');
    }
    const popup = reader.waitForEvent('popup');
    await notice.click();
    const target = await popup;
    await expect(target).toHaveURL(url);
    await target.close();

    const userId = (await actor.json()).data.id;
    expect((await admin.request.patch(`/api/account/users/${userId}/`, { headers, data: { role_ids: [] } })).ok()).toBeTruthy();
    const deniedPopup = reader.waitForEvent('popup');
    await notice.click();
    const denied = await deniedPopup;
    await expect(denied.getByRole('alert')).toContainText('没有访问权限');
    const back = denied.getByRole('link', { name: '返回工作台' });
    for (const width of [1440, 375]) {
      const height = width === 375 ? 812 : 1000;
      await denied.setViewportSize({ width, height });
      expect(await denied.evaluate(() => [innerWidth, innerHeight])).toEqual([width, height]);
      await expect(denied.locator('.tech-card').getByRole('heading', { name: '无法打开外链' })).toBeVisible();
      await expect(back).toHaveCSS('color', 'rgb(255, 255, 255)');
      await expectTouchTarget(back);
      await denied.screenshot({ animations: 'disabled', path: path.join(report, `external-denied-${width}.png`) });
    }
    await back.click();
    await expect(denied).toHaveURL(/\/dashboard$/);
    await denied.close();
    await reader.reload();
    await reader.getByRole('button', { name: '打开导航菜单' }).click();
    await expect(reader.getByRole('navigation', { name: '主导航' })).toBeVisible();
    await expect(reader.getByRole('link', { name: /隔离工单系统.*新标签页/ })).toHaveCount(0);
    const removedRole = await admin.request.delete(`/api/account/roles/${roleId}/`, { headers });
    expect(removedRole.ok()).toBeTruthy();
    await admin.reload();
    await expect(card.getByText(/仅超级管理员/)).toBeVisible();
    await card.getByRole('button', { name: /编\s*辑/ }).click();
    await dialog.getByRole('switch').click();
    const saved = admin.waitForResponse(response => response.url().endsWith(`/api/system/external-links/${linkId}/`) && response.request().method() === 'PATCH');
    await dialog.getByRole('button', { name: /保\s*存/ }).click();
    const updated = await saved;
    expect(updated.request().postDataJSON()).toEqual({ enabled: false });
    expect((await updated.json()).data).toMatchObject({ enabled: false, roles: [] });
    await expect(card.getByText('已停用', { exact: true })).toBeVisible();
    await expect(card.getByRole('button', { name: /推\s*送/ })).toBeDisabled();
  } finally {
    await reader.context().close();
  }
});
