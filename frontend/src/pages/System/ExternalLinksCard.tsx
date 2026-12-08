import { useState } from 'react';
import { App, Button, Form, Input, Modal, Popconfirm, Select, Switch, Tag } from 'antd';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { NormalizedError } from '@/api/request';
import { accountApi } from '@/api/account';
import { externalLinksApi, type ExternalLinkConfig, type ExternalLinkInput } from '@/api/externalLinks';
import { refreshMenus, useAuthStore } from '@/stores/authStore';
import { fetchAllPages } from '@/pages/Package/components/boardData';
import './externalLinksCard.css';

const emptyLink: ExternalLinkInput = { name: '', url: '', roles: [], enabled: true };

export function ExternalLinksCard() {
  const { message } = App.useApp();
  const user = useAuthStore(state => state.user);
  const canPush = user?.is_superuser || user?.permissions.includes('system.notification');
  const queryClient = useQueryClient();
  const queryKey = ['external-link-configs', user?.id];
  const [editor, setEditor] = useState<ExternalLinkConfig | 'new' | null>(null);
  const links = useQuery({ queryKey, queryFn: externalLinksApi.list });
  const roles = useQuery({
    queryKey: ['external-link-roles', user?.id],
    queryFn: () => fetchAllPages((page, pageSize) => accountApi.getRoles({ page, page_size: pageSize })),
  });
  const roleNames = new Map(roles.data?.results.map(role => [role.id, role.name]));

  function refresh() {
    void queryClient.invalidateQueries({ queryKey });
    void refreshMenus();
  }

  const remove = useMutation({
    mutationFn: externalLinksApi.remove,
    onSuccess: () => { refresh(); message.success('外链已删除'); },
  });
  const push = useMutation({
    mutationFn: externalLinksApi.push,
    onSuccess: ({ count }) => { message.success(`已推送给 ${count} 位用户`); },
  });

  return (
    <section aria-labelledby="external-links-title" className="tech-card space-y-3 rounded-xl px-5 py-4 max-md:[&_button]:min-h-9">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="external-links-title" className="text-[14px] font-semibold text-slate-900">菜单外链</h2>
        <Button onClick={() => setEditor('new')}>新增外链</Button>
      </div>
      <p className="text-xs text-slate-500">启用后，所选角色和超级管理员可从菜单打开外链。点击「推送」可向这些用户发送站内通知。</p>
      {links.isLoading && <p>正在加载外链…</p>}
      {links.isError && <Button onClick={() => links.refetch()}>重新加载外链</Button>}
      {links.data?.length === 0 && <p className="py-2 text-sm text-slate-500">暂无菜单外链</p>}
      {links.data?.map(link => (
        <div key={link.id} className="flex flex-wrap items-center justify-between gap-3 border-t border-indigo-50 pt-3">
          <div className="min-w-0 flex-1 basis-56">
            <div className="flex items-center gap-2"><strong className="break-all text-sm">{link.name}</strong>
              <Tag color={link.enabled ? 'green' : undefined}>{link.enabled ? '已启用' : '已停用'}</Tag>
            </div>
            <p className="break-all text-xs text-slate-500">{link.url}</p>
            <p className="mt-1 break-words text-xs text-slate-600">可见角色：{link.roles.map(id => roleNames.get(id) || (roles.isError ? '角色加载失败' : '加载中…')).join('、') || '仅超级管理员'}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => setEditor(link)}>编辑</Button>
            {canPush && <Popconfirm classNames={{ root: 'external-link-confirm' }} okText="确定" cancelText="取消" title={`推送「${link.name}」给有权限的用户？`} onConfirm={() => push.mutateAsync(link.id)}>
              <Button disabled={!link.enabled || push.isPending}>推送</Button>
            </Popconfirm>}
            <Popconfirm classNames={{ root: 'external-link-confirm' }} okText="确定" cancelText="取消" title={`删除「${link.name}」？`} onConfirm={() => remove.mutateAsync(link.id)}>
              <Button danger disabled={remove.isPending}>删除</Button>
            </Popconfirm>
          </div>
        </div>
      ))}
      {roles.isError && <Button onClick={() => roles.refetch()}>重新加载可见角色</Button>}
      {editor && <ExternalLinkEditor
        link={editor === 'new' ? null : editor}
        roles={roles.data?.results}
        onClose={() => setEditor(null)}
        onSaved={() => { setEditor(null); refresh(); message.success('外链已保存'); }}
      />}
    </section>
  );
}

interface EditorProps {
  link: ExternalLinkConfig | null;
  roles?: { id: string; name: string }[];
  onClose: () => void;
  onSaved: () => void;
}

function ExternalLinkEditor({ link, roles, onClose, onSaved }: EditorProps) {
  const [form] = Form.useForm<ExternalLinkInput>();
  const save = useMutation({
    mutationFn: (values: ExternalLinkInput) => {
      if (!link) return externalLinksApi.create(values);
      const changes: Partial<ExternalLinkInput> = {};
      for (const key of ['name', 'url'] as const) {
        if (values[key] !== link[key]) changes[key] = values[key];
      }
      if (values.enabled !== link.enabled) changes.enabled = values.enabled;
      if (values.roles.length !== link.roles.length || values.roles.some(id => !link.roles.includes(id))) {
        changes.roles = values.roles;
      }
      return externalLinksApi.update(link.id, changes);
    },
    onSuccess: onSaved,
    onError: (error: NormalizedError) => {
      if (error.status !== 400 || !error.data || typeof error.data !== 'object') return;
      const fields = error.data as Record<string, unknown>;
      for (const name of ['name', 'url', 'roles', 'enabled'] as const) {
        if (Array.isArray(fields[name])) form.setFields([{ name, errors: fields[name].map(String) }]);
      }
    },
  });

  return (
    <Modal open className="external-link-editor" title={link ? '编辑菜单外链' : '新增菜单外链'}
      okText="保存" cancelText="取消" confirmLoading={save.isPending} okButtonProps={{ disabled: !roles }}
      onOk={() => form.submit()} onCancel={() => { if (!save.isPending) onClose(); }}>
      <Form form={form} layout="vertical" initialValues={link ?? emptyLink}
        onFinish={values => save.mutate(values)}>
        <Form.Item name="name" label="菜单名称" rules={[{ required: true, whitespace: true, message: '请输入菜单名称' }]}>
          <Input maxLength={100} autoFocus />
        </Form.Item>
        <Form.Item name="url" label="外链地址" rules={[{ required: true, message: '请输入外链地址' },
          { pattern: /^https?:\/\/[^\s]+$/i, message: '请输入完整的 HTTP 或 HTTPS 地址' }]}>
          <Input placeholder="https://example.com" maxLength={2048} />
        </Form.Item>
        <Form.Item name="roles" label="可见系统角色"
          extra={link?.roles.length === 0 ? '原角色已删除，留空时仅超级管理员可见。' : undefined}
          rules={[{ required: link?.roles.length !== 0, message: '请选择至少一个系统角色' }]}>
          <Select mode="multiple" optionFilterProp="label" loading={!roles}
            options={roles?.map(role => ({ value: role.id, label: role.name }))} />
        </Form.Item>
        <Form.Item name="enabled" label="启用" valuePropName="checked"><Switch /></Form.Item>
      </Form>
    </Modal>
  );
}
