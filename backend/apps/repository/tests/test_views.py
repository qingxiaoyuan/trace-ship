"""
仓库视图测试

覆盖仓库列表、创建、vendor 校验、commit 同步以及提交复核接口。
"""
from datetime import UTC
from unittest.mock import patch

import pytest
from django.utils import timezone
from rest_framework.test import APIClient

from apps.account.models import Permission, Role, User, UserRole
from apps.project.models import Project, ProjectComponent, ProjectMember
from apps.project.services import ensure_repository_component
from apps.repository.models import CommitRecord, Repository, default_version_rule


@pytest.fixture
def api_client(user):
    """已认证 APIClient"""
    client = APIClient()
    client.force_authenticate(user=user)
    return client


@pytest.mark.django_db
def test_list_repositories(api_client, repository):
    """测试仓库列表接口"""
    response = api_client.get("/api/repositories/")
    assert response.status_code == 200
    assert response.data["code"] == 0
    assert response.data["data"]["total"] == 1


@pytest.mark.django_db
def test_repository_creator_can_see_unbound_repository(user, credential):
    """用户可以看到自己创建、但尚未关联项目的仓库。"""
    repository = Repository.objects.create(
        repo_type="git",
        vendor="gitlab",
        name="我的独立仓库",
        url="https://gitlab.example.com/test/owned.git",
        external_identity="test/owned",
        credential=credential,
        created_by=user,
    )

    client = APIClient()
    client.force_authenticate(user=user)
    response = client.get("/api/repositories/")

    assert response.status_code == 200
    ids = {item["id"] for item in response.data["data"]["results"]}
    assert str(repository.id) in ids


@pytest.fixture
def developer_repository(api_client, user, credential):
    """通过目录登记独立仓库，再以仅有开发者身份的创建者操作。"""
    role = Role.objects.create(code="developer", name="开发人员")
    UserRole.objects.create(user=user, role=role)
    ProjectMember.objects.filter(user=user).delete()
    register = Permission.objects.create(name="管理仓库", code="repository.manage", module="repository")
    role.permissions.add(register)
    response = api_client.post("/api/repositories/", {
        "repo_type": "git", "vendor": "gitlab", "name": "独立仓库",
        "url": "https://gitlab.example.com/dev/solo.git", "credential": str(credential.pk),
    }, format="json")
    assert response.status_code == 201, response.data
    role.permissions.remove(register)
    return Repository.objects.get(pk=response.data["data"]["id"], created_by=user)


@pytest.mark.django_db
def test_developer_syncs_own_unbound_repository(api_client, developer_repository):
    """开发者立即同步自己登记的独立仓库，使用本人凭证并更新同步时间。"""
    from utils.provider.base import CommitInfo

    repo = developer_repository
    with patch("apps.repository.services.get_provider") as provider:
        provider.return_value.list_commits.return_value = [
            CommitInfo(hash="abc123", author="开发者", author_email="", message="更新说明", committed_at=timezone.now()),
        ]
        response = api_client.post(f"/api/repositories/{repo.id}/sync-commits/", {}, format="json")

    assert response.status_code == 200, response.data
    assert response.data["data"]["synced_count"] == 1
    assert repo.commits.filter(commit_hash="abc123", project__isnull=True).exists()
    repo.refresh_from_db()
    assert repo.last_sync_at is not None


@pytest.mark.django_db
@pytest.mark.parametrize("linked", [False, True])
def test_developer_manages_own_repository(api_client, developer_repository, project, user, linked):
    """仓库未关联项目或仅以开发者角色加入时，录入人均可管理。"""
    from utils.provider.base import BranchInfo

    repo = developer_repository
    if linked:
        project.leader = None
        project.save(update_fields=["leader"])
        ProjectMember.objects.create(project=project, user=user, role="developer")
        ensure_repository_component(repo, project)
    url = f"/api/repositories/{repo.pk}/"
    detail = api_client.get(url).data["data"]
    assert all(detail[field] for field in (
        "can_test_connection", "can_sync_commits", "can_sync_branches", "can_manage", "can_delete",
    ))
    with patch("apps.repository.services.get_provider") as provider:
        remote = provider.return_value
        remote.test_connection.return_value = True
        remote.list_branches.return_value = [BranchInfo(name="main", is_default=True)]
        remote.list_tags.return_value = []
        assert api_client.post(url + "test/").data["data"]["connected"] is True
        assert api_client.get(url).data["data"]["health_status"] == "healthy"
        remote.test_connection.return_value = False
        assert api_client.post(url + "test/").data["data"]["connected"] is False
        assert api_client.get(url).data["data"]["health_status"] == "unhealthy"
        assert api_client.post(url + "sync-branches/").data["data"]["synced_count"] == 1
        assert repo.branches.filter(name="main").exists()
        assert api_client.post(url + "delete-tag/", {"tag_name": "temporary"}).status_code == 200
        remote.delete_tag.assert_called_once_with("dev/solo", "temporary")
    rule = {**default_version_rule(), "prefix": "VB"}
    assert api_client.patch(url, {"name": "新名称", "version_rule": rule}, format="json").status_code == 200
    repo.refresh_from_db()
    assert (repo.name, repo.version_rule) == ("新名称", rule)
    assert api_client.delete(url).status_code == 200
    assert not Repository.objects.filter(pk=repo.pk).exists()


@pytest.mark.django_db
def test_other_developer_keeps_only_project_sync_access(repository, project):
    """其他开发者仅能通过已关联项目同步，不能编辑、删除或声明自己为创建者。"""
    peer = User.objects.create_user(username="peer")
    client = APIClient()
    client.force_authenticate(peer)
    url = f"/api/repositories/{repository.pk}/"
    assert client.post(url + "sync-commits/").status_code == 404
    ProjectMember.objects.create(project=project, user=peer, role="developer")
    with patch("apps.repository.services.get_provider") as provider:
        provider.return_value.list_commits.return_value = []
        assert client.post(url + "sync-commits/").status_code == 200
        assert client.post(url + "delete-tag/", {"tag_name": "temporary"}).status_code == 403
        provider.return_value.delete_tag.assert_not_called()
    assert client.patch(url, {"created_by": str(peer.pk), "name": "改名"}).status_code == 403
    assert client.delete(url).status_code == 403


@pytest.mark.django_db
def test_missing_creator_does_not_grant_credential_owner_management(api_client, user, project, repository):
    """历史记录缺失录入人时，持有凭证的项目开发者不会被认作录入人。"""
    project.leader = None
    project.save(update_fields=["leader"])
    ProjectMember.objects.filter(project=project, user=user).update(role="developer")
    repository.created_by = None
    repository.save(update_fields=["created_by"])
    url = f"/api/repositories/{repository.pk}/"
    assert api_client.get(url).status_code == 200
    assert api_client.patch(url, {"name": "新名称"}).status_code == 403
    assert api_client.delete(url).status_code == 403


@pytest.mark.django_db
@pytest.mark.parametrize("history", ["draft", "package_task", "package_config", "consumed_claim"])
def test_owner_delete_preserves_dependent_records(api_client, developer_repository, project, user, history):
    from apps.package.models import PackageConfig, PackageTask
    from apps.release.models import ReleaseRecord, ReleaseVersionClaim

    repo = developer_repository
    publisher = User.objects.create_user(username="publisher")
    project.leader = publisher
    project.save(update_fields=["leader"])
    ProjectMember.objects.create(project=project, user=publisher, role="manager")
    ProjectMember.objects.create(project=project, user=user, role="developer")
    component = ensure_repository_component(repo, project)
    if history == "draft":
        record = ReleaseRecord.objects.create(repository=repo, project=project, publisher=publisher,
                                              status="draft", release_type="formal", tag_name="V1.0.0")
    elif history == "package_task":
        record = PackageTask.objects.create(repository=repo, project=project, triggered_by=publisher, name="分支打包")
    elif history == "package_config":
        record = PackageConfig.objects.create(project_component=component, name="项目打包")
    else:
        record = ReleaseVersionClaim.objects.create(repository=repo, base_version="1.0.0", release_type="formal",
                                                    tag_name="V1.0.0", consumed=True)
    assert api_client.delete(f"/api/repositories/{repo.pk}/").status_code == 409
    assert Repository.objects.filter(pk=repo.pk).exists()
    assert ProjectComponent.objects.filter(pk=component.pk).exists()
    record.refresh_from_db()


@pytest.mark.django_db
@pytest.mark.parametrize("revoked", [False, True])
def test_delete_preserves_other_lenders_history(api_client, developer_repository, project, user, revoked):
    from apps.credential.models import Credential, CredentialUsageLog, RepositoryCredentialLoan
    from utils.provider.credential_resolver import resolve_credential
    from utils.provider.exceptions import ProviderError

    repo = developer_repository
    ProjectMember.objects.create(project=project, user=user, role="developer")
    component = ensure_repository_component(repo, project)
    lender = User.objects.create_user(username="lender")
    ProjectMember.objects.create(project=project, user=lender, role="developer")
    credential = Credential.objects.create(name="出借凭证", owner=lender, cred_type="gitlab_token", auth_mode="token")
    credential.set_data({"token": "test"})
    credential.save()
    lender_client = APIClient()
    lender_client.force_authenticate(lender)
    result = lender_client.post("/api/credentials/loans/", {
        "repository": str(repo.pk), "credential": str(credential.pk), "allowed_projects": [str(project.pk)],
        "permission_scope": ["read"],
    }, format="json")
    assert result.status_code == 201, result.data
    loan = RepositoryCredentialLoan.objects.get(pk=result.data["data"]["id"])

    # 真实借用仅授权读取，拒绝其他用途时也必须保留审计。
    with pytest.raises(ProviderError, match="不能执行"):
        resolve_credential(repo, lender, project=project, loan=loan, project_component=component, operation="create_tag")
    audit = CredentialUsageLog.objects.get(loan=loan, result="failure")
    if revoked:
        assert lender_client.post(f"/api/credentials/loans/{loan.pk}/revoke/").status_code == 200
    assert api_client.delete(f"/api/projects/{project.pk}/components/{component.pk}/").status_code == 200
    assert api_client.delete(f"/api/repositories/{repo.pk}/").status_code == 409
    loan.refresh_from_db()
    audit.refresh_from_db()
    assert (loan.repository_id, loan.is_active, audit.repository_id, audit.loan_id) == (repo.pk, not revoked, repo.pk, loan.pk)


@pytest.mark.django_db
def test_shared_detail_uses_constant_role_queries(repository, project):
    from django.db import connection
    from django.test.utils import CaptureQueriesContext

    reader = User.objects.create_user(username="reader")
    ProjectMember.objects.create(project=project, user=reader, role="viewer")
    client = APIClient()
    client.force_authenticate(reader)
    url = f"/api/repositories/{repository.pk}/"
    counts = []
    for size in range(1, 26):
        if size > 1:
            linked = Project.objects.create(code=f"SHARED{size}", name="共享项目")
            ProjectMember.objects.create(project=linked, user=repository.created_by, role="developer")
            ensure_repository_component(repository, linked)
        if size in (1, 5, 25):
            with CaptureQueriesContext(connection) as queries:
                response = client.get(url)
            assert response.status_code == 200
            assert not any(response.data["data"][key] for key in ("can_sync_commits", "can_manage", "can_delete"))
            counts.append(len(queries))
    assert counts == [counts[0]] * 3, counts


@pytest.mark.django_db
def test_edit_permission_matches_each_historical_workflow(api_client, developer_repository, project, user):
    # 0006 将旧定义迁移到仓库时保留了原项目，后来补齐的定义没有原项目。
    repo = developer_repository
    project.leader = None
    project.save(update_fields=["leader"])
    ProjectMember.objects.create(project=project, user=user, role="maintainer")
    other = Project.objects.create(code="OTHER", name="开发项目")
    ProjectMember.objects.create(project=other, user=user, role="developer")
    historical = repo.workflow_definitions.get(release_type="rc")
    historical.project = project
    historical.save(update_fields=["project"])
    current = repo.workflow_definitions.get(release_type="beta")
    url = "/api/workflow/definitions/"

    def check_definitions(expected):
        listed = api_client.get(url, {"repository": str(repo.pk)}).data["data"]["results"]
        for definition, allowed in expected:
            endpoint = f"{url}{definition.pk}/"
            assert next(row["can_edit"] for row in listed if row["id"] == str(definition.pk)) is allowed
            assert api_client.get(endpoint).data["data"]["can_edit"] is allowed
            response = api_client.patch(endpoint, {"node_config": []}, format="json")
            assert response.status_code == (200 if allowed else 403), response.data

    check_definitions(((historical, False), (current, True)))

    # 老仓库也可能没有创建者。此时历史项目管理员能编辑旧定义，不能编辑无项目的定义。
    ensure_repository_component(repo, other)
    repo.created_by = None
    repo.save(update_fields=["created_by"])
    membership = ProjectMember.objects.get(project=project, user=user)
    membership.role = "manager"
    membership.save(update_fields=["role"])
    check_definitions(((historical, True), (current, False)))
    membership.role = "maintainer"
    membership.save(update_fields=["role"])
    assert api_client.patch(f"{url}{historical.pk}/", {"node_config": []}, format="json").status_code == 403


def delete_after_concurrent_change(repo, actor, change):
    """在另一个请求等到仓库或组件行锁后提交变更，再读取删除结果。"""
    from concurrent.futures import ThreadPoolExecutor
    from queue import Queue
    from time import monotonic, sleep

    from django.db import close_old_connections, connection, transaction

    deleting_pid = Queue()

    def delete_repository():
        close_old_connections()
        try:
            client = APIClient()
            client.force_authenticate(actor)
            # APIClient 在请求开始时可以更换连接，取实际执行加锁 SQL 的 PostgreSQL 会话。
            observed = False

            def observe_lock(execute, sql, params, many, context):
                nonlocal observed
                if "FOR UPDATE" in sql and not observed:
                    observed = True
                    deleting_pid.put(connection.connection.info.backend_pid)
                return execute(sql, params, many, context)

            with connection.execute_wrapper(observe_lock):
                return client.delete(f"/api/repositories/{repo.pk}/")
        finally:
            close_old_connections()

    with ThreadPoolExecutor(max_workers=1) as pool:
        with transaction.atomic():
            change()
            deletion = pool.submit(delete_repository)
            pid = deleting_pid.get(timeout=10)
            deadline = monotonic() + 10
            with connection.cursor() as cursor:
                while monotonic() < deadline:
                    cursor.execute("SELECT pg_backend_pid() = ANY(pg_blocking_pids(%s))", [pid])
                    if cursor.fetchone()[0]:
                        break
                    assert not deletion.done(), "删除未等待变更事务"
                    sleep(0.02)
                else:
                    pytest.fail("未观察到删除会话等待本次变更事务")
        return deletion.result(timeout=10)


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("history", ["draft", "package_config", "credential_loan"])
def test_postgresql_delete_waits_for_new_dependency(developer_repository, project, user, history):
    from django.db import connection

    from apps.credential.models import RepositoryCredentialLoan
    from apps.package.models import PackageConfig, PackageImage
    from apps.release.models import ReleaseRecord
    from utils.provider.base import BranchInfo

    if connection.vendor != "postgresql":
        pytest.skip("外键与仓库删除竞争需使用 PostgreSQL")
    repo = developer_repository
    component = ensure_repository_component(repo, project)
    ProjectMember.objects.create(project=project, user=user, role="manager")
    client = APIClient()
    client.force_authenticate(user)
    def create_dependency():
        nonlocal record
        if history == "draft":
            with patch("apps.release.services.ReleaseService._get_provider") as provider:
                remote = provider.return_value
                remote.list_tags.return_value = []
                remote.get_branch.return_value = BranchInfo(name="main", last_commit_hash="a" * 40)
                result = client.post("/api/releases/", {
                    "project": str(project.pk), "repository": str(repo.pk), "branch": "main",
                    "release_type": "formal", "version": "V1.0.0",
                }, format="json")
            model = ReleaseRecord
        elif history == "package_config":
            image = PackageImage.objects.create(name="并发测试", image="sample:1")
            result = client.post("/api/packages/configs/", {
                "name": "并发新增配置", "project_component": str(component.pk), "image": str(image.pk),
            }, format="json")
            model = PackageConfig
        else:
            result = client.post("/api/credentials/loans/", {
                "repository": str(repo.pk), "credential": str(repo.credential_id), "allowed_projects": [str(project.pk)],
                "permission_scope": ["read"],
            }, format="json")
            model = RepositoryCredentialLoan
        assert result.status_code == (200 if history == "package_config" else 201), result.data
        record = model.objects.get(pk=result.data["data"]["id"])

    record = None
    response = delete_after_concurrent_change(repo, user, create_dependency)
    assert response.status_code == 409, response.data
    record.refresh_from_db()
    repo.refresh_from_db()


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("change", ["membership", "component"])
def test_postgresql_delete_rechecks_visibility(developer_repository, project, user, change):
    from django.db import connection

    if connection.vendor != "postgresql":
        pytest.skip("删除等待与数据范围重新核验需使用 PostgreSQL")
    repo = developer_repository
    ProjectMember.objects.create(project=project, user=user, role="developer")
    component = ensure_repository_component(repo, project)
    actor = User.objects.create_user(username="catalog-manager")
    role = Role.objects.create(code="catalog", name="仓库维护")
    role.permissions.add(Permission.objects.get(code="repository.manage"))
    UserRole.objects.create(user=actor, role=role)
    membership = ProjectMember.objects.create(project=project, user=actor, role="viewer")

    def revoke_visibility():
        Repository.objects.select_for_update().get(pk=repo.pk)
        if change == "membership":
            membership.delete()
        else:
            component.is_active = False
            component.save(update_fields=["is_active"])

    response = delete_after_concurrent_change(repo, actor, revoke_visibility)
    assert response.status_code == 404, response.data
    repo.refresh_from_db()


@pytest.mark.django_db
@pytest.mark.parametrize("protected", ["component", "inactive_component", "historical_commit", "credential_usage"])
def test_delete_preserves_maintainer_project(api_client, developer_repository, project, user, protected):
    repo = developer_repository
    project.leader = None
    project.save(update_fields=["leader"])
    ProjectMember.objects.create(project=project, user=user, role="maintainer")
    other = Project.objects.create(code="DEV", name="可操作项目")
    ProjectMember.objects.create(project=other, user=user, role="developer")
    writable_component = ensure_repository_component(repo, other)
    if protected == "credential_usage":
        from apps.credential.models import CredentialUsageLog

        record = CredentialUsageLog.objects.create(repository=repo, credential=repo.credential, project=project, operation="read", result="success")
    elif protected == "historical_commit":
        record = CommitRecord.objects.create(repository=repo, project=project, commit_hash="abc",
                                             committed_at=timezone.now(), review_status="pass", review_reason="人工复核")
    else:
        record = ensure_repository_component(repo, project)
        if protected == "inactive_component":
            record.is_active = False
            record.save(update_fields=["is_active"])
    url = f"/api/repositories/{repo.pk}/"
    assert api_client.get(url).data["data"]["can_delete"] is False
    assert api_client.delete(url).status_code == 403
    record.refresh_from_db()
    writable_component.refresh_from_db()
    repo.refresh_from_db()


@pytest.mark.django_db
def test_detached_maintainer_project_keeps_workflow_history(api_client, developer_repository, project, user):
    """从真实审批、驳回、删除申请、解除组件走到物理删除，历史仍按原项目保留。"""
    from apps.release.models import ReleaseRecord
    from apps.workflow.services import WorkflowEngine

    repo = developer_repository
    project.leader = None
    project.save(update_fields=["leader"])
    membership = ProjectMember.objects.create(project=project, user=user, role="manager")
    component = ensure_repository_component(repo, project)
    release = ReleaseRecord.objects.create(repository=repo, project=project, publisher=user,
                                           status="pending", release_type="formal", tag_name="V1.0.0")
    definition = repo.workflow_definitions.get(release_type="formal")
    instance = WorkflowEngine.create_instance(definition, "release", str(release.pk), user)
    release.workflow_instance = instance
    release.save(update_fields=["workflow_instance"])
    task = instance.tasks.get()
    WorkflowEngine.process_task(task, "reject", comment="需要修订", actor=user)
    assert api_client.delete(f"/api/releases/{release.pk}/").status_code == 200
    assert api_client.delete(f"/api/projects/{project.pk}/components/{component.pk}/").status_code == 200

    membership.role = "maintainer"
    membership.save(update_fields=["role"])
    other = Project.objects.create(code="DEV", name="开发项目")
    ProjectMember.objects.create(project=other, user=user, role="developer")
    ensure_repository_component(repo, other)
    url = f"/api/repositories/{repo.pk}/"
    detail = api_client.get(url).data["data"]
    assert detail["can_manage"] and not detail["can_delete"]
    assert api_client.delete(url).status_code == 403
    instance.refresh_from_db()
    task.refresh_from_db()
    assert (instance.source_project_id, task.comment) == (project.pk, "需要修订")
    # 相同审批历史在恢复原项目管理权限后不再被误判为维保资料。
    membership.role = "manager"
    membership.save(update_fields=["role"])
    assert api_client.get(url).data["data"]["can_delete"] is True


@pytest.mark.django_db
@pytest.mark.parametrize("first_readonly,existing_readonly,expected", [
    (True, False, 403), (False, True, 403), (False, False, 200),
])
def test_shared_sync_checks_entire_batch(api_client, user, developer_repository, project, first_readonly, existing_readonly, expected):
    from utils.provider.base import CommitInfo

    repo = developer_repository
    project.leader = None
    project.save(update_fields=["leader"])
    ProjectMember.objects.create(project=project, user=user, role="maintainer")
    other = Project.objects.create(code="OTHER", name="共享项目")
    ProjectMember.objects.create(project=other, user=user, role="viewer")
    component = ensure_repository_component(repo, project)
    component.sort_order = 0 if first_readonly else 2
    component.save(update_fields=["sort_order"])
    ensure_repository_component(repo, other)
    detail = api_client.get(f"/api/repositories/{repo.pk}/").data["data"]
    assert detail["can_sync_branches"]
    assert detail["can_sync_commits"] is (not first_readonly)
    existing = CommitRecord.objects.create(repository=repo, project=project if existing_readonly else other,
                                           commit_hash="existing", committed_at=timezone.now(),
                                           message="已复核提交", review_status="pass", review_reason="人工复核")
    with patch("apps.repository.services.get_provider") as provider:
        provider.return_value.list_commits.return_value = [
            CommitInfo(hash=sha, author="张三", author_email="", message="远端提交", committed_at=timezone.now())
            for sha in ["new", "existing"]
        ]
        response = api_client.post(f"/api/repositories/{repo.pk}/sync-commits/")
    assert response.status_code == expected, response.data
    repo.refresh_from_db()
    existing.refresh_from_db()
    if expected == 403:
        assert not repo.commits.filter(commit_hash="new").exists()
        assert (existing.project_id, existing.message, existing.review_reason) == (
            project.pk if existing_readonly else other.pk, "已复核提交", "人工复核",
        )
        assert repo.last_sync_at is None
    else:
        assert repo.commits.filter(commit_hash="new", project=other).exists()
        assert existing.message == "远端提交"
        assert repo.last_sync_at is not None


@pytest.mark.django_db
def test_readonly_branch_list_reads_without_writing_caches(api_client, developer_repository, user, project):
    from utils.provider.base import BranchInfo

    repo = developer_repository
    project.leader = None
    project.save(update_fields=["leader"])
    ProjectMember.objects.create(project=project, user=user, role="maintainer")
    ensure_repository_component(repo, project)
    now = timezone.now()
    with patch("apps.repository.services.get_provider") as provider:
        remote = provider.return_value
        remote.list_branches.return_value = [BranchInfo(name="main", is_default=True, last_commit_at=now)]
        response = api_client.get(f"/api/repositories/{repo.pk}/branches/")
        assert response.data["data"][0]["last_commit_at"] == now.isoformat()
        assert not repo.branches.exists()
        remote.list_tags.assert_not_called()


@pytest.mark.django_db
@pytest.mark.parametrize("linked", [False, True])
def test_maintainer_owner_cannot_write_repository(api_client, developer_repository, user, project, linked):
    """纯维保与在仓库关联项目仅任维保的兼任创建者，仍只能读取。"""
    project.leader = None
    project.save(update_fields=["leader"])
    ProjectMember.objects.create(project=project, user=user, role="maintainer")
    if linked:
        ensure_repository_component(developer_repository, project)
        other = Project.objects.create(code="OTHER", name="另一个项目")
        ProjectMember.objects.create(project=other, user=user, role="developer")
    url = f"/api/repositories/{developer_repository.pk}/"
    detail = api_client.get(url).data["data"]
    assert not any(detail[field] for field in (
        "can_test_connection", "can_sync_commits", "can_sync_branches", "can_manage", "can_delete",
    ))
    with patch("apps.repository.services.get_provider") as provider:
        for action in ("test", "sync-commits", "sync-branches", "delete-tag"):
            assert api_client.post(url + action + "/", {"tag_name": "temporary"}).status_code == 403
        provider.assert_not_called()
    assert api_client.patch(url, {"name": "改名"}).status_code == 403
    assert api_client.delete(url).status_code == 403


@pytest.mark.django_db
def test_repository_creator_cannot_see_hidden_project_metadata(api_client, user, project, repository):
    """仓库创建者退出项目后仍可见仓库，但不可看到该项目的任何关联元数据。"""
    ProjectMember.objects.filter(project=project, user=user).delete()

    response = api_client.get(f"/api/repositories/{repository.id}/")

    assert response.status_code == 200
    data = response.data["data"]
    assert data["project_count"] == 0
    assert data["used_by_projects"] == []


@pytest.mark.django_db
def test_repository_only_exposes_visible_project_associations(
    api_client, project, repository,
):
    """共享仓库只返回当前用户所属项目的关联信息。"""
    from apps.project.models import Project

    hidden_project = Project.objects.create(
        code="HIDDEN", name="隐藏项目", leader=None, status=1,
    )
    ProjectComponent.objects.create(
        project=hidden_project,
        repository=repository,
        component_code="hidden-component",
        display_name="隐藏组件",
        is_active=True,
    )

    response = api_client.get(f"/api/repositories/{repository.id}/")

    assert response.status_code == 200
    data = response.data["data"]
    assert data["project_count"] == 1
    assert {item["project_id"] for item in data["used_by_projects"]} == {
        str(project.id)
    }
    assert all(item["project_name"] != "隐藏项目" for item in data["used_by_projects"])


@pytest.mark.django_db
def test_project_member_can_see_linked_repository(project, repository):
    """项目成员可以看到该项目已关联的仓库。"""
    from apps.account.models import User

    member = User.objects.create_user(username="repo_member", password="pass")
    ProjectMember.objects.create(project=project, user=member, role="viewer")
    client = APIClient()
    client.force_authenticate(user=member)

    response = client.get("/api/repositories/")

    assert response.status_code == 200
    ids = {item["id"] for item in response.data["data"]["results"]}
    assert str(repository.id) in ids


@pytest.mark.django_db
def test_non_member_cannot_see_repository_created_by_other_user(repository):
    """非创建者且不属于关联项目的用户看不到仓库。"""
    from apps.account.models import User

    outsider = User.objects.create_user(username="repo_outsider", password="pass")
    client = APIClient()
    client.force_authenticate(user=outsider)

    response = client.get("/api/repositories/")

    assert response.status_code == 200
    ids = {item["id"] for item in response.data["data"]["results"]}
    assert str(repository.id) not in ids


@pytest.mark.django_db
def test_repository_manager_permission_does_not_bypass_visibility(repository):
    """repository.manage 只授予操作能力，不扩大仓库数据范围。"""
    from apps.account.models import Permission, Role, User, UserRole

    manager = User.objects.create_user(username="global_repo_manager", password="pass")
    permission = Permission.objects.create(
        name="管理仓库", code="repository.manage", module="repository"
    )
    role = Role.objects.create(name="仓库管理员", code="repository_manager")
    role.permissions.add(permission)
    UserRole.objects.create(user=manager, role=role)
    client = APIClient()
    client.force_authenticate(user=manager)

    response = client.get("/api/repositories/")

    assert response.status_code == 200
    ids = {item["id"] for item in response.data["data"]["results"]}
    assert str(repository.id) not in ids


@pytest.mark.django_db
def test_create_repository(api_client, user, project, credential):
    """测试创建仓库"""
    payload = {
        "project": str(project.id),
        "repo_type": "git",
        "vendor": "gitlab",
        "name": "前端仓库",
        "url": "https://gitlab.example.com/test/frontend.git",
        "external_identity": "test/frontend",
        "default_branch": "main",
        "credential": str(credential.id),
        "credential_mode": "project",
    }
    response = api_client.post("/api/repositories/", payload, format="json")
    assert response.status_code == 201, response.data
    assert response.data["code"] == 0
    assert response.data["data"]["name"] == "前端仓库"
    assert response.data["data"]["version_rule"] == default_version_rule()
    assert str(response.data["data"]["created_by"]) == str(user.id)
    from apps.workflow.models import WorkflowDefinition

    assert WorkflowDefinition.objects.filter(
        repository_id=response.data["data"]["id"], biz_type="release"
    ).count() == 3


@pytest.mark.django_db
def test_create_global_repository_without_project(user, credential):
    """全局仓库管理员可独立登记物理仓库，不自动绑定项目。"""
    user.is_superuser = True
    user.save(update_fields=["is_superuser"])
    client = APIClient()
    client.force_authenticate(user=user)

    response = client.post(
        "/api/repositories/",
        {
            "repo_type": "git",
            "vendor": "gitlab",
            "name": "共享中台仓库",
            "url": "https://gitlab.example.com/platform/core.git",
            "default_branch": "main",
            "credential": str(credential.id),
            "credential_mode": "personal",
        },
        format="json",
    )

    assert response.status_code == 201, response.data
    repository = Repository.objects.get(id=response.data["data"]["id"])
    assert repository.version_rule == default_version_rule()
    assert not ProjectComponent.objects.filter(repository=repository).exists()


@pytest.mark.django_db
def test_project_manager_cannot_create_unbound_global_repository(api_client, project, credential):
    """只有项目内权限的管理员不能绕过项目上下文维护全局仓库目录。"""
    response = api_client.post(
        "/api/repositories/",
        {
            "repo_type": "git",
            "vendor": "gitlab",
            "name": "越权共享仓库",
            "url": "https://gitlab.example.com/platform/forbidden.git",
            "default_branch": "main",
            "credential": str(credential.id),
            "credential_mode": "personal",
        },
        format="json",
    )

    assert response.status_code == 403
    assert not Repository.objects.filter(name="越权共享仓库").exists()


@pytest.mark.django_db
def test_update_version_rule_by_non_credential_owner(repository):
    """
    测试非凭证持有人（项目负责人）可修改仓库版本规则

    修改 version_rule 不触发凭证归属校验，软件负责人与项目负责人均可改
    """
    from apps.account.models import User
    from apps.project.models import ProjectMember

    # 另一个用户作为项目负责人，但不持有仓库绑定的凭证
    manager = User.objects.create_user(username="repo_mgr", password="pass", nickname="项目管理员")
    project = repository.project_components.get().project
    ProjectMember.objects.create(project=project, user=manager, role="manager")

    client = APIClient()
    client.force_authenticate(user=manager)
    response = client.patch(
        f"/api/repositories/{repository.id}/",
        {"version_rule": {"prefix": "VB", "major": 2, "minor": 0, "patch": 0, "with_date": False}},
        format="json",
    )
    assert response.status_code == 200
    repository.refresh_from_db()
    assert repository.version_rule["prefix"] == "VB"
    assert repository.version_rule["with_date"] is False


@pytest.mark.django_db
def test_create_repository_rejects_invalid_vendor(api_client, project, credential):
    """测试 Git 仓库拒绝 SVN vendor"""
    payload = {
        "project": str(project.id),
        "repo_type": "git",
        "vendor": "svn",
        "name": "错误仓库",
        "url": "https://gitlab.example.com/test/wrong.git",
        "external_identity": "test/wrong",
        "default_branch": "main",
        "credential": str(credential.id),
        "credential_mode": "project",
    }

    response = api_client.post("/api/repositories/", payload, format="json")

    assert response.status_code == 400
    assert "vendor" in response.data["data"]


@pytest.mark.django_db
def test_sync_commits(api_client, repository):
    """测试手动同步 commits"""
    fake_commit = type("CommitInfo", (), {
        "hash": "def456",
        "author": "李四",
        "author_email": "",
        "message": "变更类型：\n☑ 无配置项改动 □有配置项改动\n\n更新内容：\n1. A yyy",
        "committed_at": None,
    })()
    with patch("apps.repository.services.RepositoryService.list_commits", return_value=[fake_commit]):
        response = api_client.post(
            f"/api/repositories/{repository.id}/sync-commits/",
            {"branch": "develop"},
            format="json",
        )
    assert response.status_code == 200
    assert response.data["code"] == 0
    assert response.data["data"]["synced_count"] == 1
    assert CommitRecord.objects.filter(commit_hash="def456").exists()


@pytest.mark.django_db
def test_commit_review(api_client, commit):
    """测试提交复核"""
    response = api_client.post(
        f"/api/commits/{commit.id}/review/",
        {"review_status": "illegal", "reason": "测试标记"},
        format="json",
    )
    assert response.status_code == 200
    assert response.data["code"] == 0
    assert response.data["data"]["review_status"] == "illegal"


@pytest.mark.django_db
def test_commit_review_falls_back_to_repository_component(repository):
    """
    提交归属项目为空时，复核权限回退到仓库启用组件解析项目

    仓库先登记后关联项目的窗口期内同步的提交 project 为 NULL，
    此时项目测试人员应可正常复核（语义与仓库可见性一致）。
    """
    tester = User.objects.create_user(username="review-tester", password="pass")
    component = repository.project_components.get()
    ProjectMember.objects.create(project=component.project, user=tester, role="tester")
    null_commit = CommitRecord.objects.create(
        project=None,
        repository=repository,
        commit_hash="null-proj-001",
        author="张三",
        message="fix: 无归属提交",
        committed_at="2026-06-21T10:00:00+08:00",
        branch="develop",
    )
    client = APIClient()
    client.force_authenticate(user=tester)

    response = client.post(
        f"/api/commits/{null_commit.id}/review/",
        {"review_status": "warning", "reason": "回退解析"},
        format="json",
    )

    assert response.status_code == 200
    assert response.data["data"]["review_status"] == "warning"


@pytest.mark.django_db
def test_commit_review_fallback_still_denies_outsider(repository):
    """回退解析不扩大权限：非项目成员仍不可复核无归属提交"""
    outsider = User.objects.create_user(username="review-outsider", password="pass")
    null_commit = CommitRecord.objects.create(
        project=None,
        repository=repository,
        commit_hash="null-proj-002",
        author="李四",
        message="fix: 无归属提交",
        committed_at="2026-06-21T11:00:00+08:00",
        branch="develop",
    )
    client = APIClient()
    client.force_authenticate(user=outsider)

    response = client.post(
        f"/api/commits/{null_commit.id}/review/",
        {"review_status": "pass"},
        format="json",
    )

    # 列表查询集按仓库可见性过滤，外部人员拿不到对象（404）或被权限拦截（403）
    assert response.status_code in (403, 404)


@pytest.mark.django_db
def test_repository_commits_returns_data(api_client, repository, commit):
    """测试仓库详情 commits 接口返回该仓库的提交记录"""
    response = api_client.get(f"/api/repositories/{repository.id}/commits/")
    assert response.status_code == 200
    assert response.data["code"] == 0
    results = response.data["data"]["results"]
    assert len(results) == 1
    assert results[0]["commit_hash"] == commit.commit_hash


@pytest.mark.django_db
def test_repository_commits_filter_by_branch(api_client, repository, project):
    """测试仓库详情 commits 接口支持按分支筛选"""
    CommitRecord.objects.create(
        project=project,
        repository=repository,
        commit_hash="main-001",
        author="张三",
        message="feat: main",
        committed_at="2026-06-22T10:00:00+08:00",
        branch="main",
    )
    CommitRecord.objects.create(
        project=project,
        repository=repository,
        commit_hash="dev-001",
        author="李四",
        message="feat: dev",
        committed_at="2026-06-21T10:00:00+08:00",
        branch="develop",
    )
    response = api_client.get(f"/api/repositories/{repository.id}/commits/?branch=main")
    assert response.status_code == 200
    assert response.data["code"] == 0
    results = response.data["data"]["results"]
    assert len(results) == 1
    assert results[0]["commit_hash"] == "main-001"
    assert results[0]["branch"] == "main"


@pytest.mark.django_db
def test_unauthorized_access_other_project(api_client):
    """测试未参与项目时仓库列表为空"""
    # api_client 用户没有 project 2 的权限
    response = api_client.get("/api/repositories/")
    assert response.status_code == 200
    assert response.data["data"]["total"] == 0


@pytest.mark.django_db
def test_review_range_returns_audited_commits(api_client, repository):
    """测试按 Tag 区间拉取并审查提交（不落库）"""
    from datetime import datetime
    from unittest.mock import MagicMock

    from utils.provider.base import CommitInfo, TagInfo

    fake_tags = [
        TagInfo(name="v1.1.0", commit_hash="h2", created_at=datetime(2026, 6, 20, 12, 0, 0)),
        TagInfo(name="v1.0.0", commit_hash="h1", created_at=datetime(2026, 6, 10, 12, 0, 0)),
    ]
    fake_commits = [
        CommitInfo(
            hash="c1",
            author="张三",
            author_email="",
            message="变更类型：\n☑ 无配置项改动 □有配置项改动\n\n更新内容：\n1. A 新增功能",
            committed_at=datetime(2026, 6, 18, 10, 0, 0),
        ),
        CommitInfo(
            hash="c2",
            author="李四",
            author_email="",
            message="修复登录页样式问题",
            committed_at=datetime(2026, 6, 19, 10, 0, 0),
        ),
    ]
    mock_provider = MagicMock()
    mock_provider.list_tags.return_value = fake_tags
    mock_provider.compare_commits.return_value = fake_commits
    mock_provider.list_merge_requests.return_value = []

    with patch("apps.repository.services.get_provider", return_value=mock_provider):
        response = api_client.get(f"/api/repositories/{repository.id}/review-range/?tag=v1.1.0")

    assert response.status_code == 200
    assert response.data["code"] == 0
    data = response.data["data"]
    # 选 v1.1.0 时，base 应为上一个 tag v1.0.0
    assert data["base"] == "v1.0.0"
    assert data["head"] == "v1.1.0"
    commits = data["commits"]
    assert len(commits) == 2
    # 第一条合规
    assert commits[0]["review_status"] == "pass"
    # 第二条不合规（缺变更类型），归为非法
    assert commits[1]["review_status"] == "illegal"
    # 统计：pass=1, warning=1（illegal 计入 warning）
    assert data["stats"]["pass"] == 1
    assert data["stats"]["warning"] == 1


@pytest.mark.django_db
def test_review_range_latest_uses_branch_head(api_client, repository):
    """测试 tag=latest 时 base 为最新 tag、head 为默认分支"""
    from datetime import datetime
    from unittest.mock import MagicMock

    from utils.provider.base import TagInfo

    fake_tags = [
        TagInfo(name="v1.1.0", commit_hash="h2", created_at=datetime(2026, 6, 20, 12, 0, 0)),
        TagInfo(name="v1.0.0", commit_hash="h1", created_at=datetime(2026, 6, 10, 12, 0, 0)),
    ]
    mock_provider = MagicMock()
    mock_provider.list_tags.return_value = fake_tags
    mock_provider.compare_commits.return_value = []
    mock_provider.list_merge_requests.return_value = []

    with patch("apps.repository.services.get_provider", return_value=mock_provider):
        response = api_client.get(f"/api/repositories/{repository.id}/review-range/")

    assert response.status_code == 200
    data = response.data["data"]
    assert data["base"] == "v1.1.0"
    assert data["head"] == repository.default_branch


@pytest.mark.django_db
def test_review_range_explicit_base_head(api_client, repository):
    """测试显式指定 base/head 双 tag 区间"""
    from datetime import datetime
    from unittest.mock import MagicMock

    from utils.provider.base import CommitInfo, TagInfo

    fake_tags = [
        TagInfo(name="v1.2.0", commit_hash="h3", created_at=datetime(2026, 6, 25, 12, 0, 0)),
        TagInfo(name="v1.1.0", commit_hash="h2", created_at=datetime(2026, 6, 20, 12, 0, 0)),
        TagInfo(name="v1.0.0", commit_hash="h1", created_at=datetime(2026, 6, 10, 12, 0, 0)),
    ]
    fake_commits = [
        CommitInfo(
            hash="c1",
            author="张三",
            author_email="",
            message="变更类型：\n☑ 无配置项改动 □有配置项改动\n\n更新内容：\n1. A 新增功能",
            committed_at=datetime(2026, 6, 22, 10, 0, 0),
        ),
    ]
    mock_provider = MagicMock()
    mock_provider.list_tags.return_value = fake_tags
    mock_provider.compare_commits.return_value = fake_commits
    mock_provider.list_merge_requests.return_value = []

    with patch("apps.repository.services.get_provider", return_value=mock_provider):
        response = api_client.get(
            f"/api/repositories/{repository.id}/review-range/?base=v1.0.0&head=v1.2.0"
        )

    assert response.status_code == 200
    data = response.data["data"]
    assert data["base"] == "v1.0.0"
    assert data["head"] == "v1.2.0"
    assert len(data["commits"]) == 1


@pytest.mark.django_db
@pytest.mark.parametrize("failure,expected", [
    ("header", "GitLab 请求头格式无效，请检查凭证配置"),
    ("transport", "GitLab 连接失败，请检查服务地址和网络"),
    ("unexpected", "仓库连接测试异常，请检查凭证与服务配置"),
])
def test_connection_failure_excludes_private_details(api_client, repository, failure, expected):
    """其他项目开发者测试连接时，受控提示同时作用于响应和审计。"""
    from requests.exceptions import ConnectionError, InvalidHeader

    from apps.system.models import OperationLog

    project = repository.project_components.get().project
    peer = User.objects.create_user(username="connection-reader")
    ProjectMember.objects.create(project=project, user=peer, role="developer")
    api_client.force_authenticate(peer)
    marker = "仅用于测试的私有内容"
    errors = {"header": InvalidHeader, "transport": ConnectionError, "unexpected": ValueError}
    with patch("requests.Session.request", side_effect=errors[failure](marker)):
        response = api_client.post(f"/api/repositories/{repository.pk}/test/")
    assert response.status_code == 200
    assert response.data["data"] == {"connected": False, "detail": expected}
    log = OperationLog.objects.get(action="连接测试", resource_id=str(repository.pk))
    assert log.detail["error"] == expected
    assert marker not in str(log.detail)
    repository.refresh_from_db()
    assert repository.health_status == "unhealthy"


@pytest.mark.django_db
def test_connection_timeout_is_reported_and_persisted(api_client, developer_repository):
    from requests import ReadTimeout

    repo = developer_repository
    Repository.objects.filter(pk=repo.pk).update(health_status="healthy")
    url = f"/api/repositories/{repo.pk}/"
    with patch("requests.Session.request", side_effect=ReadTimeout()) as upstream:
        response = api_client.post(url + "test/")
    assert response.status_code == 200
    assert response.data["data"] == {"connected": False, "detail": "GitLab 请求超时"}
    upstream.assert_called_once()
    assert api_client.get(url).data["data"]["health_status"] == "unhealthy"


@pytest.mark.django_db
def test_test_connection_success_logs_operation_log(api_client, repository):
    """连接测试成功时写入 success 操作日志"""
    from unittest.mock import MagicMock

    from apps.system.models import OperationLog

    mock_provider = MagicMock()
    mock_provider.test_connection.return_value = True

    with patch("apps.repository.services.get_provider", return_value=mock_provider):
        response = api_client.post(f"/api/repositories/{repository.id}/test/")

    assert response.status_code == 200
    assert response.data["code"] == 0
    assert response.data["data"]["connected"] is True

    log = OperationLog.objects.filter(
        module="代码仓库", action="连接测试", resource_id=str(repository.id)
    ).first()
    assert log is not None
    assert log.result == "success"
    assert repository.name in log.description


@pytest.mark.django_db
def test_changes_preview_uses_release_type_baseline(api_client, repository):
    """changes-preview 按 release_type 参数取对应类型的最新 tag 作为基线"""
    from datetime import datetime
    from unittest.mock import MagicMock

    from django.core.cache import cache

    from utils.provider.base import CommitInfo, TagInfo

    repository.version_rule = {
        "prefix": "VA", "major": 1, "minor": 0, "patch": 0,
        "suffixes": {"rc": "rc", "beta": "beta"},
    }
    repository.save(update_fields=["version_rule"])
    # tag 列表走短缓存，先清理避免其他测试残留
    cache.clear()

    af_msg = "变更类型：\n☑ 无配置项改动\n\n更新内容：\n1. A 新增功能"
    fake_tags = [
        TagInfo(name="VA.1.0.0_20260101", commit_hash="formalhash",
                created_at=datetime(2026, 1, 1, tzinfo=UTC)),
        TagInfo(name="VA.1.0.5-rc_20260601", commit_hash="rchash",
                created_at=datetime(2026, 6, 1, tzinfo=UTC)),
    ]
    fake_commits = [
        CommitInfo(hash="new1", author="张三", author_email="", message=af_msg,
                   committed_at=datetime(2026, 6, 20, tzinfo=UTC)),
        CommitInfo(hash="rchash", author="李四", author_email="", message=af_msg,
                   committed_at=datetime(2026, 6, 1, tzinfo=UTC)),
    ]
    mock_provider = MagicMock()
    mock_provider.server_url = "https://gitlab.example.com"
    mock_provider.list_tags.return_value = fake_tags
    mock_provider.list_commits.return_value = fake_commits
    mock_provider.list_merge_requests.return_value = []

    with patch("apps.release.services.ReleaseService._get_provider", return_value=mock_provider):
        resp_formal = api_client.get(
            f"/api/repositories/{repository.id}/changes-preview/?branch=develop"
        )
        resp_rc = api_client.get(
            f"/api/repositories/{repository.id}/changes-preview/?branch=develop&release_type=rc"
        )

    assert resp_formal.status_code == 200
    assert resp_formal.data["code"] == 0
    # 默认 formal：以最新正式 tag 为基线
    assert resp_formal.data["data"]["last_tag"] == "VA.1.0.0_20260101"
    assert resp_rc.status_code == 200
    # rc：以最新 -rc tag 为基线，且只包含 rchash 之后的提交
    assert resp_rc.data["data"]["last_tag"] == "VA.1.0.5-rc_20260601"
    rc_hashes = [c["hash"] for c in resp_rc.data["data"]["commits"]]
    assert "new1" in rc_hashes
    assert "rchash" not in rc_hashes


@pytest.mark.django_db
def test_changes_preview_rejects_invalid_release_type(api_client, repository):
    """changes-preview 拒绝非法 release_type 参数"""
    response = api_client.get(
        f"/api/repositories/{repository.id}/changes-preview/?branch=develop&release_type=alpha"
    )
    assert response.status_code == 400
    assert response.data["code"] == 40001


@pytest.mark.django_db
def test_test_connection_failure_logs_operation_log(api_client, repository):
    """连接测试失败（token 过期等）时写入 failure 操作日志并记录错误原因与诊断信息"""
    from unittest.mock import MagicMock

    from apps.system.models import OperationLog
    from utils.provider.exceptions import AuthenticationError

    mock_provider = MagicMock()
    exc = AuthenticationError("GitLab Token 无效或已过期")
    exc.diagnostic = {
        "url": "https://gitlab.example.com/api/v4/user",
        "token_preview": "glpa...test",
        "status_code": 401,
        "response_body": '{"message":"401 Unauthorized"}',
    }
    mock_provider.test_connection.side_effect = exc

    with patch("apps.repository.services.get_provider", return_value=mock_provider):
        response = api_client.post(f"/api/repositories/{repository.id}/test/")

    assert response.status_code == 200
    assert response.data["data"]["connected"] is False
    assert "过期" in response.data["data"]["detail"]

    log = OperationLog.objects.filter(
        module="代码仓库", action="连接测试", resource_id=str(repository.id)
    ).first()
    assert log is not None
    assert log.result == "failure"
    assert "失败" in log.description
    assert log.detail.get("error") == "GitLab Token 无效或已过期"
    assert log.detail["diagnostic"]["status_code"] == 401
    assert log.detail["diagnostic"]["token_preview"] == "glpa...test"


@pytest.mark.django_db
def test_auditor_cannot_see_non_member_project_commits(repository, commit):
    """审查员不是项目成员时，不能看到该项目仓库的提交记录。"""
    from apps.account.models import Permission, Role, User, UserRole

    auditor = User.objects.create_user(username="auditor", password="pass", nickname="审查员")
    perm, _ = Permission.objects.get_or_create(
        code="release.audit",
        defaults={"name": "审批发布", "module": "release"},
    )
    role = Role.objects.create(name="审查员", code="auditor_role")
    role.permissions.add(perm)
    UserRole.objects.create(user=auditor, role=role)

    client = APIClient()
    client.force_authenticate(user=auditor)
    response = client.get("/api/commits/")

    assert response.status_code == 200
    hashes = [c["commit_hash"] for c in response.data["data"]["results"]]
    assert commit.commit_hash not in hashes


@pytest.mark.django_db
def test_delete_tag_success(api_client, repository):
    """删除标签：调用远端删除并清理本地 RepositoryTag 缓存"""
    from unittest.mock import MagicMock

    from apps.repository.models import RepositoryTag

    RepositoryTag.objects.create(repository=repository, name="VA.1.0.0", commit_hash="abc123")
    mock_provider = MagicMock()
    with patch("apps.repository.services.get_provider", return_value=mock_provider):
        response = api_client.post(
            f"/api/repositories/{repository.id}/delete-tag/",
            {"tag_name": "VA.1.0.0"},
            format="json",
        )

    assert response.status_code == 200
    assert response.data["code"] == 0
    assert response.data["data"]["remote_deleted"] is True
    mock_provider.delete_tag.assert_called_once_with("test/backend", "VA.1.0.0")
    assert not RepositoryTag.objects.filter(repository=repository, name="VA.1.0.0").exists()


@pytest.mark.django_db
def test_delete_tag_tolerates_missing_remote_tag(api_client, repository):
    """远端 tag 已不存在时幂等成功并标记 remote_deleted=False"""
    from unittest.mock import MagicMock

    from utils.provider.exceptions import NotFoundError

    mock_provider = MagicMock()
    mock_provider.delete_tag.side_effect = NotFoundError("tag 不存在")
    with patch("apps.repository.services.get_provider", return_value=mock_provider):
        response = api_client.post(
            f"/api/repositories/{repository.id}/delete-tag/",
            {"tag_name": "VA.1.0.0"},
            format="json",
        )

    assert response.status_code == 200
    assert response.data["data"]["remote_deleted"] is False


@pytest.mark.django_db
def test_delete_tag_requires_tag_name(api_client, repository):
    """缺少 tag_name 时返回参数错误"""
    response = api_client.post(
        f"/api/repositories/{repository.id}/delete-tag/",
        {},
        format="json",
    )

    assert response.data["code"] == 40001


@pytest.mark.django_db
def test_delete_tag_rejects_svn_repository(api_client, project, credential):
    """SVN 仓库不支持标签删除"""
    from apps.project.services import ensure_repository_component
    from apps.repository.models import Repository

    svn_repo = Repository.objects.create(
        repo_type="svn",
        vendor="svn",
        name="SVN 仓库",
        url="svn://svn.example.com/repo",
        external_identity="repo",
        credential=credential,
        credential_mode="project",
    )
    ensure_repository_component(svn_repo, project)
    response = api_client.post(
        f"/api/repositories/{svn_repo.id}/delete-tag/",
        {"tag_name": "v1.0.0"},
        format="json",
    )

    assert response.data["code"] == 40001


@pytest.mark.django_db
def test_delete_tag_forbidden_for_non_manager(repository):
    """非项目管理员（开发人员）不允许删除标签"""
    from apps.account.models import User
    from apps.project.models import ProjectMember

    developer = User.objects.create_user(username="dev", password="pass", nickname="开发")
    project = repository.project_components.get().project
    ProjectMember.objects.create(project=project, user=developer, role="developer")
    client = APIClient()
    client.force_authenticate(user=developer)

    response = client.post(
        f"/api/repositories/{repository.id}/delete-tag/",
        {"tag_name": "VA.1.0.0"},
        format="json",
    )

    assert response.status_code == 403
