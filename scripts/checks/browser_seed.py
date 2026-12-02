"""真实浏览器冒烟的隔离数据与服务；不读取开发数据库，不执行打包。"""

import argparse
import hashlib
import json
import os
import secrets
import sys
import time
import uuid
from datetime import timedelta
from pathlib import Path
from types import SimpleNamespace

from backend import git_value


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runtime", type=Path, required=True)
    parser.add_argument("--port", type=int, required=True)
    args = parser.parse_args()
    runtime = args.runtime.resolve(strict=True)
    if not (runtime / ".browser-smoke").is_file():
        raise RuntimeError("只允许使用入口创建的独立冒烟目录")
    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "backend"))
    os.environ["DJANGO_SETTINGS_MODULE"] = "config.settings.test"
    from django.conf import settings

    settings.DATABASES["default"]["NAME"] = str(runtime / "browser.sqlite3")
    settings.SECRET_KEY = secrets.token_urlsafe(48)
    settings.ALLOWED_HOSTS = ["127.0.0.1"]
    settings.DOWNLOAD_ALLOWED_CIDRS = "127.0.0.1/32"
    settings.DOWNLOAD_POLICY_ADMIN_CIDRS = None
    settings.DOWNLOAD_TRUSTED_PROXY_CIDRS = ""
    settings.PACKAGE_WORKSPACE_ROOT = str(runtime / "workspaces")
    settings.MEDIA_ROOT = str(runtime / "media")
    settings.ROOT_URLCONF = __name__
    import django

    django.setup()
    from django.core.management import call_command
    from django.http import JsonResponse
    from django.urls import include, path
    from django.utils import timezone

    from apps.account.models import User
    from apps.credential.models import Credential
    from apps.package.models import PackageConfig, PackageTask
    from apps.package.services import PackageService
    from apps.project.models import Project, ProjectComponent, ProjectMember
    from apps.release.models import ReleaseRecord
    from apps.release.services import ReleaseDocGenerator, ReleaseService
    from apps.repository.models import Repository, RepositoryBranch
    from apps.repository.serializers import RepositorySerializer
    from apps.workflow.models import WorkflowDefinition
    from utils.provider.base import CommitInfo, TagInfo

    # 随机握手标识保证入口不会误用某个既有业务服务。
    global urlpatterns
    # 独立仓库的 GitLab 读取仅访问本次回环服务；慢响应覆盖真实读取超时。
    slow_token = secrets.token_urlsafe(24)

    def gitlab_user(request):
        if request.headers.get("PRIVATE-TOKEN") == slow_token:
            time.sleep(12)
        return JsonResponse({"username": "smoke_developer"})

    urlpatterns = [
        path("api/v4/user", gitlab_user),
        path("api/v4/projects/smoke/owned/repository/commits", lambda request: JsonResponse([{
            "id": "d" * 40, "author_name": "冒烟开发者", "message": "同步录入人的独立仓库",
            "committed_date": "2026-11-30T00:00:00Z",
        }], safe=False)),
        path(
            "__browser_smoke__/" + os.environ["SMOKE_RUN_ID"],
            lambda request: JsonResponse({"run": os.environ["SMOKE_RUN_ID"]}),
        ),
        path("", include("config.urls")),
    ]
    call_command("migrate", verbosity=0)
    password = secrets.token_urlsafe(24)
    owner = User.objects.create_user(username="smoke_owner", password=password, nickname="冒烟管理员")
    reader = User.objects.create_user(username="smoke_maintainer", password=password, nickname="冒烟维保")
    project = Project.objects.create(name="隔离冒烟项目_用于手机窄屏完整阅读的超长项目名称", code="SMOKE", leader=owner, status=1)
    ProjectMember.objects.create(project=project, user=owner, role="manager")
    ProjectMember.objects.create(project=project, user=reader, role="maintainer")
    review_owner = User.objects.create_user(username="smoke_reviewer", password=password, nickname="冒烟审批人")
    ProjectMember.objects.create(project=project, user=review_owner, role="manager")
    repository = Repository.objects.create(
        name="虚构交付仓库",
        repo_type="git",
        vendor="gitlab",
        url="https://example.invalid/smoke/software.git",
        external_identity="smoke/software",
        created_by=owner,
        default_branch="main",
    )
    component = ProjectComponent.objects.create(
        project=project, repository=repository, component_code="software", display_name="冒烟软件_用于手机树形筛选的超长软件名称"
    )
    RepositoryBranch.objects.create(
        repository=repository, name="main", is_default=True, last_commit_hash="a" * 40,
        last_commit_at=timezone.now(),
    )
    WorkflowDefinition.objects.create(
        repository=repository, project=project, name="冒烟正式发布流程", release_type="formal",
        node_config=[{
            "node_id": f"approval_{index}", "node_name": f"第 {index} 轮审批", "mode": "any",
            "approvers": [{"type": "user", "user_id": str(review_owner.id if index == 2 else owner.id)}],
        } for index in range(1, 4)],
    )
    WorkflowDefinition.objects.create(repository=repository, project=project, name="Beta 直接发布", release_type="beta", node_config=[])
    manual_additions = (
        "# 手机完整阅读验收\n\n表格外首段：在生产生成说明后追加的合法手动编辑边界样本。\n\n"
        "| 项目 | 内容 |\n| --- | --- |\n"
        "| 软件名称 | 冒烟软件 \\| 多模块 |\n"
        "| 更新说明 | 第一行<br>**重要更新**与[安全链接](https://example.invalid/help) |\n"
        "| 额外字段 | 原始额外字段必须保留 |\n\n"
        "<br>**换行后强调**\n\n"
        "`<br><script>字面代码</script>`\n\n"
        "```html\n<br><img src=x onerror=alert(1)>\n```\n\n"
        "[危险链接](javascript:alert(1))\n<script>window.smokeUnsafe=true</script>\n"
        "<img src=x onerror=alert(1)>\n\n"
        "| 长字段一 | 长字段二 | 长字段三 | 长字段四 |\n| --- | --- | --- | --- |\n"
        "| " + "甲" * 70 + " | " + "乙" * 70 + " | " + "丙" * 70 + " | 表格末列完整 |\n\n"
        + "\n\n".join(f"阅读段落{line:02d}：" + "本段验证长文档信息完整与底部导航安全留白。" * 5 for line in range(1, 21))
        + "\n\n长文档结尾：全部发布说明完整可读。\n\n"
        "[mr]: https://example.invalid/mr/44 \"关联说明\"\n\n"
        "[^config]: 配置脚注定义不应吞掉字段内的缩进代码\n\n"
        "<br>\n```text\n末尾代码示例"
    )
    generated_fields = {
        "updates": [{"type": "A", "content": "支持 A | B"}, {"type": "F", "content": "修复终端故障"}],
        "has_config_changes": True,
        "config_change_doc": (
            "    smoke_config --check\n    smoke_config --verify\n\n[配置引用][mr]\n\n"
            "```text\n配置代码示例\n```"
        ),
        "related_changes": [{"key": "依赖软件", "value": "runtime | stable"}],
        "impact_other": True, "impact_desc": "\n**首尾空行说明**\n\n<br>\n[关联 MR][mr]\n",
        "self_test_passed": True, "retest_passed": True,
    }
    release = ReleaseRecord.objects.create(
        project=project,
        repository=repository,
        publisher=owner,
        version="VA.39.1.0",
        tag_name="VA.39.1.0_smoke",
        branch="main",
        release_type="formal",
        status="released",
        released_at=timezone.now(),
        git_hash="1" * 40,
        **generated_fields,
    )
    reading_releases = [release]
    for number in range(2, 15):
        reading_releases.append(ReleaseRecord.objects.create(
            project=project, repository=repository, publisher=owner,
            version=f"VA.39.1.{number}", tag_name=f"VA.39.1.{number}_smoke",
            branch="main", release_type="formal", status="released", git_hash="1" * 40,
            released_at=timezone.now() - timedelta(minutes=number), **generated_fields,
        ))
    generated_documents = []
    for item in reading_releases:
        # 保留业务生成器原始输出，再追加合法手动编辑内容，不预处理物理续行或转义。
        generated = ReleaseDocGenerator._build_markdown_doc(item)
        item.release_doc = generated + "\n\n" + manual_additions
        item.save(update_fields=["release_doc"])
        generated_documents.append({
            "release_id": str(item.id), "version": item.version, "tag_name": item.tag_name,
            "git_hash": item.git_hash, "publisher": item.publisher.nickname,
            "fields": generated_fields, "markdown": generated,
            "sha256": hashlib.sha256(generated.encode("utf-8")).hexdigest(),
        })
    # 只替换外部任务投递边界；HTTP、权限、任务创建与操作日志均运行生产实现。
    # 隔离样本使用 example.invalid，入口绝不执行真实构建或访问远端仓库。
    dispatch_receipts = runtime / "dispatch.jsonl"

    def record_dispatch(task: PackageTask) -> None:
        with dispatch_receipts.open("a", encoding="utf-8") as receipt:
            receipt.write(json.dumps({"task_id": str(task.id)}) + "\n")

    PackageService.dispatch_task = staticmethod(record_dispatch)

    sample_tags = []

    class SampleRepository:
        """固定远端 Tag / 提交样本，发布与审批业务仍走生产实现。"""

        def list_tags(self, repo_identity: str) -> list[TagInfo]:
            if repo_identity == "oa/software":
                return [TagInfo(name="VA.88.1.0_oa", commit_hash="8" * 40)]
            if repo_identity != repository.external_identity:
                raise RuntimeError("冒烟样本禁止查询其他仓库")
            return sample_tags + [TagInfo(name=item.tag_name, commit_hash=item.git_hash) for item in reading_releases] + [
                TagInfo(name="V.5.2.39", commit_hash="2" * 40),
                TagInfo(name="V.5.2.38", commit_hash="1" * 40),
            ]

        def create_tag(self, repo_identity: str, tag_name: str, commit_hash: str, message: str = ""):
            if repo_identity != repository.external_identity or commit_hash != "a" * 40:
                raise RuntimeError("直接发布样本只接受隔离仓库 main 的固定提交")
            tag = TagInfo(name=tag_name, commit_hash=commit_hash, message=message)
            sample_tags.append(tag)
            return tag

        def get_branch(self, repo_identity: str, branch_name: str):
            from utils.provider.base import BranchInfo

            if repo_identity != repository.external_identity or branch_name != "main":
                raise RuntimeError("冒烟样本禁止查询其他分支")
            return BranchInfo(name="main", last_commit_hash="a" * 40)

        def list_release_commits(self, repo_identity: str, base: str, head: str) -> list[CommitInfo]:
            if base in ("a" * 40, "b" * 40) and head in ("a" * 40, "b" * 40):
                commits = self.list_commits(repo_identity, head)
                return commits[:1] if base == "b" * 40 and head == "a" * 40 else []
            if base not in ("", "1" * 40) or head not in ("a" * 40, "b" * 40):
                raise RuntimeError("冒烟样本禁止查询其他提交区间")
            return self.list_commits(repo_identity, head)

        def compare_diff(self, repo_identity: str, base: str, head: str) -> list[dict]:
            if repo_identity != repository.external_identity:
                raise RuntimeError("冒烟样本禁止查询其他仓库")
            content = {"1" * 40: "基线内容", "b" * 40: "待发布修复", "a" * 40: "后续开发提交"}
            return [{"old_path": "app.txt", "new_path": "app.txt", "diff": f"-{content[base]}\n+{content[head]}"}]

        def list_release_merge_requests(self, repo_identity: str) -> list:
            if repo_identity != repository.external_identity:
                raise RuntimeError("冒烟样本禁止查询其他仓库")
            return []

        def list_commits(self, repo_identity: str, branch: str, **kwargs) -> list[CommitInfo]:
            if repo_identity != repository.external_identity or branch not in ("main", "a" * 40, "b" * 40):
                raise RuntimeError("冒烟样本禁止查询其他分支")
            selected = CommitInfo(hash="b" * 40, author="冒烟管理员", author_email="isolated@example.invalid",
                                  message="待发布修复\n更新内容：\n1. A 正式版分支发布冒烟", committed_at=timezone.now())
            later = CommitInfo(hash="a" * 40, author=selected.author, author_email=selected.author_email,
                               message="A 后续开发提交", committed_at=timezone.now())
            return [selected] if branch == selected.hash else [later, selected]

        def compare_commits(self, repo_identity: str, base: str, head: str) -> list[CommitInfo]:
            return self.list_commits(repo_identity, head)

        def list_merge_requests(self, *args, **kwargs) -> list:
            return []

        def get_merge_base(self, repo_identity: str, refs: list[str]) -> str:
            # 5.2.39 属于另一条分支；5.2.38 可作为本次说明的固定基线。
            return "3" * 40 if refs[0] == "2" * 40 else refs[0]

    production_provider = ReleaseService._get_provider

    def smoke_provider(repo, *provider_args, **kwargs):
        if repo.url == f"http://127.0.0.1:{args.port}/smoke/catalog.git" and repo.external_identity == "smoke/catalog":
            return production_provider(repo, *provider_args, **kwargs)
        return SampleRepository()

    ReleaseService._get_provider = staticmethod(smoke_provider)
    svn_credential = Credential.objects.create(
        name="冒烟虚构 SVN 凭证", owner=owner, cred_type="svn_password", auth_mode="password",
    )
    svn_credential.set_data({"username": "isolated", "password": secrets.token_urlsafe(24)})
    svn_credential.save()
    repackage_config = PackageConfig.objects.create(
        project_component=component, name="已发布版本补打配置", is_active=True,
        custom_script="exit 27", env_vars={"FIXED_SAMPLE": "configured"},
        svn_push_enabled=True, svn_url="https://example.invalid/smoke/artifacts",
        svn_credential=svn_credential,
    )
    PackageConfig.objects.create(project_component=component, name="已停用配置不得选择", is_active=False)
    other_project = Project.objects.create(name="隔离的共享仓库项目", code="SMOKE-OTHER", leader=owner, status=1)
    ProjectMember.objects.create(project=other_project, user=owner, role="manager")
    other_component = ProjectComponent.objects.create(
        project=other_project, repository=repository, component_code="shared", display_name="隔离软件"
    )
    PackageConfig.objects.create(project_component=other_component, name="其他项目配置不得选择", is_active=True)
    manifest = {
        "username": reader.username, "password": password,
        "operator": {"username": owner.username, "role": "manager", "id": str(owner.id)}, "tasks": {},
        "release_flow": {"project_id": str(project.id), "repository_name": repository.name,
                         "branch": "main", "git_hash": "b" * 40},
        "reading": {"project_id": str(project.id), "project_name": project.name,
                    "repository_id": str(repository.id), "software_name": component.display_name,
                    "release_ids": [str(item.id) for item in reading_releases],
                    "document_source": {
                        "method": "apps.release.services.ReleaseDocGenerator._build_markdown_doc",
                        "file": "backend/apps/release/services.py", "commit": git_value("rev-parse", "HEAD"),
                        "mode": "真实生成器原始输出 + 合法手动编辑追加；未调用完整 generate 流程",
                        "documents": generated_documents,
                    }},
        "repackage": {
            "release_id": str(release.id), "config_id": str(repackage_config.id),
            "config_name": repackage_config.name, "project_id": str(project.id),
            "repository_id": str(repository.id), "actor_id": str(owner.id),
            "version": release.version, "tag_name": release.tag_name,
            "commit_hash": release.git_hash, "dispatch_receipts": str(dispatch_receipts),
        },
    }
    for key, status, name in [
        ("success", "success", "万行中文日志任务"),
        ("running", "running", "中文增量日志任务"),
        ("expired", "success", "过期产物任务"),
        ("nolog", "failure", "终态日志缺失任务"),
    ]:
        # 成功样本允许显示 SVN 操作，浏览器仅检查入口与布局，不执行外部推送。
        config = PackageConfig.objects.create(
            project_component=component, name=name + "配置", is_active=True,
            svn_push_enabled=key == "success",
            svn_url="https://example.invalid/smoke/artifacts" if key == "success" else "",
            svn_credential=svn_credential if key == "success" else None,
        )
        workspace = runtime / "workspaces" / key
        artifacts = workspace / "artifacts"
        artifacts.mkdir(parents=True)
        log = workspace / "build.log"
        if key == "success":
            content = (
                "任务开始：隔离冒烟\r\n"
                + "".join(f"构建日志第 {line:05d} 行：中文校验通过\r\n" for line in range(1, 10001))
                + "任务结束：万行日志末尾完整\r\n"
            )
            log.write_bytes(content.encode("utf-8"))
        elif key == "running":
            log.write_bytes("增量验收：初始日志\r\n".encode())
        elif key != "nolog":
            log.write_bytes("任务结束：产物保留期已过\r\n".encode())
        artifact_info = []
        if key == "success":
            for filename, content in [
                ("中文交付说明.txt", "冒烟软件 VA.39.1.0\r\n中文产物完整可读\r\n"),
                ("nested/build-info.json", '{"version":"VA.39.1.0","verified":true}\n'),
            ]:
                target = artifacts / filename
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(content.encode("utf-8"))
                artifact_info.append(
                    {"id": str(uuid.uuid4()), "name": target.name, "path": filename, "size": target.stat().st_size}
                )
        elif key == "expired":
            available = artifacts / "available.txt"
            available.write_bytes("未过期产物的原始字节\r\n".encode())
            artifact_info = [
                {"id": str(uuid.uuid4()), "name": "过期交付包.zip", "path": "expired.zip", "size": 1024},
                {"id": str(uuid.uuid4()), "name": "仍可用的产物.txt", "path": available.name, "size": available.stat().st_size},
            ]
        task = PackageTask.objects.create(
            project=project,
            repository=repository,
            release=release,
            config=config,
            name=name,
            status=status,
            triggered_by=owner,
            version=release.version,
            tag_name=release.tag_name,
            release_type="formal",
            workspace_path=str(workspace),
            log_path=str(log),
            artifact_info=artifact_info,
            config_snapshot={
                **PackageService._snapshot(config),
                "id": str(config.id),
                "name": config.name,
                "trigger_source": "auto_release",
                "project_component_id": str(component.id),
            },
        )
        PackageTask.objects.filter(id=task.id).update(
            started_at=timezone.now(), finished_at=None if key == "running" else timezone.now()
        )
        manifest["tasks"][key] = {
            "id": str(task.id),
            "name": name,
            "log": str(log),
            "artifacts": artifact_info,
            "sha256": hashlib.sha256(log.read_bytes()).hexdigest() if log.exists() else None,
        }
    from browser_review_sample import create_review_sample

    manifest["ai_review"] = {
        **create_review_sample(project, repository, review_owner), "username": review_owner.username,
    }
    settings_admin = User.objects.create_superuser(username="smoke_settings", password=password, nickname="冒烟配置管理员")
    manifest["settings"] = {"username": settings_admin.username}
    developer = User.objects.create_user(username="smoke_developer", password=password, nickname="冒烟开发者")
    ProjectMember.objects.create(project=project, user=developer, role="developer")

    def register_owned_repo(path, name, token):
        credential = Credential.objects.create(name=name, owner=developer, cred_type="gitlab_token")
        credential.set_data({"token": token})
        credential.save()
        owned = RepositorySerializer(data={
            "repo_type": "git", "vendor": "gitlab", "name": name, "credential": str(credential.pk),
            "url": f"http://127.0.0.1:{args.port}/smoke/{path}.git",
        }, context={"request": SimpleNamespace(user=developer)})
        owned.is_valid(raise_exception=True)
        return str(owned.save().pk)

    manifest["repository_owner"] = {
        "username": developer.username,
        "repository_id": register_owned_repo("owned", "本人独立仓库", secrets.token_urlsafe(24)),
        "slow_repository_id": register_owned_repo("slow", "连接超时仓库", slow_token),
    }
    readonly = Project.objects.create(code="SMOKE-READ", name="本人仅任维保的项目")
    ProjectMember.objects.create(project=readonly, user=developer, role="maintainer")
    # 0006 迁移的旧定义仍保留原项目，之后补齐的定义只关联仓库。
    WorkflowDefinition.objects.filter(
        repository_id=manifest["repository_owner"]["repository_id"], release_type="rc",
    ).update(project=readonly, name="历史 RC 审批")
    readonly_repo_id = register_owned_repo("readonly", "维保关联仓库", secrets.token_urlsafe(24))
    ProjectComponent.objects.create(project=readonly, repository_id=readonly_repo_id,
                                    component_code="readonly", display_name="维保组件")
    RepositoryBranch.objects.create(repository_id=readonly_repo_id, name="只读分支", is_default=True)
    manifest["repository_owner"]["readonly_repository_id"] = readonly_repo_id
    # 兼任账号所维护仓库的历史说明，包含同刻发布与旧格式的区间边界。
    history_start = timezone.now() - timedelta(days=1)
    for number, (minute, document) in enumerate([
        (0, "## 变更说明\n起始版"),
        (1, "## 变更说明\n修正协议[^1]\n\n## 参考\n[^1]: 协议版本说明"),
        (1, "| 项目 | 内容 |\n|---|---|\n| 变更内容 | 修正队列[^1]，[工单][a] |\n\n## 参考\n> [a]:\n>   https://example.invalid/a\n\n[^1]: 队列版本说明"),
        (2, "| 项目 | 内容 |\n|---|---|\n| 备注 |\n| 更新内容 | 修复客户端\n**修复登录** |\n| 变更内容 | 第一行\n升级必须执行步骤二\n| 发布人 | 甲 |"),
        (3, "\n  | 更新内容 |     config=setting |\n| 变更说明 | - 重启服务 |"),
    ], start=1):
        ReleaseRecord.objects.create(project=readonly, repository_id=readonly_repo_id, publisher=developer,
                                     version=f"B{number}", tag_name=f"B{number}", release_type="beta", status="released",
                                     released_at=history_start + timedelta(minutes=minute), release_doc=document)
    # 原项目已移除与该仓库的关联，维保仍可查询当时保存的版本。
    ReleaseRecord.objects.create(project=readonly, repository=repository, publisher=developer, version="B-legacy",
                                 tag_name="B-legacy", release_type="beta", status="released", released_at=history_start)
    from browser_workflow_sample import create_workflow_status_samples

    status_owner = User.objects.create_user(username="smoke_workflow", password=password, nickname="冒烟审批状态用户")
    ProjectMember.objects.create(project=project, user=status_owner, role="manager")
    manifest["workflow_status"] = {
        "username": status_owner.username, "samples": create_workflow_status_samples(project, repository, status_owner),
    }
    from browser_oa_sample import create_oa_sample

    manifest["oa_archive"] = create_oa_sample(runtime, password)
    from browser_archive_catalog import create_catalog_sample
    catalog, archive_route = create_catalog_sample(runtime, password, args.port)
    urlpatterns.insert(0, archive_route)
    manifest["archive_catalog"] = catalog
    manifest_path = runtime / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    if os.name != "nt":
        manifest_path.chmod(0o600)
    print("隔离浏览器样本已准备；未连接真实数据库、仓库或构建服务。", flush=True)
    call_command("runserver", f"127.0.0.1:{args.port}", use_reloader=False)


if __name__ == "__main__":
    main()
