"""归档目录冒烟使用隔离 Git 仓库的真实 ZIP，GitLab 传输仅连接本机。"""
import hashlib
import secrets
import subprocess
import uuid

from django.http import HttpResponse
from django.urls import path

from apps.account.models import ArchiveAdminGrant, Role, User
from apps.credential.models import Credential
from apps.project.models import Project, ProjectComponent, ProjectMember
from apps.release.models import OaArchiveApplication, ReleaseRecord
from apps.repository.models import Repository


def create_catalog_sample(runtime, password, port):
    directory = runtime / "catalog-git"
    directory.mkdir()

    def git(*args):
        return subprocess.check_output(["git", "-C", str(directory), *args])

    git("init", "--quiet")
    for name in ("client", "server"):
        (directory / name).mkdir()
        (directory / name / "main.txt").write_text(name, encoding="utf-8")
    git("add", "client", "server")
    git("update-index", "--add", "--cacheinfo", "160000," + "a" * 40 + ",common")
    git("-c", "user.name=smoke", "-c", "user.email=smoke@example.invalid", "commit", "-qm", "样本")
    sha = git("rev-parse", "HEAD").decode().strip()
    archive = git("archive", "--format=zip", sha)
    token = secrets.token_urlsafe(24)

    owner = User.objects.create_user(username="smoke_archive_owner")
    actor = User.objects.create_user(username="smoke_archive_admin", password=password)
    fellow = User.objects.create_superuser(username="catalog_fellow_super", password=password)
    ArchiveAdminGrant.objects.create(user=actor)
    Role.objects.get_or_create(code="developer", defaults={"name": "开发人员"})
    project = Project.objects.create(code="CATALOG", name="归档目录样本项目")
    ProjectMember.objects.create(project=project, user=owner, role="manager")
    credential = Credential.objects.create(owner=owner, name="目录样本凭证", cred_type="gitlab_token")
    credential.set_data({"token": token})
    credential.save()
    repo = Repository.objects.create(name="主仓库", repo_type="git", vendor="gitlab", created_by=owner,
                                     credential=credential, external_identity="smoke/catalog",
                                     url=f"http://127.0.0.1:{port}/smoke/catalog.git")
    ProjectComponent.objects.create(project=project, repository=repo, component_code="client",
                                    display_name="客户端", source_subdir="client")
    for version, commit in (("V1.2.3", sha), ("V0.9.0", "f" * 40)):
        release = ReleaseRecord.objects.create(
            project=project, repository=repo, publisher=owner, version=version, tag_name=version,
            git_hash=commit, branch="main", release_type="formal", status="released",
            release_doc="# 交付说明\n\n| 模块 | 说明 |\n| --- | --- |\n| 客户端 | **验证完成** |\n\n说明末尾",
        )
        OaArchiveApplication.objects.create(
            submission_id=uuid.uuid4(), release=release, protected_release=release, status="success",
            form={"soft_name": "归档目录样本", "sn_code": "0" * 40}, operator_snapshot={"username": owner.username},
            source={"release_id": str(release.pk), "project_id": str(project.pk), "repository_id": str(repo.pk),
                    "git_hash": commit}, soft_number="SOFT-124", artifact_path=".",
        )

    def serve(request):
        if request.headers.get("PRIVATE-TOKEN") != token:
            return HttpResponse(status=403)
        if request.GET.get("sha") != sha:
            return HttpResponse(status=404)
        return HttpResponse(archive, content_type="application/zip")

    return ({"username": actor.username, "fellow": fellow.username, "sha": sha, "digest": hashlib.sha256(archive).hexdigest()},
            path("api/v4/projects/smoke/catalog/repository/archive.zip", serve))
