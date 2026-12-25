"""
项目权限测试

覆盖项目成员的权限控制。
"""
import pytest
from rest_framework.test import APIClient

from apps.account.models import Permission, Role, User, UserRole
from apps.project.models import Project, ProjectMember


@pytest.fixture
def manager():
    """项目管理员用户"""
    return User.objects.create_user(username="manager", password="pass")


@pytest.fixture
def developer():
    """项目开发人员用户"""
    return User.objects.create_user(username="developer", password="pass")


@pytest.fixture
def outsider():
    """非项目成员用户"""
    return User.objects.create_user(username="outsider", password="pass")


@pytest.fixture
def software_admin():
    """软件管理员用户（项目内拥有全部操作权限）"""
    return User.objects.create_user(username="sw_admin", password="pass")


@pytest.fixture
def project(manager, developer):
    """创建测试项目并添加管理员和开发人员"""
    project = Project.objects.create(code="PERM", name="权限项目", leader=manager)
    ProjectMember.objects.create(project=project, user=manager, role="manager")
    ProjectMember.objects.create(project=project, user=developer, role="developer")
    return project


def auth_client(user):
    """构造已认证客户端"""
    client = APIClient()
    client.force_authenticate(user=user)
    return client


@pytest.mark.django_db
def test_manager_can_assign_maintainer_and_user_can_read_project(project, manager, outsider):
    """管理员授予维保角色后，成员可经公开接口确认角色并读取项目。"""
    response = auth_client(manager).post(f"/api/projects/{project.id}/members/", {
        "user_id": str(outsider.id),
        "role": "maintainer",
    }, format="json")

    assert response.status_code == 201
    assert response.data["data"]["role_display"] == "维保人员"
    detail = auth_client(outsider).get(f"/api/projects/{project.id}/")
    assert detail.status_code == 200
    assert detail.data["data"]["my_role"] == "maintainer"


@pytest.mark.django_db
@pytest.mark.parametrize("batch", [False, True])
def test_maintainer_cannot_add_project_members(project, outsider, batch):
    """维保成员不能通过单个或批量入口添加其他成员。"""
    ProjectMember.objects.create(project=project, user=outsider, role="maintainer")
    target = User.objects.create_user(username="new_member", password="pass")
    data = {"user_ids": [str(target.id)]} if batch else {"user_id": str(target.id)}
    response = auth_client(outsider).post(
        f"/api/projects/{project.id}/members/", {**data, "role": "developer"}, format="json"
    )

    assert response.status_code == 403


@pytest.mark.django_db
def test_project_manager_can_list_members(project, manager):
    """
    项目管理员可以查看成员列表
    """
    response = auth_client(manager).get(f"/api/projects/{project.id}/members/")

    assert response.status_code == 200


@pytest.mark.django_db
def test_project_developer_can_list_members(project, developer):
    """
    项目普通成员（开发人员）可以查看成员列表

    权限设计：读操作对项目全体成员开放，仅限制增删改
    """
    response = auth_client(developer).get(f"/api/projects/{project.id}/members/")

    assert response.status_code == 200
    assert response.data["code"] == 0


@pytest.mark.django_db
def test_outsider_cannot_list_members(project, outsider):
    """
    非项目成员不能查看成员列表
    """
    response = auth_client(outsider).get(f"/api/projects/{project.id}/members/")

    assert response.status_code == 404


@pytest.mark.django_db
def test_project_developer_can_add_member_with_dev_or_tester_role(project, developer, outsider):
    """
    项目普通成员（开发人员）可拉人进项目，但只能授予 developer / tester 角色
    """
    response = auth_client(developer).post(f"/api/projects/{project.id}/members/", {
        "user_id": str(outsider.id),
        "role": "tester",
    })

    assert response.status_code == 201
    assert ProjectMember.objects.filter(project=project, user=outsider, role="tester").exists()


@pytest.mark.django_db
@pytest.mark.parametrize("role", ["manager", "software_admin", "auditor", "viewer", "maintainer"])
def test_project_developer_cannot_grant_other_roles(project, developer, outsider, role):
    """
    项目普通成员（开发人员）拉人时不能授予 developer / tester 之外的角色
    """
    response = auth_client(developer).post(f"/api/projects/{project.id}/members/", {
        "user_ids": [str(outsider.id)],
        "role": role,
    }, format="json")

    assert response.status_code == 403
    assert response.data["code"] == 40301
    assert not ProjectMember.objects.filter(project=project, user=outsider).exists()


@pytest.mark.django_db
@pytest.mark.parametrize("member_role", ["auditor", "viewer", "tester"])
def test_other_member_roles_can_only_grant_dev_or_tester(project, outsider, member_role):
    """
    审核人 / 只读人员 / 测试人员拉人进项目同样只能授予 developer / tester
    """
    member = User.objects.create_user(username=f"member_{member_role}", password="pass")
    ProjectMember.objects.create(project=project, user=member, role=member_role)

    ok_response = auth_client(member).post(f"/api/projects/{project.id}/members/", {
        "user_ids": [str(outsider.id)],
        "role": "developer",
    }, format="json")
    assert ok_response.status_code == 201

    other = User.objects.create_user(username=f"other_{member_role}", password="pass")
    denied_response = auth_client(member).post(f"/api/projects/{project.id}/members/", {
        "user_ids": [str(other.id)],
        "role": "auditor",
    }, format="json")
    assert denied_response.data["code"] == 40301


@pytest.mark.django_db
def test_project_developer_cannot_remove_member(project, developer, manager):
    """
    项目普通成员不能移除成员（写操作仅项目管理员）
    """
    member = ProjectMember.objects.get(project=project, user=manager)
    response = auth_client(developer).delete(
        f"/api/projects/{project.id}/members/{member.id}/"
    )

    assert response.status_code == 403


@pytest.mark.django_db
def test_manager_can_batch_add_members(project, manager):
    """
    项目管理员可批量添加成员（user_ids），重复用户自动跳过
    """
    user_a = User.objects.create_user(username="batch_a", password="pass")
    user_b = User.objects.create_user(username="batch_b", password="pass")

    response = auth_client(manager).post(f"/api/projects/{project.id}/members/", {
        "user_ids": [str(user_a.id), str(user_b.id), str(manager.id)],
        "role": "developer",
    }, format="json")

    assert response.status_code == 201
    assert response.data["code"] == 0
    assert len(response.data["data"]["created"]) == 2
    assert response.data["data"]["skipped"] == 1
    assert ProjectMember.objects.filter(project=project, user=user_a, role="developer").exists()
    assert ProjectMember.objects.filter(project=project, user=user_b, role="developer").exists()


@pytest.mark.django_db
def test_batch_add_members_rejects_empty_list(project, manager):
    """
    批量添加成员时 user_ids 为空返回参数错误
    """
    response = auth_client(manager).post(f"/api/projects/{project.id}/members/", {
        "user_ids": [],
        "role": "developer",
    }, format="json")

    assert response.status_code == 400
    assert response.data["code"] == 40001


@pytest.mark.django_db
def test_batch_add_members_rejects_invalid_role(project, manager, outsider):
    """
    批量添加成员时角色非法返回参数错误
    """
    response = auth_client(manager).post(f"/api/projects/{project.id}/members/", {
        "user_ids": [str(outsider.id)],
        "role": "not_a_role",
    }, format="json")

    assert response.status_code == 400
    assert response.data["code"] == 40001


@pytest.mark.django_db
def test_leader_without_membership_cannot_access_members(manager):
    """项目负责人没有显式成员记录时，也不能读取或维护成员数据。"""
    project = Project.objects.create(code="LEAD", name="Leader 项目", leader=manager)
    new_user = User.objects.create_user(username="lead_new", password="pass")

    list_response = auth_client(manager).get(f"/api/projects/{project.id}/members/")
    assert list_response.status_code == 404

    add_response = auth_client(manager).post(f"/api/projects/{project.id}/members/", {
        "user_ids": [str(new_user.id)],
        "role": "developer",
    }, format="json")
    assert add_response.status_code == 404


@pytest.mark.django_db
def test_leader_without_membership_cannot_see_project_in_list(manager):
    """项目负责人没有显式成员记录时，不进入项目可见范围。"""
    Project.objects.create(code="LEAD2", name="Leader 可见项目", leader=manager)

    response = auth_client(manager).get("/api/projects/")

    assert response.status_code == 200
    names = [p["name"] for p in response.data["data"]["results"]]
    assert "Leader 可见项目" not in names


@pytest.mark.django_db
def test_leader_without_membership_cannot_view_project_detail(manager):
    """项目负责人没有显式成员记录时，不能通过详情接口读取项目。"""
    project = Project.objects.create(code="LEAD3", name="Leader 角色项目", leader=manager)

    response = auth_client(manager).get(f"/api/projects/{project.id}/")

    assert response.status_code == 404


@pytest.mark.django_db
def test_project_list_contains_my_role(manager, software_admin, developer):
    """
    项目列表接口返回 my_role（打包配置等前端按角色过滤项目下拉）

    - leader 同时有 manager 成员记录 → manager
    - software_admin 成员 → software_admin
    - 普通成员 → 其成员角色
    - 非成员项目不出现在列表中
    """
    leader_project = Project.objects.create(code="LST1", name="Leader 列表项目", leader=manager)
    admin_project = Project.objects.create(code="LST2", name="管理员列表项目", leader=manager)
    ProjectMember.objects.create(project=leader_project, user=manager, role="manager")
    ProjectMember.objects.create(project=admin_project, user=manager, role="manager")
    ProjectMember.objects.create(project=admin_project, user=software_admin, role="software_admin")
    ProjectMember.objects.create(project=admin_project, user=developer, role="developer")

    response = auth_client(manager).get("/api/projects/")
    assert response.status_code == 200
    roles = {p["name"]: p["my_role"] for p in response.data["data"]["results"]}
    assert roles["Leader 列表项目"] == "manager"
    assert roles["管理员列表项目"] == "manager"

    response = auth_client(software_admin).get("/api/projects/")
    roles = {p["name"]: p["my_role"] for p in response.data["data"]["results"]}
    assert roles["管理员列表项目"] == "software_admin"
    assert "Leader 列表项目" not in roles

    response = auth_client(developer).get("/api/projects/")
    roles = {p["name"]: p["my_role"] for p in response.data["data"]["results"]}
    assert roles["管理员列表项目"] == "developer"
    assert "Leader 列表项目" not in roles


@pytest.mark.django_db
def test_create_project_requires_project_create_permission(outsider):
    """
    无 project.create 权限的用户不能创建项目

    期望：HTTP 403，响应 message 提示无权限
    """
    response = auth_client(outsider).post("/api/projects/", {
        "code": "NEW1",
        "name": "新项目",
        "leader_id": str(outsider.id),
        "status": 1,
    })

    assert response.status_code == 403
    assert response.data["code"] == 40300
    assert response.data["message"]


@pytest.mark.django_db
def test_create_project_with_project_create_permission(outsider):
    """
    绑定含 project.create 权限角色的用户可创建项目（覆盖 LDAP 用户场景）

    期望：HTTP 201，创建成功
    """
    permission = Permission.objects.create(name="创建项目", code="project.create", module="project")
    role = Role.objects.create(name="项目创建者", code="project_creator")
    role.permissions.add(permission)
    UserRole.objects.create(user=outsider, role=role)

    response = auth_client(outsider).post("/api/projects/", {
        "code": "NEW2",
        "name": "新项目",
        "leader_id": str(outsider.id),
        "status": 1,
    })

    assert response.status_code == 201
    assert response.data["code"] == 0


@pytest.mark.django_db
def test_create_project_superuser_allowed():
    """
    超管无需绑定角色即可创建项目

    期望：HTTP 201，创建成功
    """
    admin = User.objects.create_superuser(username="admin", password="pass")
    response = auth_client(admin).post("/api/projects/", {
        "code": "NEW3",
        "name": "新项目",
        "leader_id": str(admin.id),
        "status": 1,
    })

    assert response.status_code == 201
    assert response.data["code"] == 0


@pytest.mark.django_db
def test_software_admin_can_list_members(project, software_admin):
    """
    软件管理员作为项目成员可查看成员列表
    """
    ProjectMember.objects.create(project=project, user=software_admin, role="software_admin")

    response = auth_client(software_admin).get(f"/api/projects/{project.id}/members/")

    assert response.status_code == 200
    assert response.data["code"] == 0


@pytest.mark.django_db
def test_software_admin_can_batch_add_members(project, software_admin, outsider):
    """
    软件管理员可批量添加成员（写操作权限与项目管理员等同）
    """
    ProjectMember.objects.create(project=project, user=software_admin, role="software_admin")

    response = auth_client(software_admin).post(f"/api/projects/{project.id}/members/", {
        "user_ids": [str(outsider.id)],
        "role": "developer",
    }, format="json")

    assert response.status_code == 201
    assert response.data["code"] == 0
    assert ProjectMember.objects.filter(project=project, user=outsider, role="developer").exists()


@pytest.mark.django_db
def test_software_admin_can_update_member_role(project, software_admin, developer):
    """
    软件管理员可修改成员角色
    """
    ProjectMember.objects.create(project=project, user=software_admin, role="software_admin")
    member = ProjectMember.objects.get(project=project, user=developer)

    response = auth_client(software_admin).patch(
        f"/api/projects/{project.id}/members/{member.id}/",
        {"role": "tester"},
        format="json",
    )

    assert response.status_code == 200
    assert response.data["code"] == 0
    member.refresh_from_db()
    assert member.role == "tester"


@pytest.mark.django_db
@pytest.mark.parametrize("role", ["manager", "software_admin"])
def test_software_admin_cannot_grant_manager_or_software_admin(project, software_admin, outsider, role):
    """
    软件管理员拉人 / 改角色时不能授予项目负责人、软件管理员角色
    """
    ProjectMember.objects.create(project=project, user=software_admin, role="software_admin")

    response = auth_client(software_admin).post(f"/api/projects/{project.id}/members/", {
        "user_ids": [str(outsider.id)],
        "role": role,
    }, format="json")

    assert response.status_code == 403
    assert response.data["code"] == 40301
    assert not ProjectMember.objects.filter(project=project, user=outsider).exists()


@pytest.mark.django_db
def test_software_admin_cannot_update_member_to_manager(project, software_admin, developer):
    """
    软件管理员修改成员角色时不能改为项目负责人 / 软件管理员
    """
    ProjectMember.objects.create(project=project, user=software_admin, role="software_admin")
    member = ProjectMember.objects.get(project=project, user=developer)

    response = auth_client(software_admin).patch(
        f"/api/projects/{project.id}/members/{member.id}/",
        {"role": "software_admin"},
        format="json",
    )

    assert response.status_code == 403
    assert response.data["code"] == 40301
    member.refresh_from_db()
    assert member.role == "developer"


@pytest.mark.django_db
def test_manager_can_grant_any_role(project, manager, outsider):
    """
    项目负责人（manager）可授予包括 software_admin 在内的全部角色
    """
    response = auth_client(manager).post(f"/api/projects/{project.id}/members/", {
        "user_ids": [str(outsider.id)],
        "role": "software_admin",
    }, format="json")

    assert response.status_code == 201
    assert ProjectMember.objects.filter(project=project, user=outsider, role="software_admin").exists()


@pytest.mark.django_db
def test_update_member_role_with_patch_only_role(project, manager, developer):
    """
    回归测试：PATCH 仅提交 role 字段可成功更新成员角色

    历史问题：前端用 PUT 只发 {role}，后端序列化器 user_id 必填，
    全量校验失败被异常处理器统一返回“参数错误”。
    改用 PATCH 后走 partial 更新，跳过 user_id 必填校验。
    """
    member = ProjectMember.objects.get(project=project, user=developer)

    response = auth_client(manager).patch(
        f"/api/projects/{project.id}/members/{member.id}/",
        {"role": "auditor"},
        format="json",
    )

    assert response.status_code == 200
    assert response.data["code"] == 0
    member.refresh_from_db()
    assert member.role == "auditor"


@pytest.mark.django_db
def test_software_admin_can_be_assigned_as_role(project, manager, outsider):
    """
    软件管理员角色可被项目管理员分配给成员
    """
    ProjectMember.objects.create(project=project, user=outsider, role="viewer")
    member = ProjectMember.objects.get(project=project, user=outsider)

    response = auth_client(manager).patch(
        f"/api/projects/{project.id}/members/{member.id}/",
        {"role": "software_admin"},
        format="json",
    )

    assert response.status_code == 200
    member.refresh_from_db()
    assert member.role == "software_admin"


@pytest.mark.django_db
def test_software_admin_my_role_returned(project, software_admin):
    """
    项目详情 my_role 对软件管理员返回 software_admin
    """
    ProjectMember.objects.create(project=project, user=software_admin, role="software_admin")

    response = auth_client(software_admin).get(f"/api/projects/{project.id}/")

    assert response.status_code == 200
    assert response.data["data"]["my_role"] == "software_admin"


def _grant_permission(user, code):
    """为用户授予指定权限（通过临时角色绑定，权限不存在时自动创建）"""
    perm, _ = Permission.objects.get_or_create(
        code=code,
        defaults={"name": code, "module": "release"},
    )
    role = Role.objects.create(name=f"role_{code}_{user.username}", code=f"role_{code}_{user.username}")
    role.permissions.add(perm)
    UserRole.objects.create(user=user, role=role)
    return role


@pytest.mark.django_db
def test_auditor_only_sees_member_projects(project, outsider):
    """拥有 release.audit 权限但不是项目成员时，不能看到该项目。"""
    # outsider 获得 release.audit 权限，但不是任何项目成员
    _grant_permission(outsider, "release.audit")

    response = auth_client(outsider).get("/api/projects/")

    assert response.status_code == 200
    names = [p["name"] for p in response.data["data"]["results"]]
    assert "权限项目" not in names


@pytest.mark.django_db
def test_auditor_cannot_view_non_member_project_detail(project, outsider):
    """拥有 release.audit 权限但不是项目成员时，不能查看项目详情。"""
    _grant_permission(outsider, "release.audit")

    response = auth_client(outsider).get(f"/api/projects/{project.id}/")

    assert response.status_code == 404


@pytest.mark.django_db
def test_non_auditor_only_sees_member_projects(project, outsider):
    """
    非审查员且非项目成员只能看到自己参与的项目

    期望：项目列表不包含非成员项目
    """
    response = auth_client(outsider).get("/api/projects/")

    assert response.status_code == 200
    names = [p["name"] for p in response.data["data"]["results"]]
    assert "权限项目" not in names


@pytest.mark.django_db
def test_non_member_cannot_view_project_detail(project, outsider):
    """
    非项目成员访问项目详情被隔离

    期望：HTTP 404（get_queryset 过滤后对象不存在）
    """
    response = auth_client(outsider).get(f"/api/projects/{project.id}/")

    assert response.status_code == 404


# ---------------------------------------------------------------------------
# _effective_role 顺序：software_admin 成员优先于 leader 等价语义
# ---------------------------------------------------------------------------

@pytest.mark.django_db
def test_effective_role_software_admin_takes_precedence_over_leader(project, manager):
    """
    成员记录为 software_admin 时优先于 leader=manager 等价

    场景：项目负责人（leader）被显式设置为 software_admin 成员
    期望：_effective_role 返回 software_admin，而非降级为 manager
    """
    from utils.permissions import IsProjectManager

    ProjectMember.objects.filter(project=project, user=manager).update(role="software_admin")

    perm = IsProjectManager()
    assert perm._effective_role(project, manager) == "software_admin"


@pytest.mark.django_db
def test_effective_role_leader_equivalent_to_manager_without_member_record(project, manager):
    """
    无 software_admin 成员时，leader（无 ProjectMember 记录）等价于 manager

    回归保障：删除 leader 的成员记录后仍能识别为 manager
    """
    from utils.permissions import IsProjectManager

    ProjectMember.objects.filter(project=project, user=manager).delete()

    perm = IsProjectManager()
    assert perm._effective_role(project, manager) == "manager"


@pytest.mark.django_db
def test_effective_role_non_member_returns_none(project, outsider):
    """非成员且非 leader 时，_effective_role 返回 None"""
    from utils.permissions import IsProjectManager

    perm = IsProjectManager()
    assert perm._effective_role(project, outsider) is None


@pytest.mark.django_db
def test_effective_role_software_admin_passes_all_role_gates(project, software_admin):
    """
    software_admin 在 _check 中统一放行，等同项目内全权限

    覆盖 IsProjectManager / IsProjectDeveloper / IsProjectTester /
    IsProjectAuditor / IsProjectPackager / IsProjectPackageAdmin 等子类：
    无论 required_roles 如何声明，software_admin 都直接通过
    """
    from utils.permissions import (
        IsProjectAuditor,
        IsProjectDeveloper,
        IsProjectManager,
        IsProjectPackageAdmin,
        IsProjectPackager,
        IsProjectTester,
    )

    ProjectMember.objects.create(project=project, user=software_admin, role="software_admin")

    for perm_cls in (
        IsProjectManager,
        IsProjectDeveloper,
        IsProjectTester,
        IsProjectAuditor,
        IsProjectPackager,
        IsProjectPackageAdmin,
    ):
        assert perm_cls()._check(project, software_admin) is True, perm_cls.__name__


@pytest.mark.django_db
def test_member_pages_with_same_creation_time(project, manager):
    """同一时间加入的成员按主键稳定分页，每人只出现一次。"""
    members = ProjectMember.objects.filter(project=project)
    members.update(created_at=members.first().created_at)
    client = auth_client(manager)
    ids = []
    for page in (1, 2):
        response = client.get(f"/api/projects/{project.id}/members/", {"page_size": 1, "page": page})
        assert response.status_code == 200
        ids.extend(item["id"] for item in response.data["data"]["results"])

    assert ids == [str(member.id) for member in members.order_by("id")]
