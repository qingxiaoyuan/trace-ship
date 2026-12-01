import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';

const fixture = JSON.parse(readFileSync(process.env.SMOKE_MANIFEST!, 'utf8')) as {
  password: string;
  repository_owner: { username: string; repository_id: string; slow_repository_id: string; readonly_repository_id: string };
};

test.beforeEach(async ({ page }) => {
  const owner = fixture.repository_owner;
  await page.goto('/login');
  await page.getByRole('button', { name: '本地账号', exact: true }).click();
  await page.getByPlaceholder('请输入本地账号').fill(owner.username);
  await page.getByPlaceholder('请输入密码', { exact: true }).fill(fixture.password);
  await page.getByRole('button', { name: '登 录', exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
});

test('开发者可在本人未关联项目的仓库详情中测试连接并立即同步', async ({ page }) => {
  const owner = fixture.repository_owner;
  await page.goto(`/repositories/${owner.repository_id}/credential`);
  await expect(page.getByText('尚未被任何项目关联')).toBeVisible();
  await page.getByRole('button', { name: '测试连接' }).click();
  await expect(page.getByRole('status')).toHaveText('连接成功');
  await expect(page.getByText('正常', { exact: true })).toBeVisible();

  const sync = page.waitForResponse(response =>
    response.url().endsWith(`/api/repositories/${owner.repository_id}/sync-commits/`) && response.request().method() === 'POST');
  await page.getByRole('button', { name: '立即同步' }).click();
  expect((await sync).status()).toBe(200);
  await page.reload();
  await expect(page.getByText('最近同步').locator('..')).toHaveText(/最近同步\d{4}-\d{2}-\d{2}/);
});

test('GitLab 超时后显示服务端原因，刷新详情保留异常状态', async ({ page }) => {
  await page.goto(`/repositories/${fixture.repository_owner.slow_repository_id}/credential`);
  await page.getByRole('button', { name: '测试连接' }).click();
  await expect(page.getByRole('status')).toHaveText('GitLab 请求超时', { timeout: 25000 });
  const statusRow = page.getByText('状态', { exact: true }).locator('..');
  await expect(statusRow).toHaveText('状态异常');
  await page.reload();
  await expect(statusRow).toHaveText('状态异常');
});

test('兼任开发者查看仅任维保的仓库时只看到读取入口', async ({ page }) => {
  const id = fixture.repository_owner.readonly_repository_id;
  await page.goto(`/repositories/${id}/branches`);
  await expect(page.getByText('只读分支', { exact: true }).first()).toBeVisible();
  for (const name of ['立即同步', '编辑', '删除', '同步分支']) {
    await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0);
  }
  await page.getByRole('button', { name: '版本规则', exact: true }).click();
  await expect(page.getByLabel('版本前缀')).toBeDisabled();
  await expect(page.getByRole('button', { name: '保存规则' })).toHaveCount(0);
});

test('丢失测试响应且详情读取失败，恢复后刷新只查询已保存结果', async ({ page }) => {
  const id = fixture.repository_owner.repository_id;
  let posts = 0;
  let failReads = false;
  await page.route(`**/api/repositories/${id}/test/`, async route => {
    posts++;
    const result = await route.fetch();
    expect((await result.json()).data.connected).toBe(true);
    failReads = true;
    await route.abort('failed');
  });
  await page.route(`**/api/repositories/${id}/`, route => failReads
    ? route.fulfill({ status: 503, json: { message: '详情读取暂时不可用' } })
    : route.continue());
  await page.goto(`/repositories/${id}/credential`);
  await page.getByRole('button', { name: '测试连接' }).click();
  await expect(page.getByText('加载失败', { exact: true })).toBeVisible();
  failReads = false;
  await page.getByRole('button', { name: '刷新状态' }).click();
  await expect(page.getByText('状态', { exact: true }).locator('..')).toHaveText('状态正常');
  expect(posts).toBe(1);
});

test('同一仓库的历史审批只可预览，新流程可以编辑', async ({ page }) => {
  await page.goto(`/repositories/${fixture.repository_owner.repository_id}/workflows`);
  const history = page.locator('.tech-card').filter({ has: page.getByText('历史 RC 审批', { exact: true }) }).last();
  await expect(history.getByRole('button', { name: '预览' })).toBeVisible();
  await expect(history.getByRole('button', { name: '编辑节点' })).toHaveCount(0);
  const editors = page.getByRole('button', { name: '编辑节点' });
  await expect(editors).toHaveCount(2);
  await editors.first().click();
  await expect(page.getByRole('dialog')).toBeVisible();
});
