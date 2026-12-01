"""
自定义权限类

提供超管、功能权限、项目角色等多维度权限控制。
"""
from functools import cached_property

from django.db.models import F, Q
from rest_framework import permissions
from rest_framework.request import Request

from utils.download_access import DOWNLOAD_DENIED_MESSAGE, can_download_files


class IsFromDownloadNetwork(permissions.BasePermission):
    """下载来源校验，适用于所有角色。"""

    message = DOWNLOAD_DENIED_MESSAGE

    def has_permission(self, request: Request, view: object) -> bool:
        return can_download_files(request)


class IsSuperUser(permissions.BasePermission):
    """超级管理员权限"""

    def has_permission(self, request, view) -> bool:
        """检查当前用户是否为超管"""
        return bool(request.user and request.user.is_superuser)


class HasPermission(permissions.BasePermission):
    """功能权限检查"""

    def __init__(self, permission_code: str):
        """
        Args:
            permission_code: 权限编码，如 "project.view"
        """
        self.permission_code = permission_code
        self.message = "没有执行该操作的权限，请联系管理员分配对应角色"

    def has_permission(self, request, view) -> bool:
        """检查用户是否拥有指定功能权限"""
        if request.user.is_superuser:
            return True
        return request.user.user_roles.filter(
            role__permissions__code=self.permission_code
        ).exists()


def _resolve_project(obj):
    """
    从业务对象解析所属项目：项目本身 / obj.project / obj.project_component.project /
    obj.repository 的启用组件。

    CommitRecord.project 可空（仓库同步时无启用组件），此时回退到仓库当前的
    启用组件解析项目，与同步时的归属口径一致（取首个启用组件）。
    """
    if hasattr(obj, "members"):
        return obj
    project = getattr(obj, "project", None)
    if project is not None:
        return project
    component = getattr(obj, "project_component", None)
    if component is not None:
        return component.project
    instance = getattr(obj, "instance", None)
    if instance is None and hasattr(obj, "biz_id") and hasattr(obj, "definition"):
        instance = obj
    if instance is not None:
        from apps.workflow.services import resolve_release

        release = resolve_release(instance)
        if release is not None:
            return release.project
        return instance.definition.project
    repository = getattr(obj, "repository", None)
    if repository is not None and hasattr(repository, "project_components"):
        component = (
            repository.project_components.filter(is_active=True)
            .select_related("project")
            .first()
        )
        if component is not None:
            return component.project
    return None


class IsProjectMember(permissions.BasePermission):
    """检查用户是否为项目成员（项目负责人视为隐含成员）"""

    def has_object_permission(self, request, view, obj) -> bool:
        """对象级权限检查"""
        if request.user.is_superuser:
            return True
        from apps.project.models import Project, ProjectComponent, ProjectMember

        project = _resolve_project(obj)
        if project:
            if str(getattr(project, "leader_id", "")) == str(request.user.id):
                return True
            if ProjectMember.objects.filter(project=project, user=request.user).exists():
                return True
        from apps.repository.models import Repository

        if not isinstance(obj, Repository):
            return False
        project_ids = ProjectComponent.objects.filter(
            repository=obj, is_active=True,
        ).values_list("project_id", flat=True)
        if Project.objects.filter(id__in=project_ids, leader=request.user).exists():
            return True
        return ProjectMember.objects.filter(
            project_id__in=project_ids, user=request.user,
        ).exists()


class ProjectRolePermission(permissions.BasePermission):
    """项目角色权限检查基类（项目负责人在角色判断上视同 manager）"""

    required_roles = []

    @staticmethod
    def _effective_role(project, user) -> str | None:
        """
        计算用户在项目中的有效角色

        成员记录为 software_admin 时优先生效（软件管理员高于负责人/管理员）；
        项目负责人（leader）否则视同 manager；其余取成员记录的角色，
        非成员返回 None。
        """
        if project is None:
            return None
        from apps.project.models import ProjectMember

        member = ProjectMember.objects.filter(project=project, user=user).first()
        return ProjectRolePermission.membership_role(member.role if member else None, project.leader_id, user.pk)

    @staticmethod
    def membership_role(role, leader_id, user_id) -> str | None:
        """软件管理员优先，其次是项目负责人，再使用成员角色。"""
        if role == "software_admin":
            return role
        return "manager" if str(leader_id) == str(user_id) else role

    def _check(self, project, user) -> bool:
        """在项目可见的前提下按有效角色校验。"""
        if project is None:
            return False
        if user.is_superuser:
            return True

        # leader 的有效角色仍按 manager 计算，但项目数据与操作均要求存在显式成员记录。
        # 将可见性前置放在统一角色入口，避免创建类接口绕过视图集 queryset。
        from apps.project.models import ProjectMember

        if not ProjectMember.objects.filter(project=project, user=user).exists():
            return False
        role = self._effective_role(project, user)
        if role is None:
            return False
        # 软件管理员拥有项目内全部操作权限（仓库、发布、打包、成员管理等）
        if role == "software_admin":
            return True
        if not self.required_roles:
            return True
        return role in self.required_roles

    def has_permission(self, request, view) -> bool:
        if not request.user or not request.user.is_authenticated:
            return False
        if request.user.is_superuser:
            return True
        # create 等无对象阶段，从请求体 project 或 project_component 做角色预检；
        # 两者都不在请求体时（如 project 由 URL/服务端推断的嵌套资源）
        # 此处放行，须由对象级检查（如 NestedProjectPermissionMixin）兜底
        project_id = request.data.get("project") if hasattr(request, "data") else None
        if not project_id and hasattr(request, "data"):
            component_id = request.data.get("project_component")
            if component_id:
                from apps.project.models import ProjectComponent

                component = ProjectComponent.objects.filter(id=component_id).only("project_id").first()
                project_id = component.project_id if component else None
        if not project_id:
            return True
        from apps.project.models import Project

        project = Project.objects.filter(id=project_id).first()
        return self._check(project, request.user)

    def has_object_permission(self, request, view, obj) -> bool:
        """对象级权限检查。

        仓库对象按任一已关联项目上的角色判断，兼容共享仓库与全局登记仓库。
        """
        if request.user.is_superuser:
            return True
        project = _resolve_project(obj)
        if project and self._check(project, request.user):
            return True
        from apps.project.models import Project, ProjectComponent
        from apps.repository.models import Repository

        if not isinstance(obj, Repository):
            return False
        for linked in Project.objects.filter(
            id__in=ProjectComponent.objects.filter(
                repository=obj, is_active=True,
            ).values("project_id")
        ):
            if self._check(linked, request.user):
                return True
        return False


class IsProjectManager(ProjectRolePermission):
    """项目管理员权限"""
    required_roles = ["manager"]


class IsNotProjectMaintainer(permissions.BasePermission):
    """维保仅查看信息，不授权业务写入、文件下载或导出。"""

    message = "维保人员只能查看该项目的信息"

    def has_permission(self, request, view) -> bool:
        """创建时也校验声明的项目，防止仓库登记隐式写入项目组件。"""
        if not request.user or not request.user.is_authenticated:
            return False
        if request.user.is_superuser:
            return True
        # 详情动作的真实归属由对象权限判断，不读取可伪造或形状不合法的请求体。
        if getattr(view, "detail", False):
            return True
        from apps.project.models import Project

        project_id = getattr(request, "data", {}).get("project")
        project = Project.objects.filter(id=project_id).first() if project_id else None
        return project is None or ProjectRolePermission._effective_role(project, request.user) != "maintainer"

    def has_object_permission(self, request, view, obj) -> bool:
        """按服务端资源归属校验，保留其他项目角色与超管的原授权。"""
        if request.user.is_superuser:
            return True
        from apps.project.models import Project
        from apps.project.services import visible_project_ids
        from apps.repository.models import Repository
        from apps.workflow.models import WorkflowDefinition

        # 仓库与其内置流程属于物理仓库；兼任用户可使用该仓库上的其他项目角色。
        repository = obj if isinstance(obj, Repository) else getattr(obj, "repository", None)
        if isinstance(obj, (Repository, WorkflowDefinition)) and repository is not None:
            projects = Project.objects.filter(
                id__in=visible_project_ids(request.user),
                project_components__repository=repository, project_components__is_active=True,
            ).distinct()
            if projects.exists():
                return any(ProjectRolePermission._effective_role(project, request.user) != "maintainer" for project in projects)
        project = _resolve_project(obj)
        return project is None or ProjectRolePermission._effective_role(project, request.user) != "maintainer"


class IsNotOnlyProjectMaintainer(IsNotProjectMaintainer):
    """共享资源写入口补充纯维保限制，仍须通过原全局功能权限。"""

    def has_permission(self, request, view) -> bool:
        from apps.project.services import has_only_maintainer_projects

        return super().has_permission(request, view) and not has_only_maintainer_projects(request.user)


class RepositoryAccess:
    """单次授权读取的仓库与项目角色。锁内重新授权时新建实例。"""

    def __init__(self, user):
        self.user = user
        self._roles_by_repository = {}

    @cached_property
    def project_roles(self):
        from apps.project.models import ProjectMember

        return {
            project_id: ProjectRolePermission.membership_role(role, leader_id, self.user.pk)
            for project_id, role, leader_id in ProjectMember.objects.filter(user=self.user).values_list(
                "project_id", "role", "project__leader_id",
            )
        }

    @cached_property
    def only_maintainer(self):
        return bool(self.project_roles) and all(role == "maintainer" for role in self.project_roles.values())

    @cached_property
    def manages_catalog(self):
        return self.user.is_superuser or self.user.user_roles.filter(role__permissions__code="repository.manage").exists()

    def linked_roles(self, repo):
        """分别保留启用组件和全部组件上的有效角色，兼容原有目录维护权限。"""
        if repo.pk not in self._roles_by_repository:
            components = getattr(repo, "_access_components", None)
            if components is None:
                components = repo.project_components.values_list("project_id", "is_active")
            else:
                components = ((item.project_id, item.is_active) for item in components)
            active, all_roles = set(), set()
            for project_id, enabled in components:
                role = self.project_roles.get(project_id)
                if role is not None:
                    all_roles.add(role)
                    if enabled:
                        active.add(role)
            self._roles_by_repository[repo.pk] = active, all_roles
        return self._roles_by_repository[repo.pk]

    def writable(self, repo, fallback_project_id=None):
        if self.only_maintainer:
            return False
        active = self.linked_roles(repo)[0] if repo is not None else set()
        if active:
            return bool(active - {"maintainer"})
        return self.project_roles.get(fallback_project_id) != "maintainer"

    def can_sync_branches(self, repo):
        return self.user.is_superuser or self.writable(repo) and (
            repo.was_registered_by(self.user) or bool(self.linked_roles(repo)[0] & {"developer", "manager", "software_admin"})
        )

    def can_sync_commits(self, repo):
        return self.can_sync_branches(repo) and (
            self.user.is_superuser or self.project_roles.get(repo.sync_project_id()) != "maintainer"
        )

    def can_manage(self, repo):
        return self.user.is_superuser or self.writable(repo) and (
            repo.was_registered_by(self.user) or self.manages_catalog or bool(self.linked_roles(repo)[1] & {"manager", "software_admin"})
        )

    def can_delete(self, repo):
        if not self.can_manage(repo):
            return False
        if self.user.is_superuser or "maintainer" not in self.project_roles.values():
            return True
        from apps.project.services import effective_maintainer_memberships
        from apps.workflow.models import WorkflowInstance

        history = WorkflowInstance.objects.filter(
            definition__repository=repo, biz_type="release", source_biz_id=F("biz_id"),
        ).exclude(source_biz_id="")
        return not effective_maintainer_memberships(self.user).filter(
            Q(project_id__in=repo.project_components.values("project_id"))
            | Q(project_id__in=repo.commits.values("project_id"))
            | Q(project_id__in=history.values("source_project_id"))
            | Q(project_id__in=repo.credential_usage_logs.values("project_id"))
            | Q(project_id__in=repo.credential_loans.values("allowed_projects"))
        ).exists()

    def can_edit_definition(self, definition):
        """迁移的定义可能同时保存仓库和原项目，逐条沿用实际编辑规则。"""
        if self.user.is_superuser:
            return True
        repo = definition.repository
        if not self.writable(repo, definition.project_id):
            return False
        if repo is not None and repo.created_by_id is not None:
            return repo.created_by_id == self.user.pk
        return self.project_roles.get(definition.project_id) in {"manager", "software_admin"}


class RepositoryWritePermission(permissions.BasePermission):
    """仓库写入口与详情使用同一组能力判断。"""

    actions = {
        "test": RepositoryAccess.can_sync_branches, "sync_branches": RepositoryAccess.can_sync_branches,
        "sync_commits": RepositoryAccess.can_sync_commits, "update": RepositoryAccess.can_manage,
        "partial_update": RepositoryAccess.can_manage, "delete_tag": RepositoryAccess.can_manage,
        "destroy": RepositoryAccess.can_delete,
    }

    def has_permission(self, request, view):
        if view.action != "create":
            return bool(request.user and request.user.is_authenticated)
        if not IsNotOnlyProjectMaintainer().has_permission(request, view):
            return False
        if RepositoryAccess(request.user).manages_catalog:
            return True
        from apps.project.models import Project

        project_id = request.data.get("project")
        if not project_id:
            self.message = "从仓库目录独立登记仓库需要“管理仓库”权限"
            return False
        return IsProjectManager()._check(Project.objects.filter(pk=project_id).first(), request.user)

    def has_object_permission(self, request, view, obj):
        return self.actions[view.action](RepositoryAccess(request.user), obj)


class IsRepositoryWorkflowEditor(permissions.BasePermission):
    message = "只有具备当前流程编辑权限的用户可以编辑审批节点"

    def has_object_permission(self, request, view, obj):
        return view.repository_access.can_edit_definition(obj)


class IsProjectPackageAdmin(ProjectRolePermission):
    """项目打包配置维护权限（项目管理员 / 软件管理员）"""
    required_roles = ["manager", "software_admin"]


class IsProjectDeveloper(ProjectRolePermission):
    """项目开发者权限（含管理员）"""
    required_roles = ["manager", "developer"]


class IsProjectTester(ProjectRolePermission):
    """项目测试人员权限（含管理员）"""
    required_roles = ["manager", "tester"]


class IsProjectAuditor(ProjectRolePermission):
    """项目审计人员权限（含管理员）"""
    required_roles = ["manager", "auditor"]


class IsProjectPackager(ProjectRolePermission):
    """项目打包触发权限（管理员/开发/测试）"""
    required_roles = ["manager", "developer", "tester"]


class IsProjectReleasePackager(ProjectRolePermission):
    """已发布版本补打权限；维保仅查看已有信息。"""

    required_roles = ["manager", "developer", "tester"]

    def has_permission(self, request, view) -> bool:
        """归属只信任配置对象，避免请求体覆盖目标项目或触发非法 ID 查询。"""
        return bool(request.user and request.user.is_authenticated)


class HasAccessTokenScope(permissions.BasePermission):
    """
    开放接口 Access Token 权限

    视图需声明 open_scope 类属性（OPEN_API_SCOPES 中的编码）。
    校验：request.auth 为 AccessToken 实例、请求方法只读、
    视图 open_scope 在 token 的 scopes 内，缺一不可。
    """

    message = "访问令牌无效或未授权访问该接口"

    def has_permission(self, request, view) -> bool:
        """校验 token 身份、只读方法与 scope 授权"""
        from apps.system.models import AccessToken

        if not isinstance(request.auth, AccessToken):
            return False
        if request.method not in permissions.SAFE_METHODS:
            return False
        open_scope = getattr(view, "open_scope", None)
        if not open_scope:
            return False
        return open_scope in (request.auth.scopes or [])
