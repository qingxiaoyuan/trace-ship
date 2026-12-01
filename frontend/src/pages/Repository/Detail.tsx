import { useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Empty, Button, App } from 'antd';
import { ChevronRight, GitBranch, Pencil, RefreshCw, Trash2 } from 'lucide-react';
import { TsCard } from '@/components/TsCard';
import { PermissionAlert } from '@/components/PermissionAlert';
import { RepositoryModal } from './modals/RepositoryModal';
import type { NormalizedError } from '@/api/request';
import { repositoryApi } from '@/api/repository';
import { useAppMessage } from '@/hooks/useAppMessage';
import { usePageMetaStore } from '@/stores/pageMetaStore';
import { recordVisit } from '@/hooks/useRecentVisits';
import { repoTypeBadge, healthDisplay } from './constants';
import { CommitsTab } from './tabs/CommitsTab';
import { BranchesTab } from './tabs/BranchesTab';
import { TagsTab } from './tabs/TagsTab';
import { CredentialTab } from './tabs/CredentialTab';
import { SvnArtifactsTab } from './tabs/SvnArtifactsTab';
import { VersionRuleTab } from './tabs/VersionRuleTab';
import { WorkflowTab } from './tabs/WorkflowTab';
import { ReleaseTab } from '@/pages/Project/tabs/ReleaseTab';
import type { Repository } from '@/types';
import { useDashboardContext } from '@/hooks/useDashboardContext';
import { isMaintainerRestrictedPath } from '@/layouts/components/navMenu';

/** 详情 Tab（key 即 URL 段，与 /repositories/:id/:tab 对应） */
const tabs = [
  { key: 'commits', label: '最近提交' },
  { key: 'branches', label: '分支' },
  { key: 'tags', label: '标签' },
  { key: 'releases', label: '发布版本' },
  { key: 'svn', label: 'SVN 制品' },
  { key: 'credential', label: '凭证配置' },
  { key: 'version-rule', label: '版本规则' },
  { key: 'workflows', label: '审批流' },
] as const;

type TabKey = (typeof tabs)[number]['key'];
const validTabKeys = new Set<string>(tabs.map((tab) => tab.key));
/** 旧 tab key 兼容：versionRule → version-rule */
const tabAliases: Record<string, TabKey> = { versionRule: 'version-rule' };

function resolveTabKey(tab: string | undefined): TabKey {
  if (!tab) return 'commits';
  if (validTabKeys.has(tab)) return tab as TabKey;
  return tabAliases[tab] || 'commits';
}

export default function RepositoryDetail() {
  const maintainer = useDashboardContext()?.layout_mode === 'maintainer';
  const { id, tab = 'commits' } = useParams<{ id: string; tab?: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { message } = useAppMessage();
  const { modal } = App.useApp();
  // tab 状态以 URL 为唯一事实源，非法 / 旧 tab 段回退并改写 URL
  const activeTab = resolveTabKey(tab);
  const [visitedWorkflowRepoId, setVisitedWorkflowRepoId] = useState<string | null>(activeTab === 'workflows' ? id || null : null);
  const [modalOpen, setModalOpen] = useState(false);
  const setEntityTitle = usePageMetaStore((state) => state.setEntityTitle);

  const { data: repo, isLoading, isFetching, error, refetch } = useQuery<Repository, NormalizedError>({
    queryKey: ['repository', id],
    queryFn: () => repositoryApi.getRepository(id || ''),
    enabled: !!id,
  });

  // 面包屑实体名 + 最近访问埋点
  useEffect(() => {
    if (!repo) return;
    setEntityTitle(repo.name);
    recordVisit({
      type: 'repository',
      id: repo.id,
      title: repo.name,
      subtitle: `仓库 · ${(repo.used_by_projects || []).map((item) => item.project_name).join('、') || '未关联项目'}`,
      path: `/repositories/${repo.id}`,
    });
    return () => setEntityTitle(null);
  }, [repo, setEntityTitle]);

  useEffect(() => {
    if (!id || !tab) return;
    if (tab === activeTab) return;
    navigate(`/repositories/${id}/${activeTab}`, { replace: true });
  }, [id, tab, activeTab, navigate]);

  const handleTabChange = (key: TabKey) => {
    if (key === 'workflows' || activeTab === 'workflows') setVisitedWorkflowRepoId(id || null);
    navigate(`/repositories/${id}/${key}`, { replace: true });
  };

  const syncMutation = useMutation({
    mutationFn: () => repositoryApi.syncCommits(id || ''),
    onSuccess: () => {
      message.success('同步成功');
      queryClient.invalidateQueries({ queryKey: ['repository', id] });
      queryClient.invalidateQueries({ queryKey: ['repository-commits', id] });
    },
  });

  const handleDelete = () => {
    modal.confirm({
      title: '确认删除仓库',
      content: `确定要删除「${repo?.name}」吗？`,
      okText: '删除',
      okType: 'danger',
      cancelText: '取消',
      async onOk() {
        try {
          await repositoryApi.deleteRepository(id || '');
          message.success('删除成功');
          navigate('/repositories');
        } catch {
          // 删除失败由全局拦截器统一提示
        }
      },
    });
  };

  const handleSave = async (values: Partial<Repository>) => {
    try {
      await repositoryApi.updateRepository(id || '', values);
      message.success('保存成功');
      setModalOpen(false);
      queryClient.invalidateQueries({ queryKey: ['repository', id] });
      return true;
    } catch {
      // 保存失败由全局拦截器统一提示
      return false;
    }
  };

  if (isLoading) {
    return <div className="p-6 text-center text-[13px] text-slate-400">加载中…</div>;
  }

  if (error) {
    return (
      <div className="space-y-5 ts-fade-in-up">
        <PermissionAlert error={error} className="rounded-xl" />
        {!error.isPermissionDenied && (!error.status || error.status >= 500) && (
          <Button loading={isFetching} onClick={() => void refetch()}>刷新状态</Button>
        )}
      </div>
    );
  }

  if (!repo) {
    return (
      <div className="flex flex-col items-center justify-center py-20">
        <Empty description="仓库不存在" />
        <Button type="primary" className="mt-4" onClick={() => navigate('/repositories')}>
          返回仓库列表
        </Button>
      </div>
    );
  }

  const canSyncCommits = !maintainer && !!repo.can_sync_commits;
  const canManage = !maintainer && !!repo.can_manage;
  const badge = repoTypeBadge(repo);
  const health = healthDisplay(repo.health_status);

  return (
    <div className="space-y-5 ts-fade-in-up">
      {/* 面包屑 */}
      <div className="flex items-center gap-2 text-[13px]">
        <button
          type="button"
          onClick={() => navigate('/repositories')}
          className="text-slate-400 transition-colors hover:text-indigo-600"
        >
          仓库
        </button>
        <ChevronRight className="h-3.5 w-3.5 text-slate-300" strokeWidth={1.5} />
        <span className="font-medium text-slate-800">{repo.name}</span>
      </div>

      {/* 详情头 */}
      <div className="tech-card rounded-xl p-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-12 w-12 items-center justify-center rounded-xl icon-indigo">
              <GitBranch className="h-6 w-6" strokeWidth={1.5} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-[22px] font-semibold tracking-tight text-slate-900">{repo.name}</h1>
                <span className={`inline-flex items-center gap-1.5 rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${health.cls}`}>
                  <span className={`h-1.5 w-1.5 rounded-full ${health.dot}`} />
                  {health.text}
                </span>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-[12px] text-slate-500">
                <span className={`rounded border px-1 py-0.5 font-mono ${badge.cls}`}>{badge.text}</span>
                <span className="h-1 w-1 rounded-full bg-slate-300" />
                <span>
                  {(repo.used_by_projects || []).map((item) => item.project_name).join('、') || '未关联项目'}
                </span>
                <span className="h-1 w-1 rounded-full bg-slate-300" />
                <a
                  href={repo.clone_url || repo.url}
                  target="_blank"
                  rel="noreferrer"
                  className="font-mono text-indigo-500 hover:text-indigo-600"
                >
                  {repo.clone_url || repo.url}
                </a>
              </div>
            </div>
          </div>
          {!maintainer && <div className="flex flex-wrap items-center gap-2">
            {canSyncCommits && <button
              type="button"
              onClick={() => syncMutation.mutate()}
              disabled={syncMutation.isPending}
              className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-100 bg-white px-3 py-2 text-[13px] font-medium text-slate-600 transition-colors hover:border-indigo-200 hover:bg-indigo-50 hover:text-indigo-600 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncMutation.isPending ? 'animate-spin' : ''}`} strokeWidth={1.5} />
              立即同步
            </button>}
            {canManage && <button
              type="button"
              onClick={() => setModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-100 bg-white px-3 py-2 text-[13px] font-medium text-slate-600 transition-colors hover:border-indigo-200 hover:bg-indigo-50 hover:text-indigo-600"
            >
              <Pencil className="h-3.5 w-3.5" strokeWidth={1.5} />
              编辑
            </button>}
            {repo.can_delete && <button
              type="button"
              onClick={handleDelete}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-white px-3 py-2 text-[13px] font-medium text-rose-600 transition-colors hover:bg-rose-50"
            >
              <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
              删除
            </button>}
          </div>}
        </div>
      </div>

      {/* Tab 区 */}
      <TsCard bodyStyle={{ padding: 0 }}>
        <div className="scrollbar-thin flex items-center gap-1 overflow-x-auto border-b border-indigo-50 px-4">
          {tabs.filter((tab) => !maintainer || !isMaintainerRestrictedPath(`/repositories/${id}/${tab.key}`)).map((tab) => {
            const active = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => handleTabChange(tab.key)}
                className={
                  active
                    ? 'whitespace-nowrap rounded-t-lg border-b-2 border-indigo-600 px-3 py-2.5 text-[13px] font-medium text-indigo-600'
                    : 'whitespace-nowrap rounded-t-lg border-b-2 border-transparent px-3 py-2.5 text-[13px] font-medium text-slate-500 transition-colors hover:text-indigo-600'
                }
              >
                {tab.label}
              </button>
            );
          })}
        </div>
        <div className="p-5">
          {activeTab === 'commits' && <CommitsTab repoId={repo.id} canSync={canSyncCommits} />}
          {activeTab === 'branches' && <BranchesTab repoId={repo.id} repoType={repo.repo_type} canSync={!maintainer && !!repo.can_sync_branches} />}
          {activeTab === 'tags' && <TagsTab key={repo.id} repoId={repo.id} repoType={repo.repo_type} canDelete={canManage} />}
          {activeTab === 'releases' && <ReleaseTab repositoryId={repo.id} />}
          {activeTab === 'svn' && <SvnArtifactsTab repoId={repo.id} />}
          {activeTab === 'credential' && !maintainer && <CredentialTab key={repo.id} repo={repo} />}
          {activeTab === 'version-rule' && !maintainer && <VersionRuleTab repo={repo} />}
          {!maintainer && (activeTab === 'workflows' || visitedWorkflowRepoId === id) && (
            <div hidden={activeTab !== 'workflows'}><WorkflowTab repository={repo} active={activeTab === 'workflows'} /></div>
          )}
        </div>
      </TsCard>

      <RepositoryModal
        open={canManage && modalOpen}
        repo={repo}
        onCancel={() => setModalOpen(false)}
        onOk={handleSave}
      />
    </div>
  );
}
