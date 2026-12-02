import { lazy, Suspense, useState } from 'react';
import { Button, Modal, Spin } from 'antd';
import { History } from 'lucide-react';

const VersionHistory = lazy(() => import('./VersionHistory'));

/** 工作台和发布版本页共用同一只读查询入口。 */
export function VersionHistoryButton() {
  const [open, setOpen] = useState(false);
  return <>
    <Button icon={<History size={15} aria-hidden />} className="min-h-9" onClick={() => setOpen(true)}>查询版本发布记录</Button>
    <Modal title="查询版本发布记录" open={open} onCancel={() => setOpen(false)} width={1080} footer={null}
      closable={{ 'aria-label': '关闭版本查询' }} destroyOnHidden styles={{
        body: { maxHeight: '70dvh', overflowY: 'auto' }, close: { minWidth: 36, minHeight: 36 },
      }}>
      <Suspense fallback={<Spin aria-label="正在加载版本查询" />}><VersionHistory /></Suspense>
    </Modal>
  </>;
}
