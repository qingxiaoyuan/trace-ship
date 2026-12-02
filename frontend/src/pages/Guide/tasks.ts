import { Archive, Bell, ClipboardCheck, FileSearch, FolderGit2, Hammer, KeyRound, ListChecks, MonitorSmartphone, PackageCheck, Rocket, Search, Settings } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

export interface GuideStep {
  title: string;
  action: string;
  result: string;
  image: string;
  hint?: string;
}

export interface GuideTask {
  id: string;
  title: string;
  icon: LucideIcon;
  role: string;
  before: string;
  entry?: string;
  references: string[];
  steps: GuideStep[];
}

// 图例取自隔离测试环境的真实业务页面。
export const tasks: GuideTask[] = [
  {
    id: 'release', title: '发起正式发布', icon: Rocket, role: '发布申请人',
    before: '准备好要发布的分支，确认仓库已在当前项目启用，且正式审批流已有人工审批人。首次接入请先阅读「接入项目与仓库」。',
    entry: '/releases', references: ['release-flow'],
    steps: [
      { title: '打开发布申请', action: '进入「发布看板」，点击右上角的「新建发布」。', result: '页头显示「创建发布」，当前位于第一步。', image: 'release-start' },
      { title: '选定项目、仓库和发布类型', action: '在「基础配置」依次选择 ① 项目、② 目标仓库、③ 发布类型「正式」。Tag 将推送到这个仓库。', result: '项目和目标仓库都已显示名称，「正式」处于选中状态。', image: 'release-target', hint: '找不到仓库时，请到项目详情的「软件仓库」核实关联及启用状态。' },
      { title: '确定要发布的代码', action: '在「分支配置」选择分支。需要发布历史提交时，从「发布提交」中选择对应记录；使用分支最新提交时可留空。', result: '分支已选定；手选提交时，字段显示对应的提交说明和短哈希。', image: 'release-source' },
      { title: '核对版本并创建草稿', action: '核对 Tag 名、更新内容和测试状态，滚动到表单底部点击「创建发布」。', result: '向导进入「生成说明」，系统为这份草稿生成发布说明。', image: 'release-draft' },
      { title: '核对并保存发布说明', action: '从头读一遍生成的说明，核对版本、提交和变更内容。编辑后点击说明右上角的「保存编辑」。', result: '保存区显示「已保存」。说明有内容后可以提审。', image: 'release-notes' },
      { title: '提交审批', action: '点击说明下方的「提交审批」。', result: '提交成功后自动进入「审批中心 → 我发起的」。', image: 'release-submit', hint: '按钮仍为灰色时，检查说明是否生成、编辑是否保存。' },
      { title: '找到已提交的申请', action: '在刚打开的「我发起的」中，按项目和版本找到本次申请。桌面点击对应行，手机点击申请卡片。', result: '申请上显示流程状态和当前节点。', image: 'release-list', hint: 'RC 或 Beta 若配置为空审批链，页面会提示已直接发布，可点击「查看发布详情」核对结果。' },
      { title: '跟踪当前审批节点', action: '点击申请行，在详情的「审批流程」中查看当前节点。也可以从发布看板打开版本，在「发布流程 → 提交审批」查看正在等谁处理，以及谁已通过或驳回。', result: '流程图显示已完成和待处理的节点，以及对应处理人。', image: 'release-track' },
      { title: '确认发布结果', action: '审批完成后，从「发布看板」打开对应版本，核对发布状态和「发布代码」里的 Tag。', result: 'Tag 推送成功后显示「已发布」。图中为一条已完成的示例记录。', image: 'release-done' },
    ],
  },
  {
    id: 'search', title: '搜索与筛选', icon: Search, role: '已登录用户',
    before: '知道版本号时可以直接在全局搜索中输入。要按发布说明正文、成员部门或配置名称查找，请使用对应页面的搜索栏。下方「详细说明」按页面列出可搜字段。',
    references: ['search-project', 'search-release', 'search-build', 'search-admin'],
    steps: [
      { title: '从全局搜索打开记录', action: '电脑点击顶栏搜索或按 Ctrl+K（Mac 用 ⌘K），手机从菜单打开搜索。输入功能名、项目名、仓库名或地址、版本号或 Tag。查打包任务还可输入任务名、配置名或完整任务 ID。', result: '结果按功能、项目、仓库、发布单、审批单和打包任务分组。核对副标题后点击结果，或用上下键选择并按回车打开。Esc 关闭。', image: 'search-global' },
      { title: '按版本查两次发布之间的变化', action: '维保人员打开「查询版本发布记录」，依次选择项目、仓库和版本类型。可输入版本号或 Tag 查找记录，也可选择起始版本及更晚发布的目标版本。', result: '窗口按发布时间逐版显示起始版本之后、直到目标版本的变更。点击「完整发布说明」可在新窗口核对原文。', image: 'search-history' },
    ],
  },
  {
    id: 'approval', title: '处理发布审批', icon: ClipboardCheck, role: '当前节点审批人',
    before: '确认账号已分配到本次审批。申请人可在「我发起的」查看进度。', entry: '/workflows', references: ['workflow', 'release-flow'],
    steps: [
      { title: '打开自己的待办', action: '进入「审批中心」，选择「待我审批」，按版本和项目找到本次申请并点击该行。', result: '详情中显示本次发布摘要和审批流程。', image: 'approval-inbox' },
      { title: '阅读发布依据', action: '打开「变更文档与审批」，核对目标版本、变更内容和测试说明。', result: '变更文档与当前申请对应，可继续核对审查意见。', image: 'approval-notes' },
      { title: '核对 AI 意见（流程包含时）', action: '切到「AI 审查」，查看覆盖范围、未覆盖项和代码旁的意见。需要跟进的意见可采纳为整改项。', result: '能区分已审查与待人工核查的范围，未完成复核的整改项会阻止批准。', image: 'approval-ai' },
      { title: '记录处理决定', action: '回到「变更文档与审批」，填写审批意见并选择「通过」「驳回」或「转交」。按界面提示确认。', result: '在「我的已办」可查看本人的处理结果。整个流程的状态在审批详情中查看。', image: 'approval-act', hint: '驳回会结束这份申请。开发者修复后需新建发布申请。' },
    ],
  },
  {
    id: 'setup', title: '接入项目与仓库', icon: FolderGit2, role: '项目管理员、仓库登记人',
    before: '准备项目负责人、仓库所有者、GitLab 仓库地址和所有者本人的有效凭证。若仓库已经登记，直接使用「关联已有仓库」。', entry: '/projects', references: ['quick-start', 'roles'],
    steps: [
      { title: '建立项目', action: '在「项目/产品」点击「新增项目」，填写项目名称，选择项目负责人，点击「确认」。', result: '项目列表出现新项目，点击名称可以进入详情。', image: 'setup-project' },
      { title: '添加仓库所有者', action: '在项目详情选择「成员 → 添加成员」，搜索仓库所有者，选择项目角色后点击「添加成员」。', result: '成员列表中能找到该用户及所授角色。', image: 'setup-member' },
      { title: '选择仓库接入方式', action: '打开「软件仓库」。新的 GitLab 仓库选「登记新仓库」；已登记的仓库选「关联已有仓库」，跳到第 5 步。', result: '页面打开所选方式的表单。', image: 'setup-register' },
      { title: '登记新的 GitLab 仓库', action: '在登记表中核对「创建后关联项目」，填写仓库名称、默认分支和地址，选择有效凭证后确认。', result: '新仓库会关联到当前项目，可在「软件仓库」中查到。', image: 'setup-repo-form' },
      { title: '关联已经登记的仓库', action: '在「关联已有仓库」中选择软件仓库，按需设置默认分支和源码子目录，保持「启用关联」打开并点击「确认关联」。', result: '回到软件仓库列表可找到该仓库，创建发布时可选用。', image: 'setup-link' },
    ],
  },
  {
    id: 'package', title: '配置并执行打包', icon: Hammer, role: '打包配置维护人、打包发起人',
    before: '项目已关联仓库。新建配置需有管理权限，并准备好构建镜像或远程节点。已有配置可从第 2 步开始。', entry: '/packages', references: ['package'],
    steps: [
      { title: '准备打包配置', action: '在「打包看板」点击「新建打包配置」，填写名称、项目和仓库，选择执行方式并配置构建与产物目录，点击「保存配置」。', result: '「打包配置」页签可找到启用的配置。', image: 'package-config' },
      { title: '从目标配置发起打包', action: '在「打包配置」页签按仓库找到目标配置，点击该行的播放图标「触发打包」。', result: '打开「新建打包」窗口，顶部列出配置和关联仓库。', image: 'package-trigger' },
      { title: '选定源码并确认', action: '选择「按已发布 Tag」或「按分支最新代码」，选定对应版本或分支后确认。', result: '系统创建任务，可在「构建列表」中找到本次记录。', image: 'package-mode' },
    ],
  },
  {
    id: 'artifacts', title: '查看打包结果', icon: PackageCheck, role: '项目成员',
    before: '准备任务名称或发布版本。维保人员可按「维保查版本与日志」从版本详情进入。', entry: '/packages', references: ['package'],
    steps: [
      { title: '打开目标任务', action: '进入「打包看板」的「构建列表」，按任务名、版本和运行时间找到对应记录，点击任务名称。', result: '任务详情显示本次构建的状态。', image: 'package-select' },
      { title: '查看执行日志', action: '从构建列表打开任务，核对版本和状态，再到「构建日志」查看执行输出。', result: '可以读到任务输出，失败时可从日志末尾定位出错步骤。', image: 'package-log' },
      { title: '核对交付文件', action: '成功后查看「打包产物」，逐项核对文件名、大小和可用状态。具备下载权限时可在允许的网段下载。', result: '能区分当前可取的文件和仅保留记录的过期产物。', image: 'package-files' },
    ],
  },
  {
    id: 'archive', title: '发起 OA 软件归档', icon: Archive, role: '有归档权限的发布人、管理员',
    before: '选择一个已发布的正式版，并准备一次成功打包的完整产物目录。启用 SVN 推送的任务还需已推送成功。', entry: '/releases', references: ['oa-archive'],
    steps: [
      { title: '从已发布版本进入', action: '打开正式版的发布详情，点击顶部的「发起 OA 归档」。', result: '弹出归档目录选择窗口。', image: 'oa-start' },
      { title: '选整次打包的目录', action: '在「归档目录」搜索并选择本次成功打包，核对目录后点击「填写申请资料」。', result: '目录核验通过，页面显示该目录对应的申请资料表。', image: 'oa-directory' },
      { title: '核对申请资料', action: '填写申请人和接收人的登录名，从 OA 名单选择软件名称，核对软件版本与变更内容。软件编号选填，留空由 OA 分配。', result: '申请人、接收人、软件名称和软件版本四项均已填写。', image: 'oa-form' },
      { title: '校验并提交', action: '点击「校验资料」，核对无误后点击「提交 OA 归档」，等待 OA 返回结果。', result: '页面显示发送结果。若提示结果未确认，先去 OA 核实是否建单。', image: 'oa-send' },
      { title: '查看本次申请记录', action: '在发布详情切换到「打包任务」，找到归档申请历史，点击对应记录的「查看申请资料」。', result: '能核对已发送的资料及 OA 返回结果。「已发起归档」表示 OA 已建单，审批进度仍需在 OA 查看。', image: 'oa-history' },
    ],
  },
  {
    id: 'maintainer', title: '维保查版本与日志', icon: MonitorSmartphone, role: '维保人员',
    before: '使用有目标项目维保权限的账号登录。下面用手机界面演示。', entry: '/dashboard', references: ['search-release', 'package'],
    steps: [
      { title: '选定项目范围', action: '打开维保工作台的项目与软件选择器，选择范围后点击「应用筛选」。', result: '工作台显示所选范围的已发布版本。', image: 'read-filter' },
      { title: '找到版本说明', action: '在版本卡片上核对软件、版本号，点击「发布说明」。', result: '进入该版本的只读发布详情。', image: 'read-release' },
      { title: '阅读说明并定位打包任务', action: '在「发布说明」查看变更和测试信息。需要看构建过程时切换到「打包任务」，打开目标记录。', result: '任务详情显示本次打包的状态与执行记录。', image: 'read-notes' },
      { title: '在线查看日志', action: '在任务详情阅读构建日志，滑到末尾核对结果。', result: '可在线核对执行情况和产物信息，维保角色按项目只读访问。', image: 'read-log' },
    ],
  },
  {
    id: 'commits', title: '查阅提交审查', icon: ListChecks, role: '开发、测试、审批人员',
    before: '确认目标项目与发布版本。', entry: '/commits', references: ['commit-review'],
    steps: [
      { title: '选择审查范围', action: '打开「提交审查」。正在审批的版本选「审批中审查」，历史发布选「已发布回溯」。', result: '列表显示对应状态的发布版本。', image: 'review-start' },
      { title: '打开目标版本', action: '按项目、仓库和版本定位目标行，点击「查看文档」。', result: '详情顶部显示所选发布版本和项目。', image: 'review-pick' },
      { title: '核对提交', action: '切到「版本提交」，核对本次纳入的提交及其审查结果。', result: '可查看已有提交记录；没有关联记录时显示空态。', image: 'review-commits' },
    ],
  },
  {
    id: 'credentials', title: '录入访问凭证', icon: KeyRound, role: '凭证持有人',
    before: '准备目标系统颁发的凭证。下面以 GitLab Token 为例。', entry: '/credentials', references: ['credential-security'],
    steps: [
      { title: '新建凭证', action: '打开「凭证」，点击「新增凭证」。', result: '出现新增凭证窗口。', image: 'credential-start' },
      { title: '选择类型并填写', action: '选择「GitLab Token」，填写便于识别的凭证名称和 Token，按需填写过期时间。', result: '所需字段已填妥，可以保存。', image: 'credential-type' },
      { title: '保存并核对名称', action: '点击「确认」，回到凭证列表，按名称找到新记录。', result: '登记仓库时可以按名称选择该凭证。', image: 'credential-save' },
    ],
  },
  {
    id: 'notifications', title: '处理站内通知', icon: Bell, role: '已登录用户',
    before: '打开「通知」查看自己的消息。', entry: '/notifications', references: ['notification'],
    steps: [
      { title: '筛选相关消息', action: '在通知页选择「审批」「打包」或「发布」等分类，点击消息查看内容。', result: '列表显示所选类别，可从有关联业务的消息进入详情。', image: 'notice-type' },
      { title: '更新阅读状态', action: '处理一条消息后可单独标记已读。所有通知都已看完时，点击顶部的「全部已读」。', result: '未读计数更新。', image: 'notice-read' },
    ],
  },
  {
    id: 'admin', title: '核对账号权限与日志', icon: Settings, role: '系统管理员',
    before: '准备要核对的用户名、角色和操作时间，账号需有对应系统管理权限。', entry: '/system/users', references: ['system-admin', 'roles'],
    steps: [
      { title: '找到目标账号', action: '在「系统管理 → 用户管理」按用户名或姓名搜索，核对账号状态和角色。', result: '能确定需要核查的账号及其当前角色。', image: 'admin-user' },
      { title: '核对角色配置', action: '在「角色管理」按角色名或编码搜索，打开可维护的角色核对已选权限。', result: '可以确认该角色可使用哪些功能模块。', image: 'admin-role' },
      { title: '查找操作记录', action: '进入「操作日志」，选择业务模块，按列表中的操作时间和操作者定位记录。', result: '列表显示所选模块的操作记录。', image: 'admin-search' },
      { title: '核对失败原因', action: '在「全部结果」选择「失败」，打开目标日志查看详情。', result: '可以核对该次操作保存的结果和描述。', image: 'admin-result' },
    ],
  },
  {
    id: 'catalog', title: '查阅归档与下载源码', icon: FileSearch, role: '归档管理员、超级管理员',
    before: '目标正式版已有成功建单记录；下载源码需要允许的网段和支持下载的浏览器。', entry: '/oa-archives', references: ['oa-archive'],
    steps: [
      { title: '核对归档版本', action: '在「归档管理员看板」按软件、版本、项目和 Tag 找到目标行。点击软件名可查阅发布说明和归档历史。', result: '可核对归档记录对应的物理仓库和发布提交。', image: 'catalog-version' },
      { title: '取得该提交的源码', action: '在该行点击「下载源码 ZIP」，保持页面打开，等待浏览器完成保存。', result: '下载的是该次发布提交对应的主仓库源码。', image: 'catalog-zip' },
    ],
  },
];
