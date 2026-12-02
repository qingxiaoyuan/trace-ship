import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const fixture = JSON.parse(readFileSync(process.env.SMOKE_MANIFEST!, 'utf8'));
const report = process.env.SMOKE_REPORT_DIR!;

async function openGuide(page: Page, username: string) {
  await page.goto('/login');
  await page.getByRole('button', { name: '本地账号', exact: true }).click();
  await page.getByPlaceholder('请输入本地账号').fill(username);
  await page.getByPlaceholder('请输入密码', { exact: true }).fill(fixture.password);
  await page.getByRole('button', { name: '登 录', exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  await page.goto('/guide');
}

for (const width of [1440, 375]) {
  test(`图文指南在 ${width}px 可选任务、读图、放大和返回`, async ({ page }) => {
    const height = width === 375 ? 812 : 1000;
    const mobile = width === 375;
    await page.setViewportSize({ width, height });
    await openGuide(page, mobile ? fixture.username : fixture.operator.username);
    await expect(page.getByRole('heading', { name: mobile ? '维保查版本与日志' : '发起正式发布', exact: true })).toBeVisible();
    expect(await page.evaluate(() => [innerWidth, innerHeight])).toEqual([width, height]);
    await page.screenshot({ path: path.join(report, `guide-entry-${width}.png`) });

    const directory = page.getByRole('navigation', { name: '操作任务' });
    const picker = page.getByRole('combobox', { name: '任务目录' });
    const choices = await page.locator('.guide-picker option').evaluateAll(options =>
      options.map(option => ({ id: (option as HTMLOptionElement).value, title: option.textContent! })));
    expect(choices.map(choice => choice.id)).toContain('artifacts');
    for (const { id, title } of choices) {
      if (mobile) await picker.selectOption(id);
      else await directory.locator(`a[href$="?task=${id}"]`).click();
      const article = page.locator('.guide-article');
      await expect(article.getByRole('heading', { name: title, exact: true, level: 2 })).toBeVisible();
      const steps = article.locator('ol > li');
      expect(await steps.count()).toBeGreaterThan(1);
      for (const step of await steps.all()) {
        await expect(step.getByRole('heading', { level: 3 })).toBeVisible();
        await expect(step.getByText('完成标志', { exact: true })).toBeVisible();
        const image = step.getByRole('img');
        await image.scrollIntoViewIfNeeded();
        await expect.poll(() => image.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
      }
      const cardSteps = id === 'release' ? ['找到已提交的申请'] : id === 'commits' ? ['选择审查范围', '打开目标版本'] : [];
      if (id === 'search') {
        for (const [group, field] of [
          ['项目、仓库、成员与凭证的搜索栏', '项目详情'],
          ['维保版本、发布与审批的搜索栏', '查询版本发布记录'],
          ['打包任务、配置与镜像的搜索栏', '打包镜像'],
          ['用户、系统管理与使用反馈的搜索栏', '使用反馈'],
        ]) {
          await article.getByText(group, { exact: true }).click();
          await expect(article.getByRole('heading', { name: field, exact: true })).toBeVisible();
        }
        for (const wording of ['在「项目负责人」框输入', '输入仓库名称筛选尚未关联的候选', '在「申请人」和「接收人」框输入', '在「SVN 凭证」框按凭证名称筛选',
          '最多 100 条凭证', '最多 100 个角色']) {
          await expect(article.getByText(wording, { exact: false })).toBeVisible();
        }
      }
      if (mobile) {
        for (const title of cardSteps) {
          const img = article.getByRole('button', { name: new RegExp(`配图：${title}$`) }).getByRole('img');
          await expect.poll(() => img.evaluate(el => (el as HTMLImageElement).currentSrc)).toMatch(/-mobile[-.]/);
        }
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }

    await page.goto('/guide?task=release');
    const photo = page.getByRole('button', { name: /放大第 2 步配图/ });
    const illustration = photo.getByRole('img');
    await illustration.scrollIntoViewIfNeeded();
    const expectedPhoto = await illustration.evaluate((el, narrow) => {
      const mobileSource = el.parentElement?.querySelector('source')?.getAttribute('srcset');
      return narrow && mobileSource ? new URL(mobileSource, location.href).href : (el as HTMLImageElement).src;
    }, mobile);
    await expect(illustration.locator('..').locator('source')).toHaveAttribute('media', '(max-width: 767px)');
    await expect.poll(() => illustration.evaluate(el => (el as HTMLImageElement).currentSrc)).toBe(expectedPhoto);
    await photo.click();
    const dialog = page.getByRole('dialog', { name: '选定项目、仓库和发布类型' });
    await expect(dialog).toBeVisible();
    if (mobile) {
      const close = dialog.getByRole('button', { name: '关闭配图' });
      await expect.poll(async () => {
        const box = await dialog.boundingBox();
        return box && [Math.round(box.x), Math.round(box.width), Math.round(box.y + box.height)];
      }).toEqual([0, width, height]);
      // 容器已贴底时内部仍可能在入场缩放，读取实际可点击尺寸。
      await expect.poll(async () => {
        const target = await close.boundingBox();
        return target ? Math.min(target.width, target.height) : 0;
      }).toBeGreaterThanOrEqual(36);
    }
    await expect.poll(() => dialog.getByRole('region').getByRole('img').evaluate(el => (el as HTMLImageElement).currentSrc))
      .toBe(expectedPhoto);
    await dialog.getByRole('button', { name: '查看原图' }).click();
    const region = dialog.getByRole('region');
    expect(await region.evaluate(el => el.scrollWidth)).toBeGreaterThan(await region.evaluate(el => el.clientWidth));
    await dialog.getByRole('button', { name: '适应屏幕' }).click();
    await page.screenshot({ path: path.join(report, `guide-picture-${width}.png`) });
    if (mobile) await dialog.getByRole('button', { name: '关闭配图' }).click();
    else await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(photo).toBeFocused();
    await page.getByText('常见问题', { exact: true }).click();
    await expect(page.getByText(/推 Tag 失败导致发布被驳回/)).toBeVisible();

    if (mobile) await picker.selectOption('approval');
    else await directory.getByRole('link', { name: '处理发布审批' }).click();
    await page.reload();
    await expect(page.getByRole('heading', { name: '处理发布审批', exact: true })).toBeVisible();
    await page.goBack();
    await expect(page.getByRole('heading', { name: '发起正式发布', exact: true })).toBeVisible();
  });
}
