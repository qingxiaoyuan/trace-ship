"""
操作日志服务

提供业务语义化日志记录能力。
"""
from typing import Any

from django.conf import settings
from django.db import transaction
from django.db.models import Exists, OuterRef, Q, QuerySet
from rest_framework.generics import get_object_or_404

from apps.account.models import User
from apps.notification.services import NotificationService
from apps.system.models import ExternalLink, OperationLog, SystemConfig

DOWNLOAD_CIDRS_KEY = "download_allowed_cidrs"
DOWNLOAD_PROXIES_KEY = "download_trusted_proxy_cidrs"
DOWNLOAD_POLICY_KEYS = (DOWNLOAD_CIDRS_KEY, DOWNLOAD_PROXIES_KEY)


def external_link_recipients(link_id) -> QuerySet:
    """菜单查询与推送共用授权条件，兼任多个目标角色的用户只计一次。"""
    return User.objects.filter(is_active=True).filter(
        Q(is_superuser=True) | Q(user_roles__role__external_links=link_id)
    ).distinct()


def visible_external_links(user: User) -> QuerySet:
    allowed = external_link_recipients(OuterRef("pk")).filter(pk=user.pk)
    return ExternalLink.objects.filter(Exists(allowed), enabled=True)


class ExternalLinkDisabled(ValueError):
    """已停用的外链不能推送。"""


@transaction.atomic
def push_external_link(link_id) -> int:
    """锁内核对启用状态，按当前可见范围发送站内通知。"""
    link = get_object_or_404(ExternalLink.objects.select_for_update(), pk=link_id)
    if not link.enabled:
        raise ExternalLinkDisabled("请先启用此外链再推送")
    return NotificationService.notify_system(
        external_link_recipients(link.pk).only("pk"), f"菜单外链 · {link.name}",
        f"可从主菜单的「外链」分组或本通知打开「{link.name}」。",
        related_type="external_link", related_id=str(link.pk),
    )


class DownloadPolicyConfig:
    """保存并读取下载白名单，显式空名单优先于环境默认值。"""

    @staticmethod
    def get() -> tuple[str | None, str]:
        saved = dict(SystemConfig.objects.filter(key__in=DOWNLOAD_POLICY_KEYS).values_list("key", "value"))
        return (
            saved.get(DOWNLOAD_CIDRS_KEY, settings.DOWNLOAD_ALLOWED_CIDRS),
            saved.get(DOWNLOAD_PROXIES_KEY, settings.DOWNLOAD_TRUSTED_PROXY_CIDRS),
        )

    @staticmethod
    def save(allowed_cidrs: str, trusted_proxies: str | None) -> None:
        with transaction.atomic():
            SystemConfig.objects.update_or_create(
                key=DOWNLOAD_CIDRS_KEY,
                defaults={"value": allowed_cidrs, "description": "允许文件下载的网段", "is_public": False},
            )
            if trusted_proxies is not None:
                SystemConfig.objects.update_or_create(
                    key=DOWNLOAD_PROXIES_KEY,
                    defaults={"value": trusted_proxies, "description": "下载策略信任的上游代理", "is_public": False},
                )


class SystemConfigService:
    """系统参数读取服务，供各业务模块读取「系统配置」页面维护的 key-value。"""

    @staticmethod
    def get_many(keys: list[str]) -> dict[str, str]:
        """
        批量读取系统配置值，返回 {key: value}（不存在的键不出现）。

        数据库不可用（如迁移阶段）时返回空字典，由调用方回退默认值。
        """
        if not keys:
            return {}
        try:
            rows = SystemConfig.objects.filter(key__in=keys).values_list("key", "value")
            return dict(rows)
        except Exception:
            return {}

    @classmethod
    def get(cls, key: str, default: str = "") -> str:
        """读取单个系统配置值，不存在或异常时返回 default。"""
        return cls.get_many([key]).get(key) or default


class OperationLogService:
    """
    操作日志服务
    """

    @staticmethod
    def log(
        user,
        module: str,
        action: str,
        resource_type: str = "",
        resource_id: str = "",
        description: str = "",
        result: str = "success",
        detail: dict[str, Any] | None = None,
        ip: str = "",
        workflow_instance_id=None,
    ) -> OperationLog:
        """
        记录操作日志

        Args:
            user: 操作用户
            module: 模块
            action: 动作
            resource_type: 资源类型
            resource_id: 资源 ID
            description: 操作描述
            result: 结果 success/failure
            detail: 详情字典
            ip: IP 地址

        Returns:
            OperationLog 实例
        """
        return OperationLog.objects.create(
            user=user,
            module=module,
            action=action,
            resource_type=resource_type,
            resource_id=resource_id,
            workflow_instance_id=workflow_instance_id,
            description=description,
            result=result,
            detail=detail or {},
            ip=ip,
        )

    @staticmethod
    def log_release(user, release, action: str, result: str = "success", detail: dict[str, Any] | None = None) -> OperationLog:
        """
        记录发布相关操作
        """
        action_map = {
            "create": "创建发布",
            "submit_audit": "提交审批",
            "approve": "审批通过",
            "reject": "审批驳回",
            "revoke": "撤销审批",
            "build": "触发构建",
            "build_success": "构建成功",
            "build_failure": "构建失败",
            "push_tag": "推 tag",
            "retry_push_tag": "重试推 tag",
            "delete_released": "删除已发布版本",
            "archive_source": "下载归档版本源码",
        }
        return OperationLogService.log(
            user=user,
            module="发布管理",
            action=action,
            resource_type="release_record",
            resource_id=str(release.id),
            description=f"{action_map.get(action, action)} {release.version}",
            result=result,
            detail=detail,
        )

    @staticmethod
    def log_workflow(user, task, action: str, result: str = "success", detail: dict[str, Any] | None = None) -> OperationLog:
        """
        记录审批相关操作
        """
        action_map = {
            "approve": "审批通过",
            "reject": "审批驳回",
            "transfer": "转交审批",
            "revoke": "撤销流程",
        }
        if action in ("approve", "reject") and user:
            detail = {**(detail or {}), "recorded_user_id": str(user.pk), "recorded_user_name": str(user)}
        return OperationLogService.log(
            user=user,
            module="工作流审批",
            action=action,
            resource_type="workflow_task",
            resource_id=str(task.id),
            workflow_instance_id=task.instance_id if action in ("approve", "reject") else None,
            description=f"{action_map.get(action, action)} {task.instance.biz_id}",
            result=result,
            detail=detail,
        )
