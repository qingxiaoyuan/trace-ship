"""
系统管理视图

提供系统参数配置、LDAP 连接测试和操作日志查询接口。
系统配置默认需要 system.config 权限，操作日志需要 system.log 权限（超管自动放行）；
其中 is_public=True 的配置可通过 /configs/public/ 由任意登录用户读取（仅限非敏感配置）。
"""
import re

from django.db import transaction
from django.utils.decorators import method_decorator
from django.views.decorators.cache import never_cache
from django_filters import FilterSet
from django_filters.rest_framework import DateTimeFromToRangeFilter, DjangoFilterBackend
from rest_framework import filters, serializers
from rest_framework.decorators import action, api_view, permission_classes
from rest_framework.exceptions import PermissionDenied
from rest_framework.permissions import IsAuthenticated
from rest_framework.request import Request
from rest_framework.response import Response

from apps.system.models import AccessToken, ExternalLink, OperationLog, SystemConfig
from apps.system.search import GlobalSearchService
from apps.system.serializers import (
    AccessTokenSerializer,
    DownloadPolicySerializer,
    ExternalLinkSerializer,
    OperationLogSerializer,
    SystemConfigSerializer,
)
from apps.system.services import (
    DOWNLOAD_POLICY_KEYS,
    DownloadPolicyConfig,
    ExternalLinkDisabled,
    OperationLogService,
    push_external_link,
    visible_external_links,
)
from utils.download_access import can_manage_download_policy
from utils.permissions import HasPermission, IsSuperUser
from utils.response import error_response, success_response
from utils.viewsets import StandardModelViewSet, StandardReadOnlyModelViewSet


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def global_search(request: Request) -> Response:
    """
    全局聚合搜索（命令面板）

    按关键词分组返回当前用户可见的项目 / 仓库 / 发布 / 审批单 / 打包任务，
    每组最多 5 条；q 为空时各组返回空数组。
    """
    data = GlobalSearchService.search(request.user, request.query_params.get("q", ""))
    return success_response(data)

# 敏感配置键模式：与前端 isSensitiveKey 口径一致，公开读取接口强制排除，
# 防止管理员误将密码/密钥类配置标记为公开后泄露给全部登录用户
SENSITIVE_KEY_RE = re.compile(r"(password|passwd|token|secret|api_key|credential)", re.IGNORECASE)


class ExternalLinkViewSet(StandardModelViewSet):
    """设置页维护外链，打开入口逐次按接收人范围核验。"""

    queryset = ExternalLink.objects.all()
    serializer_class = ExternalLinkSerializer
    pagination_class = None
    lookup_value_regex = "[0-9a-fA-F-]{36}"

    def get_permissions(self):
        permissions = [IsAuthenticated()]
        if self.action != "target":
            permissions.append(HasPermission("system.config"))
        if self.action == "push":
            permissions.append(HasPermission("system.notification"))
        return permissions

    def get_queryset(self):
        if self.action == "target":
            return visible_external_links(self.request.user)
        if self.action in {"update", "partial_update", "destroy"}:
            return self.queryset.select_for_update()
        return self.queryset.prefetch_related("roles")

    @transaction.atomic
    def create(self, request, *args, **kwargs):
        return super().create(request, *args, **kwargs)

    @transaction.atomic
    def update(self, request, *args, **kwargs):
        return super().update(request, *args, **kwargs)

    @transaction.atomic
    def destroy(self, request, *args, **kwargs):
        return super().destroy(request, *args, **kwargs)

    @action(detail=True, methods=["get"])
    @method_decorator(never_cache)
    def target(self, request: Request, pk=None) -> Response:
        return success_response({"url": self.get_object().url})

    @action(detail=True, methods=["post"])
    def push(self, request: Request, pk=None) -> Response:
        try:
            count = push_external_link(pk)
        except ExternalLinkDisabled as exc:
            return error_response(40001, str(exc))
        return success_response({"count": count})


class SystemConfigViewSet(StandardModelViewSet):
    """
    系统参数视图集

    使用 key 作为 lookup 字段，需要 system.config 权限（超管自动放行）。
    """

    queryset = SystemConfig.objects.exclude(key__in=DOWNLOAD_POLICY_KEYS)
    serializer_class = SystemConfigSerializer
    lookup_field = "key"
    filter_backends = [DjangoFilterBackend, filters.SearchFilter]
    search_fields = ["key", "description"]

    def get_permissions(self):
        """默认需要 system.config 权限（超管自动放行）；public 动作仅需登录"""
        if self.action == "public":
            return [IsAuthenticated()]
        return [IsAuthenticated(), HasPermission("system.config")]

    def perform_destroy(self, instance):
        from apps.system.ai_config import AI_CONFIG_KEYS, AI_SETTINGS_WRITE_MESSAGE

        if instance.key in AI_CONFIG_KEYS:
            raise serializers.ValidationError({"key": AI_SETTINGS_WRITE_MESSAGE})
        instance.delete()

    @action(detail=False, methods=["get"])
    def public(self, request: Request) -> Response:
        """
        读取公开配置（is_public=True），仅需登录

        用于前端读取非敏感的全局配置（如变更文档高亮关键字），
        敏感配置（密码/密钥类）不应标记为公开。

        Returns:
            {key: value} 字典（敏感键即使被误标为公开也不会返回）
        """
        configs = (
            self.queryset.filter(is_public=True)
            .exclude(key="oa_archive_url")
            .exclude(key__iregex=SENSITIVE_KEY_RE.pattern)
            .values_list("key", "value")
        )
        return success_response(dict(configs))

    @action(detail=False, methods=["get", "put"], url_path="download-policy")
    @method_decorator(never_cache)
    def download_policy(self, request: Request) -> Response:
        """维护下载白名单和上游代理，兼容已配置的管理网段限制。"""
        allowed_cidrs, trusted_proxies = DownloadPolicyConfig.get()
        can_edit = can_manage_download_policy(request, trusted_proxies)
        if request.method != "PUT":
            return success_response({
                "allowed_cidrs": allowed_cidrs or "", "trusted_proxy_cidrs": trusted_proxies, "can_edit": can_edit,
            })
        if not can_edit:
            raise PermissionDenied("请连接下载策略管理网段后修改白名单")
        serializer = DownloadPolicySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        DownloadPolicyConfig.save(
            serializer.validated_data["allowed_cidrs"], serializer.validated_data.get("trusted_proxy_cidrs"),
        )
        allowed_cidrs, saved_proxies = DownloadPolicyConfig.get()
        return success_response({
            "allowed_cidrs": allowed_cidrs or "",
            "trusted_proxy_cidrs": saved_proxies,
            "can_edit": can_edit if saved_proxies == trusted_proxies else can_manage_download_policy(request, saved_proxies),
        }, "下载白名单已保存")

    @action(detail=False, methods=["get", "put"], url_path="oa-archive")
    def oa_archive(self, request: Request) -> Response:
        """独立维护 OA 软件归档地址，不调用 OA。"""
        from apps.system.oa_archive import OaArchiveConfig, OaArchiveConfigInput

        if request.method == "PUT":
            serializer = OaArchiveConfigInput(data=request.data)
            serializer.is_valid(raise_exception=True)
            OaArchiveConfig.save(serializer.validated_data["url"])
        return success_response({"url": OaArchiveConfig.get_url()})

    @action(detail=False, methods=["post"], url_path="ldap-test")
    def ldap_test(self, request: Request) -> Response:
        """
        使用当前生效的 LDAP 配置（页面配置优先，环境变量兜底）测试连通性

        Returns:
            成功返回提示信息，失败返回具体原因
        """
        from apps.account.ldap_config import LdapConfigError, test_ldap_connection

        try:
            message = test_ldap_connection()
        except LdapConfigError as exc:
            return error_response(40001, str(exc))
        return success_response({"detail": message}, message=message)


class OperationLogFilter(FilterSet):
    """操作日志过滤器，支持时间范围与结果过滤。"""

    created_at = DateTimeFromToRangeFilter(field_name="created_at")

    class Meta:
        model = OperationLog
        fields = ["module", "action", "user", "result", "created_at"]


class OperationLogViewSet(StandardReadOnlyModelViewSet):
    """
    操作日志视图集

    仅支持查询，按模块、动作、用户、结果、时间范围过滤，需要 system.log 权限（超管自动放行）。
    """

    queryset = OperationLog.objects.select_related("user")
    serializer_class = OperationLogSerializer

    def get_permissions(self):
        """需要 system.log 权限（超管自动放行）"""
        return [IsAuthenticated(), HasPermission("system.log")]
    filter_backends = [DjangoFilterBackend, filters.OrderingFilter]
    filterset_class = OperationLogFilter
    ordering_fields = ["created_at"]
    ordering = ["-created_at"]


class AccessTokenViewSet(StandardModelViewSet):
    """
    访问令牌视图集（/api/system/access-tokens/）

    供超管签发/吊销外部系统调用 /api/open/ 接口所用的 Access Token。
    token 明文只在创建响应中返回一次，此后任何接口不再暴露。
    """

    queryset = AccessToken.objects.select_related("created_by")
    serializer_class = AccessTokenSerializer
    permission_classes = [IsAuthenticated, IsSuperUser]
    filter_backends = [DjangoFilterBackend, filters.SearchFilter]
    filterset_fields = ["is_active"]
    search_fields = ["name", "token_prefix", "remark"]

    def create(self, request: Request) -> Response:
        """
        创建令牌并一次性返回明文 token

        Returns:
            令牌信息 + token 明文（仅此一次，请妥善保存）
        """
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        plain_token = AccessToken.generate_token()
        instance = AccessToken(
            name=serializer.validated_data["name"],
            scopes=serializer.validated_data["scopes"],
            expires_at=serializer.validated_data.get("expires_at"),
            remark=serializer.validated_data.get("remark", ""),
            created_by=request.user,
        )
        instance.set_token(plain_token)
        instance.save()
        self._log(request, instance, "签发令牌", detail={"scopes": instance.scopes})
        data = self.get_serializer(instance).data
        data["token"] = plain_token
        return success_response(data, "创建成功，Token 仅此一次展示，请妥善保存")

    def perform_update(self, serializer) -> None:
        """更新（含禁用/启用）令牌并记操作日志"""
        instance = serializer.save()
        self._log(self.request, instance, "更新令牌", detail=serializer.validated_data)

    def perform_destroy(self, instance: AccessToken) -> None:
        """删除令牌并记操作日志"""
        self._log(self.request, instance, "删除令牌")
        instance.delete()

    @staticmethod
    def _log(request: Request, instance: AccessToken, action: str, detail: dict | None = None) -> None:
        """记录令牌管理操作日志（审计），失败不影响主流程"""
        try:
            OperationLogService.log(
                user=request.user,
                module="系统管理",
                action=action,
                resource_type="access_token",
                resource_id=str(instance.id),
                description=f"{action}：{instance.name}（{instance.token_prefix}…）",
                detail=detail or {},
            )
        except Exception:
            pass


@api_view(["GET", "PUT"])
@permission_classes([IsAuthenticated, lambda: HasPermission("system.config")])
def review_settings(request: Request) -> Response:
    """管理审查技能并展示共享模型状态；密钥不返回。"""
    from apps.system.review_settings import (
        ReviewSettingsInput,
        current_version,
        save_settings,
        settings_response,
    )

    if request.method == "GET":
        return success_response(settings_response(current_version()))
    serializer = ReviewSettingsInput(data=request.data)
    serializer.is_valid(raise_exception=True)
    version = save_settings(serializer.validated_data)
    return success_response(settings_response(version), "保存成功")


@api_view(["PUT"])
@permission_classes([IsAuthenticated, lambda: HasPermission("system.config")])
def ai_settings(request: Request) -> Response:
    """一次保存共享模型及脚本额度，不返回密钥。"""
    from apps.system.ai_config import AISettingsInput, save_ai_settings

    serializer = AISettingsInput(data=request.data)
    serializer.is_valid(raise_exception=True)
    save_ai_settings(serializer.validated_data)
    return success_response(None, "AI 服务配置已保存，即时生效")


@api_view(["GET", "POST"])
@permission_classes([IsAuthenticated, lambda: HasPermission("system.config")])
def review_skills(request: Request) -> Response:
    """上传不可变文档版本并展示清单；文件内容不会被执行。"""
    from apps.system.models import ReviewSkillVersion
    from apps.system.review_skill_upload import create_skill, skill_response

    if request.method == "GET":
        return success_response([skill_response(item) for item in ReviewSkillVersion.objects.all()])
    upload = request.FILES.get("file")
    if upload is None:
        from rest_framework import serializers
        raise serializers.ValidationError({"file": "请选择文件"})
    return success_response(skill_response(create_skill(upload)), "上传成功", status=201)


@api_view(["GET"])
@permission_classes([IsAuthenticated, lambda: HasPermission("system.config")])
def review_skill_detail(request: Request, pk) -> Response:
    """仅配置维护者可读取上传的完整文档。"""
    from django.shortcuts import get_object_or_404

    from apps.system.models import ReviewSkillVersion
    from apps.system.review_skill_upload import skill_response

    skill = get_object_or_404(ReviewSkillVersion, pk=pk)
    return success_response({**skill_response(skill), "documents": skill.documents})
