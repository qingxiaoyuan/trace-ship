import { useEffect, useState } from 'react';
import { House } from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import { externalLinksApi } from '@/api/externalLinks';
import type { NormalizedError } from '@/api/request';
import { AccessStatusCard } from '@/pages/Error/Forbidden';

export default function ExternalLinkPage() {
  const { id = '' } = useParams();
  const [errorState, setErrorState] = useState<{ id: string; message: string }>();
  const failure = errorState?.id === id ? errorState.message : '';

  useEffect(() => {
    const controller = new AbortController();
    externalLinksApi.target(id, controller.signal).then(({ url }) => {
      if (controller.signal.aborted) return;
      const target = new URL(url);
      if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) {
        throw new Error('外链地址无效，请联系管理员');
      }
      window.location.replace(target.href);
    }).catch((error: NormalizedError | Error) => {
      if (controller.signal.aborted) return;
      const message = 'status' in error && error.status === 404
        ? '此外链已停用、已删除，或你当前没有访问权限。'
        : ('friendlyMessage' in error && error.friendlyMessage) || error.message || '打开外链失败，请重试';
      setErrorState({ id, message });
    });
    return () => controller.abort();
  }, [id]);

  return (
    <main className="grid min-h-svh content-center">
      {failure ? (
        <AccessStatusCard title="无法打开外链" description={<span role="alert">{failure}</span>}>
          <Link className="btn-glow btn-glow-link inline-flex min-h-9 items-center gap-1.5 rounded-xl px-4 py-2 text-[13px] font-medium" to="/dashboard" replace>
            <House className="h-4 w-4" strokeWidth={1.5} />
            返回工作台
          </Link>
        </AccessStatusCard>
      ) : <p role="status" className="text-center text-sm text-slate-500">正在打开外链…</p>}
    </main>
  );
}
