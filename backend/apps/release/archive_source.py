"""按固定提交准备主仓库 ZIP。后台与 Web 通过打包共享卷交接已校验的文件。"""
import logging
import os
import re
import shutil
import time
from pathlib import Path
from uuid import uuid4

from django.conf import settings
from django.core import signing
from django.db.models import Q
from rest_framework.exceptions import PermissionDenied

from apps.account.models import User
from apps.release.models import ReleaseRecord
from apps.release.services import ReleaseService
from apps.system.services import OperationLogService
from utils.provider.base import is_full_commit_hash
from utils.provider.exceptions import ProviderError

logger = logging.getLogger(__name__)
TICKET_SALT = "release.oa-archive.source"
PREPARATION_LIFETIME = 24 * 3600
READY_LIFETIME = 10 * 60


def _root():
    return Path(settings.PACKAGE_WORKSPACE_ROOT) / ".oa-archive-downloads"


def _authorize(actor_id):
    actor = User.objects.filter(pk=actor_id, is_active=True).filter(
        Q(is_superuser=True) | Q(archive_admin_grant__isnull=False)
    ).first()
    if not actor:
        raise PermissionDenied("归档下载权限已撤销")
    return actor


def _verify_source(release):
    if release.repository.vendor != "gitlab" or not is_full_commit_hash(release.git_hash):
        raise ProviderError("当前仓库不支持归档源码下载或缺少完整的固定提交号")
    if release.release_type != "formal" or release.status != "released" or not release.oa_applications.filter(
        status="success", source__release_id=str(release.pk), source__repository_id=str(release.repository_id),
        source__project_id=str(release.project_id), source__git_hash__iexact=release.git_hash,
    ).exists():
        raise ProviderError("成功建单时保存的源码依据与当前发布不符，无法下载源码")


def _provider(release, actor):
    try:
        return ReleaseService._get_provider(release.repository, actor, project=release.project)
    except ValueError:
        raise ProviderError("仓库凭证无法解析，请联系仓库所有者核对凭证") from None


def _audit(release, actor, reason=""):
    detail = {"project_id": str(release.project_id), "repository_id": str(release.repository_id),
              "version": release.version, "tag": release.tag_name, "git_hash": release.git_hash}
    if reason:
        detail["reason"] = reason
    OperationLogService.log_release(actor, release, "archive_source", "failure" if reason else "success", detail)


def start_download(release, actor):
    from apps.release.tasks import prepare_archive_source

    try:
        _verify_source(release)
        root = _root()
        root.mkdir(mode=0o700, parents=True, exist_ok=True)
        key = uuid4().hex
        folder = root / key
        folder.mkdir(mode=0o700)
        ticket = signing.dumps([key, str(actor.pk), str(release.pk), release.git_hash], salt=TICKET_SALT)
        try:
            prepare_archive_source.delay(ticket)
        except Exception:
            shutil.rmtree(folder, ignore_errors=True)
            logger.exception("归档源码准备任务未能排队")
            raise ProviderError("源码准备服务暂不可用，请重试") from None
        return ticket
    except OSError:
        message = "无法创建归档源码临时目录，请检查共享工作区"
        _audit(release, actor, message)
        raise ProviderError(message) from None
    except ProviderError as exc:
        _audit(release, actor, str(exc))
        raise


def _ticket_data(ticket):
    try:
        return signing.loads(ticket, salt=TICKET_SALT, max_age=PREPARATION_LIFETIME)
    except signing.BadSignature:
        raise ProviderError("下载凭据无效或已过期，请重新下载") from None


def prepare_download(ticket):
    key, actor_id, release_id, commit = _ticket_data(ticket)
    folder = _root() / key
    partial = folder / "source.part"
    try:
        output = partial.open("x+b")
    except (FileExistsError, FileNotFoundError):
        return
    try:
        with output:
            if (folder / "source.zip").exists() or (folder / "error").exists():
                return
            actor = _authorize(actor_id)
            release = ReleaseRecord.objects.select_related("repository", "project").get(pk=release_id)
            _verify_source(release)
            if release.git_hash != commit:
                raise ProviderError("发布来源已改变，请重新下载")
            _provider(release, actor).write_source_zip(release.repository.external_identity, commit, output)
            _authorize(actor_id)
        partial.touch()
        partial.replace(folder / "source.zip")
    except Exception as exc:
        # 写满磁盘时先释放未完成的 ZIP，再保存可供轮询读取的失败原因。
        partial.unlink(missing_ok=True)
        if isinstance(exc, (ProviderError, PermissionDenied)):
            message = str(exc)
        else:
            logger.exception("归档源码准备失败，发布 %s", release_id)
            message = "归档源码准备失败，请重新下载"
        if folder.exists():
            error = folder / "error.part"
            error.write_text(message, encoding="utf-8")
            error.replace(folder / "error")
        if isinstance(exc, ProviderError):
            _audit(release, actor, message)
    finally:
        partial.unlink(missing_ok=True)


def collect_download(release, actor, ticket):
    key, actor_id, release_id, commit = _ticket_data(ticket)
    if (actor_id, release_id, commit) != (str(actor.pk), str(release.pk), release.git_hash):
        raise PermissionDenied("下载凭据与当前账号或发布不匹配")
    folder = _root() / key
    try:
        message = (folder / "error").read_text(encoding="utf-8")
    except FileNotFoundError:
        pass
    else:
        raise ProviderError(message)
    try:
        archive = (folder / "source.zip").open("rb")
    except FileNotFoundError:
        if folder.is_dir():
            return None
        raise ProviderError("下载已过期，请重新下载") from None
    try:
        if time.time() - os.fstat(archive.fileno()).st_mtime > READY_LIFETIME:
            raise ProviderError("下载已过期，请重新下载")
        _verify_source(release)
        _provider(release, actor)
        _authorize(actor.pk)
        _audit(release, actor)
        return archive
    except BaseException as exc:
        archive.close()
        if isinstance(exc, ProviderError):
            _audit(release, actor, str(exc))
        raise


def cleanup_downloads():
    root = _root()
    if not root.is_dir():
        return
    now = time.time()
    for folder in root.iterdir():
        if not re.fullmatch(r"[0-9a-f]{32}", folder.name) or not folder.is_dir():
            continue
        try:
            finished = next((p for p in (folder / "source.zip", folder / "error") if p.exists()), None)
            stale = now - (finished or folder).stat().st_mtime
            if stale > (READY_LIFETIME if finished else PREPARATION_LIFETIME):
                shutil.rmtree(folder)
        except FileNotFoundError:
            continue
