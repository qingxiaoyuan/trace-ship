import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { buildMdTable } from '@/utils/markdownTable';
import { ReleaseMarkdown } from './ReleaseMarkdown';

afterEach(cleanup);

describe('发布说明 Markdown', () => {
  it.each(['正文', '生成表格'])('脚注定义不吞掉后续片段的缩进代码：%s', (mode) => {
    const code = '    配置内容不得丢失\n    第二行';
    const content = mode === '生成表格'
      ? buildMdTable([{ key: '配置项改动', value: code }]) + '\n\n正文[^a]\n\n[^a]: 脚注'
      : '[^a]: 脚注\n\n<br>\n' + code;
    const { container } = render(<ReleaseMarkdown content={content} />);

    expect(container.querySelector('pre code')?.textContent).toBe('配置内容不得丢失\n第二行\n');
    if (mode === '生成表格') expect(container.querySelector('td pre code')).not.toBeNull();
    expect(container.querySelector('pre code')?.textContent).not.toContain('脚注');
  });

  it('行首换行后未闭合的代码块不混入前文引用定义', () => {
    const { container } = render(<ReleaseMarkdown content={[
      '[mr]: https://example.invalid/mr/44 "关联说明"', '', '<br>', '```text', '代码示例',
    ].join('\n')} />);

    expect(container.querySelector('pre code')?.textContent).toBe('代码示例\n');
    expect(container.querySelectorAll('br')).toHaveLength(1);
    expect(container.textContent).not.toContain('[mr]:');
  });

  it('生成字段以围栏代码结束时，仍识别表外的引用定义', () => {
    const generated = buildMdTable([
      { key: '变更内容', value: '[关联 MR][mr]\n\n```text\n代码示例\n```' },
    ]);
    const { container } = render(<ReleaseMarkdown content={[
      generated, '', '[后文引用][mr]', '', '[mr]: https://example.invalid/mr/44 "关联说明"',
    ].join('\n')} />);

    const link = screen.getByRole('link', { name: '关联 MR' });
    expect(link.getAttribute('href')).toBe('https://example.invalid/mr/44');
    expect(link.closest('td')?.querySelector('pre code')?.textContent).toBe('代码示例\n');
    expect(screen.getByRole('link', { name: '后文引用' }).getAttribute('href')).toBe('https://example.invalid/mr/44');
    expect(container.querySelectorAll('table')).toHaveLength(1);
  });

  it('生成字段行首换行后保留表外定义的引用链接，前后正文仍共享引用', () => {
    const generated = buildMdTable([
      { key: '变更内容', value: '<br>\n[关联 MR][mr]' },
      { key: '测试验证', value: '已验证' },
    ]);
    const { container } = render(<ReleaseMarkdown content={[
      '[前文引用][mr]', '', generated, '', '[末尾引用][mr]', '',
      '[mr]: https://example.invalid/mr/44 "关联说明"',
    ].join('\n')} />);

    const link = screen.getByRole('link', { name: '关联 MR' });
    expect(link.getAttribute('href')).toBe('https://example.invalid/mr/44');
    expect(link.getAttribute('title')).toBe('关联说明');
    expect(link.closest('td')?.querySelector('br')).not.toBeNull();
    expect(container.querySelectorAll('tbody tr')).toHaveLength(2);
    for (const name of ['前文引用', '末尾引用']) {
      expect(screen.getByRole('link', { name }).getAttribute('href')).toBe('https://example.invalid/mr/44');
    }
    expect(container.textContent).not.toContain('[mr]:');
  });

  it('生成字段以空行开始和结束时仍归同一单元格，后文不被吞入', () => {
    const { container } = render(<ReleaseMarkdown content={buildMdTable([
      { key: '配置项改动', value: '\n**独立配置说明**\n' },
      { key: '测试验证', value: '已验证' },
    ]) + '\n\n额外正文'} />);
    const rows = container.querySelectorAll('tbody tr');
    expect(rows).toHaveLength(2);
    expect(rows[0].children[1].querySelector('strong')?.textContent).toBe('独立配置说明');
    expect(screen.getByText('额外正文').closest('table')).toBeNull();
  });

  it('保留生产配置字段首行缩进代码，混合正文中的代码仍有代码块语义', () => {
    const generated = buildMdTable([
      { key: '配置项改动', value: '    缩进代码首行\n    缩进代码续行' },
      { key: '测试验证', value: '已验证' },
    ]);
    const { container } = render(<ReleaseMarkdown content={generated + '\n\n额外正文'} />);
    expect(container.querySelector('td pre code')?.textContent).toBe('缩进代码首行\n缩进代码续行\n');
    expect(screen.getByText('额外正文')).toBeTruthy();
  });

  it('生成表格嵌入混合正文时，物理续行和管道仍属于同一值单元格', () => {
    const generated = buildMdTable([
      { key: '版本号', value: 'V44.0.0' },
      { key: '变更内容', value: 'A 支持 A | B\nF 修复终端故障\n    保留续行缩进\n\n独立补充段落\n[关联 MR][mr]' },
      { key: '测试验证', value: '已验证' },
    ]);
    const { container } = render(<ReleaseMarkdown content={[
      '# 额外前言', '', '[前文引用][mr]', '', generated, '',
      '## 额外补充', '', '- 列表项目', '', '[末尾引用][mr]', '',
      '[mr]: https://example.invalid/mr/44 "关联说明"',
    ].join('\n')} />);

    const table = container.querySelector('table')!;
    expect(table.querySelectorAll('tbody tr')).toHaveLength(3);
    const changeRow = Array.from(table.querySelectorAll('tbody tr')).find((row) => row.firstElementChild?.textContent === '变更内容')!;
    expect(changeRow.children).toHaveLength(2);
    expect(changeRow.children[1].textContent).toContain('A 支持 A | B\nF 修复终端故障');
    expect(changeRow.children[1].textContent).toContain('    保留续行缩进');
    expect(changeRow.children[1].querySelectorAll('p')).toHaveLength(2);
    expect(screen.getByRole('heading', { name: '额外前言' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: '额外补充' })).toBeTruthy();
    expect(screen.getByRole('listitem').textContent).toBe('列表项目');
    for (const name of ['关联 MR', '前文引用', '末尾引用']) {
      expect(screen.getByRole('link', { name }).getAttribute('href')).toBe('https://example.invalid/mr/44');
    }
  });

  it('只修复确证生成表块，保留代码中的表格及字段代码里的 br 和管道原文', () => {
    const sample = '| 字段 | 内容 |\n|------|------|\n| 示例 | 第一行\n第二行 |';
    const generated = buildMdTable([
      { key: '变更内容', value: '开始\n```html\n<br>\nA | B\n```\n**完成**<br>[安全链接][safe]' },
    ]);
    const { container } = render(<ReleaseMarkdown content={[
      '```markdown', sample, '```', '', generated, '',
      '[危险链接](javascript:alert%281%29) <img src="x" onerror="alert(1)">', '',
      '[safe]: https://example.invalid/safe',
    ].join('\n')} />);

    expect(container.querySelectorAll('table')).toHaveLength(1);
    expect(container.querySelectorAll('tbody tr')).toHaveLength(1);
    const codes = container.querySelectorAll('pre code');
    expect(codes).toHaveLength(2);
    expect(codes[0].textContent?.trim()).toBe(sample);
    expect(codes[1].textContent?.trim()).toBe('<br>\nA | B');
    expect(container.querySelectorAll('br')).toHaveLength(1);
    expect(screen.getByText('完成').tagName).toBe('STRONG');
    expect(screen.getByRole('link', { name: '安全链接' }).getAttribute('href')).toBe('https://example.invalid/safe');
    expect(screen.getByText('危险链接').getAttribute('href') || '').not.toMatch(/^javascript:/i);
    expect(container.querySelector('img')).toBeNull();
  });

  it.each([false, true])('行首换行后继续渲染强调和链接（字段模式：%s）', (field) => {
    const { container } = render(<ReleaseMarkdown field={field} content={'<br>\n**重要说明**\n[MR](https://example.invalid/mr/1)'} />);

    expect(container.querySelector('br')).not.toBeNull();
    expect(screen.getByText('重要说明').tagName).toBe('STRONG');
    expect(screen.getByRole('link', { name: 'MR' }).getAttribute('href')).toBe('https://example.invalid/mr/1');
    expect(container.textContent).not.toContain('**重要说明**');
    expect(container.textContent).not.toContain('[MR]');
  });

  it.each([false, true])('普通正文行首换行后沿用整篇引用定义并过滤危险地址（字段模式：%s）', (field) => {
    const { container } = render(<ReleaseMarkdown field={field} content={[
      '<br>', '[关联 MR][mr] [危险引用][unsafe] `<br>`', '',
      '[后文引用][mr]', '',
      '[mr]: https://example.invalid/mr/44',
      '[unsafe]: javascript:alert%281%29',
    ].join('\n')} />);

    for (const name of ['关联 MR', '后文引用']) {
      expect(screen.getByRole('link', { name }).getAttribute('href')).toBe('https://example.invalid/mr/44');
    }
    expect(screen.getByText('危险引用').getAttribute('href') || '').not.toMatch(/^javascript:/i);
    expect(container.querySelectorAll('br')).toHaveLength(1);
    expect(container.querySelector('code')?.textContent).toBe('<br>');
    expect(container.textContent).not.toContain('[mr]:');
  });

  it('行内换行前后保留强调和链接', () => {
    const { container } = render(<ReleaseMarkdown content={'**前文**<br />[后文](https://example.invalid/notes)'} />);

    expect(container.querySelectorAll('br')).toHaveLength(1);
    expect(screen.getByText('前文').tagName).toBe('STRONG');
    expect(screen.getByRole('link', { name: '后文' }).getAttribute('href')).toBe('https://example.invalid/notes');
  });

  it('行首换行后保留字段续行缩进', () => {
    const { container } = render(<ReleaseMarkdown field content={'<br>\n**部署步骤**\n    backup_db --all\n完成后重启'} />);

    expect(screen.getByText('部署步骤').tagName).toBe('STRONG');
    expect(container.textContent).toContain('\n    backup_db --all\n完成后重启');
  });

  it('行首换行后的代码保留标签原文，HTML 和危险链接保持过滤', () => {
    const { container } = render(<ReleaseMarkdown content={[
      '<br>',
      '`<br>` [普通链接](https://example.invalid) [危险链接](javascript:alert%281%29) <img src="x" onerror="alert(1)">',
      '<script>alert(1)</script>',
      '',
      '```html',
      '<br>',
      '```',
    ].join('\n')} />);

    expect(container.querySelectorAll('br')).toHaveLength(1);
    expect(container.querySelectorAll('code')).toHaveLength(2);
    for (const code of container.querySelectorAll('code')) expect(code.textContent?.trim()).toBe('<br>');
    expect(screen.getByRole('link', { name: '普通链接' }).getAttribute('href')).toBe('https://example.invalid');
    expect(screen.getByText('危险链接').getAttribute('href') || '').not.toMatch(/^javascript:/i);
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
  });
});

describe('维保区间的变更说明', () => {
  it.each(['| 测试验证 |', '| 备注 | 无关 | 附加列 |'])('相邻字段列数不同仍保留完整的变更：%s', next => {
    const content = ['| 字段 | 内容 |', '| --- | --- |', '| 变更内容 | **修复登录** |', next].join('\n');
    const { container } = render(<ReleaseMarkdown content={content} changesOnly />);
    expect(container.querySelector('strong')?.textContent).toBe('修复登录');
    expect(container.textContent).toBe('修复登录');
  });

  it.each(['## 测试验证\n其他正文', '[a]: https://example.invalid/ticket'])('省略行尾竖线的表格可以在空行后结束：%s', next => {
    const content = '| 字段 | 内容\n| --- | ---\n| 变更内容 | 修复登录\n\n' + next;
    const { container } = render(<ReleaseMarkdown content={content} changesOnly />);
    expect(container.textContent).toBe('修复登录');
  });

  it('同表有残缺字段时仅标记该字段，保留可确定的其他变更', () => {
    const content = '| 字段 | 内容 |\n| --- | --- |\n| 更新内容 | 已完成 |\n| 变更说明 | 残缺首行\n无法确定的续行\n| 备注 | 无 |';
    const { container } = render(<ReleaseMarkdown content={content} changesOnly />);
    expect(container.textContent).toContain('已完成');
    expect(container.textContent).toContain('核对完整发布说明');
    expect(container.textContent).not.toContain('残缺首行');
  });

  it('同表混有空列时仍完整恢复有闭合符的多行字段', () => {
    const content = '| 项目 | 内容 |\n| --- | --- |\n| 备注 |\n| 变更内容 | 升级网关\n**重启服务** |\n| 验证 | 成功 | 额外列 |';
    const { container } = render(<ReleaseMarkdown content={content} changesOnly />);
    expect(container.textContent).toContain('升级网关\n重启服务');
    expect(container.querySelector('strong')?.textContent).toBe('重启服务');
    expect(container.textContent).not.toContain('核对完整发布说明');
  });

  it('单行变更字段沿用引用块中分行书写的链接、标题和脚注', () => {
    const content = buildMdTable([{ key: '变更内容', value: '[工单][a]，见注[^1]' }])
      + '\n\n> [a]:\n>   https://example.invalid/ticket\n>   "登录故障"\n>\n> [^1]: 第一段\n>\n>     第二段';
    const { container } = render(<ReleaseMarkdown content={content} changesOnly />);
    const link = screen.getByRole('link', { name: '工单' });
    expect(link.getAttribute('href')).toBe('https://example.invalid/ticket');
    expect(link.getAttribute('title')).toBe('登录故障');
    expect(container.querySelector('.footnotes li')?.textContent).toMatch(/第一段[\s\S]*第二段/);
  });

  it('首个字段缩进两格的无表头旧说明与详情一致', () => {
    const content = '\n  | 更新内容 | 修复旧协议 |\n| 测试验证 | 已通过 |';
    const { container } = render(<ReleaseMarkdown content={content} changesOnly />);
    expect(container.textContent).toBe('修复旧协议');
  });

  it('只有分隔线的变更章节明确提示缺失，有正文时保留分隔线', () => {
    const { container, rerender } = render(<ReleaseMarkdown content={'## 变更说明\n\n---\n\n## 验证\n通过'} changesOnly />);
    expect(container.textContent).toContain('未找到可汇总的变更内容');
    rerender(<ReleaseMarkdown content={'## 变更说明\n\n升级服务\n\n---\n\n重启客户端'} changesOnly />);
    expect(container.querySelector('hr')).not.toBeNull();
    expect(container.textContent).toContain('重启客户端');
  });

  it('前置空行的无表头旧说明仍可读取，单行字段保留代码和列表语义', () => {
    const content = '\n\n' + buildMdTable([
      { key: '变更内容', value: '    config=setting' },
      { key: '更新说明', value: '- 修复版本查询' },
    ]).split('\n').slice(2).join('\n');
    const { container } = render(<ReleaseMarkdown content={content} changesOnly />);
    expect(container.querySelector('pre code')?.textContent).toBe('config=setting\n');
    expect(screen.getByRole('listitem').textContent).toBe('修复版本查询');
  });

  it('不把缺少闭合符、带续行的变更字段显示成只有首行的完整变更', () => {
    const content = '| 项目 | 内容 |\n|---|---|\n| 变更内容 | 第一行\n升级必须执行步骤二\n| 发布人 | 甲 |';
    const { container } = render(<ReleaseMarkdown content={content} changesOnly />);
    expect(container.textContent).toContain('核对完整发布说明');
    expect(container.textContent).not.toContain('第一行');
  });

  it.each(['## 变更说明\n[工单][a]', buildMdTable([{ key: '变更内容', value: '[工单][a]' }])])('章节或字段的工单可引用其他章节里的定义', change => {
    const content = change + '\n\n## 参考\n> [a]: https://example.invalid/a';
    render(<ReleaseMarkdown content={content} changesOnly />);
    expect(screen.getByRole('link', { name: '工单' }).getAttribute('href')).toBe('https://example.invalid/a');
  });

  it('可识别普通 GFM 表格，同时保留缩进示例的代码边界', () => {
    const { rerender } = render(<ReleaseMarkdown content={'字段 | 内容\n--- | ---\n更新内容 | 完整单行'} changesOnly />);
    expect(screen.getByText('完整单行')).toBeTruthy();
    rerender(<ReleaseMarkdown content={'\n    | 更新内容 | 代码示例 |'} changesOnly />);
    expect(screen.getByText(/未找到可汇总的变更内容/)).toBeTruthy();
  });

  it('两版说明使用同一脚注编号时，注释、返回链接和读屏标签均指向本版', () => {
    const { container } = render(<>{['第一版', '第二版'].map(version =>
      <article key={version}><ReleaseMarkdown content={'## 变更说明\n正文[^1]\n\n[^1]: ' + version} changesOnly /></article>)}</>);
    const ids = Array.from(container.querySelectorAll('[id]'), el => el.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const article of container.querySelectorAll('article')) {
      const call = article.querySelector<HTMLAnchorElement>('sup a')!;
      const note = document.getElementById(call.hash.slice(1))!;
      expect(article.contains(note)).toBe(true);
      expect(article.contains(document.getElementById(call.getAttribute('aria-describedby')!))).toBe(true);
      const back = note.querySelector('a')!;
      expect(document.getElementById(back.hash.slice(1))).toBe(call);
    }
  });

  it('无表头的旧字段只展示完整变更', () => {
    const { container } = render(<ReleaseMarkdown changesOnly content={'| 更新内容 | 第一行\n第二行 |\n| 测试验证 | 无关字段 |'} />);
    expect(container.textContent).toBe('第一行\n第二行');
  });

  it('旧表格的显式换行保留在同一段内', () => {
    const content = '| 字段 | 内容 |\n| --- | --- |\n| 更新说明 | 第一行<br>**第二行** |';
    const { container } = render(<ReleaseMarkdown content={content} changesOnly />);
    expect(container.querySelectorAll('p')).toHaveLength(1);
    expect(container.querySelector('p > br + strong')?.textContent).toBe('第二行');
  });

  it('只显示变更字段，保留多行、表外引用、代码与长文本尾部', () => {
    const tail = '新增操作说明'.repeat(90) + '最后一行';
    const doc = buildMdTable([
      { key: '变更内容', value: 'A 支持 A | B\nF 修复断线<br>**完成** [工单][ticket]\n\n`<br>`\n\n' + tail },
      { key: '测试验证', value: '不能当作变更' },
    ]);
    const { container } = render(<ReleaseMarkdown changesOnly content={doc + '\n\n[ticket]: https://example.invalid/1'} />);
    expect(container.textContent).toContain('A 支持 A | B\nF 修复断线');
    expect(container.textContent).toContain(tail);
    expect(container.querySelector('strong')?.textContent).toBe('完成');
    expect(container.querySelector('code')?.textContent).toBe('<br>');
    expect(container.querySelector('br')).not.toBeNull();
    expect(screen.getByRole('link', { name: '工单' }).getAttribute('href')).toBe('https://example.invalid/1');
    expect(container.textContent).not.toContain('不能当作变更');
  });

  it('识别旧标题区间，保留小标题，过滤危险链接，忽略相邻章节和代码块中的伪标题', () => {
    const content = '~~~md\n## 更新说明\n示例\n~~~\n\n## 更新说明\n### 修复\n- [详情](javascript:alert%281%29)\n\n## 测试\n其他正文';
    const { container } = render(<ReleaseMarkdown changesOnly content={content} />);
    expect(screen.getByRole('heading', { name: '修复' })).toBeTruthy();
    expect(screen.getByRole('listitem').textContent).toBe('详情');
    expect(container.querySelector('a')?.getAttribute('href') || '').not.toMatch(/^javascript:/i);
    expect(container.textContent).not.toMatch(/示例|其他正文/);
  });

  it('没有可识别的变更时提示查阅原文', () => {
    const { container } = render(<ReleaseMarkdown changesOnly content={'~~~md\n## 变更内容\n示例\n~~~'} />);
    expect(container.textContent).toContain('未找到可汇总的变更内容');
    expect(container.textContent).not.toContain('示例');
  });
});
