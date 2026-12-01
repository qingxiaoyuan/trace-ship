import { useEffect, useRef } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Alert, Button, Empty, Pagination, Spin } from 'antd';
import dayjs from 'dayjs';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { oaArchiveApi } from '@/api/oaArchive';
import { useHideFileDownload } from '@/hooks/useHideFileDownload';
import Forbidden from '@/pages/Error/Forbidden';
import { saveBlob } from '@/pages/Package/components/utils';
import { ReleaseMarkdown } from '@/pages/Release/components/ReleaseMarkdown';
import { useAuthStore } from '@/stores/authStore';

const statusText = { sending: '发送中', success: '已发起归档', failure: 'OA 返回失败', unknown: '结果未确认' };
const formatTime = (value: string | null) => value ? dayjs(value).format('YYYY-MM-DD HH:mm') : '未记录';

function ArchiveList({ session }: { session: number }) {
  const [params, setParams] = useSearchParams();
  const page = Math.max(1, Number(params.get('page')) || 1);
  const list = useQuery({
    queryKey: ['oa-archive-catalog', session, page],
    queryFn: ({ signal }) => oaArchiveApi.catalog(page, signal),
    gcTime: 0, retry: false, refetchOnMount: 'always',
  });
  return <section className="space-y-4">
    <h1 className="text-2xl font-semibold">OA 归档</h1>
    {!list.isFetchedAfterMount && !list.error && <Spin />}
    {list.error && <Alert type="error" message={list.error.message} action={<Button onClick={() => list.refetch()}>重试</Button>} />}
    {list.isFetchedAfterMount && list.data && !list.error && <><div className="tech-card divide-y rounded-xl">
      {list.data.results.length === 0 && <Empty description="暂无已成功建单的正式发布" />}
      {list.data.results.map(row => <Link key={row.id} to={{ pathname: '/oa-archives/' + row.id, search: params.toString() }}
        className="flex items-center justify-between gap-4 p-4 hover:bg-indigo-50 max-md:flex-col max-md:items-start max-md:gap-1">
        <div className="min-w-0"><strong className="break-words">{row.software_name || row.repository_name} · {row.version}</strong>
          <p className="break-all text-sm text-slate-600">{row.project_name} · {row.tag_name}</p></div>
        <span className="text-sm text-slate-600">最近建单 {formatTime(row.archived_at)}</span>
      </Link>)}
    </div><Pagination current={page} total={list.data.total} pageSize={20} showSizeChanger={false}
      onChange={next => setParams({ page: String(next) })} /></>}
  </section>;
}

function ArchiveRecord({ id, session }: { id: string; session: number }) {
  const [params] = useSearchParams();
  const hideDownload = useHideFileDownload();
  const detail = useQuery({
    queryKey: ['oa-archive-detail', session, id],
    queryFn: ({ signal }) => oaArchiveApi.catalogDetail(id, signal),
    gcTime: 0, retry: false, refetchOnMount: 'always',
  });
  const row = detail.isFetchedAfterMount && !detail.error ? detail.data : undefined;
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const download = useMutation({ mutationFn: async () => {
    if (!row) return;
    const pending = new AbortController();
    controller.current = pending;
    try {
      const blob = await oaArchiveApi.downloadSource(id, pending.signal);
      if (!pending.signal.aborted) saveBlob(blob, row.version + '-' + row.git_hash + '.zip');
    } finally {
      controller.current = null;
    }
  } });
  return <article className="min-w-0 space-y-4">
    <Link className="inline-flex min-h-9 items-center" to={{ pathname: '/oa-archives', search: params.toString() }}>返回 OA 归档</Link>
    {!detail.isFetchedAfterMount && !detail.error && <Spin />}
    {detail.error && <Alert type="error" message={detail.error.message} action={<Button onClick={() => detail.refetch()}>重试</Button>} />}
    {row && <><header className="tech-card space-y-2 rounded-xl p-5">
      <h1 className="break-words text-2xl font-semibold">{row.software_name || row.repository_name} · {row.version}</h1>
      <p>{row.project_name} · {row.repository_name}</p>
      <p className="break-all text-sm">Tag {row.tag_name} · 发布于 {formatTime(row.released_at)}</p>
      <p className="break-all text-sm">发布提交 <code>{row.git_hash || '未记录'}</code></p>
      {!hideDownload && <Button className="max-md:min-h-9" type="primary" loading={download.isPending} onClick={() => download.mutate()}>
        {download.isPending ? '正在准备并下载源码…' : '下载源码 ZIP'}
      </Button>}
      {download.error && <Alert role="alert" type="error" message={download.error.message} />}
    </header>
    <section className="tech-card min-w-0 space-y-3 rounded-xl p-5"><h2 className="font-semibold">发布说明</h2>
      {row.release_doc ? <div className="min-w-0 overflow-x-auto"><ReleaseMarkdown content={row.release_doc} /></div> : <p>暂未保存发布说明</p>}
    </section>
    <section className="tech-card space-y-3 rounded-xl p-5"><h2 className="font-semibold">历次 OA 申请</h2>
      <ul className="divide-y">{row.applications.map(item => <li key={item.id} className="space-y-1 break-words py-3">
        <strong>{statusText[item.status]}</strong> · {formatTime(item.created_at)} · {item.operator || '发起人未记录'}
        <p>{item.software_name} · 软件编号 {item.soft_number || '未记录'}</p>
        {item.message && <p className="text-sm text-slate-600">{item.message}</p>}
      </li>)}</ul>
    </section></>}
  </article>;
}

export default function ArchiveCatalog() {
  const user = useAuthStore(state => state.user);
  const session = useAuthStore(state => state.sessionVersion);
  const { id } = useParams();
  if (!user || !(user.is_superuser || user.is_archive_admin)) return <Forbidden description="仅归档管理员和超级管理员可查看 OA 归档。" />;
  return id ? <ArchiveRecord key={user.id + ':' + id} id={id} session={session} /> : <ArchiveList session={session} />;
}
