import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';

const fixture = JSON.parse(readFileSync(process.env.SMOKE_MANIFEST!, 'utf8'));
const sample = fixture.archive_catalog;
const report = process.env.SMOKE_REPORT_DIR!;

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.getByRole('button', { name: '本地账号', exact: true }).click();
  await page.getByPlaceholder('请输入本地账号').fill(username);
  await page.getByPlaceholder('请输入密码', { exact: true }).fill(fixture.password);
  await page.getByRole('button', { name: '登 录', exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

test('归档管理员跨项目阅读历史、固定提交整仓下载、提交缺失可见', async ({ page }) => {
  await login(page, sample.username);
  await page.getByRole('button', { name: 'OA 归档', exact: true }).first().click();
  await page.getByRole('link', { name: /归档目录样本 · V1\.2\.3/ }).click();
  await page.reload();
  for (const width of [1440, 375]) {
    await page.setViewportSize({ width, height: width === 375 ? 812 : 1000 });
    await expect(page.getByRole('heading', { name: '交付说明' })).toBeVisible();
    await expect(page.getByRole('cell', { name: '验证完成' }).locator('strong')).toBeVisible();
    await expect(page.getByText('说明末尾', { exact: true })).toBeVisible();
    await expect(page.getByText(/软件编号 SOFT-124/)).toBeVisible();
    const bounds = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, content: document.documentElement.scrollWidth }));
    expect([bounds.width, bounds.height]).toEqual([width, width === 375 ? 812 : 1000]);
    expect(bounds.content).toBeLessThanOrEqual(width);
    await page.screenshot({ path: path.join(report, 'oa-catalog-' + width + '.png'), fullPage: true });
  }
  const deepLink = await page.context().newPage();
  try {
    await deepLink.setViewportSize({ width: 375, height: 812 });
    await deepLink.goto(page.url() + '?page=2');
    await expect(deepLink.getByRole('heading', { name: '交付说明' })).toBeVisible();
    await deepLink.getByRole('button', { name: '返回上一页' }).click();
    await expect(deepLink).toHaveURL(/\/oa-archives\?page=2$/);
  } finally {
    await deepLink.close();
  }
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: /下载源码 ZIP/ }).click();
  const file = await downloading;
  expect(file.suggestedFilename()).toBe('V1.2.3-' + sample.sha + '.zip');
  expect(createHash('sha256').update(readFileSync((await file.path())!)).digest('hex')).toBe(sample.digest);
  await page.getByRole('link', { name: '返回 OA 归档' }).click();
  await page.getByRole('link', { name: /归档目录样本 · V0\.9\.0/ }).click();
  await page.getByRole('button', { name: /下载源码 ZIP/ }).click();
  await expect(page.getByRole('alert')).toContainText('固定发布提交不可用');
});

test('超管查看他人发起的发布审批与终态记录', async ({ page }) => {
  await login(page, fixture.settings.username);
  await page.goto('/workflows');
  await page.getByRole('button', { name: '全部流程' }).click();
  await page.getByLabel('流程状态').selectOption('rejected');
  await expect(page).toHaveURL(/tab=all&status=rejected$/);
  const sample = fixture.workflow_status.samples.find((row: { state: string }) => row.state === 'rejected');
  const row = page.locator('[data-workflow-id="' + sample.id + '"]');
  await expect(row.getByText('已驳回', { exact: true }).first()).toBeVisible();
  await row.click();
  await expect(page).toHaveURL(new RegExp(sample.id));
  await expect(page.getByText('已驳回', { exact: true }).first()).toBeVisible();
  await expect(page).toHaveURL(/tab=all&status=rejected$/);
  await page.getByRole('main').getByRole('button', { name: '审批中心', exact: true }).click();
  await expect(page).toHaveURL(/\/workflows\?tab=all&status=rejected$/);
  await expect(page.getByLabel('流程状态')).toHaveValue('rejected');
  await page.reload();
  await expect(page.getByLabel('流程状态')).toHaveValue('rejected');
});

async function editArchivist(page: Page) {
  await page.goto('/system/users');
  await page.getByPlaceholder('搜索用户名 / 姓名').fill(sample.username);
  await page.getByText(sample.username, { exact: true }).filter({ visible: true }).first().click();
  return page.getByRole('checkbox', { name: '归档管理员（全局）' });
}

test('撤权后旧资料表单不会恢复身份，现有会话重新进入详情须先核验', async ({ page, browser }) => {
  await login(page, fixture.settings.username);
  const grant = await editArchivist(page);
  await expect(grant).toBeChecked();
  const options = { baseURL: process.env.SMOKE_BASE_URL };
  const fellow = await browser.newPage(options);
  const actor = await browser.newPage(options);
  let allowDetail: (() => void) | undefined;
  try {
    await login(fellow, sample.fellow);
    await expect(await editArchivist(fellow)).toBeChecked();
    await login(actor, sample.username);
    await actor.goto('/oa-archives');
    const archived = actor.getByRole('link', { name: /归档目录样本 · V1\.2\.3/ });
    await archived.click();
    await expect(actor.getByRole('heading', { name: '交付说明' })).toBeVisible();
    const detailPath = new URL(actor.url()).pathname;
    await actor.getByRole('link', { name: '返回 OA 归档' }).click();
    await expect(archived).toBeVisible();

    await grant.uncheck();
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.getByPlaceholder('搜索用户名 / 姓名')).toBeVisible();
    await fellow.getByPlaceholder('显示名').fill('只修改昵称');
    await fellow.getByRole('button', { name: '保存', exact: true }).click();
    await expect(fellow.getByPlaceholder('搜索用户名 / 姓名')).toBeVisible();
    await expect(await editArchivist(page)).not.toBeChecked();

    const api = '**/api/releases' + detailPath + '/';
    const gate = new Promise<void>(resolve => { allowDetail = resolve; });
    await actor.route(api, async route => { await gate; await route.continue(); });
    const verifying = actor.waitForRequest(api);
    await archived.click();
    await verifying;
    await expect(actor.getByRole('heading', { name: '交付说明' })).toHaveCount(0);
    allowDetail!();
    await expect(actor.getByRole('main').getByText('仅归档管理员和超级管理员可查看 OA 归档', { exact: true })).toBeVisible();
    await expect(actor.getByRole('button', { name: '下载源码 ZIP' })).toHaveCount(0);

    await grant.check();
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.getByPlaceholder('搜索用户名 / 姓名')).toBeVisible();
    await actor.reload();
    await expect(actor.getByRole('heading', { name: '交付说明' })).toBeVisible();
  } finally {
    allowDetail?.();
    await fellow.close();
    await actor.close();
  }
});
