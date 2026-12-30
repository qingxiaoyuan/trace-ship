import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { accountApi } from '@/api/account';
import SystemUserList from './UserList';

vi.mock('@/api/account', () => ({
  accountApi: { getUsers: vi.fn(), getRoles: vi.fn(), updateUser: vi.fn() },
}));
vi.mock('@/stores/authStore', () => ({ useAuthStore: () => true }));

it('取消开发角色后，刷新完成前不能从旧列表重新编辑，刷新后只显示归档授权', async () => {
  const role = { id: 'dev', name: '开发人员', code: 'developer', created_at: '' };
  const user = { id: 'u', username: 'target', roles: [role], is_active: true, source: 'ldap', is_superuser: false, created_at: '' };
  const saved = { ...user, roles: [], is_archive_admin: true };
  const page = { total: 1, page: 1, page_size: 20 };
  let finishRefresh!: () => void;
  const refresh = new Promise<void>((resolve) => { finishRefresh = resolve; });
  vi.mocked(accountApi.getUsers)
    .mockResolvedValueOnce({ ...page, results: [user] })
    .mockImplementationOnce(async () => {
      await refresh;
      return { ...page, results: [saved] };
    });
  vi.mocked(accountApi.getRoles).mockResolvedValue({ ...page, results: [role] });
  const client = new QueryClient();
  render(<QueryClientProvider client={client}><SystemUserList /></QueryClientProvider>);
  fireEvent.click((await screen.findAllByText('target'))[0]);
  fireEvent.click(await screen.findByText('开发人员'));
  fireEvent.click(screen.getByText('归档管理员（全局）'));
  fireEvent.click(screen.getByText('保存'));
  await waitFor(() => expect(accountApi.getUsers).toHaveBeenCalledTimes(2));
  expect(accountApi.updateUser).toHaveBeenCalledWith('u', expect.objectContaining({ role_ids: [], is_archive_admin: true }));
  expect(screen.queryAllByText('target')).toHaveLength(0);
  finishRefresh();
  fireEvent.click((await screen.findAllByText('target'))[0]);
  expect(screen.getByRole('checkbox', { name: '归档管理员（全局）' })).toHaveProperty('checked', true);
  expect(screen.getByRole('button', { name: /开发人员/ }).getAttribute('aria-pressed')).toBe('false');
});
