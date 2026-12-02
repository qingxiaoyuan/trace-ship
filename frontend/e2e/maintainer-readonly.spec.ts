import { test, expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

interface Fixture {
  username: string;
  repository_owner: { username: string };
  password: string;
  reading: {
    project_id: string; project_name: string; repository_id: string; software_name: string; release_ids: string[];
    document_source: { method: string; file: string; commit: string; mode: string; documents: { release_id: string; version: string; git_hash: string; publisher: string; fields: Record<string, unknown>; markdown: string; sha256: string }[] };
  };
  repackage: { release_id: string; config_id: string; dispatch_receipts: string };
  tasks: { success: { id: string; artifacts: { id: string; name: string; size: number }[] } };
}

const fixture = JSON.parse(readFileSync(process.env.SMOKE_MANIFEST!, 'utf8')) as Fixture;
const reportDir = process.env.SMOKE_REPORT_DIR!;
const sample = fixture.reading;
const evidence: Record<string, unknown> = {
  role: 'maintainer', data: '隔离 REST 服务中的长名称、14 条已发布版本与 Markdown 边界样本',
  documentSource: sample.document_source,
  mobile: 'Chromium 视口模拟；未验证手机真机、系统软键盘或 OA 原生容器',
};
let pageErrors: string[] = [];
let serverErrors: { path: string; status: number }[] = [];

test.beforeEach(async ({ page }) => {
  pageErrors = [];
  serverErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('response', response => {
    if (response.status() >= 500) serverErrors.push({ path: new URL(response.url()).pathname, status: response.status() });
  });
});

async function actualViewport(page: Page) {
  return page.evaluate(() => ({ width: innerWidth, height: innerHeight, documentWidth: document.documentElement.scrollWidth, scrollY, contentScrollTop: document.querySelector('main')?.scrollTop }));
}

/** 维保手机页滚动 main 内容区，桌面仍滚动窗口。 */
async function readingScrollTop(page: Page) {
  return page.getByRole('main').evaluate(element => matchMedia('(max-width: 767.98px)').matches ? element.scrollTop : scrollY);
}

async function scrollReadingPage(page: Page, top: number | 'bottom') {
  await page.getByRole('main').evaluate((element, target) => {
    if (matchMedia('(max-width: 767.98px)').matches) {
      element.scrollTo({ top: target === 'bottom' ? element.scrollHeight : target, behavior: 'instant' });
    } else {
      window.scrollTo({ top: target === 'bottom' ? document.documentElement.scrollHeight : target, behavior: 'instant' });
    }
  }, top);
}

async function signIn(page: Page, username: string) {
  await page.goto('/login');
  await page.getByRole('button', { name: '本地账号', exact: true }).click();
  await page.getByPlaceholder('请输入本地账号').fill(username);
  await page.getByPlaceholder('请输入密码', { exact: true }).fill(fixture.password);
  await page.getByRole('button', { name: '登 录', exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  await page.waitForLoadState('networkidle');
}

async function login(page: Page) {
  await signIn(page, fixture.username);
  await page.goto('/dashboard');
  await expect(page.locator('.mnt-release-list')).toBeVisible();
  await page.waitForLoadState('networkidle');
}

async function noOperations(page: Page) {
  await expect(page.getByRole('button', { name: /导出|下载|补打|重试任务|重试打包|收藏|新建发布|停止构建|删除任务|推送 SVN/ })).toHaveCount(0);
  await expect(page.locator('a[download]')).toHaveCount(0);
}

async function documentChecks(page: Page, width: number) {
  const generatedTable = page.getByRole('table').first();
  await expect(generatedTable.getByRole('row')).toHaveCount(10);
  const generatedLabels = await generatedTable.locator('tbody tr > td:first-child').allTextContents();
  expect(generatedLabels.map(label => label.trim())).toEqual([
    '当前发布版本号', 'Git提交hash', '变更类型', '配置项改动', '变更内容', '关联项改动', '是否影响其他功能', '测试验证', '发布人',
  ]);
  const generatedUpdates = generatedTable.getByRole('row').filter({ has: page.getByRole('cell', { name: '变更内容', exact: true }) });
  await expect(generatedUpdates.getByRole('cell').nth(1)).toContainText('A 支持 A | B');
  await expect(generatedUpdates.getByRole('cell').nth(1)).toContainText('F 修复终端故障');
  await expect(generatedTable.locator('td pre code')).toHaveText([
    'smoke_config --check\nsmoke_config --verify\n', '配置代码示例\n',
  ]);
  const configReference = generatedTable.getByRole('link', { name: '配置引用', exact: true });
  await expect(configReference).toHaveAttribute('href', 'https://example.invalid/mr/44');
  const impact = generatedTable.getByRole('row').filter({ has: page.getByRole('cell', { name: '是否影响其他功能', exact: true }) });
  await expect(impact.getByRole('cell').nth(1).locator('strong')).toHaveText('首尾空行说明');
  const reference = impact.getByRole('cell').nth(1).getByRole('link', { name: '关联 MR', exact: true });
  await expect(reference).toHaveAttribute('href', 'https://example.invalid/mr/44');
  await expect(reference).toHaveAttribute('title', '关联说明');
  await expect(impact.getByRole('cell').nth(1).locator('br')).toHaveCount(1);
  await expect(page.locator('.release-markdown')).not.toContainText('[mr]:');
  const generatedSource = sample.document_source.documents.find(item => new URL(page.url()).pathname.endsWith(`/${item.release_id}`))!;
  expect(sample.document_source.method).toBe('apps.release.services.ReleaseDocGenerator._build_markdown_doc');
  expect(sample.document_source.commit).toMatch(/^[0-9a-f]{40}$/);
  expect(generatedSource.markdown).toContain('A 支持 A \\| B\nF 修复终端故障');
  expect(generatedSource.markdown).toContain('<br>\n[关联 MR][mr]\n |');
  await expect(generatedTable.getByRole('row').filter({ has: page.getByRole('cell', { name: '当前发布版本号', exact: true }) }).getByRole('cell').nth(1)).toHaveText(generatedSource.version);
  await expect(generatedTable.getByRole('row').filter({ has: page.getByRole('cell', { name: 'Git提交hash', exact: true }) }).getByRole('cell').nth(1)).toHaveText(generatedSource.git_hash);
  await expect(generatedTable.getByRole('row').filter({ has: page.getByRole('cell', { name: '发布人', exact: true }) }).getByRole('cell').nth(1)).toHaveText(generatedSource.publisher);
  await expect(page.getByRole('heading', { name: '手机完整阅读验收', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: '原始额外字段必须保留', exact: true })).toBeVisible();
  expect(await page.getByText('重要更新', { exact: true }).evaluate(element => element.tagName)).toBe('STRONG');
  expect(await page.getByText('换行后强调', { exact: true }).evaluate(element => element.tagName)).toBe('STRONG');
  await expect(page.getByRole('link', { name: '安全链接', exact: true })).toHaveAttribute('href', 'https://example.invalid/help');
  expect(await page.getByRole('cell', { name: /第一行/ }).locator('br').count()).toBe(1);
  await expect(page.locator('code').filter({ hasText: '<br><script>字面代码</script>' })).toBeVisible();
  await expect(page.locator('pre code').filter({ hasText: '<br><img src=x onerror=alert(1)>' })).toHaveText('<br><img src=x onerror=alert(1)>\n');
  await expect(page.locator('pre code').filter({ hasText: '末尾代码示例' })).toHaveText('末尾代码示例\n');
  expect(await page.locator('.release-markdown a').evaluateAll(links => links.some(link => /^(javascript|data):/i.test(link.getAttribute('href') || '')))).toBe(false);
  await expect(page.locator('.release-markdown script, .release-markdown img[onerror]')).toHaveCount(0);
  expect(await page.evaluate(() => 'smokeUnsafe' in window)).toBe(false);
  const table = page.getByRole('region', { name: '发布说明表格', exact: true }).last();
  await scrollReadingPage(page, 0);
  await page.screenshot({ path: path.join(reportDir, `readonly-${width}-document-top.png`), fullPage: false, animations: 'disabled' });
  await reference.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(reportDir, `readonly-${width}-document-reference.png`), fullPage: false, animations: 'disabled' });
  const before = await table.evaluate(element => ({ client: element.clientWidth, scroll: element.scrollWidth, left: element.scrollLeft }));
  await table.evaluate(element => { element.scrollLeft = element.scrollWidth; });
  const after = await table.evaluate(element => ({ left: element.scrollLeft, maximum: element.scrollWidth - element.clientWidth }));
  if (width === 375) {
    expect(before.scroll).toBeGreaterThan(before.client);
    expect(after.left).toBeGreaterThan(before.left);
    expect(Math.abs(after.left - after.maximum)).toBeLessThanOrEqual(1);
  }
  await table.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(reportDir, `readonly-${width}-table-end.png`), fullPage: false, animations: 'disabled' });
  const tail = page.getByText('长文档结尾：全部发布说明完整可读。', { exact: true });
  await tail.scrollIntoViewIfNeeded();
  await expect(tail).toBeVisible();
  await scrollReadingPage(page, 'bottom');
  const bottom = await tail.boundingBox();
  expect(bottom).not.toBeNull();
  expect(bottom!.y + bottom!.height).toBeLessThanOrEqual((await actualViewport(page)).height - (width === 375 ? 68 : 0));
  expect((await actualViewport(page)).documentWidth).toBeLessThanOrEqual(width);
  await noOperations(page);
  await page.screenshot({ path: path.join(reportDir, `readonly-${width}-document-bottom.png`), fullPage: false, animations: 'disabled' });
  evidence[`document${width}`] = { table: { before, after }, bottom, viewport: await actualViewport(page), contentComplete: true, semanticsAndSafety: true };
}

test.afterEach(async ({ page, browser }, info) => {
  evidence.browser = { name: 'Chromium', version: browser.version(), headless: true };
  evidence.environment = { node: process.version, platform: process.platform, arch: process.arch, runReport: 'report.json' };
  evidence[info.title] = { status: info.status, failure: info.errors.map(error => error.message), viewport: await actualViewport(page).catch(() => null), pageErrors, serverErrors };
  if (info.status !== 'passed') await page.screenshot({ path: path.join(reportDir, `readonly-failure-${info.title.includes('375') ? 'mobile' : 'desktop'}.png`), fullPage: true }).catch(() => {});
  const previous = path.join(reportDir, 'readonly-evidence.json');
  writeFileSync(previous, JSON.stringify({ ...(existsSync(previous) ? JSON.parse(readFileSync(previous, 'utf8')) : {}), ...evidence }, null, 2));
});

test('1440px 维保只读查看说明、在线日志与产物元信息，直接操作请求均拒绝', async ({ page }) => {
  test.setTimeout(90_000);
  await login(page);
  await expect(page.getByRole('heading', { name: '维保工作台', exact: true })).toBeVisible();
  await page.getByRole('link', { name: '查看 VA.39.1.0 的发布说明', exact: true }).click();
  await documentChecks(page, 1440);
  await scrollReadingPage(page, 0);
  await page.getByRole('main').getByRole('button', { name: '打包任务', exact: true }).click();
  await expect(page.getByText(fixture.tasks.success.id)).toHaveCount(0);
  await noOperations(page);
  await page.goto(`/packages/${fixture.tasks.success.id}`);
  await expect(page.getByText('任务结束：万行日志末尾完整', { exact: true })).toBeVisible();
  for (const artifact of fixture.tasks.success.artifacts) await expect(page.getByText(artifact.name, { exact: true }).first()).toBeVisible();
  await noOperations(page);
  await page.screenshot({ path: path.join(reportDir, 'readonly-desktop-task.png'), fullPage: true, animations: 'disabled' });
  const receiptBefore = existsSync(fixture.repackage.dispatch_receipts) ? readFileSync(fixture.repackage.dispatch_receipts, 'utf8') : '';
  const result = await page.evaluate(async ({ release, config, task, artifact, project }) => {
    const headers = { Authorization: `Bearer ${localStorage.getItem('accessToken')}`, 'Content-Type': 'application/json' };
    const total = async () => (await (await fetch(`/api/packages/tasks/?project=${project}`, { headers })).json()).data.total as number;
    const before = await total();
    const actions = [
      ['GET', `/api/releases/${release}/export-md/`], ['GET', `/api/releases/${release}/export-pdf/`],
      ['GET', `/api/releases/${release}/export-word/`], ['GET', `/api/packages/tasks/${task}/logs/`],
      ['GET', `/api/packages/tasks/${task}/artifacts/${artifact}/download/`], ['GET', `/api/packages/tasks/${task}/download-all/`],
      ['POST', `/api/packages/configs/${config}/trigger/`], ['POST', `/api/packages/configs/${config}/favorite/`],
    ];
    const rejected = [];
    for (const [method, url] of actions) {
      const response = await fetch(url, { method, headers, ...(method === 'POST' ? { body: JSON.stringify({ release_id: release }) } : {}) });
      rejected.push({ method, url, status: response.status, file: response.headers.get('Content-Disposition'), contentType: response.headers.get('Content-Type') });
    }
    return { before, after: await total(), rejected };
  }, { release: fixture.repackage.release_id, config: fixture.repackage.config_id, task: fixture.tasks.success.id, artifact: fixture.tasks.success.artifacts[0].id, project: sample.project_id });
  for (const rejected of result.rejected) {
    expect(rejected.status, rejected.url).toBe(403);
    expect(rejected.file).toBeNull();
    expect(rejected.contentType).toContain('application/json');
  }
  expect(result.after).toBe(result.before);
  expect(existsSync(fixture.repackage.dispatch_receipts) ? readFileSync(fixture.repackage.dispatch_receipts, 'utf8') : '').toBe(receiptBefore);
  evidence.directApi = { ...result, noDispatch: true };
  expect(pageErrors).toEqual([]);
  expect(serverErrors).toEqual([]);
});

test('375px 维保组合查询、临时范围、完整说明与返回状态保持只读', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 375, height: 812 });
  await login(page);
  await expect(page.locator('.mnt-package-panel')).toBeHidden();
  await noOperations(page);
  const search = page.getByRole('textbox', { name: '搜索版本、软件或发布说明', exact: true });
  await search.fill('长文档');
  await page.getByRole('button', { name: '正式', exact: true }).click();
  const initial = page.url();
  const trigger = page.getByRole('button', { name: /^选择项目与软件：/ });
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: '选择项目与软件', exact: true });
  await dialog.getByRole('radio', { name: `${sample.project_name} / ${sample.software_name}`, exact: true }).check();
  expect(page.url()).toBe(initial);
  await dialog.getByRole('button', { name: '关闭范围筛选', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(page.url()).toBe(initial);
  await trigger.click();
  await dialog.getByRole('radio', { name: `${sample.project_name} / ${sample.software_name}`, exact: true }).check();
  await dialog.getByRole('button', { name: '应用筛选', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`project=${sample.project_id}`));
  expect(new URL(page.url()).searchParams.get('repository')).toBe(sample.repository_id);
  await trigger.click();
  await dialog.getByRole('button', { name: '清空', exact: true }).click();
  expect(new URL(page.url()).searchParams.get('repository')).toBe(sample.repository_id);
  await dialog.getByRole('button', { name: '应用筛选', exact: true }).click();
  expect(new URL(page.url()).searchParams.has('project')).toBe(false);
  expect(new URL(page.url()).searchParams.get('search')).toBe('长文档');
  expect(new URL(page.url()).searchParams.get('type')).toBe('formal');
  await trigger.click();
  await dialog.getByRole('radio', { name: `${sample.project_name} / ${sample.software_name}`, exact: true }).check();
  await page.screenshot({ path: path.join(reportDir, 'readonly-mobile-range.png'), fullPage: false, animations: 'disabled' });
  await dialog.getByRole('button', { name: '应用筛选', exact: true }).click();
  const pageTwo = page.waitForResponse(response => new URL(response.url()).pathname === '/api/releases/' && new URL(response.url()).searchParams.get('page') === '2');
  await page.locator('.ant-pagination-item-2').click();
  expect((await pageTwo).status()).toBe(200);
  await expect(page).toHaveURL(/page=2/);
  await page.waitForLoadState('networkidle');
  const from = new URL(page.url()).pathname + new URL(page.url()).search;
  const link = page.getByRole('link', { name: /^查看 .* 的发布说明$/ }).last();
  await expect(page.locator('.mnt-release-list > li')).toHaveCount(6);
  await expect(link).toBeVisible();
  await scrollReadingPage(page, 0);
  await page.screenshot({ path: path.join(reportDir, 'readonly-mobile-list-viewport.png'), fullPage: false, animations: 'disabled' });
  await link.scrollIntoViewIfNeeded();
  const scroll = await readingScrollTop(page);
  expect(scroll).toBeGreaterThan(100);
  evidence.mobileList = { viewport: await actualViewport(page), from, scroll };
  await page.screenshot({ path: path.join(reportDir, 'readonly-mobile-list.png'), fullPage: true, animations: 'disabled' });
  await link.click();
  await documentChecks(page, 375);
  await scrollReadingPage(page, 0);
  const back = page.getByRole('banner').getByRole('button', { name: '返回上一页', exact: true });
  const target = await back.boundingBox();
  expect(target!.height).toBeGreaterThanOrEqual(36);
  await back.click();
  await expect(page).toHaveURL(new URL(from, process.env.SMOKE_BASE_URL).href);
  await page.waitForLoadState('networkidle');
  await expect(search).toHaveValue('长文档');
  await expect(page.getByRole('button', { name: '正式', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(trigger).toContainText(sample.software_name);
  await expect(page.locator('.ant-pagination-item-2')).toHaveClass(/ant-pagination-item-active/);
  await expect.poll(async () => Math.abs((await readingScrollTop(page)) - scroll)).toBeLessThanOrEqual(100);
  evidence.returnState = { from, restoredScroll: await readingScrollTop(page), originalScroll: scroll };
  await search.scrollIntoViewIfNeeded();
  await search.focus();
  await page.setViewportSize({ width: 375, height: 480 });
  await search.fill('不存在的版本样本');
  const emptyState = page.getByRole('status').filter({ has: page.getByRole('heading', { name: '当前条件下暂无版本', exact: true }) });
  await expect(emptyState.getByText('未找到与“不存在的版本样本”匹配的版本', { exact: true })).toBeVisible();
  await expect(search).toBeFocused();
  expect((await actualViewport(page)).documentWidth).toBeLessThanOrEqual(375);
  evidence.inputFocus = { viewport: await actualViewport(page), focusPreserved: true, note: '缩小浏览器高度检查输入与布局，不模拟或证明系统软键盘' };
  await page.screenshot({ path: path.join(reportDir, 'readonly-mobile-input-shrunken.png'), fullPage: false, animations: 'disabled' });
  await page.setViewportSize({ width: 375, height: 812 });
  await emptyState.getByRole('button', { name: '恢复全部', exact: true }).click();
  await expect(page).toHaveURL(new URL('/dashboard', process.env.SMOKE_BASE_URL).href);
  await expect(page.getByRole('link', { name: '查看 VA.39.1.0 的发布说明', exact: true })).toBeVisible();
  const targets = await page.locator('.mnt-scope-trigger, .mnt-type-filters button, .mnt-release-action a, .mnt-pagination li:not(.ant-pagination-disabled)').evaluateAll(elements => elements.filter(element => !!element.getClientRects().length).map(element => ({ text: element.textContent?.trim(), width: element.getBoundingClientRect().width, height: element.getBoundingClientRect().height })));
  expect(targets.length).toBeGreaterThan(5);
  for (const touch of targets) { expect(touch.height, touch.text).toBeGreaterThanOrEqual(36); expect(touch.width, touch.text).toBeGreaterThanOrEqual(36); }
  evidence.touchTargets = targets;
  await page.goto(`/packages/${fixture.tasks.success.id}`);
  await expect(page.getByText('任务结束：万行日志末尾完整', { exact: true })).toBeVisible();
  await noOperations(page);
  expect((await actualViewport(page)).documentWidth).toBeLessThanOrEqual(375);
  await page.screenshot({ path: path.join(reportDir, 'readonly-mobile-task.png'), fullPage: true, animations: 'disabled' });
  expect(pageErrors).toEqual([]);
  expect(serverErrors).toEqual([]);
});

async function openVersionHistory(page: Page) {
  await page.getByRole('button', { name: '查询版本发布记录' }).click();
  const dialog = page.getByRole('dialog', { name: '查询版本发布记录' });
  const choose = async (label: string, text: string) => {
    const input = dialog.getByRole('combobox', { name: label, exact: true });
    await input.click();
    const list = await input.getAttribute('aria-controls');
    const dropdown = page.locator('.ant-select-dropdown').filter({ has: page.locator(`[id="${list}"]`) });
    if (label !== '版本类型') await input.fill(text);
    await dropdown.locator('.ant-select-item-option').filter({ hasText: text }).first().click({ timeout: 6000 });
  };
  return { dialog, choose };
}

async function nextMobilePage(region: Locator) {
  const pager = region.locator('.ant-pagination');
  await expect(pager).toBeVisible();
  const targets = pager.locator('li:not(.ant-pagination-disabled)').filter({ visible: true });
  const sizes = await targets.evaluateAll(elements => elements.map(el => {
    const { width, height } = el.getBoundingClientRect();
    return Math.min(width, height);
  }));
  expect(Math.min(...sizes)).toBeGreaterThanOrEqual(36);
  await pager.locator('.ant-pagination-next button').click();
  await expect(pager.locator('.ant-pagination-item-active')).toHaveText('2');
}

for (const width of [1440, 375]) {
  test(`兼任维保在发布看板核对同刻版本和历史正文 ${width}px`, async ({ page }) => {
    const height = width === 375 ? 812 : 1000;
    await page.setViewportSize({ width, height });
    await signIn(page, fixture.repository_owner.username);
    await page.goto('/releases');
    const { dialog, choose } = await openVersionHistory(page);
    await choose('项目', '本人仅任维保的项目');
    await choose('仓库', '维保组件');
    await choose('版本类型', 'Beta');
    await expect(dialog.getByText(/相同发布时间的版本无法用作起点或终点/)).toBeVisible();
    const start = dialog.getByRole('combobox', { name: '起始版本' });
    await start.click();
    const options = page.locator('.ant-select-dropdown:visible .ant-select-item-option');
    await expect(options).toHaveCount(2);
    await expect(options).toHaveText(['B4', 'B1']);
    await start.press('Escape');
    await choose('起始版本', 'B1');
    await choose('目标版本', 'B5');
    const changes = dialog.getByRole('region', { name: '区间变更汇总' });
    await expect(changes.getByRole('article')).toHaveCount(4);
    const tied = changes.getByRole('article').filter({ hasText: '同一时刻发布，先后未记录' });
    await expect(tied).toHaveCount(2);
    for (const article of await tied.all()) {
      const call = article.locator('sup a');
      await call.click();
      await expect.poll(() => article.evaluate(el => el.contains(document.getElementById(decodeURIComponent(location.hash.slice(1)))))).toBe(true);
      await article.locator('.footnotes li a').last().click();
      await expect.poll(() => call.evaluate(el => el.id === decodeURIComponent(location.hash.slice(1)))).toBe(true);
    }
    await expect(changes.getByRole('link', { name: '工单' })).toHaveAttribute('href', 'https://example.invalid/a');
    await expect(changes.getByRole('article').filter({ hasText: 'B4' })).toContainText('修复客户端');
    await expect(changes.locator('strong').filter({ hasText: '修复登录' })).toBeVisible();
    await expect(changes.getByText('部分变更字段边界不完整，请核对完整发布说明。')).toBeVisible();
    await expect(changes.locator('pre code')).toHaveText('config=setting\n');
    await expect(changes.getByRole('listitem').filter({ hasText: '重启服务' })).toHaveCount(1);
    const viewport = await actualViewport(page);
    expect([viewport.width, viewport.height]).toEqual([width, height]);
    expect(viewport.documentWidth).toBeLessThanOrEqual(width);
    await dialog.screenshot({ path: path.join(reportDir, `history-mixed-${width}.png`), animations: 'disabled' });
    await choose('仓库', '虚构交付仓库');
    await choose('版本类型', 'Beta');
    await expect(dialog.getByRole('link', { name: /B-legacy 的完整发布说明/ })).toBeVisible();
    expect(pageErrors).toEqual([]);
    expect(serverErrors).toEqual([]);
  });

  test(`维保查询版本发布记录与区间变更 ${width}px`, async ({ page }) => {
    const height = width === 375 ? 812 : 1000;
    await page.setViewportSize({ width, height });
    await login(page);
    await page.keyboard.press('Control+k');
    const globalSearch = page.getByPlaceholder('搜索功能、项目、仓库、发布…');
    await globalSearch.fill('VA.39.1.2');
    const command = page.getByRole('dialog');
    await expect(command.getByRole('button', { name: /VA.39.1.2/ }).first()).toBeVisible();
    await command.screenshot({ path: path.join(reportDir, `search-global-${width}.png`), animations: 'disabled' });
    await page.keyboard.press('Escape');
    if (width === 1440) await page.goto('/releases');
    const { dialog, choose } = await openVersionHistory(page);
    await expect(dialog.getByRole('combobox', { name: '仓库', exact: true })).toBeDisabled();
    await choose('项目', sample.project_name);
    await choose('仓库', sample.software_name);
    await choose('版本类型', '正式');
    const historySearch = dialog.getByRole('textbox', { name: '搜索版本号或 Tag' });
    if (width === 375) {
      const records = dialog.getByRole('region', { name: '版本发布记录' });
      await nextMobilePage(records);
      await expect(records.getByRole('link', { name: /VA\.39\.1\.14 的完整发布说明/ })).toBeVisible();
      await choose('起始版本', 'VA.39.1.14 ·');
      await choose('目标版本', 'VA.39.1.2 ·');
      const summary = dialog.getByRole('region', { name: '区间变更汇总' });
      await nextMobilePage(summary);
      await expect(summary.getByRole('article').last()).toContainText('VA.39.1.2');
      await dialog.getByRole('button', { name: '返回发布记录' }).click();
    }
    await historySearch.fill('VA.39.1.12_smoke');
    await expect(dialog.getByRole('heading', { name: '发布记录 · 1 个版本' })).toBeVisible();
    await choose('起始版本', 'VA.39.1.4 ·');
    await choose('目标版本', 'VA.39.1.2 ·');
    const changes = dialog.getByRole('region', { name: '区间变更汇总' });
    await expect(changes.getByRole('heading', { name: '变更汇总 · 2 个版本' })).toBeVisible();
    const versions = changes.getByRole('article');
    await expect(versions).toHaveCount(2);
    await expect(versions.nth(0)).toContainText('VA.39.1.3');
    await expect(versions.nth(1)).toContainText('VA.39.1.2');
    for (const article of await versions.all()) {
      await expect(article).toContainText('A 支持 A | B');
      await expect(article).toContainText('F 修复终端故障');
      await expect(article.locator('strong').filter({ hasText: '重要更新' })).toBeVisible();
      await expect(article.getByRole('link', { name: '安全链接' })).toHaveAttribute('href', 'https://example.invalid/help');
      await expect(article).not.toContainText('测试验证');
      await expect(article).not.toContainText('表格外首段');
    }
    await dialog.locator('.ant-modal-body').evaluate(el => { el.scrollTop = 0; });
    await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([width, height]);
    expect((await actualViewport(page)).documentWidth).toBeLessThanOrEqual(width);
    expect(await dialog.locator('.ant-modal-body').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await dialog.screenshot({ path: path.join(reportDir, `search-history-${width}.png`), animations: 'disabled' });
    await dialog.getByRole('button', { name: '返回发布记录' }).click();
    await expect(historySearch).toHaveValue('VA.39.1.12_smoke');
    await choose('版本类型', 'RC');
    await expect(dialog.getByRole('region', { name: '区间变更汇总' })).toHaveCount(0);
    await dialog.getByRole('button', { name: '关闭版本查询' }).click();
    await expect(dialog).toHaveCount(0);
    expect(pageErrors).toEqual([]);
    expect(serverErrors).toEqual([]);
  });
}
