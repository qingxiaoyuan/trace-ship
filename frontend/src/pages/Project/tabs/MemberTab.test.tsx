import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from 'antd';
import request from '@/api/request';
import { useAuthStore } from '@/stores/authStore';
import { MemberTab } from './MemberTab';

const originalAdapter = request.defaults.adapter;
let projectRole = 'maintainer';
let memberRole = 'maintainer';
let savedRole = '';
let splitMembers = false;

beforeEach(() => {
  projectRole = 'maintainer';
  memberRole = 'maintainer';
  savedRole = '';
  splitMembers = false;
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }),
  });
  request.defaults.adapter = async (config) => {
    if (config.url?.endsWith('/users/')) {
      const page = config.params.page ?? 1;
      const results = Array.from({ length: page === 1 ? 100 : 1 }, (_, i) => {
        const id = String((page - 1) * 100 + i + 1);
        return { id, nickname: '员工' + id, username: 'staff' + id, is_active: true };
      });
      return { config, status: 200, statusText: 'OK', headers: {},
        data: { code: 0, data: { total: 101, page, page_size: 100, results } } };
    }
    if (config.method === 'patch') savedRole = JSON.parse(config.data).role;
    const page = config.params?.page ?? 1;
    const userId = splitMembers && page === 1 ? '1' : '10';
    const data = config.url?.endsWith('/members/') ? {
      total: splitMembers ? 2 : 1, page, page_size: 1,
      results: [{
        id: 'member-' + userId, role: memberRole, created_at: '2026-10-14T00:00:00Z',
        user: { id: userId, nickname: '维保成员', username: 'staff' + userId, is_active: true },
      }],
    } : { id: 'project', name: '维保项目', my_role: projectRole };
    return { config, status: 200, statusText: 'OK', headers: {}, data: { code: 0, data } };
  };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  request.defaults.adapter = originalAdapter;
  useAuthStore.setState({ user: null });
});

describe('维保项目成员页面', () => {
  it('显示维保角色并隐藏添加成员入口', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><App><MemberTab projectId="project" /></App></QueryClientProvider>);

    expect((await screen.findAllByText('维保人员')).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /添加成员/ })).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('button', { name: /移除/ })).toBeNull();
  });

  it.each(['manager', 'software_admin'])('%s 可以选择并保存维保角色', async (role) => {
    projectRole = role;
    memberRole = 'developer';
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><App><MemberTab projectId="project" /></App></QueryClientProvider>);
    await screen.findByRole('button', { name: /添加成员/ });
    const [select] = await screen.findAllByRole('combobox');
    fireEvent.mouseDown(select);
    fireEvent.click(await screen.findByText('维保人员'));
    await waitFor(() => expect(savedRole).toBe('maintainer'));
  });
});

it('添加成员排除第二页已有成员，按域账号搜到并选中第 101 位员工', async () => {
  splitMembers = true;
  projectRole = 'manager';
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><App><MemberTab projectId="project" /></App></QueryClientProvider>);
  fireEvent.click(await screen.findByRole('button', { name: /添加成员/ }));
  const input = await screen.findByLabelText(/选择用户/);
  fireEvent.mouseDown(input);
  fireEvent.change(input, { target: { value: 'staff10' } });
  const employee = await screen.findByText('员工101');
  expect(screen.queryByText('员工10')).toBeNull();
  fireEvent.click(employee);
  expect(await screen.findByText('1', { selector: 'span.font-semibold' })).toBeTruthy();
});
