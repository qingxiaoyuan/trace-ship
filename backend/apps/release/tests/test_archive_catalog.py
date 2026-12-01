"""归档管理员的授权、建单依据和源码交付均从公开 REST 入口验证。"""
import io
import uuid
import zipfile

import pytest
from rest_framework.test import APIClient

from apps.account.models import ArchiveAdminGrant, Permission, Role, User, UserRole
from apps.credential.models import CredentialUsageLog
from apps.project.models import ProjectMember
from apps.release.models import OaArchiveApplication
from apps.release.tests.test_oa_archive import archive_case as archive_case
from apps.release.tests.test_oa_archive_directory import prepare_directory
from apps.release.tests.test_oa_archive_submission import oa_http as oa_http
from apps.release.tests.test_oa_archive_svn import send_file
from apps.system.models import OperationLog
from utils.provider.gitlab import GitLabProvider

pytestmark = pytest.mark.django_db
CATALOG = "/api/releases/oa-archives/"


def application(release, status):
    return OaArchiveApplication.objects.create(
        release=release, submission_id=uuid.uuid4(), status=status, artifact_path=".",
        form={"soft_name": "归档软件", "sn_code": "e" * 40}, operator_snapshot={"username": "申请人"},
        source={"release_id": str(release.pk), "project_id": str(release.project_id),
                "repository_id": str(release.repository_id), "git_hash": release.git_hash},
    )


def client_for(user):
    client = APIClient()
    client.force_authenticate(User.objects.get(pk=user.pk))
    return client


def test_仅超管可管理归档身份_普通角色管理不授予归档访问():
    admin = User.objects.create_superuser(username="super")
    manager = User.objects.create_user(username="manager")
    target = User.objects.create_user(username="archivist")
    role = Role.objects.create(name="归档管理员", code="archive_admin")
    role.permissions.add(Permission.objects.get_or_create(code="system.user", defaults={"name": "用户管理"})[0])
    UserRole.objects.create(user=manager, role=role)
    path = f"/api/account/users/{target.pk}/"
    manager_client = client_for(manager)
    assert manager_client.get(CATALOG).status_code == 403
    assert manager_client.patch(path, {"is_archive_admin": True}, format="json").status_code == 400
    assert manager_client.post("/api/account/users/", {"username": "new", "password": "fake",
                                                      "is_archive_admin": True}, format="json").status_code == 400
    super_client = client_for(admin)
    granted = super_client.patch(path, {"is_archive_admin": True}, format="json")
    assert granted.status_code == 200 and granted.data["data"]["is_archive_admin"] is True
    assert client_for(target).get("/api/auth/user-info/").data["data"]["is_archive_admin"] is True
    menus = client_for(target).get("/api/auth/menus/").data["data"]
    assert [row["name"] for row in menus if row["path"] == "/oa-archives"] == ["归档管理员看板"]
    assert manager_client.patch(path, {"is_archive_admin": False}, format="json").status_code == 400
    assert manager_client.patch(path, {"nickname": "其他角色照常维护", "role_ids": []}, format="json").status_code == 200
    assert super_client.put(path, {"username": target.username, "nickname": "表单未填写归档身份"}).status_code == 200
    assert manager_client.delete(path).status_code == 403
    assert client_for(target).get(CATALOG).status_code == 200
    revoked = super_client.patch(path, {"is_archive_admin": False}, format="json")
    assert revoked.status_code == 200 and revoked.data["data"]["is_archive_admin"] is False
    assert client_for(target).get(CATALOG).status_code == 403


def test_按发布聚合且必须至少成功建单一次(archive_case):
    _, release, _ = archive_case
    actor = User.objects.create_user(username="archivist")
    ArchiveAdminGrant.objects.create(user=actor)
    client = client_for(actor)
    item = CATALOG + str(release.pk) + "/"
    for status in ("failure", "sending", "unknown"):
        application(release, status)
    assert client.get(CATALOG).data["data"]["total"] == 0
    assert client.get(item).status_code == client.get(item + "source/").status_code == 404
    application(release, "success")
    application(release, "success")
    application(release, "failure")
    page = client.get(CATALOG).data["data"]
    assert page["total"] == 1 and page["results"][0]["software_name"] == "归档软件"
    assert page["results"][0]["git_hash"] == release.git_hash
    detail = client.get(item).data["data"]
    assert detail["applications"][0]["status"] == "failure"
    assert len(detail["applications"]) == 6 and detail["release_doc"] == release.release_doc
    assert client.get(f"/api/releases/{release.pk}/").status_code == 404
    assert client.get(f"/api/releases/{release.pk}/oa-archive/records/").status_code == 404
    release.release_type = "rc"
    release.save(update_fields=["release_type"])
    assert client.get(item).status_code == 404


def test_下载固定提交_实际借用凭证_维保兼任_撤权与失败(archive_case, oa_http, monkeypatch, settings):
    publisher, release, task = archive_case
    prepared = prepare_directory(publisher, release, task).data["data"]
    form = {**prepared["form"], "sn_code": "e" * 40}
    submitted = send_file(publisher, release, prepared["selection"], form)
    assert submitted.status_code == 201, submitted.data
    record = release.oa_applications.get(status="success")
    actor = User.objects.create_user(username="archivist")
    ArchiveAdminGrant.objects.create(user=actor)
    ProjectMember.objects.create(project=release.project, user=actor, role="maintainer")
    client = client_for(actor)
    path = CATALOG + str(release.pk) + "/source/"
    assert client.get(CATALOG).data["data"]["results"][0]["id"] == str(release.pk)
    assert client.get(CATALOG + str(release.pk) + "/").data["data"]["applications"][0]["id"] == str(record.pk)

    def write_zip(provider, identity, commit, destination):
        assert identity == release.repository.external_identity
        assert commit == release.git_hash and commit != record.form["sn_code"]
        with zipfile.ZipFile(destination, "w") as archive:
            archive.writestr("client/file", b"client")
            archive.writestr("server/file", b"server")
        destination.seek(0)

    monkeypatch.setattr(GitLabProvider, "write_source_zip", write_zip)
    response = client.get(path)
    assert response.status_code == 200 and response["Content-Type"] == "application/zip"
    with zipfile.ZipFile(io.BytesIO(b"".join(response.streaming_content))) as archive:
        assert archive.namelist() == ["client/file", "server/file"]
    assert CredentialUsageLog.objects.filter(actor=actor, repository=release.repository, project=release.project).exists()
    assert OperationLog.objects.get(action="archive_source").detail["git_hash"] == release.git_hash
    assert client.get(f"/api/releases/{release.pk}/export-md/").status_code == 403
    settings.DOWNLOAD_ALLOWED_CIDRS = "192.0.2.0/24"
    assert client.get(path).status_code == 403
    settings.DOWNLOAD_ALLOWED_CIDRS = None
    record.source["git_hash"] = "d" * 40
    record.save()
    assert client.get(path).status_code == 409
    record.source["git_hash"] = release.git_hash
    record.save()
    release.repository.credential.is_active = False
    release.repository.credential.save(update_fields=["is_active"])
    assert client.get(path).status_code == 409
    credential = release.repository.credential
    credential.is_active = True
    credential.encrypted_data = "损坏的凭证"
    credential.save(update_fields=["is_active", "encrypted_data"])
    invalid = client.get(path)
    assert invalid.status_code == 409 and "仓库凭证无法解析" in invalid.data["message"]
    assert OperationLog.objects.filter(action="archive_source", result="failure").count() == 3
    ArchiveAdminGrant.objects.filter(user=actor).delete()
    assert client_for(actor).get(path).status_code == 403


def test_后台准备后按账号网段及现行授权领取并清理(archive_case, monkeypatch, settings):
    import os
    import time
    from pathlib import Path

    from apps.release import archive_source
    from apps.release.tasks import prepare_archive_source

    _, release, _ = archive_case
    application(release, "success")
    actor = User.objects.create_user(username="archive-reader")
    ArchiveAdminGrant.objects.create(user=actor)
    path = CATALOG + str(release.pk) + "/source/"
    queued = []
    monkeypatch.setattr(prepare_archive_source, "delay", queued.append)

    def write_zip(provider, identity, commit, destination):
        with zipfile.ZipFile(destination, "w") as archive:
            archive.writestr("main.txt", "固定版本")

    monkeypatch.setattr(GitLabProvider, "write_source_zip", write_zip)
    client = client_for(actor)
    first = client.get(path)
    assert first.status_code == 202 and first["Retry-After"] == "2"
    params = first.data["data"]
    assert client.get(path, params).status_code == 202
    assert queued == [params["ticket"]]
    assert client_for(User.objects.create_superuser(username="other-admin")).get(path, params).status_code == 403
    archive_source.prepare_download(queued[0])
    settings.DOWNLOAD_ALLOWED_CIDRS = "192.0.2.0/24"
    assert client.get(path, params).status_code == 403
    settings.DOWNLOAD_ALLOWED_CIDRS = None
    ArchiveAdminGrant.objects.filter(user=actor).delete()
    assert client_for(actor).get(path, params).status_code == 403
    ArchiveAdminGrant.objects.create(user=actor)
    credential = release.repository.credential
    credential.is_active = False
    credential.save(update_fields=["is_active"])
    assert client_for(actor).get(path, params).status_code == 409
    credential.is_active = True
    credential.save(update_fields=["is_active"])
    result = client_for(actor).get(path, params)
    assert result.status_code == 200
    with zipfile.ZipFile(io.BytesIO(b"".join(result.streaming_content))) as archive:
        assert archive.namelist() == ["main.txt"]
    result.close()
    ready = next(Path(settings.PACKAGE_WORKSPACE_ROOT).glob(".oa-archive-downloads/*/source.zip"))
    past = time.time() - archive_source.READY_LIFETIME - 1
    os.utime(ready, (past, past))
    assert client.get(path, params).status_code == 409
    archive_source.cleanup_downloads()
    assert not ready.parent.exists()
    assert client.get(path, params).status_code == 409

    blocked_root = Path(settings.PACKAGE_WORKSPACE_ROOT) / "普通文件"
    blocked_root.touch()
    settings.PACKAGE_WORKSPACE_ROOT = str(blocked_root)
    unavailable = client.get(path)
    assert unavailable.status_code == 409
    assert "无法创建归档源码临时目录" in unavailable.data["message"]
