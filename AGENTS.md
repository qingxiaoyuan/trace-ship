# AGENTS.md

本文件用于指导 Codex / AI Agent 在本仓库内工作。所有分析、说明、任务拆解、代码注释和文档输出均使用中文；命令、日志、错误栈可保留原始语言，但解释必须用中文。

## Agent skills

### Issue tracker

Matt 技能的需求、规格、任务拆分和进度统一使用 `qingxiaoyuan/trace-ship` 的 GitHub Issues。创建、读取、更新或迁移事项前，先读 [事项管理约定](docs/agents/issue-tracker.md)。

### Triage labels

创建或调整 Issue 标签时，使用 [中文标签映射](docs/agents/triage-labels.md)。开始任务、创建分支或准备 PR 时，按 [事项管理约定](docs/agents/issue-tracker.md) 中的开发与交付流程执行。

实现、审查或交付时读取[代码审查与交付标准](CODING_STANDARDS.md)；涉及正文渲染时按[渲染验收](docs/agents/rendering-acceptance.md)取证；PR 检查及失败基线见[自动检查约定](docs/agents/pr-checks.md)。

## 项目概览

Trace Ship 是一个软件版本发布管理系统。业务上项目即产品，UI 主入口显示为「项目/产品」，文档与代码正文统一使用「项目」口径；代码层统一使用 project 命名。项目通过 `ProjectComponent` 组合可复用的物理仓库，并组织提交审查、发布申请、审批工作流、打包推送（Docker 镜像 / 本地脚本 / SVN）、凭证与通知等能力。

仓库主要目录：

- `backend/`：Django 5.0 + Django REST Framework 后端，包含账号、项目、仓库、提交、发布、工作流、打包、凭证、通知、反馈、系统管理等模块（Jenkins 模块已下线，仅保留迁移 tombstone）。
- `frontend/`：React + Vite + TypeScript 前端，已接入路由、布局、Ant Design、Zustand、Axios、React Query 及主要业务页面（含使用指南、使用反馈、浏览器升级引导）。
- `docker/`：Docker Compose 编排 PostgreSQL、Redis、GitLab；`test` profile 追加 OpenLDAP、phpLDAPadmin、SVN 模拟服务；`app` profile 可同时启动后端、前端、Celery。生产编排拆分为 `docker-compose.deps.yml`（数据层，独立项目 `trace-ship-deps`）与 `docker-compose.prod.yml`（应用层，项目 `trace-ship`），经共享网络 `trace-ship-net` 通信。
- `vscode-commit/`：VS Code 规范提交助手插件子项目，通过 AI 自动生成规范 commit 信息；默认本地 DeepSeek 接口，`commit.apiProtocol` 配置（auto / openai / anthropic）兼容更多 AI 服务。
- `scripts/`：开发环境管理（`dev.sh`）、发布包构建（`build.sh`）与内网部署（`deploy.sh`）脚本。
- `docs/`：随代码维护的长期文档，索引见 `docs/README.md`。保留 `design/`（架构、业务与节点接入参考）、`api/`（接口文档与 Postman Collection）、`adr/`（架构决策记录）、`ui/`（UI 原型和资源）、`agents/`（技能配置）。需求、规格、开发任务和过程记录统一在 GitHub Issues / PR 中维护。

## 常用命令

### 开发环境脚本（scripts/dev.sh）

开发模式默认本地启动前端、后端，第三方依赖通过 Docker 启动。统一入口为 `scripts/dev.sh`（后台进程 PID/日志在 `scripts/.run/`）：

```bash
cd /media/sangfor/vdb/front-workspace/trace-ship

# 启动第三方开发容器（PostgreSQL / Redis / GitLab）
scripts/dev.sh deps

# 测试环境追加 OpenLDAP / SVN 模拟服务
scripts/dev.sh deps --test

# 本地启动后端（自动迁移）/ 前端（Vite）
scripts/dev.sh backend
scripts/dev.sh frontend

# 一键启动依赖 + 后端 + 前端
scripts/dev.sh all [--test]

# 查看状态 / 日志 / 关闭所有
scripts/dev.sh status
scripts/dev.sh logs backend
scripts/dev.sh down

# 其他：无参数进入交互菜单；scripts/dev.sh gitlab-admin 获取 GitLab 管理员信息

# 或手动操作依赖编排
docker compose -f docker/docker-compose.yml up -d --build
docker compose -f docker/docker-compose.yml logs postgres -f
docker compose -f docker/docker-compose.yml logs gitlab -f
```

### 打包与部署（scripts/build.sh + scripts/deploy.sh）

`scripts/deploy.sh` / `scripts/db.sh` 是部署与业务库运维脚本源文件，`build.sh` 打包时会将其拷入发布包，内网侧解压后直接执行。

```bash
scripts/build.sh --deps       # 第三方依赖包（postgres + redis + gitlab，首次部署用）
scripts/build.sh --backend    # 后端更新包
scripts/build.sh --frontend   # 前端更新包
scripts/build.sh --app        # 前后端更新包

# 内网侧解压后使用包内 deploy.sh / db.sh
./deploy.sh --full            # 第一次部署（生成 .env.prod，先起依赖组再起应用）
./deploy.sh --backend | --frontend | --app   # 增量部署（原流程不变）
./deploy.sh --upgrade         # 菜单第 4 项：先备份业务库并检查，通过后再更新前后端
./db.sh                       # 引导式：单独做备份 / 恢复 / 一致性检查
```

首次部署需将 `--deps` 与 `--app` 两个包解压到同一目录后执行 `./deploy.sh --full`。

如需容器内启动完整应用服务：

```bash
docker compose -f docker/docker-compose.yml --profile app up -d --build
docker compose -f docker/docker-compose.yml logs backend -f
docker compose -f docker/docker-compose.yml logs celery-worker -f
```

### 后端本地开发

```bash
cd backend
source .venv/bin/activate
export DJANGO_SETTINGS_MODULE=config.settings.dev

pip install -r requirements.txt
python manage.py migrate
python manage.py init_base_data
python manage.py runserver 0.0.0.0:8000
```

管理员密码丢失恢复：`python manage.py reset_admin_password`（默认恢复为 `admin@123`，支持 `--username` / `--password` 参数）；`init_base_data --reset-admin` 也可强制重置。

常用检查：

```bash
python manage.py check
python manage.py spectacular --file schema.yml
pytest
pytest apps/release/tests -v
```

`pytest.ini` 使用 `config.settings.test`，测试环境为内存 SQLite，Celery eager 执行，不依赖真实 PostgreSQL / Redis。

### Celery 本地开发

```bash
cd backend
source .venv/bin/activate
export DJANGO_SETTINGS_MODULE=config.settings.dev

celery -A config worker -l info
celery -A config beat -l info
```

### 前端本地开发

```bash
cd frontend

npm ci            # Node/npm 版本范围见 package.json engines，仅作兼容性提示
npm run dev       # Vite 默认 8855，/api 代理到后端
npm run build     # tsc -b && vite build
npm run lint      # ESLint
npm run test      # vitest（jsdom），测试文件为 src/**/*.test.ts(x)
npm run test:browser # 隔离 REST 服务 + 真实 Chromium 冒烟，准备方式见自动检查约定
npm run preview
```

前端没有独立 format 命令；修改时保持现有 TypeScript、组件和样式风格。新增 `src/utils/` 纯函数应补充 vitest 用例。

本地复核 CI、运行 Linux 后端检查或浏览器冒烟时，读取[自动检查约定](docs/agents/pr-checks.md)；使用其中共享入口，证据记录实际运行时和退出码。

## 后端架构

### 应用模块

- `apps.account`：用户、角色、权限、登录认证、菜单。
- `apps.project`：项目、项目成员。发布审批流程挂在物理仓库上，仓库创建时补齐内置流程。
- `apps.repository`：代码仓库、提交记录、提交同步与提交规范审查。
- `apps.release`：发布申请、版本号计算、发布说明、发布关联提交 / MR、推 tag。
- `apps.workflow`：审批流程定义、流程实例、审批任务，支持串行审批、或签、会签、转交、回退、撤销。
- `apps.package`：打包镜像、项目组件级打包配置、打包任务；支持 Docker 镜像打包、本地脚本打包、产物 SVN 推送、发布后自动触发。
- `apps.jenkins`：已下线，仅保留迁移 tombstone（空 models + 历史迁移），无 API 与业务逻辑。
- `apps.credential`：凭证加密存储、脱敏展示、凭证解析。
- `apps.notification`：站内通知，覆盖审批、构建、发布和系统消息；管理员可在「系统 · 通知发送」页面向全员或指定用户发送系统通知（`POST /api/notifications/broadcast/`，需 `system.notification` 权限，超管放行）。
- `apps.feedback`：使用反馈，全员可提交/点赞/查看，删除仅限本人或超管；超管可将反馈标记为已处理（记录处理人与处理时间）。
- `apps.system`：系统参数、操作日志等系统管理能力；LDAP 连接参数也可在「系统配置」页面维护（页面配置优先，环境变量兜底），并提供 LDAP 连接测试接口。

### 单点登录（EKP OA）

仅在 LDAP 或 OA 登录时自动创建账号的情况下，系统才默认授予「开发人员」。管理员预建的 LDAP 账号首次登录和已有账号再次登录都保留原有角色，未分配或已清空角色时也不补授。

支持从 EKP OA 门户免登录跳转进入：OA 门户跳转前端 `/sso?token=xxx`，前端调 `POST /api/auth/sso/login`，后端回 OA 中间件验票（`apps.account.sso`，配置为 sys_config `sso_*` 键，页面优先、环境变量 `SSO_VERIFY_URL` 兜底）换取域账号，同步用户资料（LDAP 回填昵称/部门/邮箱）后颁发 JWT；验票配置在「系统配置」页面的「OA 单点登录（EKP）」卡片维护。

另有「前端直连兜底」临时方案（`sso_frontend_fallback_enabled` 开关，默认关闭，同卡片维护）：后端验票失败时由浏览器直连 OA 验票（`GET /api/auth/sso/config` 下发验票地址，依赖 OA 接口 CORS 放行），再把用户身份上报 `POST /api/auth/sso/login-trusted` 完成登录（后端不验票，仅作网络故障应急，登录日志 action 为 `sso_login_trusted`，用后须关闭）。

### 路由入口

统一在 `backend/config/urls.py` 注册：

- `/api/auth/`
- `/api/account/`
- `/api/projects/`
- `/api/repositories/`
- `/api/commits/`
- `/api/releases/`
- `/api/packages/`
- `/api/credentials/`
- `/api/system/`
- `/api/workflow/`
- `/api/notifications/`
- `/api/feedback/`
- `/api/search/`（全局聚合搜索，登录即可用，按数据可见范围过滤）
- `/api/open/`（对外开放只读接口，Access Token + scope 授权，路由集中在 `backend/config/urls_open.py`）
- `/api/schema/`、`/swagger/`、`/redoc/`
- `/health/`

注意：`apps.jenkins` 已整体下线（模型、服务、API、`python-jenkins` 依赖均已移除），仅在 `INSTALLED_APPS` 中保留迁移 tombstone（`release.0001` 历史迁移依赖），打包统一走 `apps.package`。新增 API 应按业务归属放入对应 app 的 `urls.py`，再由根路由 include。视图层保持薄封装，复杂业务逻辑优先放入 `services.py`。

### 核心数据模型

`Project` 在业务语义上即产品，是主要聚合根；代码层统一使用 project 命名，类名、表名和 API 前缀均为 project 口径：

- `Project`：项目主体，包含 `version_rule`、`release_rule`、负责人和启停状态。
- `ProjectComponent`：项目对物理仓库的一次角色引用及项目内配置（表名 `project_component` 不变）；同一仓库可被多个项目复用。关联仓库前，仓库所有者必须已是该项目成员，凭证随所有者进入项目。版本和 Tag 属于仓库，多个项目发布的是同一套仓库版本。已有发布或打包历史时只能停用，不能物理删除。
- `ProjectMember`：项目成员角色为 `developer` / `tester` / `manager` / `auditor` / `viewer` / `software_admin` / `maintainer`（维保人员）。同一用户可在不同项目兼任角色；有效角色中 software_admin 优先、负责人视同 manager，操作仍要求显式成员记录，超管放行。软件管理员在 `utils.permissions.ProjectRolePermission._check` 中拥有项目内全部权限。成员授予范围由 `apps.project.services.get_grantable_roles` 决定：manager（含负责人、超管）可授全部角色，software_admin 可授除 manager / software_admin 外的角色，developer / tester / auditor / viewer 仅可授 developer / tester；maintainer 无成员写权限。修改角色与移除仍仅项目管理员（含软件管理员）。
- 维保权限：按目标项目有效角色只读查看所属项目的组件、发布、完整说明、打包任务、在线日志和产物元信息；下载/导出业务文件、补打/重试、配置收藏及其他项目业务写入均不授予维保，前端隐藏入口，服务端逐次拒绝直接请求。`logs/` 带 `tail` / `offset` 的 JSON 在线读取与无参数的完整日志文件下载分别授权，不能按 GET 一律放行。兼任其他项目角色、负责人、软件管理员和超管保持既有有效角色规则，共享仓库、历史全局权限、仓库所有权与审批分配不扩大维保项目权限。个人资料、消息等通用账号行为保持原规则。现行范围见 #7，收权见 #44；#28 维保重试已取消。#26 / #27 的历史交付、通用执行器、源码保护和其他角色能力保留。
- 维保工作台：`GET /api/releases/dashboard/context/` 按完整显式可见项目集合返回布局与项目数量，复用 `has_only_maintainer_projects` 的有效角色规则。前端首页、导航与路由共用结果，加载失败可重试，首次加载、重新进入首页及成员变更后重新核验；维保首页分页显示所属项目已发布版本，按 `released_at` 倒序、缺失时间排后，软件名使用列表的 `component_name`。列表支持项目内软件名、版本/Tag 和已保存发布说明正文的组合检索，并提供多行更新摘要及各配置最近打包结果。`GET /api/releases/dashboard/maintainer-summary/` 独立返回全部所属项目的范围树、近 30 天发布数/终态打包成功率、全时段失败任务数和最近打包任务；主列表筛选不改变总览。手机范围抽屉使用临时选择，应用后生效，关闭不修改查询；手机隐藏打包面板。第三方问题反馈单尚未接入，不以发布整改意见替代；问题单列与「需要关注」区域保留设计位置并明确标记待接入，问题筛选不可用。桌面和手机的维保需求均只查看信息，前端和服务端均按目标项目有效角色收敛操作权限；手机只读专项继续 #29，现行范围见 #7。
- `Repository`：可复用且按 `vendor + url + external_identity` 全局唯一的物理代码仓库，仅支持 Git（GitLab）；仓库归属以 `ProjectComponent` 为唯一依据。仓库版本规则在登记时从项目规则复制（仓库创建/关联时通过 API 序列化器完成），此后独立维护。SVN 仅作为打包产物推送目标。
- 数据可见范围：超管可查看全部；其他用户只可查看具有显式 `ProjectMember` 记录的项目。仓库只对创建者本人或其所属项目成员可见（按 `ProjectComponent` 组件关联单路径判断）；`repository.manage` 只控制维护能力，不扩大仓库数据范围。无法解析业务 ID 的旧审批，仅在无仓库的项目级定义中按原定义项目与原始 ID 授权；仓库级定义不能证明发布归属；业务 ID 或定义变化时清除原授权依据，发布项目快照也须与原业务 ID 匹配。合法但已删除的发布不能按共享仓库推断归属。
- 仓库录入人可在本人登记的仓库测试连接、同步提交与分支、编辑设置、删除 Tag 或删除仓库。共享仓库删除须在锁内复核数据可见范围，核对组件、凭证使用记录、历史提交和审批实例保存的原项目，保护操作者仅任维保的项目。历史录入人认定及删除依赖见[项目角色与仓库权限](docs/adr/0006-project-role-permissions.md)。
- `CommitRecord`：提交记录与提交规范审查结果。
- `ReleaseRecord`：仓库级发布申请；一次发布只针对一个项目上下文中的一个仓库，状态为 `draft` / `pending` / `released` / `rejected`。
- `ReleaseCommit`、`ReleaseMergeRequest`：发布关联的提交与 MR。
- `WorkflowDefinition`、`WorkflowInstance`、`WorkflowTask`：仓库级审批流程定义、实例和审批任务；仓库创建时补齐 formal/rc/beta 内置流程，仅仓库创建者可编辑节点。正式发布默认仓库拥有者审批，RC / Beta 默认空审批链（提交后直接推 Tag）。审批人类型为仓库拥有者与指定人员（可搜索选择）；存量配置中的项目负责人/角色/发起人仍可解析展示。
- `PackageImage`：打包镜像记录（来源为本地 Docker 或 Nexus），按镜像坐标唯一，由选择时自动创建。
- `PackageConfig`：项目组件级打包配置，归属以 `project_component` 为唯一事实源（`project` / `repository` 冗余字段已删除，API 响应的 project_id / project_name / repository_id / repository_name 字段由组件推导）；包含镜像引用、可选自定义脚本、环境变量、发布后自动打包开关、SVN 推送配置（所有版本统一跟随总开关，默认目录 formal|rc|beta/版本号；提交模式：新建版本目录 / 覆盖式提交）、git submodule 拉取与 Git 凭证注入开关。
- `PackageNode`：远程打包节点，`os_type` 支持 `windows` / `kylin`（麒麟 Linux），`arch` 记录芯片架构（`x86_64` / `x86_32` / `arm64` / `arm32`，默认 `x86_64`，选择节点时随节点名展示），SSH/SFTP 接入；登录凭证 Windows 节点用 `windows_password`、麒麟节点用 `ssh_password`（均为系统共享凭证类型）。
- `PackageTask`：打包任务记录，可关联仓库级 `ReleaseRecord`；状态为 `queued` / `running` / `success` / `failure` / `canceled`。工作区清理由 `apps/package/services/cleanup.py` 承担：任务结束即删本地源码（产物、日志保留），每天 0:00 清理节点残留目录（跳过运行中任务），每天 8:00 清理超期产物（保留天数取系统配置 `package_artifact_retention_days`，默认 30 天）。
- 产物依据与文件保留期分离：清理本地文件后保留 `artifact_info`，API 的 `local_available` 逐次核验实际文件，过期文件不能继续下载或补推。任务 `svn-artifacts/` 只读查询使用保存的推送目录与凭证快照；有清单按清单恢复，无清单只在任务目录内浏览并标为“从 SVN 补录”。原始元数据与 SVN 当前元数据分别表达，缺失值保持未知；文件缺失与凭证、授权、网络故障分别反馈。接口细节见 [打包任务 API](docs/api/api-spec.md#910-打包任务列表--详情)。
- `PackageConfigFavorite`：打包配置收藏（user + config 唯一），「打包配置」列表默认收藏优先排序，并驱动工作台「打包速览」面板的常用配置区；接口为 `POST /api/packages/configs/{id}/favorite/`（toggle）、`GET /api/packages/configs/favorites/`（附最近任务摘要）。任务统计聚合 `GET /api/packages/tasks/stats/?days=30`（口径：我发起的、近 N 天、仅终态），工作台打包成功率 KPI 与速览面板统一使用。
- `Credential`：个人凭证密文与凭证元数据；仓库访问不改用共享服务凭证。
- `RepositoryCredentialLoan`、`CredentialUsageLog`：仓库凭证仍归个人所有。项目使用仓库的前提是仓库所有者在该项目成员中；借用记录仅作补充授权与审计，其他用户始终不能查看明文。字段已统一为 project 口径：`RepositoryCredentialLoan.allowed_projects`、`CredentialUsageLog.project` / `project_component`。
- `Notification`：站内通知。
- `Feedback`：使用反馈，包含分类、点赞用户集合、处理状态（`open` / `processed`）、处理人与处理时间。

### 发布主流程

发布保持仓库级语义：先选择项目，再从该项目关联的仓库中选择一个软件仓库发起发布；打包统一由 `apps.package` 承担。

存量数据上线前后使用 `python manage.py check_product_repository_consistency --json --strict` 做只读核对；历史发布回填与重复仓库归并命令均默认 dry-run，只有人工确认报告后才可追加 `--apply`。禁止在数据迁移中静默合并重复仓库。

仓库级发布流程：

1. 创建发布：`ReleaseService.create_release` 校验项目已启用关联该仓库、仓库所有者仍是项目成员、分支规则与 tag 后缀；如未传版本号，基于远端可识别 Tag、成功发布历史和已消费版本占用自动计算，正式/RC/Beta 独立递增，草稿不抬高编号。同一仓库被多个项目发布时共享同一套 Tag。 正式版、RC/Beta 当前均按分支创建，服务端通过分支详情核验真实分支，默认保存完整 HEAD。分支正式版可通过 source_commit 选择该分支可达的历史提交作为发布点，预览、说明、审查与推 Tag 使用此提交。较新的正式 Tag 不可达时继续查找更早可达的正式版。分支名不能用 Tag、SHA 或提交范围代替；正式版强制从 RC 晋升暂缓（#52）。已有 `source_rc` 的正式记录继续校验来源 Tag 与完整提交快照，原 RC Tag 缺失时仅接受同来源链、同 SHA 的平台已发布正式 Tag；历史来源、累计说明和引用保护继续保留。正式草稿改选时先展示可达正式基线到目标提交的累计变更，另可展开草稿原提交到目标提交的差异。确认时重新核验目标提交与当前分支的关系，变更后清空原说明及关联变更，正式/RC/Beta 均须重新生成说明后提审。切换分支及已有 RC 来源重选继续保留，来源改变同样清空说明和关联；进入流程后禁止修改来源。

2. 预览变更：按分支创建的正式版、RC/Beta 均使用分支预览；正式草稿由 `FormalChanges` 在上一正式提交至已保存 `git_hash` 的固定 SHA 区间完整分页拉取提交，有来源 RC 时同时核验 RC 快照，仅关联合并或 squash SHA 位于区间内的 MR，无证据 MR 显示缺口。首次正式版取全部可达历史，同 SHA 明示无新增代码，非祖先候选按版本递减继续查找可达正式 Tag，无可用 Tag 时按全部可达历史生成并提示（#85），外部失败不得回退移动分支。
3. 生成发布说明：`ReleaseService.generate_doc` 保存 Markdown。所有正式版（含按分支创建）首次生成按同物理仓库中低于目标正式版本且在来源祖先链上的最高正式版本固定 `base_tag` / `base_git_hash`（平台已发布历史快照优先于同名远端 Tag），以 `changes_initialized` 区分首次发布与未生成。重新生成沿用有效基线；旧草稿固定的非祖先基线可重新选择并记录回退提示，已进入流程或已发布记录不自动改写。来源或目标版本改变后清空基线、说明及提交/MR 关联。创建时最终 Tag 优先于同时传入的版本号；旧正式草稿版本号与 Tag 不一致时，预览以 Tag 为准，生成说明在事务内修正身份并重建派生内容，失败整体回滚（#83）。身份字段由系统维护，人工可编辑其余内容；提交审批前必须已生成有效正式说明。正式版、RC 和 Beta 均保留提交规范审查状态及原因供查看，不因非法提交阻止提审（#80）。
4. 提交审批：`ReleaseService.submit_audit` 要求草稿说明非空；正式版必须有启用的非空流程且所有节点有有效审批人，不再强制 RC 来源。以物理仓库、发布类型、规范化主次修订号原子占用版本，日期与项目不分隔占用；同版本冲突提示“已有同版本在发布”，重复提交复用流程。仓库锁先于发布行锁；仓库锁使用 `no_key=True` 避免外键引用产生锁升级死锁。 若流程含 AI 代码审查节点，提审固定本轮模型、技能、范围和上下文；AI 到达节点后异步只读审查，首发、无变更和覆盖不完整均单独记录，后续必须人工审批。明确标记的真实需求才计入需求符合性维度；大改动按固定差异分批审查，超大文本按原始行号拆成稳定片段，每轮最多并行两个批次；按策略跳过的第三方依赖、配置等文件不显示在默认差异目录及执行详情中，仅显示数量，后端保留排除依据；真实未覆盖文件及历史复核依据仍展示；局部失败继续其他批次，交互预算保留收尾机会，保存每批覆盖和发现。按固定策略跳过明确第三方依赖、配置、锁文件、生成物、二进制和纯改名，后端保存排除原因；跨过滤边界改名仍审查。新计划限制文件、字节与批次总量，整次执行限制派发时间并在连续失败后停止；超额部分保留未覆盖，旧计划恢复保持原范围。远端正文读取中断时保存未知范围并停在 AI 节点，保留管理员人工处理入口，重试不自动补取固定清单；待审目录独立使用清单完整性，旧快照保持原判断。完整清单已知且全部策略跳过时以 filtered 交人工，不冒充已审查；规则与限制见 ADR-0026、事项 #99。已有有效结果的部分完成报告自动进入后续人工审批，列明未覆盖文件、片段及远端未知范围（#93）；整轮失败或没有有效结果时停留当前节点，重试仅恢复未完成批次；项目管理员、软件管理员或超管可沿用本轮配置重试，或填写理由跳过 AI 并交由人工审批，保留先前执行与操作者记录。
5. 审批流转：`WorkflowEngine` 根据 `node_config` 生成任务，支持通过、驳回、转交、回退、撤销。 审批人可采纳 AI 意见形成整改项，开发者提交修复说明后由当前人工审批人复核或填写理由不采纳；未完成复核不得批准或推 Tag，AI 跳过及重试不会自动关闭；显式驳回/删除沿用原终止语义，删除申请会移除整改记录，不视为完成整改。
6. 审批完成：`ReleaseService.handle_workflow_completed` 按固定 SHA 推轻量 Tag 并核验远端提交，创建时不传 `message`，兼容内网 GitLab 的注释 Tag 故障（#57）。正式版所有入口必须有已完成工作流；按分支创建时使用草稿保存的提交，有 RC 来源时仍校验来源提交与快照一致。远端结果不明时保留版本占用，原申请可重试；历史 Tag 仅在提交与本申请注释标记均匹配时允许对账，同名轻量 Tag 需管理员核对归属，不凭同 SHA 接管。失败操作日志保存脱敏的 GitLab 响应和请求编号。成功后保留已消费占用，明确删除发布记录和 Tag 后释放；仅清理 Tag 仍保留占用。旧版删除遗留的孤立占用仅在实时核验无远端及有效发布冲突后允许复用（#83）；复用保留原 Tag 身份，提审、推送和重试均核验原远端 Tag，历史身份使用该发布关联且同仓库同类型的规范化版本占用；无占用时按完整 Tag 的所有候选编号检查，多个候选涉及目标编号时明确拒绝并要求核对，显示 version 与现行规则不用于猜测历史边界（#87、#89、#91），终止复用时恢复旧孤立占用，失败状态为 `rejected`。
7. 自动打包：推 tag 成功后 `ReleaseService` 调用 `PackageService.trigger_auto_packages_for_release`，为开启 `auto_package_on_release` 的 `PackageConfig` 创建 `PackageTask`；触发异常仅记录操作日志，不影响发布状态。产物 SVN 推送对自动与手动打包的所有版本统一看总开关：正式版、RC、测试版分别默认进入 formal/版本号、rc/版本号、beta/版本号，分支直打默认进入 formal/分支名。已有配置的新任务立即生效；已创建任务沿用快照的最终推送决定，原来关闭的历史任务不因新规则获得补推能力。默认同版本号不覆盖，开启覆盖后镜像提交。
8. 审批驳回释放未消费占用；发起人可在运行中的任意审批节点终止流程；退回修改统一按驳回结束原申请（实例、任务和发布为 `rejected`），保留原流程关联和报告，释放未消费版本占用；修改代码后新建发布，不在原申请上多轮提审。旧退回 API 兼容驳回，旧返修草稿保留查询但禁止再次提审；审批界面移除退回修改、回退和轮次选择，工作台不展示草稿列。发起人主动终止与兼容的回退到起点仍恢复 `draft`、解除流程实例并释放占用。每次提审固定流程节点、模式和实际审批人；存量无快照实例按保存的流程图边恢复审批顺序和配置；图缺失、分叉或节点配置不明时拒绝推进，不能以现行定义替代历史依据。终止和回退到起点保留实例与已处理历史，剩余任务失效；审批、退回、回退与终止共用仓库 → 发布 → 实例锁顺序，在锁内刷新状态，已结束流程不可终止。推 Tag 失败保留占用供重试；按既有权限删除失败申请表示显式终止。

`ReleaseRecord.status` 不包含旧文档里的 `building` / `auditing` 状态。不要在新代码中依赖这些旧状态。

RC 来源历史兼容与清理依据 [规格 #5](https://github.com/qingxiaoyuan/trace-ship/issues/5)。`ReleaseReferences` 统一核验源码引用并保护最后有效引用。单项与批量清理仅删除远端 RC Tag 及缓存，保留发布、审批、说明和打包历史，记录逐次审计；结果区分平台删除、已清理、外部缺失、未知结果对账、阻止和失败。仓库级锁协调清理、Tag 删除与打包任务创建；排队/执行任务阻止相关引用清理。候选查询受项目可见范围限制，操作沿用项目管理员权限。接口见 [发布 API](docs/api/api-spec.md#83-发布详情)。

### OA 软件归档

已发布正式版可从发布详情顶部「发起 OA 归档」为某次成功打包的完整产物根目录提交 OA 归档（本地或任务保存的 SVN 当前目录；无清单标记从 SVN 补录）；发送与历史 REST 见[发布 API 8.14](docs/api/api-spec.md#814-oa-软件归档资料准备与提交)。`OaArchiveApplication` 保存每次资料、实际操作者、原来源快照及不透明结果；新申请按任务 + 根路径 `.` 识别整个目录，旧单文件申请继续按任务 + 规范相对路径保留身份；不能跨任务用产物 ID 判断。软件名称从与归档接口同源的 OA 名单选择。名单不可用时可预检其他资料。新提交核验所选名称后检查产物，落库前复核当前权限。提交先按仓库→发布→任务锁逐次核验权限和资格，提交 sending 记录后才发送一次无认证 JSON，不自动重发。成功/发送中/未知及尚未核对的失败记录用独立保护引用阻止发布、任务和父级级联删除，检查须早于删远端 Tag/工作区；明确失败须由当前有归档权限的操作者通过独立核对入口保存确认人、时间与依据后，原子且幂等解除本条保护；其他历史保护不变，不自动查单或重试。失败历史不随来源删除丢失，到期文件清理保持正常。显式再次申请与核对后重试要求提交最新 `previous_id` 和对应 `confirmation`，在同一锁内拒绝过期确认，保留新旧申请及确认方式；每次重新授权核验，后续失败不解除旧保护。新申请的软件编号选填，留空由 OA 分配。浏览器丢失提交响应时，按本次 submission_id 核对归档历史；确认成功只清理该目录的已提交草稿，再次申请的编号默认留空。失败或未知重试预填上次手填值，可修改或清空。目录选择及提交均重新核验根目录及有效交付文件，缺失、空目录、非目录或不可核验均阻止发送；仅有系统发布说明不算交付物；不任选子目录。历史单文件接口兼容保留，补录标记、原始与当前元数据分别保存；手改申请地址不改变文件边界。遵循 ADR-0028。

归档目录以成功建单的正式发布为边界。归档管理员为仅由超管授予和撤销的全局身份，可与项目维保兼任。目录中的源码下载按发布提交交付整个主仓库，沿用下载网段、仓库所有者凭证及使用审计。规则见 [ADR-0029](docs/adr/0029-oa-archive-source-access.md)。

### 打包流程

打包统一由 `apps.package` 执行，镜像可来自本地 Docker 或 Nexus（Nexus 连接在「系统配置」页面维护，存 `sys_config` 的 `nexus_*` 键）。执行方式 `executor_type` 支持 `local_docker`（本地 Docker）与 `remote_node`（远程节点，SSH/SFTP 下发执行；`PackageNode.os_type` 支持 `windows` / `kylin` 麒麟 Linux，按节点 OS 语义执行 bat/sh 脚本，资源限制 Windows 用 JobObject、麒麟用 nice/taskset/ulimit；麒麟节点登录凭证为 `ssh_password` 类型）：

1. 「打包镜像」页面实时聚合本地与 Nexus 镜像列表，支持上传 tar 包导入本地（`docker load`）。
2. 项目管理员在「打包配置」中直接选择镜像（按坐标 get_or_create 镜像记录）、构建目录、产物目录，可选填写自定义脚本。
3. 打包任务执行流程：
   - 准备 `workspace/{source,artifacts,tmp}`；
   - `git clone` 源码到 `workspace/source`（配置开启「拉取 Git 子模块」时追加 `--recurse-submodules`，子模块完整克隆；开启「注入 Git 凭证」时以 GIT_ASKPASS 方式把凭证与提交身份注入构建环境，打包脚本可自行在（子）仓库内 git push，远程节点则写入 `.git/config` 的 `http.extraHeader`、构建结束即自动回收）；
   - 发布任务执行前重新解析有效引用；本地 Docker、远程 Windows/麒麟检出后通过 `git rev-parse HEAD` 核验完整 SHA，不一致时禁止执行用户脚本。`source_ref` 记录实际拉取引用，显示的版本、Tag、说明与环境变量保留原发布身份。任务投递使用事务提交回调；
   - 只挂载 `source` / `artifacts` / `tmp` 到容器 `/workspace` 对应目录，`scripts` / `deploy` 使用镜像自身内容；
   - 容器内工作目录为 `/workspace/source`，通过环境变量传入 `DEPLOY_DIR`、`SCRIPTS_DIR` 等；
   - 统一以 `--entrypoint /bin/sh` 启动，镜像自身 ENTRYPOINT 不生效；
   - 若配置 `custom_script`，则以 `sh -ec`（遇错即停）执行该脚本；
   - 否则执行镜像内置 `script_entry`（默认 `/workspace/scripts/pack.sh`，同样以 `sh -e` 遇错即停执行）；
   - 打包产物写入 `/workspace/artifacts`；
   - 扫描 `workspace/artifacts`，自动与手动打包的所有版本统一按 SVN 总开关推送：正式版、RC、测试版分别默认进入 `{svn_url}/formal/{version}`、`{svn_url}/rc/{version}`、`{svn_url}/beta/{version}`。自定义目录模板按原文渲染。`svn_commit_mode`：`new_dir` 目录已存在即报错、`svn import` 新建提交；`overwrite` 目录已存在时 checkout 后镜像覆盖提交，新增/修改/删除同步。分支直打看 SVN 总开关，默认进入 formal/分支名。
4. 镜像必须满足目录、环境变量、入口脚本约定（详见「镜像接入规范」或 `docker/package/web/README.md`）。

### 镜像接入规范

所有打包镜像必须满足：

- 平台挂载目录：`/workspace/source`、`/workspace/artifacts`、`/workspace/tmp`；
- 镜像内提供：`/workspace/scripts/pack.sh`（内置打包入口）、可选 `/workspace/deploy`（预制依赖）、容器内存在 `/bin/sh`；
- 入口脚本负责读取环境变量、执行打包、输出产物、不主动联网安装依赖。

### Jenkins 模块状态

Jenkins 模块已整体下线：模型通过迁移删除（`jenkins.0006_delete_models`），服务、任务、API、`python-jenkins` 依赖与 `utils/provider/jenkins.py` 均已移除；`apps.jenkins` 仅保留空壳（apps.py + 空 models.py + 历史迁移）以维持迁移链。不要在新代码中恢复 Jenkins 相关逻辑；打包需求一律走 `apps.package`。

### Provider 与凭证

- 凭证通过 `apps.credential` 加密存储，接口返回时应脱敏。
- 项目上下文使用 `utils.provider.credential_resolver.resolve_credential(source, request_user, project=..., operation=...)`：校验仓库所有者仍是该项目成员后，使用仓库绑定的个人凭证并写审计。
- 使用 `utils.provider.factory.get_provider(vendor, server_url, credential_data)` 创建 GitLab / SVN provider。
- Git 类 provider 统一提供分支、提交、tag、MR、compare、create tag 等能力；SVN provider 用于打包产物推送。

### 统一响应、异常与权限

- API 响应使用 `utils.response.success_response` / `error_response`，格式为 `{code, message, data}`。
- 异常由 `utils.exceptions.custom_exception_handler` 统一包装。
- 默认分页器为 `utils.pagination.StandardPagination`。
- 权限类在 `utils.permissions`，项目资源通常使用项目成员权限；超管默认放行。
- 对外开放接口（供外部系统服务端调用）：统一挂 `/api/open/` 前缀，认证用 `utils.authentication.AccessTokenAuthentication`（`Authorization: Bearer tsat_xxx` 请求头），授权用 `utils.permissions.HasAccessTokenScope`（视图声明 `open_scope`）。token 存于 `sys_access_token` 表（只存 SHA-256 哈希，明文仅创建时返回一次），由超管在「系统 · 访问令牌」页面签发/禁用；scope 编码常量见 `apps/system/models.py` 的 `OPEN_API_SCOPES`，新增开放接口需先在其中登记 scope。接入说明见 `docs/api/open-api-access.md`。

## 前端架构

### 技术栈

- React 19 + Vite + TypeScript。
- Ant Design 6 作为主要组件库，`@ant-design/icons` 与 `lucide-react` 均可用。
- React Router 7 使用 `createBrowserRouter`。
- Zustand 管理认证和全局状态。
- Axios 封装在 `src/api/request.ts`，统一处理 `{code, message, data}` 响应、JWT Header、401 刷新 token。
- React Query 已引入，按页面需要使用。
- Tailwind CSS 4 已接入，主题变量位于 `src/styles/theme.ts` 和样式文件中。
- 图表使用 chart.js（Dashboard）；日期处理使用 dayjs。

### 主要目录

- `src/api/`：按业务模块拆分接口封装。
- `src/router/`：路由配置、鉴权守卫、懒加载页面。
- `src/layouts/`：登录布局、主布局、系统子布局、侧边栏和顶部栏。
- `src/pages/`：工作台、项目、仓库、提交审查、凭证、打包、打包镜像、工作流、发布、通知、使用指南、使用反馈、个人中心、系统管理等页面。
- `src/components/`：项目内通用组件，例如卡片、列表、弹窗、状态标签、搜索筛选栏、审批流预览。
- `src/stores/`：Zustand store。
- `src/types/`：全局类型。

注意：mock 目录已彻底清理，页面一律对接真实接口。

### 已有路由页面

当前前端已覆盖：

- `/dashboard`
- `/projects`、`/projects/:id`、`/projects/:id/:tab`
- `/repositories`、`/repositories/:id`、`/repositories/:id/:tab`（旧路径重定向到 `commits`）
- `/credentials`、`/credentials/:id`
- `/commits`、`/commits/alerts`、`/commits/:id`
- `/packages`、`/packages/:id`（打包看板；`?tab=configs` 直达打包配置）
- `/workflows`、`/workflows/:id`（审批单深链，兼容任务 ID）
- `/releases`、`/releases/create`、`/releases/:id`
- `/notifications`
- `/guide`（使用说明）
- `/feedback`（使用反馈）
- `/system/users`、`/system/roles`、`/system/configs`、`/system/package-images`、`/system/logs`、`/system/access-tokens`（访问令牌，仅超管）、`/system/notifications`（通知发送，需 `system.notification` 权限）
- `/profile`
- `/browser-upgrade`（浏览器升级引导页，无需登录）

新增页面时优先沿用 `MainLayout`、`PageLoader`、现有 API 层与类型定义。

## 代码约定

### 后端

- 后端代码使用中文注释和 type hints，与现有风格一致。
- 后端使用 ruff 做 lint/format（`backend/pyproject.toml`，`pip install -r requirements-dev.txt` 后 `ruff check .`），提交前应通过检查。
- 模型字段应设置 `verbose_name`；系统类表通常以 `sys_` 开头，业务表按 app 语义命名。
- 新业务逻辑优先放在 `services.py`（体量较大时按职责拆分为 `services/` 包，如 `apps/package/services/`，对外保留统一门面类），视图只做参数、权限、序列化和响应封装。
- 修改业务流程（状态机、主流程步骤、模块上下线）时，须同步更新 `CLAUDE.md` 对应章节与本文件，保持两文件一致。
- 修改模型后必须考虑迁移文件、测试数据和序列化器。
- 涉及发布、工作流、凭证、权限的改动要补充或更新测试。
- 不要恢复旧的 `ProjectIntegration` 设计；项目与仓库通过 `ProjectComponent` 组合，仓库归属与可见性查询只走组件单路径；仓库各自绑定个人凭证并采用借用模式。

### 前端

- 保持现有 React + TypeScript + Ant Design 风格。
- 新接口放入 `src/api/<module>.ts`，通过 `get/post/put/patch/del` 包装函数访问。
- 认证状态优先使用 `useAuthStore`，不要绕过 token 刷新机制直接创建新的 Axios 实例。
- 页面内状态和表单尽量局部化；跨页面状态再放入 Zustand。
- UI 要偏管理后台：信息密度适中、可扫描、少装饰，避免营销页式 hero 和大面积装饰渐变。
- 移动端适配约定（见 `docs/adr/0014-frontend-mobile-adaptation.md`）：沿用 Tailwind 断点（sm/md/lg），适配一律追加 `max-md:`/`sm:`/`md:` 前缀类、不动桌面样式；<lg 时操作区在底部操作栏 `MobileTabBar`（左胶囊=菜单+当前页、中央=新建发布、右胶囊=消息+个人空间，顶栏保留标题，手机非首页左侧提供返回键），菜单数据与渲染统一来自 `navMenu.ts`/`SidebarNav.tsx`，勿另建菜单源；Modal 与 Drawer 在 ≤768px 由 `index.css` 全局媒体查询自动贴底弹出，页面代码不要写弹窗定位覆盖；新页面需自检 375px 下搜索框不溢出、表格有横滚兜底、可点按钮触控目标 ≥36px、内容区底部留出操作栏空间；PC 端 grid 列表行在 <md 下应卡片化（`max-md:flex-col` + 圆角边框白底），只保留名称/状态徽标/一行 meta/主操作，次要字段加 `max-md:hidden`，参考 `docs/ui/mobile/mobile-release.html`。

## 环境与默认值

- Django settings：
  - `config.settings.dev`：本地开发。
  - `config.settings.test`：pytest 使用，内存 SQLite + eager Celery。
  - `config.settings.prod`：Docker / 生产配置。
- 关键环境变量：`SECRET_KEY`、`CREDENTIAL_SECRET_KEY`、`DB_*`、`REDIS_*`、`LDAP_*`、`ALLOWED_HOSTS`、`CORS_ALLOW_ALL_ORIGINS`。
- 默认后端账号：`admin / admin@123`。
- Docker 默认值以 `docker/docker-compose.yml` 和 `docker/.env` 为准；常见端口包括后端 `8000`、前端容器 `8002`、Vite `8855`、GitLab `18929`、phpLDAPadmin `18090`（test）、SVN `3690`（test）等。
- `docker/` 下另有 `start-prod.sh`（本地生产模式一键部署）与 `setup-docker-mirror.sh`（镜像加速器配置）辅助脚本。
- 数据卷统一显式命名 `trace-ship-*`（如 `trace-ship-postgres-data`），不随 compose 项目名变化。

## 重要注意事项

- 根目录 README 和部分文档可能滞后于代码，例如前端不再是“待实现”，发布流程也已从旧的构建状态链调整为审批后推 tag。实现前优先以代码为准。
- `docs/design/business-process-analysis.md` 保留业务参考，历史阶段计划与验收已迁移到 GitHub Issue #10；其中历史实现说明可能滞后，处理需求时以代码和现行 ADR 为准。
- 工作区可能已有用户改动。不要回滚未由自己产生的改动；如遇冲突，先读懂现状再最小化修改。
- 前端 `src/mock/` 已彻底清理，页面一律对接真实接口。
- 不要使用破坏性 git 命令。提交、部署、重置等操作必须在用户明确要求后进行。
- 网络受限；安装依赖、访问外部服务或远程仓库前需要确认是否真的必要。
