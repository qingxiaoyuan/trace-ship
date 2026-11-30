import { Fragment, useDeferredValue, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Alert, App, AutoComplete, Button, Checkbox, Form, Input, Modal, Select } from 'antd';
import { Archive, Copy, FolderArchive } from 'lucide-react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { accountApi } from '@/api/account';
import { projectApi } from '@/api/project';
import type { NormalizedError } from '@/api/request';
import { createArchiveSubmissionId, oaArchiveApi, type ArchiveApplication, type ArchiveConfirmation, type ArchiveSelection, type ArchiveForm, type ArchivePreparation } from '@/api/oaArchive';
import { PermissionAlert } from '@/components/PermissionAlert';
import { useAuthStore } from '@/stores/authStore';
import { useModalDraft } from '@/hooks/useModalDraft';
import type { Release } from '@/types';
import { OaArchiveDirectoryPicker } from './OaArchiveDirectoryPicker';

const fields: { key: Exclude<keyof ArchiveForm, 'applyCount'>; label: string; group?: string; required?: boolean; multiline?: boolean; note?: string }[] = [
  { key: 'docCreator', label: '申请人', group: '申请信息', required: true, note: '选择系统用户或填写 OA 登录名' },
  { key: 'soft_name', label: '软件名称', required: true },
  { key: 'soft_number', label: '软件编号', note: '可填写已有软件编号，留空由 OA 申请新号' },
  { key: 'soft_version', label: '软件版本', required: true },
  { key: 'developer', label: '接收人', required: true, note: '选择系统用户或填写 OA 登录名' },
  { key: 'soft_source', label: '软件来源' },
  { key: 'git_svn', label: '代码 Git 分支', group: '代码信息', note: '预填发布代码的 Git 分支名，可修改；缺失时可补填' },
  { key: 'sn_code', label: 'SN', note: '发布时保存的完整源码提交 SHA；旧记录缺失时可补填' },
  { key: 'edit_content', label: '变更内容', group: '变更与补充', multiline: true },
  { key: 'edit_reason', label: '变更原因', multiline: true },
  { key: 'other_description', label: '其他说明', multiline: true },
];

const confirmationText = { '': '首次申请', reapply: '显式再次申请', retry: '失败后主动重试', checked_no_order: '已核对 OA 未建单后重试' };
const statusText = { sending: '发送中', success: '已发起归档', failure: 'OA 返回失败', unknown: '结果未确认' };

async function copyResponseText(text: string) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 内网 HTTP 或剪贴板权限受限时走浏览器复制事件。
  }
  let copied = false;
  function onCopy(event: ClipboardEvent) {
    if (!event.clipboardData) return;
    event.clipboardData.setData('text/plain', text);
    event.preventDefault();
    copied = true;
  }
  document.addEventListener('copy', onCopy);
  try {
    document.execCommand('copy');
    return copied;
  } catch {
    return false;
  } finally {
    document.removeEventListener('copy', onCopy);
  }
}

function OaResponseDetails({ application }: { application: ArchiveApplication }) {
  const { message } = App.useApp();
  const upstream = application.oa_response;
  const parsedHistory = !upstream && application.response != null;
  const body = upstream?.body ?? (parsedHistory ? JSON.stringify(application.response, null, 2) : null);
  const incomplete = upstream?.complete === false;
  const bodyLabel = parsedHistory ? '历史保存的解析结果' : 'OA 原始返回正文';
  const copyLabel = parsedHistory ? '复制解析结果' : incomplete ? '复制已收到正文' : '复制返回正文';
  const elapsedMs = application.finished_at
    ? Date.parse(application.finished_at) - Date.parse(application.created_at)
    : NaN;
  return <div className="space-y-2">
    {application.oa_endpoint && <p className="break-all"><span className="font-medium">OA 请求地址</span> <code>POST {application.oa_endpoint}</code></p>}
    {elapsedMs >= 0 && <p>提交耗时 {(elapsedMs / 1000).toFixed(2)} 秒</p>}
    <details className="min-w-0 rounded border border-slate-200 p-2">
      <summary className="cursor-pointer">{parsedHistory ? bodyLabel : 'OA 原始返回'}{upstream && ` · HTTP ${upstream.status_code}`}</summary>
      {incomplete && <p className="mt-2 text-amber-800">响应正文不完整，仅显示已收到的内容。</p>}
      {upstream?.body_base64 && <p className="mt-2 text-amber-800">正文以可读文本显示，接口里的 body_base64 字段保留原始字节。</p>}
      {body ? <>
        <Button size="small" className="mt-2 max-md:min-h-11" icon={<Copy size={14} />} onClick={async () => {
          if (await copyResponseText(body)) void message.success('已复制');
          else void message.error('复制失败，请选中正文手动复制');
        }}>{copyLabel}</Button>
        <pre aria-label={bodyLabel} className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap break-all text-xs">{body}</pre>
      </> : <p className="mt-2 text-slate-500">{incomplete ? '未收到正文' : upstream ? '响应正文为空' : '没有已保存的响应正文'}</p>}
    </details>
  </div>;
}

function archiveDraftKey(releaseId: string, selection?: ArchiveSelection) {
  return `${releaseId}:${selection?.scope || 'file'}:${selection?.task_id}:${selection?.path || selection?.artifact_id}`;
}

/** 目录申请和项目内历史共用发布详情，未提交草稿仅在本页内保存。 */
export function OaArchivePreparationPanel({ release, active = true, actionTarget }: { release: Release; active?: boolean; actionTarget?: HTMLElement | null }) {
  const user = useAuthStore(state => state.user);
  const project = useQuery({ queryKey: ['project', release.project], queryFn: () => projectApi.getProject(release.project), enabled: active });
  const role = project.data?.my_role || '';
  const allowed = user?.is_superuser || ['manager', 'software_admin'].includes(role)
    || (release.publisher === user?.id && ['developer', 'tester'].includes(role));
  const [selectOpen, setSelectOpen] = useState(false);
  const [prepared, setPrepared] = useState<ArchivePreparation>();
  const [editing, setFormOpen] = useState(false);
  const [form] = Form.useForm<ArchiveForm>();
  const [viewing, setViewing] = useState<ArchiveApplication>();
  const [confirmingFailure, setConfirmingFailure] = useState<ArchiveApplication>();
  const [noOrderChecked, setNoOrderChecked] = useState(false);
  const [confirmationEvidence, setConfirmationEvidence] = useState<Record<string, string>>({});
  const inFlight = useRef(false);
  const [checking, setChecking] = useState(false);
  const [submissionError, setSubmissionError] = useState<unknown>();
  const [confirmation, setConfirmation] = useState<{ previous: ArchiveApplication; values: ArchiveForm; count: number }>();
  const [checkedNoOrder, setCheckedNoOrder] = useState(false);
  const [uncertain, setUncertain] = useState<Record<string, string>>({});
  const identity = archiveDraftKey(release.id, prepared?.selection);

  const records = useQuery({ queryKey: ['oa-archive-records', release.id], queryFn: () => oaArchiveApi.records(release.id), enabled: active,
    refetchInterval: query => query.state.data?.some(item => item.status === 'sending') ? 2000 : false });
  const confirmFailure = useMutation({
    mutationFn: () => oaArchiveApi.confirmNoOrder(release.id, confirmingFailure!.id, confirmationEvidence[confirmingFailure!.id] || ''),
    onSuccess: result => {
      setConfirmationEvidence(current => { const remaining = { ...current }; delete remaining[result.id]; return remaining; });
      setConfirmingFailure(undefined);
      void records.refetch();
    },
  });
  const existing = records.data?.filter(item => item.source.task_id === prepared?.selection.task_id && item.source.path === prepared?.selection.path && (item.source.scope || 'file') === (prepared?.selection.scope || 'file')) || [];
  const latest = existing[0];
  const pendingId = uncertain[identity];
  const reconciled = pendingId ? existing.find(item => item.submission_id === pendingId) : undefined;
  const uncertainKey = pendingId && (!reconciled || reconciled.status === 'sending');
  const formOpen = editing && reconciled?.status !== 'success';
  const draft = useModalDraft(formOpen && !!prepared, identity,
    () => latest && ['failure', 'unknown'].includes(latest.status) ? latest.form : prepared!.form);
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const users = useQuery({ queryKey: ['oa-archive-users', deferredSearch], queryFn: () => accountApi.getUsers({ keyword: deferredSearch || undefined, is_active: true, page_size: 50 }), enabled: active && formOpen, retry: false });
  const softwareNames = useQuery({
    queryKey: ['oa-archive-software-names', release.id],
    queryFn: ({ signal }) => oaArchiveApi.softwareNames(release.id, signal),
    enabled: active && formOpen && !!allowed && !!prepared?.configuration.configured,
    retry: false,
    staleTime: 0,
  });
  const softwareOptions = softwareNames.data ?? [];
  const isListedSoftwareName = (value: unknown) => typeof value === 'string' && softwareOptions.includes(value);
  const softwareSelectionDisabled = !prepared?.configuration.configured || softwareNames.isFetching
    || softwareNames.isError || !softwareOptions.length;
  const prepare = useMutation({
    mutationFn: (selection: ArchiveSelection) => oaArchiveApi.prepare(release.id, selection),
    onSuccess: async data => {
      const history = await records.refetch();
      const key = archiveDraftKey(release.id, data.selection);
      const submissionId = uncertain[key];
      const record = submissionId && history.data?.find(item => item.submission_id === submissionId);
      if (record && record.status !== 'sending') {
        if (record.status === 'success') draft.clear(key);
        setUncertain(current => {
          const pending = { ...current };
          delete pending[key];
          return pending;
        });
      }
      setSubmissionError(undefined);
      setPrepared(data);
      setSelectOpen(false);
      setFormOpen(true);
    },
  });
  const validate = useMutation({
    mutationFn: ({ soft_name, ...values }: ArchiveForm) => oaArchiveApi.prepare(release.id, prepared!.selection, {
      ...values,
      ...(!softwareSelectionDisabled && isListedSoftwareName(soft_name) ? { soft_name } : {}),
      applyCount: 1,
      soft_number: values.soft_number?.trim() || '',
    }),
  });
  const submit = useMutation({
    mutationFn: ({ values, previous, submissionId }: { values: ArchiveForm; previous?: ArchiveApplication; submissionId: string }) => {
      const reason: ArchiveConfirmation = previous?.status === 'unknown' ? 'checked_no_order' : previous?.status === 'failure' ? 'retry' : 'reapply';
      return oaArchiveApi.submit(release.id, prepared!.selection, { ...values, applyCount: 1, soft_number: values.soft_number?.trim() || '' }, submissionId,
        previous ? { previous_id: previous.id, confirmation: reason } : undefined);
    },
    onSuccess: result => {
      if (result.status === 'success') { draft.clear(identity); setFormOpen(false); }
      void records.refetch();
    },
    onError: (error, variables) => {
      const { status, data } = error as Partial<NormalizedError>;
      if (!status || status >= 500) setUncertain(current => ({ ...current, [identity]: variables.submissionId }));
      if ((data as { state?: string })?.state === 'oa_software_name_invalid') void softwareNames.refetch();
      void records.refetch();
    },
    onSettled: () => { inFlight.current = false; },
  });
  const formLocked = submit.isPending || checking;
  function dispatch(values: ArchiveForm, previous?: ArchiveApplication) {
    setSubmissionError(undefined);
    try {
      const submissionId = createArchiveSubmissionId();
      inFlight.current = true;
      submit.mutate({ values, previous, submissionId });
      setConfirmation(undefined);
      return true;
    } catch (error) {
      inFlight.current = false;
      setSubmissionError(error);
      return false;
    }
  }
  async function send() {
    if (inFlight.current || softwareSelectionDisabled || uncertainKey) return;
    inFlight.current = true;
    setChecking(true);
    setSubmissionError(undefined);
    let dispatched = false;
    try {
      const values = await form.validateFields();
      const current = await records.refetch();
      if (current.error) return;
      const history = current.data?.filter(item => item.source.task_id === prepared?.selection.task_id && item.source.path === prepared?.selection.path && (item.source.scope || 'file') === (prepared?.selection.scope || 'file')) || [];
      if (history[0]?.status === 'sending') return;
      if (history[0]) { setCheckedNoOrder(false); setConfirmation({ previous: history[0], values, count: history.length }); }
      else { dispatched = dispatch(values); }
    } catch (error) {
      if ((error as { errorFields?: unknown[] })?.errorFields?.length) form.submit();
      else setSubmissionError(error);
    }
    finally { if (!dispatched) inFlight.current = false; setChecking(false); }
  }
  useEffect(() => {
    if (formOpen && draft.value) { form.resetFields(); form.setFieldsValue(draft.value); }
  }, [formOpen, draft.value, form]);
  const userOptions = (users.data?.results || []).map(item => ({ value: item.username, label: `${item.nickname || item.username}（${item.username}）` }));
  const confirmedSoftwareNumber = confirmation?.values.soft_number?.trim();
  const currentResult = latest && latest.created_at > (submit.data?.created_at ?? '') ? latest : submit.data ?? latest;
  const unresolvedResult = !submit.isPending && currentResult && ['failure', 'unknown'].includes(currentResult.status)
    ? currentResult : undefined;
  const submitErrorStatus = (submit.error as Partial<NormalizedError> | null)?.status;
  const action = allowed ? <Button className="shrink-0 max-md:min-h-11" icon={<Archive className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />} disabled={formLocked} onClick={() => { prepare.reset(); validate.reset(); submit.reset(); setSelectOpen(true); }}>发起 OA 归档</Button> : null;
  return <section aria-label="OA 软件归档准备" className="space-y-2 rounded-lg border border-indigo-100 bg-white p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-[13px] font-medium">OA 软件归档</h3>
      {actionTarget ? createPortal(action, actionTarget) : action}
    </div>
    <p className="text-[12px] text-slate-500">{allowed ? '选择一次成功打包的整个产物目录，核对后手动提交 OA。' : '查看本项目的归档申请资料、实际操作者与结果。'}已发起归档表示流程创建成功，不表示 OA 审批通过。</p>
    {records.error && <><PermissionAlert error={records.error} errorTitle="归档记录加载失败" /><Button onClick={() => void records.refetch()}>重新读取归档记录</Button></>}
    <div className="space-y-2" aria-label="归档申请历史">{records.data?.map(item => <article key={item.id} className="rounded border border-slate-200 p-3 text-[12px]">
      <p className="break-words font-medium">{statusText[item.status]} · {item.source.scope === 'directory' ? `${item.source.task_name} / 整个产物目录` : item.source.path}</p>
      <p>{confirmationText[item.confirmation || '']}{item.previous_id && ` · 前次申请：${item.previous_id}`}</p>
      {item.source.kind === 'svn' && <p>{item.source.supplemented ? '从 SVN 补录' : item.source.scope === 'directory' ? '当前 SVN 目录' : 'SVN 当前文件'} · {item.source.task_name}</p>}
      <p>实际操作者：{item.operator.username} · {new Date(item.created_at).toLocaleString()}</p>
      {item.soft_number && <p>软件编号：{item.soft_number}</p>}
      <p className="whitespace-pre-wrap break-words">{item.message}</p>
      {item.no_order_confirmation && <p className="whitespace-pre-wrap break-words">已核对未建单 · {item.no_order_confirmation.operator.username} · {new Date(item.no_order_confirmation.confirmed_at).toLocaleString()}<br />核对依据：{item.no_order_confirmation.evidence}</p>}
      {item.status === 'failure' && !item.no_order_confirmation && <p>尚未核对未建单，来源仍受删除保护。</p>}
      <div className="flex flex-wrap gap-2"><Button onClick={() => setViewing(item)}>查看申请资料</Button>
        {allowed && item.status === 'failure' && !item.no_order_confirmation && <Button onClick={() => { confirmFailure.reset(); setNoOrderChecked(false); setConfirmingFailure(item); }}>确认未建单</Button>}
      </div>
    </article>)}</div>
    <OaArchiveDirectoryPicker releaseId={release.id} open={selectOpen && active && !!allowed} onClose={() => setSelectOpen(false)} onSelect={selection => prepare.mutate(selection)} pending={prepare.isPending} error={prepare.error} />
    <Modal title="软件归档申请资料" open={formOpen && active} onCancel={() => { if (!formLocked) setFormOpen(false); }} width={800}
      styles={{ body: { maxHeight: '70vh', overflowY: 'auto', paddingRight: 8, paddingTop: 4 } }}
      footer={<>
        {submit.isPending && <p role="status" className="mb-2 text-left text-xs text-slate-500">正在提交，等待 OA 返回结果…</p>}
        {unresolvedResult && <div className="mb-2 flex items-center gap-2 rounded bg-amber-50 p-2 text-left text-xs text-amber-900">
          <p role="alert" className="min-w-0 flex-1 line-clamp-2 break-all">{statusText[unresolvedResult.status]} · {unresolvedResult.message}</p>
          <Button size="small" className="shrink-0 max-md:min-h-11" onClick={() => setViewing(unresolvedResult)}>查看 OA 返回</Button>
        </div>}
        {!!submissionError && !confirmation && <div className="mb-3 text-left"><PermissionAlert error={submissionError} errorTitle="尚未提交 OA 归档" /></div>}
        <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 pt-4">
          <Button className="max-md:min-h-11" disabled={formLocked} onClick={() => setFormOpen(false)}>关闭并保留草稿</Button>
          <Button className="max-md:min-h-11" loading={validate.isPending} disabled={formLocked} onClick={() => form.submit()}>校验资料</Button>
          <Button aria-label="提交 OA 归档" aria-busy={formLocked} className="max-md:min-h-11" type="primary" loading={formLocked}
            disabled={softwareSelectionDisabled || records.isPending || !!records.error || latest?.status === 'sending' || !!uncertainKey}
            onClick={() => void send()}>提交 OA 归档</Button>
        </div>
      </>}>
      {prepared && <Form form={form} disabled={formLocked} onFinish={values => validate.mutate(values)} onValuesChange={(_, values) => { draft.save({ ...values, applyCount: 1 }); validate.reset(); }}
        onFinishFailed={({ errorFields }) => { if (errorFields[0]) form.scrollToField(errorFields[0].name, { focus: true, block: 'center' }); }}>
        <div className="mb-4 flex flex-col gap-3">
          <div className="flex items-start gap-3 rounded-lg border border-indigo-100 bg-indigo-50/40 p-3">
            <FolderArchive className="mt-0.5 h-4 w-4 shrink-0 text-indigo-500" strokeWidth={1.5} aria-hidden="true" />
            <div className="min-w-0"><p className="text-[13px] font-medium text-slate-700">{`${prepared.source?.kind === 'svn' ? prepared.source.supplemented ? '从 SVN 补录' : '当前 SVN 目录' : '本地产物'} · 整个产物目录`}</p>
              <p className="mt-1 text-[12px] leading-5 text-slate-500">{prepared.source?.kind === 'svn' ? '提交时重新核验目录及交付文件，修改申请资料不改变产物核验目录。当前内容可能已覆盖，原始与当前依据分别保留。' : '包含所选打包目录中的全部产物，多个文件只办理一份归档，提交时重新核验。'}</p></div>
          </div>
          {!prepared.configuration.configured && <Alert showIcon type="warning" title={prepared.configuration.reason} />}
          {existing.length > 0 && <Alert type="info" title={`该目录已有 ${existing.length} 次申请，最新结果：${statusText[latest.status]}。提交前需确认已有记录。`} />}
          {uncertainKey && <Alert type="warning" title="浏览器未可靠取得提交结果，请重新读取归档记录并核对 OA，系统不会自动重发。" action={<Button onClick={() => void records.refetch()}>重新读取归档记录</Button>} />}
          {submit.error && <PermissionAlert error={submit.error} errorTitle={submitErrorStatus && submitErrorStatus < 500 ? '尚未提交 OA 归档' : '提交结果需要核对'} />}
          {softwareNames.isError && <div>
            <PermissionAlert error={softwareNames.error} errorTitle="OA 软件名称加载失败" />
            <Button className="mt-2" loading={softwareNames.isFetching} onClick={() => void softwareNames.refetch()}>重新加载软件名称</Button>
          </div>}
          {softwareNames.isSuccess && !softwareNames.isFetching && !softwareOptions.length && <Alert type="warning" showIcon
            title="OA 暂无可选的软件名称" action={<Button onClick={() => void softwareNames.refetch()}>重新加载软件名称</Button>} />}
          {prepared.content_source === 'release_doc_original' && <Alert type="warning" title="无法可靠识别更新内容，已保留发布说明原文，请人工核对补填。" />}
          {users.error && <p className="text-[12px] text-amber-700">系统用户暂时无法加载，可直接填写 OA 登录名。</p>}
        </div>
        <div className="overflow-x-auto rounded-lg border border-slate-200">
        <table aria-label="软件归档申请资料" className="w-full table-fixed border-collapse text-[13px]">
          <colgroup><col className="w-24 sm:w-32" /><col /></colgroup>
          <tbody>{fields.map(field => <Fragment key={field.key}>
            {field.group && <tr className="border-b border-slate-200 bg-indigo-50/50"><td colSpan={2} className="px-3 py-2 sm:px-4"><h4 className="text-[12px] font-medium text-indigo-600">{field.group}</h4></td></tr>}
            <tr className="border-b border-slate-100">
            <th scope="row" className="break-words bg-slate-50/70 px-3 py-3 text-left align-top font-medium text-slate-600 sm:px-4">
              <label htmlFor={`archive-${field.key}`} className="block pt-1.5 leading-5">{field.label}{field.required && <span aria-hidden="true" className="text-rose-500"> *</span>}</label>
            </th>
            <td className="min-w-0 px-3 py-3 align-top sm:px-4">
              {field.key === 'soft_name' ? <Form.Item name={field.key} style={{ marginBottom: 0 }}
                getValueProps={(value: string) => ({ value: isListedSoftwareName(value) ? value : undefined })}
                rules={softwareSelectionDisabled ? [] : [
                  { required: true, message: '请选择软件名称' },
                  { validator: (_, value) => !value || isListedSoftwareName(value) ? Promise.resolve() : Promise.reject(new Error('请选择 OA 名单中的软件名称')) },
                ]}>
                <Select id="archive-soft_name" className="w-full" showSearch={{ optionFilterProp: 'label' }}
                  allowClear={{ label: '清空软件名称' }} virtual={false}
                  placeholder={softwareNames.isFetching ? '正在加载 OA 软件名称…' : '请选择软件名称'}
                  loading={softwareNames.isFetching} disabled={softwareSelectionDisabled || formLocked}
                  options={softwareOptions.map(name => ({ label: name, value: name }))} />
              </Form.Item> : <Form.Item name={field.key} style={{ marginBottom: 0 }} rules={field.required ? [{ required: true, whitespace: true, message: `请填写${field.label}` }] : []}>
                {field.key === 'docCreator' || field.key === 'developer' ? <AutoComplete id={`archive-${field.key}`} className="w-full" options={userOptions} onSearch={setSearch} virtual={false} />
                  : field.key === 'soft_source' ? <Select id={`archive-${field.key}`} className="w-full" virtual={false} options={[{ value: '', label: '请选择（可留空）' }, { value: '内部自制', label: '内部自制' }, { value: '外购', label: '外购' }]} />
                    : field.multiline ? <Input.TextArea id={`archive-${field.key}`} autoSize={{ minRows: 3, maxRows: 12 }} />
                      : <Input id={`archive-${field.key}`} />}
              </Form.Item>}
              {field.note && <p className="mt-1.5 break-words text-[12px] leading-5 text-slate-500">{field.note}</p>}
            </td>
          </tr></Fragment>)}</tbody>
        </table>
        </div>
        {validate.error && <div className="mt-3"><PermissionAlert error={validate.error} errorTitle="资料校验失败" /></div>}
        {validate.isSuccess && <div className="mt-3"><Alert type="success" showIcon title={validate.data.form.soft_name
          ? '资料校验通过，尚未向 OA 发送。'
          : '其余资料校验通过。提交前请选择 OA 软件名称。'} /></div>}
      </Form>}
    </Modal>
    <Modal title={confirmation?.previous.status === 'success' ? '确认再次申请' : '确认主动重试'} open={!!confirmation && active}
      onCancel={() => setConfirmation(undefined)} onOk={() => { if (confirmation && !inFlight.current) dispatch(confirmation.values, confirmation.previous); }}
      okText={confirmation?.previous.status === 'success' ? '确认再次申请' : '确认重试'}
      okButtonProps={{ disabled: confirmation?.previous.status === 'unknown' && !checkedNoOrder }} cancelText="取消">
      {confirmation && <div className="space-y-3 text-[13px]">
        <PermissionAlert error={submissionError} errorTitle="尚未提交 OA 归档" />
        <p>该目录已有 {confirmation.count} 次申请。最新结果：{statusText[confirmation.previous.status]}；实际操作者：{confirmation.previous.operator.username}；提交时间：{new Date(confirmation.previous.created_at).toLocaleString()}。</p>
        <p className="whitespace-pre-wrap break-words">{confirmation.previous.message}</p>
        <p>本次会重新向 OA 发送并新增一条记录，所有历史保留。{confirmedSoftwareNumber ? `本次使用指定的软件编号：${confirmedSoftwareNumber}。` : '软件编号由 OA 重新申请，不沿用此前生成的编号。'}</p>
        {confirmation.previous.status === 'unknown' ? <><Alert type="warning" showIcon title="OA 可能已经建单，请先人工核对；重复提交可能产生重复单据。系统不会自动查询或重发。" /><Checkbox checked={checkedNoOrder} onChange={event => setCheckedNoOrder(event.target.checked)}>我已核对 OA，确认此前申请未建单</Checkbox></>
          : confirmation.previous.status === 'failure' ? <Alert type="warning" title="OA 返回失败不保证没有外部副作用，请核对后主动重试。" /> : <Alert type="warning" title="该目录已有已发起归档的记录，请确认仍需再次办理。" />}
      </div>}
    </Modal>
    <Modal title="核对失败申请" open={!!confirmingFailure && active}
      onCancel={() => { if (!confirmFailure.isPending) setConfirmingFailure(undefined); }}
      onOk={() => confirmFailure.mutate()} okText="保存核对结果" cancelText="取消"
      confirmLoading={confirmFailure.isPending} cancelButtonProps={{ disabled: confirmFailure.isPending }}
      okButtonProps={{ disabled: !noOrderChecked || !confirmationEvidence[confirmingFailure?.id || '']?.trim() }}>
      {confirmingFailure && <div className="space-y-3">
        <Alert type="warning" showIcon title="请先在 OA 核对这条失败申请是否建单。系统不会查询或重试。只解除本条失败申请的保护，其他归档记录仍独立保护来源。" />
        <p className="break-words">{confirmingFailure.source.scope === 'directory' ? `${confirmingFailure.source.task_name} / 整个产物目录` : confirmingFailure.source.path} · {confirmingFailure.operator.username} · {new Date(confirmingFailure.created_at).toLocaleString()}</p>
        <label htmlFor="oa-no-order-evidence">核对依据</label>
        <Input.TextArea id="oa-no-order-evidence" maxLength={2000} value={confirmationEvidence[confirmingFailure.id] || ''} disabled={confirmFailure.isPending}
          onChange={event => setConfirmationEvidence(current => ({ ...current, [confirmingFailure.id]: event.target.value }))} />
        <Checkbox checked={noOrderChecked} disabled={confirmFailure.isPending} onChange={event => setNoOrderChecked(event.target.checked)}>我已核对 OA，确认这条失败申请未建单</Checkbox>
        {confirmFailure.error && <PermissionAlert error={confirmFailure.error} errorTitle="核对结果保存失败" />}
      </div>}
    </Modal>
    <Modal title="归档申请记录" open={!!viewing && active} onCancel={() => setViewing(undefined)} footer={null} width={800} styles={{ body: { maxHeight: '75vh', overflowY: 'auto' } }}>
      {viewing && <div className="space-y-3 text-[13px]">
        <p>{statusText[viewing.status]} · 实际操作者：{viewing.operator.username}</p>
        {viewing.message && <p className="whitespace-pre-wrap break-words">{viewing.message}</p>}
        <OaResponseDetails application={viewing} />
        <p>{confirmationText[viewing.confirmation || '']}{viewing.previous_id && ` · 前次申请：${viewing.previous_id}`}</p>
        {viewing.no_order_confirmation && <p className="whitespace-pre-wrap break-words">已核对未建单 · {viewing.no_order_confirmation.operator.username} · {new Date(viewing.no_order_confirmation.confirmed_at).toLocaleString()}<br />核对依据：{viewing.no_order_confirmation.evidence}</p>}
        <p>发送时间：{new Date(viewing.created_at).toLocaleString()}</p>
        <table aria-label="已提交归档资料" className="w-full table-fixed border-collapse"><tbody>{fields.map(field => <tr key={field.key} className="border-b border-slate-200"><th scope="row" className="w-24 bg-slate-50 p-2 text-left align-top">{field.label}</th><td className="whitespace-pre-wrap break-words p-2">{viewing.form[field.key] || '—'}</td></tr>)}</tbody></table>
        {viewing.source.kind === 'svn' && <p>{viewing.source.supplemented ? '从 SVN 补录' : viewing.source.scope === 'directory' ? '当前 SVN 目录' : 'SVN 当前文件'} · {viewing.source.scope === 'directory' ? '整个产物目录' : viewing.source.path}</p>}
        <h4>原发布与产物依据</h4><pre className="whitespace-pre-wrap break-all">{JSON.stringify(viewing.source, null, 2)}</pre>
        <h4>软件归档返回对象</h4><pre className="whitespace-pre-wrap break-all">{JSON.stringify(viewing.software_archive_id, null, 2)}</pre>
        <h4>编号申请单 ID</h4><pre className="whitespace-pre-wrap break-all">{JSON.stringify(viewing.number_apply_id, null, 2)}</pre>
      </div>}
    </Modal>
  </section>;
}
