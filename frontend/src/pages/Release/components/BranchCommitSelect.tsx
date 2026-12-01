import { useState } from 'react';
import { Button, Select } from 'antd';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { releaseApi, type BranchSource } from '@/api/release';

interface Props extends BranchSource {
  value?: string;
  onChange?: (value?: string) => void;
  disabled?: boolean;
  id?: string;
}

export function BranchCommitSelect({ project, repository, branch, value, onChange, disabled, id }: Props) {
  const [opened, setOpened] = useState(false);
  const queryClient = useQueryClient();
  const queryKey = ['branch-commits', project, repository, branch];
  const history = useInfiniteQuery({
    queryKey,
    enabled: opened,
    initialPageParam: { page: 1, snapshot: undefined as string | undefined },
    queryFn: ({ pageParam }) => releaseApi.getBranchCommits({ project, repository, branch }, pageParam.page, pageParam.snapshot),
    getNextPageParam: last => last.next_page ? { page: last.next_page, snapshot: last.snapshot } : undefined,
    retry: false,
  });
  const options = (history.data?.pages || []).flatMap(page => page.results.map(item => {
    const shortHash = item.hash.slice(0, 12);
    const time = item.committed_at ? new Date(item.committed_at).toLocaleString('zh-CN', { hour12: false }) : '';
    return { value: item.hash, label: [item.message, shortHash].filter(Boolean).join(' · '), time, shortHash, message: item.message };
  }));
  return <div>
    <Select id={id} aria-label="发布提交" className="w-full" value={value} disabled={disabled}
      // 弹窗正文可以滚动，下拉层挂在外层容器，切换视口时退场动画也受弹窗边界约束。
      getPopupContainer={(trigger: HTMLElement) => trigger.closest<HTMLElement>('.ant-modal-container') ?? trigger.ownerDocument.body}
      placeholder="默认使用分支最新提交" allowClear onChange={onChange}
      onOpenChange={open => { if (open) setOpened(true); }}
      loading={history.isFetching} options={options}
      showSearch={{ filterOption: (input, option) => [option?.value, option?.message, option?.time]
        .some(text => text?.toLowerCase().includes(input.trim().toLowerCase())) }}
      optionRender={({ data }) => <div>
        {data.message && <div className="truncate" title={data.message}>{data.message}</div>}
        <div className="text-xs text-slate-600"><code>{data.shortHash}</code> {data.time}</div>
      </div>}
      notFoundContent={history.isLoading ? '正在获取分支历史…' : '没有匹配的提交'}
      popupRender={menu => <>{menu}{history.hasNextPage && <Button type="link" block
        onMouseDown={event => event.preventDefault()} loading={history.isFetchingNextPage}
        onClick={() => { void history.fetchNextPage(); }}>加载更早的提交</Button>}</>} />
    {history.error && <div role="alert">读取提交失败：{history.error.message}
      <Button type="link" onClick={() => { void queryClient.resetQueries({ queryKey, exact: true }); }}>重新加载分支历史</Button></div>}
  </div>;
}
