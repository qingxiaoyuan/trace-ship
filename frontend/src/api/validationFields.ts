/** 表单校验使用的中文字段名，关联对象的标识字段与对象共用名称。 */
const labels: Record<string, string> = {
  name: '名称', code: '编号', title: '标题', description: '描述', content: '内容',
  type: '类型', status: '状态', url: '地址', file: '文件', path: '路径', remark: '备注',
  username: '用户名', nickname: '昵称', email: '邮箱', phone: '手机号', department: '部门',
  password: '密码', old_password: '原密码', new_password: '新密码', confirm_password: '确认密码',
  user: '用户', users: '用户', role: '角色', roles: '角色', permissions: '权限',
  is_archive_admin: '归档管理员', project: '项目', leader: '项目负责人', members: '成员',
  project_component: '项目组件', component_code: '组件编号', repository: '仓库',
  repo_type: '仓库类型', vendor: '平台', external_identity: '仓库标识', default_branch: '默认分支',
  credential: '凭证', credential_mode: '凭证来源', cred_type: '凭证类型', token: '访问令牌',
  branch: '分支', tag: '标签', tag_name: '标签名称', version: '版本号', version_rule: '版本号规则',
  release: '发布申请', release_type: '发布类型', release_rule: '发布规则', source: '来源',
  source_commit: '来源提交', source_rc: '候选版本', review_context: '审查上下文',
  review_context_is_requirement: '是否为真实需求', workflow: '审批流程', nodes: '审批节点',
  node: '节点', node_config: '节点配置', approver: '审批人', approvers: '审批人',
  image: '打包镜像', image_info: '镜像信息', image_name: '镜像名称', image_tag: '镜像标签',
  registry_host: '镜像拉取地址', script_entry: '镜像脚本入口', custom_script: '自定义打包脚本',
  build_path: '构建目录', output_path: '产物目录', default_build_path: '默认构建目录', default_output_path: '默认产物目录',
  host: '主机地址', port: '端口', os_type: '操作系统', arch: '芯片架构', executor_type: '执行方式',
  max_concurrency: '最大并发打包数', cpu_cores: '构建可用 CPU 核数', mem_limit_mb: '构建内存上限',
  config: '打包配置', task: '打包任务', artifact_path: '产物路径', permission: '权限', biz_type: '业务类型',
  commit: '提交', commit_hash: '提交哈希', base_version: '基线版本', mr_number: '合并请求编号',
  instance: '流程实例', run: '审查记录', finding: '审查发现',
  env_vars: '环境变量', svn_credential: 'SVN 凭证', svn_url: 'SVN 地址', script: '脚本',
};

function fieldLabel(key: string): string {
  const field = key.replace(/_ids?$/, '');
  return Object.hasOwn(labels, field) ? labels[field] : /[\u4e00-\u9fff]/.test(key) ? key : '';
}

/** 只处理已知的完整校验模板，避免替换名称、路径等用户输入。 */
export function translateValidationText(text: string): string {
  if (text === 'release 与 release_id 必须指向同一发布') return '两个发布参数必须指向同一发布';
  const match = /^字段 ([a-zA-Z_]\w*(?:,\s*[a-zA-Z_]\w*)+) 必须能构成唯一集合。$/.exec(text);
  if (!match) return text;
  const fields = match[1].split(/,\s*/);
  const names = fields.map(field =>
    field === 'source' && fields.includes('registry_host') ? '镜像来源' : fieldLabel(field),
  );
  return names.every(Boolean) ? `${names.join('、')}的组合必须唯一。` : '字段组合必须唯一。';
}

/** 兼容嵌套对象和扁平路径。未知键省略，仍保留后端给出的错误原因。 */
export function validationFieldPath(parent: string, key: string | number): string {
  if (typeof key === 'number') return `${parent}第${key + 1}项`;
  let path = parent;
  for (const part of key.split(/[.[\]]/).filter(Boolean)) {
    if (/^\d+$/.test(part)) {
      path += `第${Number(part) + 1}项`;
      continue;
    }
    const label = fieldLabel(part);
    // 字段校验器有时会在同名字段内再次返回该字段的错误。
    if (!label || path === label || path.endsWith(`的${label}`)) continue;
    path = path ? `${path}的${label}` : label;
  }
  return path;
}
