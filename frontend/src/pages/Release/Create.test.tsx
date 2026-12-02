import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App } from 'antd';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import request from '@/api/request';
import ReleaseCreate from './Create';
import { BranchCommitSelect } from './components/BranchCommitSelect';

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.defineProperty(window, 'matchMedia', {
    writable: true, value: vi.fn().mockImplementation(() => ({
      matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {},
    })),
  });
  request.defaults.adapter = async (config) => ({
    config, status: 200, statusText: 'OK', headers: {},
    data: { code: 0, data: { results: [], total: 0 } },
  });
});
afterEach(cleanup);

it('快照失效后重新从第一页读取，移除原分支快照的提交', async () => {
  const old = 'a'.repeat(40), current = 'b'.repeat(40);
  const pages: { page: number; snapshot?: string }[] = [];
  request.defaults.adapter = async config => {
    const { page, snapshot } = config.params;
    pages.push({ page, snapshot });
    if (page === 2) throw new Error('所选提交不在当前分支历史中');
    const first = pages.length === 1;
    const hash = first ? old : current;
    return { config, status: 200, statusText: 'OK', headers: {}, data: { code: 0, data: {
      snapshot: hash, next_page: first ? 2 : null,
      results: [{ hash, message: first ? '旧提交' : '新提交', committed_at: null }],
    } } };
  };
  render(<QueryClientProvider client={new QueryClient()}><BranchCommitSelect project="p" repository="r" branch="main" /></QueryClientProvider>);
  fireEvent.mouseDown(screen.getByRole('combobox'));
  fireEvent.click(await screen.findByText('加载更早的提交'));
  fireEvent.click(await screen.findByText('重新加载分支历史'));
  await screen.findByText('新提交', { selector: '[title]' });
  expect(screen.queryByText('旧提交', { selector: '[title]' })).toBeNull();
  expect(pages).toEqual([{ page: 1, snapshot: undefined }, { page: 2, snapshot: old }, { page: 1, snapshot: undefined }]);
});

it('显式选择当前 HEAD 保留人工修改，并在检测窗口显示首发范围及固定提交', async () => {
  const head = 'a'.repeat(40);
  let explicit = false;
  request.defaults.adapter = async config => {
    let data: unknown = { results: [], total: 0 };
    if (config.url === '/projects/') data = { results: [{ id: 'p', name: '项目一' }] };
    if (config.url?.includes('/components/')) data = [{ repository: 'r', is_active: true, repository_detail: { name: '仓库一' } }];
    if (config.url?.endsWith('/branches/')) data = [{ name: 'main' }];
    if (config.url?.includes('next-version')) data = { next_tag_name: 'VA.1.0.0' };
    if (config.url?.endsWith('/branch-commits/')) data = { snapshot: head, next_page: null, results: [{ hash: head, message: '发布点', committed_at: null }] };
    if (config.url?.endsWith('/formal-branch-preview/')) {
      explicit = config.params.source_commit === head;
      data = { head_hash: head, base_git_hash: '', last_tag: '', commits: [], merge_requests: [],
        parsed_updates: [{ type: 'A', content: '自动解析内容', source: 'commit', source_ref: head }] };
    }
    return { config, status: 200, statusText: 'OK', headers: {}, data: { code: 0, data } };
  };
  render(<App><QueryClientProvider client={new QueryClient()}><MemoryRouter><ReleaseCreate /></MemoryRouter></QueryClientProvider></App>);
  for (const [label, option] of [['项目', '项目一'], ['目标仓库', '仓库一'], ['分支', 'main']]) {
    fireEvent.mouseDown(screen.getByLabelText(label));
    fireEvent.click(await screen.findByText(option, { selector: '.ant-select-item-option-content' }));
  }
  fireEvent.change(await screen.findByDisplayValue('自动解析内容'), { target: { value: '人工修改' } });
  fireEvent.click(screen.getByText('手动添加'));
  fireEvent.change(screen.getAllByPlaceholderText('变更内容描述')[1], { target: { value: '人工新增' } });
  fireEvent.mouseDown(screen.getByRole('combobox', { name: '发布提交' }));
  fireEvent.click(await screen.findByText('发布点', { selector: '[title]' }));
  await waitFor(() => expect(explicit).toBe(true));
  fireEvent.click(await screen.findByRole('button', { name: '检测commit' }));
  const modal = await screen.findByRole('dialog', { name: '检测 Commit 与待选变更' });
  expect(within(modal).getByText('首次正式发布（全部可达历史）')).toBeTruthy();
  expect(within(modal).getByTitle(head).textContent).toBe(head.slice(0, 12));
  expect(screen.getByDisplayValue('人工修改')).toBeTruthy();
  expect(screen.getByDisplayValue('人工新增')).toBeTruthy();
});

it('正式版、RC 和测试版均按分支创建，不显示来源 RC 选择', async () => {
  render(<App><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter><ReleaseCreate /></MemoryRouter>
  </QueryClientProvider></App>);
  expect(await screen.findByText('分支', { selector: 'label' })).toBeTruthy();
  expect(screen.queryByText('来源 RC')).toBeNull();
  fireEvent.click(screen.getByText('RC', { exact: true }));
  expect(await screen.findByText('分支', { selector: 'label' })).toBeTruthy();
  expect(screen.queryByText('来源 RC')).toBeNull();
});

it('选择分支后切换项目清空分支和版本，不能提交旧来源', async () => {
  request.defaults.adapter = async (config) => {
    let data: unknown = { results: [], total: 0 };
    if (config.url === '/projects/') data = { results: [{ id: 'p1', name: '项目一' }, { id: 'p2', name: '项目二' }] };
    if (config.url?.includes('/components/')) data = [{ repository: 'r1', is_active: true, repository_detail: { name: '仓库一' } }];
    if (config.url?.endsWith('/branches/')) data = [{ name: 'develop' }];
    if (config.url?.endsWith('/formal-branch-preview/')) data = { commits: [], merge_requests: [], parsed_updates: [] };
    if (config.url?.includes('next-version')) data = { next_tag_name: 'VA.1.0.0' };
    return { config, status: 200, statusText: 'OK', headers: {}, data: { code: 0, data } };
  };
  render(<App><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter><ReleaseCreate /></MemoryRouter>
  </QueryClientProvider></App>);
  fireEvent.mouseDown(screen.getByLabelText('项目'));
  fireEvent.click(await screen.findByText('项目一'));
  fireEvent.mouseDown(screen.getByLabelText('目标仓库'));
  fireEvent.click(await screen.findByText('仓库一'));
  fireEvent.mouseDown(screen.getByLabelText('分支'));
  fireEvent.click(await screen.findByText('develop', { selector: '.ant-select-item-option-content' }));
  expect(await screen.findByDisplayValue('VA.1.0.0')).toBeTruthy();
  fireEvent.mouseDown(screen.getByLabelText('项目'));
  fireEvent.click(await screen.findByText('项目二'));
  await waitFor(() => expect(screen.queryByText('develop', { selector: '.ant-select-selection-item' })).toBeNull());
  expect(screen.queryByDisplayValue('VA.1.0.0')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '创建发布' }));
  expect(await screen.findByText('请选择分支')).toBeTruthy();
});

it('Tag 获得焦点后不插入迟到的推荐值，失焦时只回填未经编辑的字段', async () => {
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const suggested = 'VA.1.0.0';
  request.defaults.adapter = async config => {
    let data: unknown = { results: [], total: 0 };
    if (config.url === '/projects/') data = { results: [{ id: 'p', name: '项目一' }] };
    if (config.url?.includes('/components/')) data = [{ repository: 'r', is_active: true, repository_detail: { name: '仓库一' } }];
    if (config.url?.endsWith('/branches/')) data = [{ name: 'main' }];
    if (config.url?.endsWith('/formal-branch-preview/')) data = { commits: [], merge_requests: [], parsed_updates: [] };
    if (config.url?.includes('next-version')) {
      await pending;
      data = { next_tag_name: suggested, all_types: { formal: { next_tag_name: suggested } } };
    }
    return { config, status: 200, statusText: 'OK', headers: {}, data: { code: 0, data } };
  };
  render(<App><QueryClientProvider client={new QueryClient()}><MemoryRouter><ReleaseCreate /></MemoryRouter></QueryClientProvider></App>);
  for (const [label, option] of [['项目', '项目一'], ['目标仓库', '仓库一'], ['分支', 'main']]) {
    fireEvent.mouseDown(screen.getByLabelText(label));
    fireEvent.click(await screen.findByText(option, { selector: '.ant-select-item-option-content' }));
  }
  const tag = screen.getByLabelText<HTMLInputElement>('Tag 名');
  fireEvent.focus(tag);
  finish();
  await screen.findByText('下一个 ' + suggested);
  expect(tag.value).toBe('');
  fireEvent.blur(tag);
  expect(tag.value).toBe(suggested);
  fireEvent.focus(tag);
  fireEvent.change(tag, { target: { value: '' } });
  fireEvent.blur(tag);
  expect(tag.value).toBe('');
});

it('正式版提交所选分支，创建期间锁定来源，避免旧响应覆盖', async () => {
  let finish: (() => void) | undefined;
  request.defaults.adapter = async (config) => {
    let data: unknown = { results: [], total: 0 };
    if (config.url === '/projects/') data = { results: [{ id: 'p', name: '项目' }] };
    if (config.url?.includes('/components/')) data = [{ repository: 'r', is_active: true, repository_detail: { name: '仓库' } }];
    if (config.url?.endsWith('/branches/')) data = [{ name: 'develop' }];
    if (config.url?.endsWith('/formal-branch-preview/')) data = { commits: [], merge_requests: [], parsed_updates: [] };
    if (config.url?.includes('next-version')) data = { next_tag_name: 'VA.1.0.0' };
    if (config.url === '/releases/' && config.method === 'post') {
      const payload = JSON.parse(config.data);
      expect(payload.branch).toBe('develop');
      expect(payload.release_type).toBe('formal');
      expect(payload.source_rc).toBeUndefined();
      return new Promise((resolve) => {
        finish = () => resolve({ config, status: 201, statusText: 'OK', headers: {}, data: { code: 0, data: { id: 'created', version: 'VA.1.0.0' } } });
      });
    }
    if (config.url?.endsWith('generate-doc/')) data = '| 项目 | 内容 |\n|---|---|\n| 当前发布版本号 | VA.1.0.0 |';
    return { config, status: 200, statusText: 'OK', headers: {}, data: { code: 0, data } };
  };
  render(<App><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter><ReleaseCreate /></MemoryRouter>
  </QueryClientProvider></App>);
  fireEvent.mouseDown(screen.getByLabelText('项目'));
  fireEvent.click(await screen.findByText('项目', { selector: '.ant-select-item-option-content' }));
  fireEvent.mouseDown(screen.getByLabelText('目标仓库'));
  fireEvent.click(await screen.findByText('仓库', { selector: '.ant-select-item-option-content' }));
  fireEvent.mouseDown(screen.getByLabelText('分支'));
  fireEvent.click(await screen.findByText('develop', { selector: '.ant-select-item-option-content' }));
  fireEvent.click(screen.getByRole('button', { name: '创建发布' }));
  await waitFor(() => expect(finish).toBeTypeOf('function'));
  await waitFor(() => expect((screen.getByRole('combobox', { name: '项目' }) as HTMLInputElement).disabled).toBe(true));
  expect((screen.getByLabelText('目标仓库') as HTMLInputElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: /^RC / }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByLabelText('分支') as HTMLInputElement).disabled).toBe(true);
  await act(async () => finish?.());
  expect(await screen.findByText('发布草稿创建成功')).toBeTruthy();
});

it('正式分支发布说明保留第十二条更新，允许补充说明并反馈审批失败', async () => {
  const release = { id: 'formal', release_type: 'formal', branch: 'develop', version: 'VA.1.0.0' };
  const doc = '| 字段 | 内容 |\n|---|---|\n| 当前发布版本号 | VA.1.0.0 |\n| Git提交hash | 固定来源SHA |\n| 变更内容 | ' + Array.from({ length: 12 }, (_, i) => `A 累计功能${i + 1}`).join('\n') + ' |';
  let saved = '';
  let submissions = 0;
  request.defaults.adapter = async (config) => {
    let data: unknown = { results: [], total: 0 };
    if (config.url === '/projects/') data = { results: [{ id: 'p', name: '项目' }] };
    if (config.url?.includes('/components/')) data = [{ repository: 'r', is_active: true, repository_detail: { name: '仓库' } }];
    if (config.url?.endsWith('/branches/')) data = [{ name: 'develop' }];
    if (config.url?.includes('next-version')) data = { next_tag_name: 'VA.1.0.0' };
    if (config.url === '/releases/' || config.url === '/releases/formal/') data = release;
    if (config.url?.endsWith('generate-doc/')) data = doc;
    if (config.url?.endsWith('/formal-branch-preview/')) data = { commits: [], merge_requests: [], parsed_updates: [] };
    if (config.url?.endsWith('changes-preview/')) data = { base_tag: 'VA.0.9.0', commits: [], merge_requests: [], warnings: [] };
    if (config.url?.endsWith('submit-audit/')) {
      submissions += 1;
      return {config, status: 200, statusText: 'OK', headers: {}, data: {code: 40002, message: submissions === 1 ? '已有同版本在发布' : '正式流程没有有效审批人'}};
    }
    if (config.url?.endsWith('update-doc/')) { saved = JSON.parse(config.data).release_doc; data = release; }
    return { config, status: 200, statusText: 'OK', headers: {}, data: { code: 0, data } };
  };
  render(<App><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter><ReleaseCreate /></MemoryRouter>
  </QueryClientProvider></App>);
  fireEvent.mouseDown(screen.getByLabelText('项目'));
  fireEvent.click(await screen.findByText('项目', { selector: '.ant-select-item-option-content' }));
  fireEvent.mouseDown(screen.getByLabelText('目标仓库'));
  fireEvent.click(await screen.findByText('仓库', { selector: '.ant-select-item-option-content' }));
  fireEvent.mouseDown(screen.getByLabelText('分支'));
  fireEvent.click(await screen.findByText('develop', { selector: '.ant-select-item-option-content' }));
  fireEvent.click(screen.getByRole('button', { name: '创建发布' }));
  const notes = await screen.findByDisplayValue(/累计功能12/) as HTMLTextAreaElement;
  expect(notes.value).toContain('累计功能12');
  expect(screen.queryByDisplayValue('固定来源SHA')).toBeNull();
  expect(screen.getByText('固定来源SHA')).toBeTruthy();
  expect(screen.queryByDisplayValue('VA.1.0.0')).toBeNull();
  fireEvent.change(notes, { target: { value: notes.value + '\n人工补充' } });
  fireEvent.click(screen.getByRole('button', { name: '保存编辑' }));
  await waitFor(() => expect(saved).toContain('人工补充'));
  expect(saved).toContain('累计功能12');
  expect(saved).toContain('| Git提交hash | 固定来源SHA |');
  fireEvent.click(screen.getByRole('button', {name: '提交审批'}));
  expect(await screen.findByText('已有同版本在发布', {selector: 'p[role=alert]'})).toBeTruthy();
  fireEvent.click(screen.getByRole('button', {name: '提交审批'}));
  expect(await screen.findByText('正式流程没有有效审批人', {selector: '[role=alert]'})).toBeTruthy();
  expect(submissions).toBe(2);
});
