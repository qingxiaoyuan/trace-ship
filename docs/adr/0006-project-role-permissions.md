# 0006 - 项目角色权限模型

**Status:** accepted
**Date:** 2026-08-03
**Spec:** none
**Deciders:** project maintainers

## Context

历史实现中，项目级权限校验直接依赖 `ProjectMember` 记录：非成员（包括项目负责人
leader）对项目资源不可见、不可写；流程节点编辑等高权限动作仅限 `IsProjectLeader`
（按 `project.leader` 字段判定）。这带来两个问题：

- 项目负责人若未被显式加入成员表，反而看不到自己负责的项目；
- 写权限分散在「成员角色」与「leader 字段」两套语义，动作矩阵难以一眼看清。

需要统一项目内操作的角色授权模型，使 leader 与成员角色语义一致、动作矩阵集中可维护。

## Decision

### 1. 有效角色：leader 视同 manager

在 `utils/permissions.py` 的 `ProjectRolePermission` 中引入 `_effective_role(project, user)`：

- 项目负责人（`project.leader`）在角色判断上视同 `manager`，即使没有 `ProjectMember`
  记录；
- 否则取 `ProjectMember.role`；非成员返回 `None`。

`IsProjectMember` 同样放行 leader，使 leader 隐含为项目成员。

### 2. 可见性统一过滤

在 `apps/project/services.py` 提供 `visible_project_ids(user)`，返回「leader 或成员」
可见的项目 id 子查询集，供各业务视图集 `get_queryset` 统一过滤，替代散落的
`ProjectMember.objects.filter(user=user)` 写法。

### 3. 动作角色矩阵

下表包含 [Issue #44](https://github.com/qingxiaoyuan/trace-ship/issues/44) 对维保只读权限的收敛；操作授权以目标项目的当前有效角色为准。

| 动作 | 所需角色（含 manager） |
|------|------------------------|
| 项目/仓库/打包配置/流程定义 增删改 | manager |
| 项目/组件/发布/任务/说明在线读取、日志在线查看、产物元信息读取 | 显式项目成员，含 maintainer；超管全部可见 |
| 成员添加 | 除 maintainer 外的项目成员（可授予角色按操作者收缩） |
| 成员角色修改 / 移除 | manager |
| 流程定义节点编辑 | manager（替代原 `IsProjectLeader`） |
| 发布创建/编辑/生成说明/提交审批/推 tag | developer |
| 发布删除 | manager 任意草稿/已驳回；developer 仅本人草稿 |
| 分支直打 | developer / tester |
| 取消打包任务、手动推 SVN | developer |
| 仓库连通性测试、同步提交/分支 | developer |
| 维保项目的发布/说明写入、审批、配置维护、任务删除/取消、SVN 写入 | maintainer 禁止；负责人有效角色与超管仍按原规则 |
| 产物或日志文件下载、发布说明导出 | maintainer 禁止；其他角色保持原有授权 |
| 打包配置收藏 / 取消收藏 | maintainer 禁止；其他角色保持原有授权 |
| 已发布版本按已有配置补打 | developer / tester；仅同项目、同仓库的启用配置，maintainer 禁止 |
| 失败任务重试 | 不属于维保能力；Issue #28 已取消，不再等待维保独立授权 |

超管在所有角色校验中默认放行。

### 4. 前端能力

`ProjectSerializer` 输出 `my_role`（leader/超管为 `manager`，非成员为 `None`），
前端 `useProjectRole` 据此控制操作按钮可见性，规则与后端 `IsProjectXxx` 对齐。

## Consequences

- leader 与成员角色语义统一为单一事实来源 `_effective_role`，新增写动作只需声明
  `required_roles`。
- 项目资源可见性对 leader 与成员一致，leader 无需再被显式加入成员表。
- 流程节点编辑权限从「仅 leader」放宽为「manager 成员角色」，leader 仍可操作
  （视同 manager）。
- 新增项目级写接口时，若 project 取自请求体，`has_permission` 会做角色预检；若
  project 由 URL/服务端推断（嵌套资源），须由对象级检查（如
  `NestedProjectPermissionMixin`）兜底。

## Alternatives Considered

- 在 `Project` 创建时强制把 leader 写入 `ProjectMember(role="manager")`：被否决，因为
  leader 与成员是两套数据，强制同步会引入一致性维护成本，且历史项目仍需兼容。
- 维持 `IsProjectLeader` 作为高权限动作专用权限类：被否决，因为 leader 与 manager
  语义重叠会造成两套授权规则并存、易走样，故统一并入角色矩阵并移除 `IsProjectLeader`。

## Update (2026-08-11)

在原决策基础上扩展 `software_admin` 角色：

- `_effective_role` 中成员记录为 `software_admin` 时优先于 leader 等价语义生效；
- `_check` 在 `role == "software_admin"` 时直接放行，使其拥有项目内全部操作权限
  （仓库、发布、打包、成员管理等），无需在 `required_roles` 中重复枚举；
- 新增 `IsProjectPackageAdmin`（`required_roles = ["manager", "software_admin"]`）
  用于打包配置维护语义，其行为与其他子类一致（`software_admin` 仍由 `_check` 放行）。

`software_admin` 与 `manager` 区别：前者在项目内拥有全部操作权限（含通常仅 manager
可做的成员管理），后者仍受 `required_roles` 约束。

## Update (2026-08-28)

成员授权收缩（拉人进项目放开、可授角色分级）：

- 「添加成员」从仅 manager 放宽为全体项目成员（含 leader 隐含成员），但可授予的
  角色按操作者有效角色收缩，规则集中在
  `apps.project.services.get_grantable_roles`：
  - 超管 / leader / manager：全部角色；
  - software_admin：除 manager、software_admin 之外的角色；
  - 其他成员角色（developer/tester/auditor/viewer）：仅 developer、tester。
- 「修改成员角色 / 移除成员」仍仅 manager（software_admin 由 `_check` 放行，但
  修改角色时同样受上述可授集合约束）。
- 校验落在 `ProjectMemberViewSet`（单个/批量添加、更新均走
  `_check_grantable_role`，越权返回 40301）；前端 `useProjectRole` 暴露
  `canAddMember` / `grantableRoles`，角色下拉按同一规则过滤，前后端规则同源。

## Update (2026-09-11)

数据可见范围与操作角色解耦。本更新取代原 Decision 2 与 Consequences 中
“leader 无需成员记录即可见产品资源”的可见性结论，但保留 leader 的有效角色计算语义：

- 超管仍可查看全部产品与仓库；
- 其他用户只可查看具有显式 `ProjectMember` 记录的产品，`leader` 与
  `release.audit` 不再自动扩大产品可见范围；
- 仓库可见范围为“本人创建的仓库”或“已关联到本人所属产品的仓库”；
- `repository.manage` 仅授予仓库维护能力，不绕过上述仓库数据范围；
- `leader` 视同 `manager` 的角色计算语义保持不变，但数据可见性是操作授权的前置条件；
  若需查看或维护产品及其嵌套资源，仍须加入产品成员。

## Update (2026-09-29)

维保人员见 ADR-0024。角色仍然落在项目成员记录上：同一用户在不同项目可以持有不同角色。
不增加「全局唯一角色」，也不在添加或修改成员时做跨项目角色一致性校验。

## 修订（2026-10-14）

Issue #23 增加 `maintainer` 枚举和成员授予能力，仅更新字段选项，不改写已有成员数据。
manager / 超管可授全部角色，software_admin 可授 maintainer，维保不能添加、改角色或移除成员。

维保的写操作限制补充到全局功能权限、仓库所有权与任务分配入口；工作流实例/任务以关联发布的真实项目为权限上下文，不能借共享仓库的其他项目角色修改维保项目。仅担任维保的账号不能借旧全局权限维护镜像和节点；兼任用户保留其他项目及原有全局能力，目标项目的写权限仍单独校验。

指定非成员审批人的既有能力继续保留：在 A 项目担任维保的用户，仍可处理 B 项目显式分配给自己的审批任务。纯维保整账号限制仅用于共享资源写入口（`IsNotOnlyProjectMaintainer`），关联项目的操作由 `IsNotProjectMaintainer` 按真实项目检查。工作流详情也按真实发布所属项目过滤，保留本人作为指定审批人的读取例外；历史收藏不再扩大数据范围，见 ADR-0019 修订。

发布工作流的 `biz_id` 保存为规范 UUID；迁移 `workflow.0010` 规范化存量合法 UUID 的文本表示，业务关联、审批状态、成员数据与无法解析的历史值保持原语义，避免业务解析和权限查询因文本形式不同而产生分歧。

打包任务详情返回 `my_role`、`can_cancel`、`can_delete` 和原有 `can_push_svn`，审批任务返回 `can_act`，工作流实例返回 `can_revoke`。前端据此结合业务状态显示操作入口，后端仍逐次校验请求。

## 修订（2026-10-20）：维保仅查看信息

[Issue #7](https://github.com/qingxiaoyuan/trace-ship/issues/7) 的最新需求将维保收敛为所属项目信息只读：保留项目、组件、发布、说明、任务、日志的在线查看以及产物名称、大小等元信息；禁止产物与日志文件下载、发布说明导出、补打、失败重试、打包配置收藏及其他项目业务写入。在线日志查看与日志文件下载分别授权，不能因为接口使用 GET 就视为维保可用。

收权仍按目标项目的有效角色判断。同一人在 A 项目为维保、在 B 项目为开发时，只收紧 A 项目；其他项目角色、负责人有效角色、软件管理员和超管继续遵守既有规则。项目可见性仍要求显式成员记录（超管除外），共享仓库、历史全局权限及历史收藏不能扩大维保项目的权限。个人通知已读、账号资料、退出等个人操作不属于此次项目业务收权范围。

Issue #44 统一撤回维保下载、导出、已发布版本补打和配置收藏的前端入口与服务端授权。任务 `logs/` 带 `tail` / `offset` 时仍提供在线 JSON，省略这两个参数的完整日志文件请求则与产物下载、发布说明导出一样，对目标项目有效角色为 `maintainer` 的请求返回 403。补打和收藏的服务层另在锁定配置并刷新所属项目后重新验权，避免配置归属或成员角色变更后沿用旧授权。

Issue #28 已按不再计划关闭，不继续实现维保重试。Issue #26 / #27 的交付记录与操作审计保留；通用下载、打包及其源码校验、投递、回归测试和 CI 资产继续服务原有获授权角色，不因维保需求改变整体移除。

## 2026-11-30 仓库创建者的权限

仓库登记时，服务端在同一事务内保存登录用户为 `created_by` 并标记 `creator_recorded`。录入人可测试连接、同步提交和分支、编辑仓库与版本规则、删除仓库和 Tag。独立登记的仓库立即适用，关联项目后也沿用这项授权。[事项 #122](https://github.com/qingxiaoyuan/trace-ship/issues/122)

迁移 0011 为当时已有的仓库按凭证归属或原项目负责人补填了创建者。同次交付起，登记接口才记录实际登录用户。升级时以本库的 0011 应用时间为界，严格晚于该时间且有创建者的仓库保留录入人权限。更早、时间相同、缺少迁移记录或创建者为空的仓库沿用原有的项目角色和目录权限。

物理删除逐一核对受影响的项目。若启用组件、停用组件、历史提交、借用授权、凭证使用审计或审批实例的有效项目快照归属操作者仅任维保的项目，详情隐藏删除入口，服务端返回 403。取得仓库与组件锁后，服务端重新检查可见范围及权限，再检查 OA 归档保护、发布记录、版本占用、打包任务及受保护的配置。所有凭证借用均保留历史，已撤销的借用同样阻止物理删除。流程定义逐条返回编辑权限，同一仓库下的历史定义可以保留不同的原项目。共享仓库同步时，服务端同时核验将要写入的项目和已有提交的原归属项目。涉及操作者仅任维保的项目时整批拒绝。
