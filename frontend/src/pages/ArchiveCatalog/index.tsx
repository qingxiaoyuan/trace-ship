import { useEffect, useRef } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Alert, Button, Pagination } from 'antd';
import { Archive, ChevronRight, Download, FileText, History, LoaderCircle } from 'lucide-react';
import dayjs from 'dayjs';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { oaArchiveApi } from '@/api/oaArchive';
import { StatusTag } from '@/components/StatusTag';
import { useHideFileDownload } from '@/hooks/useHideFileDownload';
import Forbidden from '@/pages/Error/Forbidden';
import { saveBlob } from '@/pages/Package/components/utils';
import { ReleaseMarkdown } from '@/pages/Release/components/ReleaseMarkdown';
import { useAuthStore } from '@/stores/authStore';

const archiveStatus = {
  sending: { tone: 'info', label: '发送中' },
  success: { tone: 'success', label: '已发起归档' },
  failure: { tone: 'danger', label: 'OA 返回失败' },
  unknown: { tone: 'warning', label: '结果未确认' },
} as const;
const formatTime = (value: string | null) => value ? dayjs(value).format('YYYY-MM-DD HH:mm') : '未记录';

function SourceDownload({ release }: { release: { id: string; version: string; git_hash: string } }) {
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const download = useMutation({ mutationFn: async () => {
    const pending = new AbortController();
    controller.current = pending;
    try {
      const blob = await oaArchiveApi.downloadSource(release.id, pending.signal);
      if (!pending.signal.aborted) saveBlob(blob, [release.version, release.git_hash].filter(Boolean).join('-') + '.zip');
    } finally {
      controller.current = null;
    }
  } });
  return (
    <div className="min-w-0 space-y-2">
      <button type="button" disabled={download.isPending} onClick={() => download.mutate()}
        className="btn-glow inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-[13px] font-medium text-white disabled:opacity-60">
        {download.isPending ? <LoaderCircle aria-hidden="true" className="h-4 w-4 shrink-0 motion-safe:animate-spin" /> : <Download aria-hidden="true" className="h-4 w-4 shrink-0" />}
        {download.isPending ? '正在准备源码…' : '下载源码 ZIP'}
      </button>
      {download.error && <p role="alert" className="break-words text-xs text-red-600">{download.error.message}</p>}
    </div>
  );
}

function ArchiveList({ session, canDownload }: { session: number; canDownload: boolean }) {
  const [params, setParams] = useSearchParams();
  const page = Math.max(1, Number(params.get('page')) || 1);
  const list = useQuery({
    queryKey: ['oa-archive-catalog', session, page],
    queryFn: ({ signal }) => oaArchiveApi.catalog(page, signal),
    gcTime: 0, retry: false, refetchOnMount: 'always',
  });
  const result = list.isFetchedAfterMount && !list.error ? list.data : undefined;
  return (
    <section className="min-w-0 space-y-5 ts-fade-in-up">
      <header>
        <h1 className="text-[26px] font-semibold tracking-tight text-slate-900">归档管理员看板</h1>
        <p className="mt-1 text-[13px] text-slate-500">
          {canDownload ? '选择归档版本，下载该次发布的主仓库源码 ZIP。' : '可查阅已归档的版本。下载主仓库源码需在允许的网段使用支持下载的浏览器。'}
        </p>
      </header>
      <div className="tech-card overflow-hidden rounded-xl">
        <div aria-hidden="true" className="hidden grid-cols-12 gap-3 border-b border-indigo-50 px-5 py-2.5 text-[11px] font-semibold tracking-wider text-slate-400 md:grid">
          <span className="col-span-3">软件 / 版本</span>
          <span className="col-span-3">项目 / 仓库</span>
          <span className="col-span-2">Tag / 提交</span>
          <span className="col-span-2">最近建单</span>
          {canDownload && <span className="col-span-2 text-right">源码</span>}
        </div>
        {list.error ? (
          <Alert type="error" showIcon className="m-4" message={list.error.message}
            action={<Button size="small" onClick={() => list.refetch()}>重试</Button>} />
        ) : !result ? (
          <p role="status" className="px-5 py-10 text-center text-[13px] text-slate-400">正在读取归档目录…</p>
        ) : result.results.length === 0 ? (
          <div className="flex flex-col items-center px-5 py-12 text-center">
            <div className="icon-violet flex h-11 w-11 items-center justify-center rounded-xl">
              <Archive aria-hidden="true" className="h-5 w-5" strokeWidth={1.5} />
            </div>
            <p className="mt-3 text-sm font-medium text-slate-700">暂无归档版本</p>
            <p className="mt-1 text-[13px] text-slate-500">正式发布在 OA 成功建单后会显示在这里。</p>
          </div>
        ) : (
          <ul className="divide-y divide-indigo-50/50 max-md:space-y-3 max-md:divide-y-0 max-md:p-3">
            {result.results.map(row => (
              <li key={row.id}
                className="grid min-w-0 gap-2 px-5 py-3 max-md:rounded-xl max-md:border max-md:border-indigo-100/70 max-md:bg-white max-md:p-4 md:grid-cols-12 md:items-center md:gap-3">
                <Link to={{ pathname: '/oa-archives/' + row.id, search: params.toString() }}
                  className="group flex min-w-0 items-center gap-2.5 rounded-md focus-visible:outline-indigo-500 md:col-span-3">
                  <span className="icon-violet flex h-8 w-8 shrink-0 items-center justify-center rounded-lg" aria-hidden="true">
                    <Archive className="h-4 w-4" strokeWidth={1.5} />
                  </span>
                  <span className="min-w-0 break-words text-[14px] font-semibold text-slate-900 group-hover:text-indigo-600">
                    {row.software_name || row.repository_name} · <span className="font-mono">{row.version}</span>
                  </span>
                </Link>
                <div className="min-w-0 break-words text-[13px] text-slate-700 md:col-span-3">
                  {row.project_name}<span className="text-slate-400"> / {row.repository_name}</span>
                </div>
                <div className="min-w-0 break-all font-mono text-xs text-slate-600 md:col-span-2">
                  <span className="md:hidden">Tag </span>{row.tag_name}
                  {row.git_hash && <code title={row.git_hash} className="ml-2 text-slate-500 md:ml-0 md:block">{row.git_hash.slice(0, 8)}</code>}
                </div>
                <div className="text-xs text-slate-500 md:col-span-2"><span className="md:hidden">最近建单 </span>{formatTime(row.archived_at)}</div>
                {canDownload && <div className="max-md:mt-1 max-md:border-t max-md:border-indigo-50 max-md:pt-3 md:col-span-2 md:justify-self-end">
                  <SourceDownload release={row} />
                </div>}
              </li>
            ))}
          </ul>
        )}
        {result && result.total > 0 && (
          <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-indigo-50 px-5 py-3 text-xs text-slate-500">
            <span>共 {result.total} 个归档版本</span>
            {result.total > result.page_size && (
              <nav aria-label="归档目录分页">
                <Pagination size="small" responsive showLessItems current={result.page} total={result.total} pageSize={result.page_size}
                  showSizeChanger={false} onChange={next => setParams({ page: String(next) })} />
              </nav>
            )}
          </footer>
        )}
      </div>
    </section>
  );
}

function ArchiveRecord({ id, session, canDownload }: { id: string; session: number; canDownload: boolean }) {
  const [params] = useSearchParams();
  const detail = useQuery({
    queryKey: ['oa-archive-detail', session, id],
    queryFn: ({ signal }) => oaArchiveApi.catalogDetail(id, signal),
    gcTime: 0, retry: false, refetchOnMount: 'always',
  });
  const row = detail.isFetchedAfterMount && !detail.error ? detail.data : undefined;
  return (
    <article className="min-w-0 space-y-5 ts-fade-in-up">
      <nav aria-label="面包屑" className="flex min-w-0 items-center gap-2 text-[13px]">
        <Link aria-label="返回归档管理员看板" className="inline-flex min-h-9 shrink-0 items-center text-slate-500 transition-colors hover:text-indigo-600"
          to={{ pathname: '/oa-archives', search: params.toString() }}>归档管理员看板</Link>
        {row && <><ChevronRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-slate-300" />
          <span aria-current="page" className="truncate font-medium text-slate-800">{row.version}</span></>}
      </nav>
      {!detail.isFetchedAfterMount && !detail.error && <p role="status" className="tech-card rounded-xl px-5 py-10 text-center text-[13px] text-slate-400">正在读取归档详情…</p>}
      {detail.error && <Alert type="error" showIcon message={detail.error.message} action={<Button size="small" onClick={() => detail.refetch()}>重试</Button>} />}
      {row && <>
        <header className="tech-card rounded-xl p-5">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="flex min-w-0 items-center gap-3">
              <div className="icon-violet flex h-12 w-12 shrink-0 items-center justify-center rounded-xl" aria-hidden="true">
                <Archive className="h-6 w-6" strokeWidth={1.5} />
              </div>
              <div className="min-w-0">
                <h1 className="break-words text-[22px] font-semibold tracking-tight text-slate-900">
                  {row.software_name || row.repository_name} · <span className="font-mono">{row.version}</span>
                </h1>
                <p className="mt-1 break-words text-[13px] text-slate-500">{row.project_name} / {row.repository_name}</p>
              </div>
            </div>
            {canDownload && <div className="sm:max-w-72"><SourceDownload release={row} /></div>}
          </div>
          <dl className="mt-4 grid gap-3 border-t border-indigo-50 pt-4 text-[13px] text-slate-700 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_2fr]">
            <div className="min-w-0"><dt className="text-xs text-slate-500">发布 Tag</dt><dd className="mt-1 break-all font-mono">{row.tag_name}</dd></div>
            <div><dt className="text-xs text-slate-500">发布时间</dt><dd className="mt-1">{formatTime(row.released_at)}</dd></div>
            <div className="min-w-0 sm:col-span-2 lg:col-span-1"><dt className="text-xs text-slate-500">发布提交</dt><dd className="mt-1 break-all font-mono text-xs">{row.git_hash || '未记录'}</dd></div>
          </dl>
        </header>
        <section className="tech-card min-w-0 rounded-xl p-5">
          <h2 className="mb-4 flex items-center gap-2 text-[14px] font-semibold text-slate-900">
            <FileText aria-hidden="true" className="h-4 w-4 text-indigo-500" />发布说明
          </h2>
          {row.release_doc ? <div className="min-w-0 overflow-x-auto"><ReleaseMarkdown content={row.release_doc} /></div> : <p className="text-[13px] text-slate-500">暂未保存发布说明</p>}
        </section>
        <section className="tech-card overflow-hidden rounded-xl">
          <h2 className="flex items-center gap-2 border-b border-indigo-50 px-5 py-4 text-[14px] font-semibold text-slate-900">
            <History aria-hidden="true" className="h-4 w-4 text-indigo-500" />历次 OA 申请
          </h2>
          <ul className="divide-y divide-indigo-50">
            {row.applications.map(item => (
              <li key={item.id} className="space-y-2 break-words px-5 py-4 text-[13px] text-slate-600">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                  <StatusTag status={archiveStatus[item.status].tone}>{archiveStatus[item.status].label}</StatusTag>
                  <span>{item.operator || '发起人未记录'}</span>
                  <span className="text-xs text-slate-500 sm:ml-auto">{formatTime(item.created_at)}</span>
                </div>
                <p>{item.software_name} · 软件编号 {item.soft_number || '未记录'}</p>
                {item.message && <p className="text-xs text-slate-500">{item.message}</p>}
              </li>
            ))}
          </ul>
        </section>
      </>}
    </article>
  );
}

export default function ArchiveCatalog() {
  const user = useAuthStore(state => state.user);
  const session = useAuthStore(state => state.sessionVersion);
  const { id } = useParams();
  const canDownload = !useHideFileDownload();
  if (!user || !(user.is_superuser || user.is_archive_admin)) return <Forbidden description="仅归档管理员和超级管理员可查看此看板。" />;
  return id ? <ArchiveRecord key={user.id + ':' + id} id={id} session={session} canDownload={canDownload} />
    : <ArchiveList key={user.id} session={session} canDownload={canDownload} />;
}
