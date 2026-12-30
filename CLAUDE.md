# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Trace Ship 是一个软件版本发布管理系统。仓库主要部分：

- `backend/` — Django 5.0 + Django REST Framework 后端服务。
- `frontend/` — React + Vite + TypeScript + Ant Design 6 前端工程，已完整接入业务页面（含使用指南、使用反馈、浏览器升级引导）。
- `docker/` — Docker Compose 编排，包含 PostgreSQL、Redis、GitLab 第三方依赖（`test` profile 可追加 OpenLDAP、SVN 模拟服务；backend / frontend / Celery 默认在本地启动）。生产编排拆分为 `docker-compose.deps.yml`（数据层，独立项目 `trace-ship-deps`）与 `docker-compose.prod.yml`（应用层，项目 `trace-ship`），经共享网络 `trace-ship-net` 通信。
- `scripts/` — 开发环境管理（`dev.sh`）、发布包构建（`build.sh`）与内网部署（`deploy.sh`）脚本。
- `vscode-commit/` — VS Code 规范提交助手插件子项目，AI 自动生成规范 commit 信息；默认本地 DeepSeek 接口，`commit.apiProtocol`（auto / openai / anthropic）兼容更多 AI 服务。

## Language

所有输出、思考过程、任务说明、代码注释和文档均使用中文。与仓库交互时的命令、日志、错误信息可保留原始语言，但解释和总结必须用中文。

实现、审查或交付时读取[代码审查与交付标准](CODING_STANDARDS.md)；涉及正文渲染时按[渲染验收](docs/agents/rendering-acceptance.md)取证；PR 检查及失败基线见[自动检查约定](docs/agents/pr-checks.md)。

## Common Commands

### 开发环境脚本（scripts/dev.sh）

Trace Ship 的开发环境统一通过 `scripts/dev.sh` 管理：第三方依赖走 Docker，前端、后端在本地后台启动以便调试（PID/日志在 `scripts/.run/`）。

```bash
cd /media/sangfor/vdb/front-workspace/trace-ship

# 启动第三方开发容器（PostgreSQL / Redis / GitLab）
scripts/dev.sh deps

# 测试环境追加 OpenLDAP / SVN 模拟服务
scripts/dev.sh deps --test

# 本地启动后端（自动迁移 + runserver，后台运行）
scripts/dev.sh backend

# 本地启动前端（Vite dev server，后台运行）
scripts/dev.sh frontend

# 查看状态 / 跟踪日志
scripts/dev.sh status
scripts/dev.sh logs backend        # 或 frontend / postgres / gitlab 等

# 关闭所有（本地进程 + 全部第三方容器）
scripts/dev.sh down

# 如需容器内一键启动完整应用服务（含 backend / frontend / celery）
docker compose -f docker/docker-compose.yml --profile app up -d --build
```

### 打包与部署脚本（scripts/build.sh + 包内 deploy.sh）

```bash
# 外网机构建发布包（产出 dist/trace-ship-release-<模式>-<时间戳>.tar.gz）
scripts/build.sh --deps       # 第三方依赖包（postgres + redis + gitlab）
scripts/build.sh --backend    # 后端更新包
scripts/build.sh --frontend   # 前端更新包
scripts/build.sh --app        # 前后端更新包

# 内网侧解压后使用包内 deploy.sh 一键部署；db.sh 做业务库备份/恢复/一致性检查
./deploy.sh --full            # 第一次部署：自动生成 .env.prod，先起依赖组再起应用
./deploy.sh --backend         # 部署后端
./deploy.sh --frontend        # 部署前端
./deploy.sh --app             # 部署前后端（原流程不变）
./deploy.sh --upgrade         # 菜单第 4 项：先备份并检查，通过后再更新前后端
./db.sh                       # 单独做备份 / 恢复 / 一致性检查
```

首次部署需将 `--deps` 与 `--app` 两个包解压到同一目录后执行 `./deploy.sh --full`。

### 后端本地开发

```bash
cd backend

# 默认 manage.py 使用 config.settings.dev
export DJANGO_SETTINGS_MODULE=config.settings.dev

# 安装依赖
pip install -r requirements.txt

# 数据库迁移
python manage.py migrate

# 初始化基础数据（超管、角色、权限）
python manage.py init_base_data

# 重置管理员密码（密码丢失恢复，默认恢复为 admin@123）
python manage.py reset_admin_password

# 启动开发服务器
python manage.py runserver 0.0.0.0:8000

# 项目检查
python manage.py check

# 导出 OpenAPI Schema
python manage.py spectacular --file schema.yml
```

### 后端测试

```bash
cd backend

# 运行全部测试（pytest.ini 已配置 config.settings.test）
pytest

# 运行单个测试
pytest apps/release/tests/test_views.py::TestReleaseViews::test_create_release -v

# 指定应用测试
pytest apps/release/tests
```

测试使用 SQLite 内存数据库，`CELERY_TASK_ALWAYS_EAGER=True`，不会连接真实 Redis/PostgreSQL。

### Celery 本地启动

```bash
cd backend
export DJANGO_SETTINGS_MODULE=config.settings.dev

# Worker
celery -A config worker -l info

# Beat（如有定时任务）
celery -A config beat -l info
```

### 前端本地开发

```bash
cd frontend

npm ci            # Node/npm 版本范围见 package.json engines，仅作兼容性提示
npm run dev       # 默认端口 5173，/api 代理到 localhost:8000
npm run build
npm run lint
npm run test      # vitest（jsdom 环境），测试文件为 src/**/*.test.ts(x)
npm run test:browser # 隔离 REST 服务 + 真实 Chromium 冒烟，准备方式见自动检查约定
```

前端目前未配置独立的格式化命令；`npm run lint` 使用 ESLint；`npm run test` 使用 vitest，优先覆盖 `src/utils/` 纯函数与关键 hooks/stores。

移动端布局按 [ADR 0014](docs/adr/0014-frontend-mobile-adaptation.md) 实施；手机非首页的顶栏左侧提供返回键，业务操作集中在底部操作栏。

本地复核 CI、运行 Linux 后端检查或浏览器冒烟时，读取[自动检查约定](docs/agents/pr-checks.md)；使用其中共享入口，证据记录实际运行时和退出码。

## Architecture

### 项目（Project）为中心的资源模型

所有业务资源都围绕 `Project` 组织；业务上项目即产品，UI 主入口显示为「项目/产品」，代码层统一使用 project 命名，类名、表名和 API 均为 project 口径：

- `apps.project.Project`：项目主体，包含 `version_rule` 和 `release_rule` JSON 规则。
- `apps.project.ProjectComponent`：项目对物理仓库的一次角色引用及项目内配置（表名 `project_component`）；同一仓库可被多个项目复用。关联前仓库所有者必须是该项目成员，凭证随所有者进入项目。版本属于仓库，多项目可发同一仓库。有发布或打包历史后只能停用。
- `apps.project.ProjectMember`：用户与项目的关联，角色为 `developer` / `tester` / `manager` / `auditor` / `viewer` / `software_admin` / `maintainer`（维保人员）。同一用户可在不同项目兼任角色；有效角色中 software_admin 优先、负责人视同 manager，操作仍要求显式成员记录，超管放行。软件管理员在 `utils.permissions.ProjectRolePermission._check` 中拥有项目内全部权限。成员授予范围由 `apps.project.services.get_grantable_roles` 决定：manager（含负责人、超管）可授全部角色，software_admin 可授除 manager / software_admin 外的角色，developer / tester / auditor / viewer 仅可授 developer / tester；maintainer 无成员写权限。修改角色与移除仍仅项目管理员（含软件管理员）。
- 维保权限：按目标项目有效角色只读查看所属项目的组件、发布、完整说明、打包任务、在线日志和产物元信息；下载/导出业务文件、补打/重试、配置收藏及其他项目业务写入均不授予维保，前端隐藏入口，服务端逐次拒绝直接请求。`logs/` 带 `tail` / `offset` 的 JSON 在线读取与无参数的完整日志文件下载分别授权，不能按 GET 一律放行。兼任其他项目角色、负责人、软件管理员和超管保持既有有效角色规则，共享仓库、历史全局权限、仓库所有权与审批分配不扩大维保项目权限。个人资料、消息等通用账号行为保持原规则。现行范围见 #7，收权见 #44；#28 维保重试已取消。#26 / #27 的历史交付、通用执行器、源码保护和其他角色能力保留。
- 维保工作台：`GET /api/releases/dashboard/context/` 按完整显式可见项目集合返回布局与项目数量，复用 `has_only_maintainer_projects` 的有效角色规则。前端首页、导航与路由共用结果，加载失败可重试，首次加载、重新进入首页及成员变更后重新核验；维保首页分页显示所属项目已发布版本，按 `released_at` 倒序、缺失时间排后，软件名使用列表的 `component_name`。列表支持项目内软件名、版本/Tag 和已保存发布说明正文的组合检索，并提供多行更新摘要及各配置最近打包结果。`GET /api/releases/dashboard/maintainer-summary/` 独立返回全部所属项目的范围树、近 30 天发布数/终态打包成功率、全时段失败任务数和最近打包任务；主列表筛选不改变总览。手机范围抽屉使用临时选择，应用后生效，关闭不修改查询；手机隐藏打包面板。第三方问题反馈单尚未接入，不以发布整改意见替代；问题单列与「需要关注」区域保留设计位置并明确标记待接入，问题筛选不可用。桌面和手机的维保需求均只查看信息，前端和服务端均按目标项目有效角色收敛操作权限；手机只读专项继续 #29，现行范围见 #7。
- 数据可见范围：超管可查看全部；其他用户只可查看具有显式 `ProjectMember` 记录的项目。仓库只对创建者本人或其所属项目成员可见（按 `ProjectComponent` 组件关联单路径判断）；`repository.manage` 只控制维护能力，不扩大仓库数据范围。无法解析业务 ID 的旧审批，仅在无仓库的项目级定义中按原定义项目与原始 ID 授权；仓库级定义不能证明发布归属；业务 ID 或定义变化时清除原授权依据，发布项目快照也须与原业务 ID 匹配。合法但已删除的发布不能按共享仓库推断归属。
- 仓库录入人可在本人登记的仓库测试连接、同步提交与分支、编辑设置、删除 Tag 或删除仓库。共享仓库删除须在锁内复核数据可见范围，核对组件、凭证使用记录、历史提交和审批实例保存的原项目，保护操作者仅任维保的项目。历史录入人认定及删除依赖见[项目角色与仓库权限](docs/adr/0006-project-role-permissions.md)。
- `apps.repository.Repository` 与 `CommitRecord`：按 `vendor + url + external_identity` 全局唯一的物理代码仓库（仅 Git/GitLab）与提交记录。仓库归属以 `ProjectComponent` 为唯一依据；仓库版本规则登记时从项目复制（仓库创建/关联时通过 API 序列化器完成），此后独立维护。SVN 仅作为打包产物推送目标。
- `apps.release.ReleaseRecord` 与 `ReleaseCommit`：仓库级发布记录与关联提交；发布始终针对一个项目上下文中的一个仓库。
- `apps.workflow.WorkflowDefinition` / `WorkflowInstance` / `WorkflowTask`：仓库级审批流程定义、实例与任务；仅仓库创建者可编辑节点。正式发布默认需审批，RC / Beta 默认无须审批。
- `apps.package.PackageImage` / `PackageConfig` / `PackageTask`：打包镜像记录（来源为本地 Docker 或 Nexus）、项目组件级打包配置和仓库级发布打包任务记录。
- `apps.credential.RepositoryCredentialLoan` / `CredentialUsageLog`：仓库凭证仍归个人所有。项目要使用某仓库，必须先把仓库所有者加入该项目成员再关联仓库；凭证随所有者进入项目。借用记录仅作补充授权与审计（字段已统一为 project 口径：`RepositoryCredentialLoan.allowed_projects`、`CredentialUsageLog.project` / `project_component`）。
- `apps.feedback.Feedback`：使用反馈，全员可提交/点赞/查看，删除仅限本人或超管；超管可将反馈标记为已处理（`open` / `processed` 状态流转，记录处理人与处理时间）。

注意：旧的 `ProjectIntegration` 模型已废弃，不要在新代码中恢复；项目与仓库使用 `ProjectComponent` 组合。`apps.jenkins` 模块已整体下线（Jenkins 能力移除），仅保留迁移 tombstone（空 models + 历史迁移）。

### 认证与权限

- 认证：JWT（`rest_framework_simplejwt`）为主；LDAP/AD（`django-auth-ldap`）可选，未配置时回退到 Django 本地认证。
- LDAP 连接参数可在「系统配置」页面维护（`apps.account.ldap_config`，页面配置优先、环境变量 `LDAP_*` 兜底），`apps.system` 提供 LDAP 连接测试接口；仅在 LDAP 或 OA 登录时自动创建账号的情况下，系统才默认授予「开发人员」。管理员预建的 LDAP 账号首次登录和已有账号再次登录都保留原有角色，未分配或已清空角色时也不补授。
- EKP OA 单点登录（`apps.account.sso`）：OA 门户跳转前端 `/sso?token=xxx` 免登录入口，前端调 `POST /api/auth/sso/login`，后端回 OA 中间件验票（配置为 sys_config `sso_*` 键，页面优先、环境变量 `SSO_VERIFY_URL` 兜底）换取域账号，同步用户资料（LDAP 回填昵称/部门/邮箱）后颁发 JWT。另有「前端直连兜底」临时方案（`sso_frontend_fallback_enabled` 开关，默认关闭）：后端验票失败时浏览器直连 OA 验票（`GET /api/auth/sso/config` 下发验票地址，依赖 OA CORS 放行），再上报身份到 `POST /api/auth/sso/login-trusted` 完成登录（后端不验票，仅作网络故障应急，用后须关闭）。
- 权限类在 `utils.permissions`：
  - `IsProjectMember`：对象级，检查用户是否属于 `obj.project`。
  - `IsProjectManager` / `IsProjectDeveloper` 等：检查 `ProjectMember.role`。
  - 超管始终放行。
- 对外开放接口（供外部系统调用）：挂 `/api/open/` 前缀（`config/urls_open.py`），使用 `utils.authentication.AccessTokenAuthentication`（`Authorization: Bearer tsat_xxx`）+ `utils.permissions.HasAccessTokenScope`（视图声明 `open_scope`），token 存于 `sys_access_token` 表（只存 SHA-256，明文仅创建时返回一次），由超管在「系统 · 访问令牌」页面签发/吊销；scope 编码常量见 `apps/system/models.py` 的 `OPEN_API_SCOPES`，新增开放接口需先登记 scope。

### 统一响应与异常

- 视图使用 `utils.response.success_response` 和 `error_response`，返回格式为 `{code, message, data}`。
- `utils.exceptions.custom_exception_handler` 统一包装 DRF/Django 异常为同样格式。
- 默认分页器为 `utils.pagination.StandardPagination`。

### 凭证与 Provider 抽象

- 凭证存储在 `apps.credential`，AES 加密；接口返回脱敏数据。
- 项目上下文通过 `resolve_credential(..., project=..., operation=...)` 校验「仓库所有者仍是该项目成员」后使用仓库绑定的个人凭证，并写使用审计。不把个人凭证改成共享服务账号。
- `utils.provider.factory.get_provider(vendor, server_url, credential_data)` 创建 GitLab / SVN 适配器。
- Git 类 Provider 统一继承 `utils.provider.base.GitProvider`，实现 `list_branches`、`list_commits`、`list_tags`、`create_tag`、`compare_commits`。

### 发布主流程

存量切换前后运行 `python manage.py check_product_repository_consistency --json --strict`。重复仓库归并与历史发布回填均必须先执行默认 dry-run、人工确认报告后再追加 `--apply`；普通迁移不得静默覆盖或删除历史关联。

发布保持仓库级流程，`ReleaseRecord` 状态仅有 `draft` / `pending` / `released` / `rejected` 四种，不包含旧文档中的 `building` / `auditing`：

1. 创建发布（`ReleaseService.create_release`）：校验项目已关联该仓库、仓库所有者仍是项目成员、分支规则与 tag 后缀；未传版本号时基于远端可识别 Tag、成功发布历史和已消费版本占用自动计算，正式/RC/Beta 独立递增，草稿不抬高编号。同一仓库被多个项目发布时共享同一套 Tag。 正式版、RC/Beta 当前均按分支创建，服务端通过分支详情核验真实分支，默认保存完整 HEAD。分支正式版可通过 source_commit 选择该分支可达的历史提交作为发布点，预览、说明、审查与推 Tag 使用此提交。较新的正式 Tag 不可达时继续查找更早可达的正式版。分支名不能用 Tag、SHA 或提交范围代替；正式版强制从 RC 晋升暂缓（#52）。已有 `source_rc` 的正式记录继续校验来源 Tag 与完整提交快照，原 RC Tag 缺失时仅接受同来源链、同 SHA 的平台已发布正式 Tag；历史来源、累计说明和引用保护继续保留。正式草稿改选时先展示可达正式基线到目标提交的累计变更，另可展开草稿原提交到目标提交的差异。确认时重新核验目标提交与当前分支的关系，变更后清空原说明及关联变更，正式/RC/Beta 均须重新生成说明后提审。切换分支及已有 RC 来源重选继续保留，来源改变同样清空说明和关联；进入流程后禁止修改来源。

2. 预览变更：按分支创建的正式版、RC/Beta 均使用分支预览；正式草稿由 `FormalChanges` 在上一正式提交至已保存 `git_hash` 的固定 SHA 区间完整分页拉取提交，有来源 RC 时同时核验 RC 快照，仅关联合并或 squash SHA 位于区间内的 MR，无证据 MR 显示缺口。首次正式版取全部可达历史，同 SHA 明示无新增代码，非祖先候选按版本递减继续查找可达正式 Tag，无可用 Tag 时按全部可达历史生成并提示（#85），外部失败不得回退移动分支。
3. 生成发布说明：`ReleaseService.generate_doc` 保存 Markdown。所有正式版（含按分支创建）首次生成按同物理仓库中低于目标正式版本且在来源祖先链上的最高正式版本固定 `base_tag` / `base_git_hash`（平台已发布历史快照优先于同名远端 Tag），以 `changes_initialized` 区分首次发布与未生成。重新生成沿用有效基线；旧草稿固定的非祖先基线可重新选择并记录回退提示，已进入流程或已发布记录不自动改写。来源或目标版本改变后清空基线、说明及提交/MR 关联。创建时最终 Tag 优先于同时传入的版本号；旧正式草稿版本号与 Tag 不一致时，预览以 Tag 为准，生成说明在事务内修正身份并重建派生内容，失败整体回滚（#83）。身份字段由系统维护，人工可编辑其余内容；提交审批前必须已生成有效正式说明。正式版、RC 和 Beta 均保留提交规范审查状态及原因供查看，不因非法提交阻止提审（#80）。
4. 提交审批：`ReleaseService.submit_audit` 要求草稿说明非空；正式版必须有启用的非空流程且所有节点有有效审批人，不再强制 RC 来源。以物理仓库、发布类型、规范化主次修订号原子占用版本，日期与项目不分隔占用；同版本冲突提示“已有同版本在发布”，重复提交复用流程。仓库锁先于发布行锁；仓库锁使用 `no_key=True` 避免外键引用产生锁升级死锁。 若流程含 AI 代码审查节点，提审固定本轮模型、技能、范围和上下文；AI 到达节点后异步只读审查，首发、无变更和覆盖不完整均单独记录，后续必须人工审批。明确标记的真实需求才计入需求符合性维度；大改动按固定差异分批审查，超大文本按原始行号拆成稳定片段，每轮最多并行两个批次；按策略跳过的第三方依赖、配置等文件不显示在默认差异目录及执行详情中，仅显示数量，后端保留排除依据；真实未覆盖文件及历史复核依据仍展示；局部失败继续其他批次，交互预算保留收尾机会，保存每批覆盖和发现。按固定策略跳过明确第三方依赖、配置、锁文件、生成物、二进制和纯改名，后端保存排除原因；跨过滤边界改名仍审查。新计划限制文件、字节与批次总量，整次执行限制派发时间并在连续失败后停止；超额部分保留未覆盖，旧计划恢复保持原范围。远端正文读取中断时保存未知范围并停在 AI 节点，保留管理员人工处理入口，重试不自动补取固定清单；待审目录独立使用清单完整性，旧快照保持原判断。完整清单已知且全部策略跳过时以 filtered 交人工，不冒充已审查；规则与限制见 ADR-0026、事项 #99。已有有效结果的部分完成报告自动进入后续人工审批，列明未覆盖文件、片段及远端未知范围（#93）；整轮失败或没有有效结果时停留当前节点，重试仅恢复未完成批次；项目管理员、软件管理员或超管可沿用本轮配置重试，或填写理由跳过 AI 并交由人工审批，保留先前执行与操作者记录。
5. 审批流转（`WorkflowEngine`）：支持通过、驳回、转交、回退、撤销。审批人可采纳 AI 意见形成整改项，开发者提交修复说明后由当前人工审批人复核或填写理由不采纳；未完成复核不得批准或推 Tag，AI 跳过及重试不会自动关闭；显式驳回/删除沿用原终止语义，删除申请会移除整改记录，不视为完成整改。
6. 审批完成：`ReleaseService.handle_workflow_completed` 按固定 SHA 推轻量 Tag 并核验远端提交，创建时不传 `message`，兼容内网 GitLab 的注释 Tag 故障（#57）。正式版所有入口必须有已完成工作流；按分支创建时使用草稿保存的提交，有 RC 来源时仍校验来源提交与快照一致。远端结果不明时保留版本占用，原申请可重试；历史 Tag 仅在提交与本申请注释标记均匹配时允许对账，同名轻量 Tag 需管理员核对归属，不凭同 SHA 接管。失败操作日志保存脱敏的 GitLab 响应和请求编号。成功后保留已消费占用，明确删除发布记录和 Tag 后释放；仅清理 Tag 仍保留占用。旧版删除遗留的孤立占用仅在实时核验无远端及有效发布冲突后允许复用（#83）；复用保留原 Tag 身份，提审、推送和重试均核验原远端 Tag，历史身份使用该发布关联且同仓库同类型的规范化版本占用；无占用时按完整 Tag 的所有候选编号检查，多个候选涉及目标编号时明确拒绝并要求核对，显示 version 与现行规则不用于猜测历史边界（#87、#89、#91），终止复用时恢复旧孤立占用，失败状态为 `rejected`。
7. 自动打包：推 tag 成功后调用 `PackageService.trigger_auto_packages_for_release`，为开启 `auto_package_on_release` 的 `PackageConfig` 创建 `PackageTask`；触发异常仅记录操作日志，不影响发布状态。产物 SVN 推送对自动与手动打包的所有版本统一看总开关：正式版、RC、测试版分别默认进入 formal/版本号、rc/版本号、beta/版本号，分支直打默认进入 formal/分支名。已有配置的新任务立即生效；已创建任务沿用快照的最终推送决定，原来关闭的历史任务不因新规则获得补推能力。默认同版本号不覆盖，开启覆盖后镜像提交。
8. 审批驳回释放未消费占用；发起人可在运行中的任意审批节点终止流程；退回修改统一按驳回结束原申请（实例、任务和发布为 `rejected`），保留原流程关联和报告，释放未消费版本占用；修改代码后新建发布，不在原申请上多轮提审。旧退回 API 兼容驳回，旧返修草稿保留查询但禁止再次提审；审批界面移除退回修改、回退和轮次选择，工作台不展示草稿列。发起人主动终止与兼容的回退到起点仍恢复 `draft`、解除流程实例并释放占用。每次提审固定流程节点、模式和实际审批人；存量无快照实例按保存的流程图边恢复审批顺序和配置；图缺失、分叉或节点配置不明时拒绝推进，不能以现行定义替代历史依据。终止和回退到起点保留实例与已处理历史，剩余任务失效；审批、退回、回退与终止共用仓库 → 发布 → 实例锁顺序，在锁内刷新状态，已结束流程不可终止。推 Tag 失败保留占用供重试；按既有权限删除失败申请表示显式终止。

RC 来源历史兼容与清理依据 [规格 #5](https://github.com/qingxiaoyuan/trace-ship/issues/5)。`ReleaseReferences` 统一核验源码引用并保护最后有效引用。单项与批量清理仅删除远端 RC Tag 及缓存，保留发布、审批、说明和打包历史，记录逐次审计；结果区分平台删除、已清理、外部缺失、未知结果对账、阻止和失败。仓库级锁协调清理、Tag 删除与打包任务创建；排队/执行任务阻止相关引用清理。候选查询受项目可见范围限制，操作沿用项目管理员权限。接口见 [发布 API](docs/api/api-spec.md#83-发布详情)。

### 打包能力（apps.package）

- `PackageImage`：打包镜像记录，来源为本地 Docker 或 Nexus（Nexus 连接在「系统配置」页面维护，存 `sys_config` 的 `nexus_*` 键），按镜像坐标唯一，由选择时自动创建，定义镜像、`script_entry` 入口、默认构建/产物目录。
- `PackageConfig`：项目组件级打包配置，归属以 `project_component` 为唯一事实源（`project` / `repository` 冗余字段已删除，API 响应的 project_id / project_name / repository_id / repository_name 字段由组件推导）；包含镜像引用、可选 `custom_script` 自定义脚本、环境变量、构建/产物目录、发布后自动打包开关、SVN 推送配置（svn_url / svn_credential / svn_path_template，以及 svn_push_enabled 总开关、svn_commit_mode）。
- `PackageNode`：远程打包节点（`os_type` 支持 `windows` / `kylin` 麒麟 Linux，`arch` 记录芯片架构 `x86_64` / `x86_32` / `arm64` / `arm32` 默认 `x86_64`，SSH/SFTP 接入；`PackageConfig.executor_type=remote_node` 时按节点 OS 语义下发 bat/sh 脚本执行，资源限制 Windows 用 JobObject、麒麟用 nice/taskset/ulimit；登录凭证 Windows 用 `windows_password`、麒麟用 `ssh_password`）。
- `PackageTask`：打包任务记录，状态 `queued` / `running` / `success` / `failure` / `canceled`，保存配置快照、工作区路径、日志路径、产物信息、SVN 推送结果。
- 产物依据与文件保留期分离：清理本地文件后保留 `artifact_info`，API 的 `local_available` 逐次核验实际文件，过期文件不能继续下载或补推。任务 `svn-artifacts/` 只读查询使用保存的推送目录与凭证快照；有清单按清单恢复，无清单只在任务目录内浏览并标为“从 SVN 补录”。原始元数据与 SVN 当前元数据分别表达，缺失值保持未知；文件缺失与凭证、授权、网络故障分别反馈。接口细节见 [打包任务 API](docs/api/api-spec.md#910-打包任务列表--详情)。
- `PackageConfigFavorite`：打包配置收藏（user + config 唯一）；`POST /api/packages/configs/{id}/favorite/` 切换收藏、`GET /api/packages/configs/favorites/` 返回收藏配置及最近任务摘要；任务统计聚合 `GET /api/packages/tasks/stats/?days=30`（我发起的、近 N 天、仅终态）供工作台「打包速览」与成功率 KPI 使用。
- 发布任务创建与清理共用仓库锁，事务提交后投递。执行前重新解析有效 Tag 到 `source_ref`；本地 Docker、远程 Windows/麒麟在用户脚本执行前以 `git rev-parse HEAD` 核验完整 SHA，不一致立即失败。原版本、显示 Tag 与说明保留发布身份。
- 执行流程：`PackageService.create_task_for_release` 创建任务 → `dispatch_task` 提交 Celery `run_package_task` → 准备 `workspace/{source,artifacts,tmp}` → `git clone` 源码 → 以 `--entrypoint /bin/sh` 启动容器（只挂载 source / artifacts / tmp，容器内工作目录 `/workspace/source`）→ 有 `custom_script` 则以 `sh -ec`（遇错即停）执行，否则执行镜像内置 `script_entry`（默认 `/workspace/scripts/pack.sh`，同样以 `sh -e` 遇错即停执行）→ 扫描 `workspace/artifacts` 产物 → 自动与手动打包的所有版本统一按 SVN 总开关推送（正式版、RC、测试版分别默认进入 formal/版本号、rc/版本号、beta/版本号；分支直打默认 formal/分支名；默认同版本不覆盖；已创建任务沿用原快照的最终推送决定）→ 更新状态与耗时。
- 手动能力：`PackageConfigViewSet.trigger` 手动触发某个已发布版本的打包；`PackageTaskViewSet.cancel` 取消任务、`push_svn` 手动推送产物、`logs` 读取日志、`download_artifact` 下载产物；任务列表 `status` 过滤支持逗号分隔多值（如 `?status=queued,running`）。
- 工作区清理（`apps/package/services/cleanup.py`）：任务结束（成功/失败/取消）即删本地工作区 `source` 与 `tmp`（产物、日志保留）；远程任务失败/取消时按 `cleanup_workspace` 快照兜底回收节点目录；每天 0:00 清理各节点 `work_root` 下残留任务目录（跳过运行中任务）；每天 8:00 删除超期产物（仅 artifacts，保留 `artifact_info` 与已知元数据），保留天数由「系统配置」`package_artifact_retention_days` 维护（默认 30，环境变量 `PACKAGE_ARTIFACT_RETENTION_DAYS` 兜底）。
- Jenkins 模块已整体下线（模型、服务、API、`python-jenkins` 依赖均已移除），打包统一走 `apps.package`；不要在新代码中恢复 Jenkins 相关逻辑。

### Celery

- 应用入口：`config/celery.py`，使用 `app.autodiscover_tasks()` 自动发现各 app 的 `tasks.py`。
- 当前主要任务：
  - `apps.package.tasks.run_package_task`：执行打包任务（Docker 镜像构建 / 本地脚本 / SVN 推送）。
  - `apps.repository.tasks`：提交同步相关任务。
  - `apps.release.tasks`：发布相关异步任务。
- 周期任务（`CELERY_BEAT_SCHEDULE`，beat 服务在 dev/prod compose 均已定义）：整点清理草稿发布；每天 0:00 清理远程节点任务目录；每天 8:00 清理超期打包产物。

## Code Conventions

- 后端代码要求 **中文注释 + type hints**，与现有代码保持一致。
- 模型字段应加 `verbose_name`；系统类模型表名常以 `sys_` 开头，业务类模型表名常按 app 命名（如 `release_record`、`package_task`）。
- 新增 API 应通过 `config/urls.py` 注册，统一以 `/api/<resource>/` 开头。
- `/api/search/`：全局聚合搜索（登录即可用，按数据可见范围过滤，供命令面板调用）。
- `/api/workflow/todo-count/`：当前用户待审批任务数（侧边栏「审批中心」徽标）。
- 新增业务逻辑优先放到 `services.py`（体量较大时按职责拆分为 `services/` 包，如 `apps/package/services/`，对外保留统一门面类），视图层保持薄封装。
- 修改业务流程（状态机、主流程步骤、模块上下线）时，须同步更新本文件对应章节与 `AGENTS.md`，保持两文件一致。

## Environment & Defaults

- 后端 settings 模块：
  - `config.settings.dev`：`manage.py` 默认，本地开发。
  - `config.settings.test`：`pytest.ini` 指定，内存 SQLite + Eager Celery。
  - `config.settings.prod`：Docker 部署使用。
- 关键环境变量：`SECRET_KEY`、`CREDENTIAL_SECRET_KEY`、`DB_*`、`REDIS_*`、`LDAP_*`、`ALLOWED_HOSTS`、`CORS_ALLOW_ALL_ORIGINS`。
- 默认管理员账号：`admin / admin@123`。
- Docker 默认端口：后端 `8000`、前端 `8002`、GitLab `18929`、phpLDAPadmin `18090`（test）、SVN `3690`（test）。
- 数据卷统一显式命名 `trace-ship-*`（如 `trace-ship-postgres-data`），不随 compose 项目名变化。

## Important Notes

- OA 归档目录以成功建单的正式发布为边界。仅超管可授予或撤销全局归档管理员，兼任项目维保时也可从独立目录下载固定提交的主仓库源码 ZIP。跨项目授权与项目业务入口分开核验，详见 [ADR-0029](docs/adr/0029-oa-archive-source-access.md)。
- OA 软件归档：已发布正式版从发布详情顶部「发起 OA 归档」选择某次成功打包的完整产物根目录（本地或任务保存的 SVN 当前目录；无清单标记从 SVN 补录），使用 `OaArchiveApplication` 分别保存资料、实际操作者、来源与不透明结果；新申请身份为任务 + 根路径 `.`，旧单文件申请继续按任务 + 规范相对路径保留身份，不能跨任务用产物 ID 判断。软件名称从与归档接口同源的 OA 名单选择。名单不可用时可预检其他资料。新提交核验所选名称后检查产物，落库前复核当前权限。仓库→发布→任务锁内逐次授权，先持久化 sending 再单次无认证 JSON，不自动重发。成功、发送中、未知及尚未核对的失败保护来源记录及父级级联，删除保护先于远端 Tag/工作区副作用；明确失败须由当前有归档权限的操作者独立确认未建单并保存确认人、时间、依据，原子且幂等解除本条保护；不自动查单或重试，其他历史保护不变。失败历史独立保留，到期清文件正常。再次申请与未知核对重试须确认锁内最新 previous_id 及对应 confirmation，重新核验当前权限及来源并保留新旧记录；后续失败不解除旧保护。新申请的软件编号选填，留空由 OA 分配。浏览器丢失提交响应时，按本次 submission_id 核对归档历史；确认成功只清理该目录的已提交草稿，再次申请的编号默认留空。失败或未知重试预填上次手填值，可修改或清空。目录选择及提交均重新核验根目录及有效交付文件，缺失、空目录、非目录或不可核验均阻止发送；仅有系统发布说明不算交付物，不任选子目录。历史单文件接口兼容保留，补录标记、原始与当前元数据分别保存；手改申请地址不改变文件边界。见 [API 8.14](docs/api/api-spec.md#814-oa-软件归档资料准备与提交) 和 ADR-0028。

- 后端使用 ruff 做 lint/format（配置在 `backend/pyproject.toml`，`pip install -r requirements-dev.txt` 后 `ruff check .`）；规则集渐进启用，存量代码已清零告警。
- `docs/design/business-process-analysis.md` 原为阶段规划文档，2026-07 已按代码核对修订（文中标注「规划中，未实现」的除外）；实现需求时仍以代码为准。
- 根目录 `AGENTS.md` 与本文件保持同步，优先参考 `AGENTS.md` 的"重要注意事项"一节。
