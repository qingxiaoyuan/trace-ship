import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { App } from 'antd';
import request from '@/api/request';
import { DashboardContextState } from '@/hooks/useDashboardContext';
import RepositoryDetail from './Detail';

const originalAdapter = request.defaults.adapter;

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }),
  });
  request.defaults.adapter = async (config) => ({
    config, status: 200, statusText: 'OK', headers: {},
    data: { code: 0, data: config.url?.endsWith('/tags/')
      ? [{ name: 'V1.0.0', commit_hash: 'a'.repeat(40) }]
      : { id: 'repo', name: '阅读仓库', repo_type: 'git', vendor: 'gitlab', health_status: 'healthy', can_delete: true, can_manage: true, can_sync_commits: true, used_by_projects: [] } },
  });
});
afterEach(() => { cleanup(); request.defaults.adapter = originalAdapter; });

function openDetail(tab: string, layoutMode: 'maintainer' | 'general') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><App><MemoryRouter initialEntries={[`/repositories/repo/${tab}`]}>
    <DashboardContextState.Provider value={{ layout_mode: layoutMode, visible_project_count: 1 }}>
      <Routes><Route path="/repositories/:id/:tab" element={<RepositoryDetail />} /></Routes>
    </DashboardContextState.Provider>
  </MemoryRouter></App></QueryClientProvider>);
}

describe('仓库详情角色入口', () => {
  it.each(['maintainer', 'general'] as const)('%s 保留阅读且按工作台身份收敛配置和删除入口', async (layoutMode) => {
    openDetail('tags', layoutMode);
    await screen.findByText('V1.0.0');
    for (const name of ['立即同步', '编辑', '删除', '凭证配置', '版本规则', '审批流']) {
      expect(Boolean(screen.queryByRole('button', { name }))).toBe(layoutMode === 'general');
    }
    expect(Boolean(screen.queryByTitle('删除标签 V1.0.0'))).toBe(layoutMode === 'general');
  });

  it('无连接测试权限的用户能查看状态', async () => {
    openDetail('credential', 'general');
    await screen.findByText('连接状态');
    expect(screen.queryByRole('button', { name: '测试连接' })).toBeNull();
  });

  it('共享仓库影响维保项目时，仍可同步但隐藏物理删除入口', async () => {
    request.defaults.adapter = async (config) => ({
      config, status: 200, statusText: 'OK', headers: {},
      data: { code: 0, data: { id: 'repo', name: '共享仓库', can_delete: false, can_sync_commits: true, can_test_connection: true } },
    });
    openDetail('credential', 'general');
    await screen.findByRole('button', { name: '测试连接' });
    expect(screen.queryByRole('button', { name: '立即同步' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '删除' })).toBeNull();
  });

  it.each(['branches', 'tags', 'version-rule', 'commits'])('兼任维保在只读仓库的 %s 页签只看数据', async (tab) => {
    request.defaults.adapter = async (config) => {
      const data = config.url?.endsWith('/repo/')
        ? { id: 'repo', name: '维保仓库', repo_type: 'git', can_manage: false, can_sync_commits: false, can_sync_branches: false }
        : config.url?.endsWith('/tags/') ? [{ name: 'V1', commit_hash: 'abc' }]
        : config.url?.endsWith('/commits/') ? { results: [] } : [];
      return { config, status: 200, statusText: 'OK', headers: {}, data: { code: 0, data } };
    };
    openDetail(tab, 'general');
    const content = { branches: '暂无分支数据', tags: 'V1', 'version-rule': '版本前缀', commits: '暂无提交记录' };
    await screen.findByText(content[tab as keyof typeof content]);
    for (const name of ['立即同步', '编辑', '删除', '同步分支', '保存规则']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    expect(screen.queryByTitle('删除标签 V1')).toBeNull();
  });

  it('连接响应和随后读取均失败，网络恢复后只重查详情', async () => {
    let posts = 0;
    let reads = 0;
    let recovered = false;
    request.defaults.adapter = async (config) => {
      if (config.url?.endsWith('/test/')) {
        posts++;
        throw new Error('Network Error');
      }
      reads++;
      if (posts && !recovered) throw new Error('Network Error');
      return { config, status: 200, statusText: 'OK', headers: {}, data: { code: 0, data: {
        id: 'repo', name: '读回测试', can_test_connection: true, health_status: recovered ? 'unhealthy' : 'healthy',
      } } };
    };
    openDetail('credential', 'general');
    fireEvent.click(await screen.findByRole('button', { name: '测试连接' }));
    await screen.findByText('加载失败');
    recovered = true;
    fireEvent.click(screen.getByRole('button', { name: '刷新状态' }));
    await screen.findByRole('button', { name: '测试连接' });
    expect(screen.getAllByText('异常').length).toBeGreaterThan(0);
    expect([posts, reads]).toEqual([1, 3]);
  });

  it('连接测试响应丢失时重新读取状态，手动刷新只发查询', async () => {
    let submissions = 0;
    let lookups = 0;
    let serverFinished = false;
    request.defaults.adapter = async (config) => {
      if (config.url?.endsWith('/test/')) {
        submissions++;
        throw new Error('Network Error');
      }
      lookups++;
      return { config, status: 200, statusText: 'OK', headers: {}, data: { code: 0, data: {
        id: 'repo', name: '我的仓库', can_test_connection: true, health_status: serverFinished ? 'unhealthy' : 'healthy',
      } } };
    };
    openDetail('credential', 'general');
    fireEvent.click(await screen.findByRole('button', { name: '测试连接' }));
    expect((await screen.findByRole('status')).textContent).toContain('未收到连接测试结果');
    expect(lookups).toBe(2);
    serverFinished = true;
    fireEvent.click(screen.getByRole('button', { name: '刷新状态' }));
    expect((await screen.findAllByText('异常')).length).toBeGreaterThan(0);
    expect(submissions).toBe(1);
  });

  it.each([true, false])('录入人测试连接后刷新健康状态，远端结果为 %s', async (connected) => {
    let tested = false;
    const detail = connected ? '连接成功' : '凭证已过期';
    request.defaults.adapter = async (config) => {
      let data;
      if (config.method === 'post' && config.url === '/repositories/repo/test/') {
        tested = true;
        data = { connected, detail };
      } else {
        data = { id: 'repo', name: '我的仓库', can_test_connection: true, used_by_projects: [],
          health_status: tested ? (connected ? 'healthy' : 'unhealthy') : 'unknown' };
      }
      return { config, status: 200, statusText: 'OK', headers: {}, data: { code: 0, data } };
    };
    openDetail('credential', 'general');
    fireEvent.click(await screen.findByRole('button', { name: '测试连接' }));
    expect((await screen.findByRole('status')).textContent).toBe(detail);
    expect((await screen.findAllByText(connected ? '正常' : '异常')).length).toBeGreaterThan(0);
    expect(screen.queryAllByText('未知')).toHaveLength(0);
  });
});
