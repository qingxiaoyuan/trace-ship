import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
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

async function verifySourceDownload(page: Page, button: Locator) {
  const downloading = page.waitForEvent('download');
  await button.click();
  const file = await downloading;
  expect(file.suggestedFilename()).toBe('V1.2.3-' + sample.sha + '.zip');
  expect(createHash('sha256').update(readFileSync((await file.path())!)).digest('hex')).toBe(sample.digest);
}

test('归档管理员跨项目阅读历史、固定提交整仓下载、提交缺失可见', async ({ page }) => {
  await login(page, sample.username);
  await page.getByRole('button', { name: '归档管理员看板', exact: true }).first().click();
  await expect(page.getByText('登录成功', { exact: true })).toBeHidden();
  for (const width of [1440, 375]) {
    await page.setViewportSize({ width, height: width === 375 ? 812 : 1000 });
    const entry = page.getByRole('listitem').filter({ has: page.getByRole('link', { name: /归档目录样本 · V1\.2\.3/ }) });
    await expect(entry.getByTitle(sample.sha)).toBeVisible();
    await expect(page.getByText('项目 / 仓库', { exact: true })).toBeVisible({ visible: width >= 768 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: path.join(report, `oa-catalog-list-${width}.png`), fullPage: true, animations: 'disabled' });
    await verifySourceDownload(page, entry.getByRole('button', { name: '下载源码 ZIP' }));
    await expect(page).toHaveURL(/\/oa-archives$/);
  }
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
    await page.screenshot({ path: path.join(report, 'oa-catalog-' + width + '.png'), fullPage: true, animations: 'disabled' });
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
  await verifySourceDownload(page, page.getByRole('button', { name: '下载源码 ZIP' }));
  await page.getByRole('link', { name: '返回归档管理员看板' }).click();
  await page.getByRole('link', { name: /归档目录样本 · V0\.9\.0/ }).click();
  await page.getByRole('article').getByRole('button', { name: '下载源码 ZIP' }).click();
  await expect(page.getByRole('alert')).toContainText('固定发布提交不可用');
});

test('OA 手机端可以查看归档版本并收起看板和详情的下载入口', async ({ browser }) => {
  const page = await browser.newPage({
    baseURL: process.env.SMOKE_BASE_URL, viewport: { width: 375, height: 812 },
    userAgent: 'Mozilla/5.0 (Linux; Android 13) Mobile KKWebView',
  });
  try {
    await login(page, sample.username);
    await page.goto('/oa-archives');
    const version = page.getByRole('link', { name: /归档目录样本 · V1\.2\.3/ });
    await expect(version).toBeVisible();
    await expect(page.getByRole('button', { name: '下载源码 ZIP' })).toHaveCount(0);
    await version.click();
    await expect(page.getByRole('heading', { name: '交付说明' })).toBeVisible();
    await expect(page.getByRole('button', { name: '下载源码 ZIP' })).toHaveCount(0);
  } finally {
    await page.close();
  }
});

test('空归档目录提示收录条件并隐藏分页', async ({ page }) => {
  await login(page, sample.username);
  await page.route(/\/api\/releases\/oa-archives\/\?page=1$/, route => route.fulfill({
    json: { code: 0, data: { results: [], total: 0, page: 1, page_size: 20 } },
  }));
  for (const width of [1440, 375]) {
    await page.setViewportSize({ width, height: width === 375 ? 812 : 1000 });
    await page.goto('/oa-archives');
    await expect(page.getByRole('heading', { name: '归档管理员看板', exact: true })).toBeVisible();
    await expect(page.getByText('暂无归档版本', { exact: true })).toBeVisible();
    await expect(page.getByText('正式发布在 OA 成功建单后会显示在这里。')).toBeVisible();
    await expect(page.getByRole('navigation', { name: '归档目录分页' })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: path.join(report, `oa-catalog-empty-${width}.png`), fullPage: true, animations: 'disabled' });
  }
});

test('归档目录按服务端分页并从详情返回原页', async ({ page }) => {
  await login(page, sample.username);
  await page.route('**/api/releases/oa-archives/?*', route => {
    const url = new URL(route.request().url());
    url.searchParams.set('page_size', '1');
    return route.continue({ url: url.toString() });
  });
  await page.goto('/oa-archives');
  const entries = page.getByRole('main').getByRole('list').getByRole('link');
  await expect(entries).toHaveCount(1);
  const firstPage = await entries.getAttribute('href');
  const secondPageResponse = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/releases/oa-archives/' && url.searchParams.get('page') === '2';
  });
  await page.getByRole('navigation', { name: '归档目录分页' }).getByTitle('2', { exact: true }).click();
  const { data } = await (await secondPageResponse).json();
  expect(data.page).toBe(2);
  const secondPath = '/oa-archives/' + data.results[0].id;
  expect(secondPath).not.toBe(firstPage);
  const secondPage = secondPath + '?page=2';
  await expect(page).toHaveURL(/page=2$/);
  await expect(entries).toHaveAttribute('href', secondPage);
  await entries.click();
  await page.getByRole('link', { name: '返回归档管理员看板' }).click();
  await expect(page).toHaveURL(/page=2$/);
  await expect(entries).toHaveAttribute('href', secondPage);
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

test('桌面和手机上的归档角色卡片与普通角色等高', async ({ page }) => {
  await login(page, fixture.settings.username);
  const grant = await editArchivist(page);
  const archiveCard = page.locator('label').filter({ has: grant });
  const roleCard = page.getByRole('button', { name: /开发人员.*developer/ });
  for (const width of [1440, 375]) {
    await page.setViewportSize({ width, height: width === 375 ? 812 : 1000 });
    await expect(roleCard).toBeVisible();
    const height = await roleCard.evaluate(el => el.getBoundingClientRect().height);
    expect(height).toBeGreaterThan(0);
    const archiveHeight = await archiveCard.evaluate(el => el.getBoundingClientRect().height);
    expect(archiveHeight).toBeCloseTo(height, 1);
    await archiveCard.locator('..').screenshot({ path: path.join(report, `role-cards-${width}.png`) });
  }
});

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
    await actor.getByRole('link', { name: '返回归档管理员看板' }).click();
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
    await expect(actor.getByRole('main').getByText('仅归档管理员和超级管理员可查看此看板', { exact: true })).toBeVisible();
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
