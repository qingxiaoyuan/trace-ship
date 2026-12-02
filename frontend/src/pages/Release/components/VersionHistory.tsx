import { useState } from 'react';
import { Alert, Button, Input, Pagination, Select, Spin } from 'antd';
import { useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { Link } from 'react-router-dom';
import { dashboardApi } from '@/api/dashboard';
import { releaseApi, type HistoryScope, type HistoryRecord } from '@/api/release';
import { useAuthStore } from '@/stores/authStore';
import { useDashboardContext } from '@/hooks/useDashboardContext';
import type { ReleaseType } from '@/types';
import { releaseTypeText } from '@/pages/Dashboard/constants';
import { ReleaseMarkdown } from './ReleaseMarkdown';

const pageSize = 8;
const searchLabels = { optionFilterProp: 'label' };
const labelStyle = 'flex min-w-0 flex-col gap-1.5 text-sm font-medium text-slate-700 max-sm:grid max-sm:grid-cols-[4.2em_minmax(0,1fr)] max-sm:items-center max-md:[&_.ant-select]:min-h-9';

function VersionHeading({ record }: { record: HistoryRecord }) {
  return <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4">
    <div className="min-w-0 [overflow-wrap:anywhere]">
      <strong>{record.version}</strong>
      {record.tag_name !== record.version && <span className="ml-2 text-xs text-slate-500">{record.tag_name}</span>}
      <div className="text-xs text-slate-500">{record.released_at ? dayjs(record.released_at).format('YYYY-MM-DD HH:mm') : '发布时间未记录'}</div>
      {record.released_at && record.releases_at_time > 1 && <div className="text-xs text-slate-600">同一时刻发布，先后未记录</div>}
    </div>
    <Link className="inline-flex min-h-9 items-center text-indigo-700" to={'/releases/' + record.id}
      target="_blank" rel="noopener noreferrer" aria-label={'在新窗口查看 ' + record.version + ' 的完整发布说明'}>完整发布说明 ↗</Link>
  </div>;
}

function LoadError({ title, retry }: { title: string; retry: () => void }) {
  return <Alert type="error" showIcon title={title} action={<Button onClick={retry}>重试</Button>} />;
}

function RangeChanges({ scope, start, end, userId }: { scope: HistoryScope; start: string; end: string; userId?: string }) {
  const [page, setPage] = useState(1);
  const result = useQuery({
    queryKey: ['version-changes', userId, scope, start, end, page], retry: false, gcTime: 0,
    queryFn: ({ signal }) => releaseApi.getVersionChanges(scope, start, end, page, signal),
  });
  if (result.isError) return <LoadError title={result.error.message || '变更汇总加载失败，请重试或重新选择版本'} retry={result.refetch} />;
  if (!result.data) return <Spin aria-label="正在读取发布说明" />;
  return <section aria-label="区间变更汇总" className="space-y-3">
    <h3 className="font-semibold">变更汇总 · {result.data.total} 个版本</h3>
    {result.data.results.map(record => <article key={record.id} className="space-y-3 rounded-lg border border-slate-200 p-4">
      <VersionHeading record={record} />
      {record.release_doc ? <ReleaseMarkdown content={record.release_doc} changesOnly /> : <p>此版本未保存发布说明。</p>}
    </article>)}
    <Pagination className="touch-pagination" current={page} pageSize={result.data.page_size} total={result.data.total} onChange={setPage}
      hideOnSinglePage showSizeChanger={false} responsive />
  </section>;
}

function ScopedHistory({ scope, userId }: { scope: HistoryScope; userId?: string }) {
  const [start, setStart] = useState<string>();
  const [end, setEnd] = useState<string>();
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const history = useQuery({
    queryKey: ['version-history', userId, scope], retry: false, gcTime: 0,
    queryFn: ({ signal }) => releaseApi.getVersionHistory(scope, signal),
  });
  if (history.isError) return <LoadError title="发布记录加载失败" retry={history.refetch} />;
  if (!history.data) return <Spin aria-label="正在查询发布记录" />;
  const records = history.data;
  if (!records.length) return <p role="status">所选范围暂无已发布版本。</p>;
  const dated = records.filter(record => record.released_at);
  const endpoints = dated.filter(record => record.releases_at_time === 1);
  const startIndex = endpoints.findIndex(record => record.id === start);
  const targets = endpoints.slice(0, Math.max(startIndex, 0));
  const options = (rows: HistoryRecord[]) => rows.map(row => ({
    value: row.id, label: row.tag_name && row.tag_name !== row.version ? row.version + ' · ' + row.tag_name : row.version,
  }));
  const term = keyword.trim().toLowerCase();
  const matches = records.filter(record => [record.version, record.tag_name].some(text => text.toLowerCase().includes(term)));
  const current = Math.min(page, Math.max(1, Math.ceil(matches.length / pageSize)));
  return <>
    <div className="rounded-lg bg-slate-50 p-4">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-x-3">
        <h3 className="font-semibold">版本对比</h3>
        {end && <Button type="link" className="min-h-9" onClick={() => setEnd(undefined)}>返回发布记录</Button>}
      </div>
      <p className="mb-3 text-sm text-slate-600">按发布先后汇总起始版本之后、直到目标版本的变更内容。</p>
      {endpoints.length >= 2 ? <div className="grid gap-3 sm:grid-cols-2">
        <label className={labelStyle}>起始版本<Select aria-label="起始版本" showSearch={searchLabels} placeholder="选择当前使用的版本"
          value={start} options={options(endpoints.slice(1))} onChange={id => { setStart(id); setEnd(undefined); }} /></label>
        <label className={labelStyle}>目标版本<Select aria-label="目标版本" showSearch={searchLabels} disabled={startIndex < 1}
          placeholder="选择较晚发布的版本" value={end} options={options(targets)} onChange={setEnd} allowClear /></label>
      </div> : <p>至少需要两个能确定发布先后的版本才能对比。</p>}
      {endpoints.length !== dated.length && <p className="mt-2 text-xs text-slate-600">相同发布时间的版本无法用作起点或终点。选择跨过该时刻的区间，可查看这些版本的全部变更。</p>}
      {dated.length !== records.length && <p className="mt-2 text-xs text-slate-600">有 {records.length - dated.length} 条记录缺少发布时间，仅列入发布记录。</p>}
    </div>
    {start && end && targets.some(row => row.id === end)
      ? <RangeChanges key={start + end} scope={scope} userId={userId} start={start} end={end} />
      : <section className="space-y-3" aria-label="版本发布记录">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">发布记录 · {matches.length} 个版本</h3>
          <Input className="sm:max-w-64" aria-label="搜索版本号或 Tag" placeholder="搜索版本号或 Tag" allowClear
            value={keyword} onChange={event => { setKeyword(event.target.value); setPage(1); }} />
        </div>
        {matches.length ? <ul className="divide-y divide-slate-100">
          {matches.slice((current - 1) * pageSize, current * pageSize).map(record => <li className="py-2" key={record.id}><VersionHeading record={record} /></li>)}
        </ul> : <p role="status">没有匹配的版本号或 Tag。</p>}
        <Pagination className="touch-pagination" current={current} pageSize={pageSize} total={matches.length} onChange={setPage} hideOnSinglePage showSizeChanger={false} responsive />
      </section>}
  </>;
}

export default function VersionHistory() {
  const userId = useAuthStore(state => state.user?.id);
  const context = useDashboardContext();
  const [project, setProject] = useState<string>();
  const [repository, setRepository] = useState<string>();
  const [type, setType] = useState<ReleaseType>();
  const summary = useQuery({
    queryKey: ['maintainer-summary', userId, context?.visible_project_count], queryFn: () => dashboardApi.getMaintainerSummary(),
    retry: false, refetchOnMount: 'always',
  });
  if (summary.isError) return <LoadError title="项目与仓库加载失败" retry={summary.refetch} />;
  const projects = summary.data?.projects || [];
  const selectedProject = projects.find(item => item.id === project);
  const repositories = [
    ...(selectedProject?.software || []).map(item => ({
      id: item.id, name: item.repository_name && item.repository_name !== item.name ? item.repository_name + ' · ' + item.name : item.name,
    })),
    ...(selectedProject?.historical_repositories || []),
  ];
  const selectedRepo = repositories.find(item => item.id === repository);
  return <div className="min-h-72 space-y-5 py-2">
    <div className="grid gap-3 sm:grid-cols-3">
      <label className={labelStyle}>项目<Select aria-label="项目" value={project} placeholder="选择项目" loading={summary.isFetching}
        options={projects.map(item => ({ value: item.id, label: item.name }))} showSearch={searchLabels}
        onChange={id => { setProject(id); setRepository(undefined); setType(undefined); }} /></label>
      <label className={labelStyle}>仓库<Select aria-label="仓库" value={repository} disabled={!project} placeholder="选择仓库"
        options={repositories.map(item => ({ value: item.id, label: item.name }))} showSearch={searchLabels}
        onChange={id => { setRepository(id); setType(undefined); }} /></label>
      <label className={labelStyle}>版本类型<Select aria-label="版本类型" value={type} disabled={!selectedRepo} placeholder="选择版本类型"
        options={Object.entries(releaseTypeText).map(([value, label]) => ({ value, label }))} onChange={setType} /></label>
    </div>
    {project && selectedRepo && type
      ? <ScopedHistory key={[userId, project, repository, type].join('/')} userId={userId}
        scope={{ project, repository: selectedRepo.id, release_type: type }} />
      : <p className="text-sm text-slate-500">请选择项目、仓库和版本类型以查询发布记录。</p>}
  </div>;
}
