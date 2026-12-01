import { KeyRound, ShieldCheck } from 'lucide-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from 'antd';
import { repositoryApi } from '@/api/repository';
import type { NormalizedError } from '@/api/request';
import type { Repository } from '@/types';

interface CredentialTabProps {
  repo: Repository;
}

/** 一行键值 */
function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between border-b border-indigo-50 py-1.5">
      <span className="text-[12px] text-slate-500">{label}</span>
      <span className="text-[12px] text-slate-700">{children}</span>
    </div>
  );
}

/** 凭证配置 Tab：展示仓库的凭证模式与连接状态 */
export function CredentialTab({ repo }: CredentialTabProps) {
  const queryClient = useQueryClient();
  const connection = useMutation<Awaited<ReturnType<typeof repositoryApi.testRepository>>, NormalizedError, string>({
    mutationFn: repositoryApi.testRepository,
    onSettled: (_, __, repoId) => queryClient.invalidateQueries({ queryKey: ['repository', repoId] }),
  });
  const isHealthy = repo.health_status === 'healthy';
  const healthText = repo.health_status === 'healthy' ? '正常' : repo.health_status === 'unhealthy' ? '异常' : '未知';
  const healthCls = repo.health_status === 'healthy'
    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
    : repo.health_status === 'unhealthy'
      ? 'border-rose-200 bg-rose-50 text-rose-600'
      : 'border-slate-200 bg-slate-50 text-slate-500';

  // 凭证名称：展示绑定的凭证名
  const credentialName = repo.credential_name || '-';
  // 凭证归属人：展示绑定凭证的归属人
  const credentialOwner = repo.credential_owner_name || '-';

  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
      {/* 凭证模式 */}
      <div className="rounded-lg border border-indigo-100 bg-white p-4">
        <div className="mb-3 flex items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg icon-violet">
            <KeyRound className="h-4 w-4" strokeWidth={1.5} />
          </div>
          <h4 className="text-[14px] font-semibold text-slate-900">凭证配置</h4>
        </div>
        <div className="space-y-2 text-[12px]">
          <Row label="来源">{repo.credential_mode_display || repo.credential_mode || '-'}</Row>
          <Row label="凭证名称">
            <span className="font-mono">{credentialName}</span>
          </Row>
          <Row label="凭证归属人">{credentialOwner}</Row>
        </div>
      </div>

      {/* 连接状态 */}
      <div className="rounded-lg border border-indigo-100 bg-white p-4">
        <div className="mb-3 flex items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg icon-cyan">
            <ShieldCheck className="h-4 w-4" strokeWidth={1.5} />
          </div>
          <h4 className="text-[14px] font-semibold text-slate-900">连接状态</h4>
          {repo.can_test_connection && (
            <Button className="ml-auto" size="small" loading={connection.isPending}
              onClick={() => connection.mutate(repo.id)}>测试连接</Button>
          )}
        </div>
        <div className="space-y-2 text-[12px]">
          <Row label="最近同步">{repo.last_sync_at ? repo.last_sync_at.replace('T', ' ').slice(0, 16) : '-'}</Row>
          <Row label={connection.isError ? '最近记录的状态' : '状态'}>
            <span className={`inline-flex items-center gap-1.5 rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${healthCls}`}>
              <span className={`h-1.5 w-1.5 rounded-full ${isHealthy ? 'bg-emerald-500' : repo.health_status === 'unhealthy' ? 'bg-rose-500' : 'bg-slate-400'}`} />
              {healthText}
            </span>
          </Row>
          <Row label="默认分支">
            <span className="font-mono">{repo.default_branch || '-'}</span>
          </Row>
          {repo.can_test_connection && connection.data && (
            <p role="status" className={connection.data.connected ? 'text-emerald-700' : 'text-rose-600'}>
              {connection.data.detail || (connection.data.connected ? '连接成功' : '连接失败')}
            </p>
          )}
          {repo.can_test_connection && connection.error && (
            <div>
              <p role="status" className="text-rose-600">
                {connection.error.status ? connection.error.friendlyMessage : '未收到连接测试结果，请刷新查看最近记录的状态。'}
              </p>
              <Button type="link" size="small"
                onClick={() => queryClient.invalidateQueries({ queryKey: ['repository', repo.id] })}>刷新状态</Button>
            </div>
          )}
        </div>
      </div>

      <div className="rounded-lg border border-indigo-100 bg-white p-4 md:col-span-2">
        <div className="mb-3 flex items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg icon-violet">
            <ShieldCheck className="h-4 w-4" strokeWidth={1.5} />
          </div>
          <div>
            <h4 className="text-[14px] font-semibold text-slate-900">授权给哪些项目</h4>
            <p className="text-[11px] text-slate-400">仓库所有者加入项目成员后，该项目即可使用本仓库凭证发版本。不展示凭证明文。</p>
          </div>
        </div>
        {!repo.used_by_projects?.length ? (
          <div className="rounded-lg bg-amber-50 p-3 text-[12px] text-amber-700">尚未被任何项目关联</div>
        ) : (
          <div className="space-y-2">
            {repo.used_by_projects.map((item) => (
              <div key={item.component_id} className="flex items-center justify-between rounded-lg border border-slate-100 p-3 text-[12px]">
                <span className="font-medium text-slate-800">{item.project_name}</span>
                <span className="text-slate-400">{item.component_name}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
