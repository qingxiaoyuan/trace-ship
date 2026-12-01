"""
工作流视图

提供流程定义、流程实例、审批任务的 RESTful API。
"""
import uuid
from functools import cached_property

from django.db.models import Prefetch, Q, Value
from django.db.models.functions import Lower, Replace
from django_filters.rest_framework import DjangoFilterBackend
from rest_framework import filters, serializers
from rest_framework.decorators import action, api_view, permission_classes
from rest_framework.permissions import IsAuthenticated
from rest_framework.request import Request
from rest_framework.response import Response

from apps.account.models import User
from apps.project.models import Project, ProjectComponent
from apps.project.services import visible_project_ids, visible_repository_ids
from apps.release.services import ReleaseService
from apps.workflow.models import WorkflowDefinition, WorkflowInstance, WorkflowTask
from apps.workflow.serializers import (
    WorkflowDefinitionListSerializer,
    WorkflowDefinitionSerializer,
    WorkflowInstanceListSerializer,
    WorkflowInstanceSerializer,
    WorkflowTaskSerializer,
)
from apps.workflow.services import WorkflowEngine, count_todo_tasks, resolve_release, visible_workflow_instances
from utils.permissions import (
    IsNotOnlyProjectMaintainer,
    IsNotProjectMaintainer,
    IsProjectDeveloper,
    IsRepositoryWorkflowEditor,
    RepositoryAccess,
)
from utils.response import error_response, success_response
from utils.viewsets import StandardModelViewSet, StandardReadOnlyModelViewSet


def _snapshot_assigns_user(instance: WorkflowInstance, user) -> bool:
    """仅使用本轮真实审批配置快照，不能从当前流程定义推测。"""
    return any(
        str(approver.get("user_id")) == str(user.id)
        for node in (instance.node_config_snapshot or []) if isinstance(node, dict)
        for approver in node.get("approvers", [])
        if isinstance(approver, dict) and approver.get("type") == "user"
    )


def _review_source_project(instance: WorkflowInstance):
    """只有业务身份仍与本轮快照绑定时才能依据其项目授权源码。"""
    if instance.biz_type != "release" or not instance.source_biz_id or instance.source_biz_id != instance.biz_id:
        return None
    try:
        uuid.UUID(instance.biz_id)
    except (ValueError, TypeError, AttributeError):
        return None
    release = resolve_release(instance)
    if release is not None and release.project_id != instance.source_project_id:
        return None
    return instance.source_project


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def todo_count(request: Request) -> Response:
    """待我审批计数（侧边栏 badge），口径与「我的待办」列表一致。"""
    return success_response({"count": count_todo_tasks(request.user)})


def visible_workflow_definitions(user):
    """返回当前用户可见的工作流定义查询集。"""
    queryset = WorkflowDefinition.objects.all()
    if user.is_superuser:
        return queryset
    return queryset.filter(
        Q(repository_id__in=visible_repository_ids(user))
        | Q(project_id__in=visible_project_ids(user), repository__isnull=True)
    )


class WorkflowDefinitionViewSet(StandardModelViewSet):
    """
    工作流定义视图集

    仓库创建者可修改审批节点；仓库可见成员可查看。
    """

    queryset = WorkflowDefinition.objects.all()
    serializer_class = WorkflowDefinitionSerializer
    permission_classes = [IsAuthenticated]
    filter_backends = [DjangoFilterBackend, filters.SearchFilter, filters.OrderingFilter]
    filterset_fields = ["project", "repository", "biz_type", "is_active"]
    search_fields = ["name"]
    ordering_fields = ["created_at", "updated_at"]
    ordering = ["-created_at"]

    @cached_property
    def repository_access(self):
        return RepositoryAccess(self.request.user)

    def get_serializer_class(self):
        """列表使用精简序列化器"""
        if self.action == "list":
            return WorkflowDefinitionListSerializer
        return WorkflowDefinitionSerializer

    def get_queryset(self):
        """根据用户身份返回可见定义"""
        if getattr(self, "swagger_fake_view", False):
            return WorkflowDefinition.objects.none()
        user = self.request.user
        queryset = WorkflowDefinition.objects.select_related(
            "project", "repository", "repository__created_by", "created_by"
        )
        return queryset.filter(id__in=visible_workflow_definitions(user).values("id")).prefetch_related(
            Prefetch(
                "repository__project_components",
                queryset=ProjectComponent.objects.only("project_id", "repository_id", "is_active").order_by(),
                to_attr="_access_components",
            )
        )

    def get_permissions(self):
        """写操作仅仓库创建者（超管放行）"""
        if self.action in ["update", "partial_update"]:
            return [IsAuthenticated(), IsRepositoryWorkflowEditor()]
        if self.action in ("create", "destroy"):
            return [IsAuthenticated(), IsNotOnlyProjectMaintainer()]
        return super().get_permissions()

    def perform_create(self, serializer):
        """创建时自动设置创建人"""
        serializer.save(created_by=self.request.user)

    def create(self, request: Request, *args, **kwargs) -> Response:
        """内置流程随项目自动创建，不支持手动新增"""
        return error_response(40003, "流程为仓库内置，不支持手动新增")

    def update(self, request: Request, *args, **kwargs) -> Response:
        """更新流程定义（仅允许修改审批节点配置）"""
        partial = kwargs.pop("partial", False)
        instance = self.get_object()
        # 内置流程仅允许修改 node_config，其余标识字段保持不变
        data = {"node_config": request.data.get("node_config")}
        if data["node_config"] is None:
            return error_response(40001, "仅可修改审批节点配置")
        serializer = self.get_serializer(instance, data=data, partial=partial)
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return success_response(serializer.data, message="更新成功")

    def destroy(self, request: Request, *args, **kwargs) -> Response:
        """内置流程不可删除"""
        return error_response(40003, "流程为仓库内置，不可删除")


class WorkflowInstanceViewSet(StandardModelViewSet):
    """
    工作流实例视图集

    项目开发者可创建实例；项目成员与本人作为审批人（含非项目成员的指定人员）可查看详情。
    """

    queryset = WorkflowInstance.objects.all()
    serializer_class = WorkflowInstanceSerializer
    permission_classes = [IsAuthenticated]
    filter_backends = [DjangoFilterBackend, filters.OrderingFilter]
    filterset_fields = ["biz_type", "status", "created_by"]
    ordering_fields = ["created_at", "updated_at"]
    ordering = ["-created_at"]
    http_method_names = ["get", "post", "head", "options"]

    def get_serializer_class(self):
        """列表与「我发起的」使用轻量序列化器，详情使用完整序列化器。"""
        if self.action in ("list", "initiated"):
            return WorkflowInstanceListSerializer
        return WorkflowInstanceSerializer

    def get_queryset(self):
        """根据用户身份返回可见实例"""
        if getattr(self, "swagger_fake_view", False):
            return WorkflowInstance.objects.none()
        user = self.request.user
        queryset = WorkflowInstance.objects.select_related(
            "definition", "definition__repository", "source_project", "legacy_project", "created_by"
        ).prefetch_related("tasks")
        if not user.is_superuser:
            queryset = queryset.filter(id__in=visible_workflow_instances(user).values("id"))
        biz_id = self.request.query_params.get("biz_id")
        if biz_id:
            try:
                canonical = uuid.UUID(biz_id).hex
            except ValueError:
                return queryset.filter(biz_id=biz_id)
            normalized = Lower("biz_id")
            for fragment in ("urn:", "uuid:", "{", "}", "-"):
                normalized = Replace(normalized, Value(fragment), Value(""))
            queryset = queryset.annotate(history_biz_id=normalized).filter(history_biz_id=canonical)
        return queryset

    def get_permissions(self):
        """创建实例需项目开发者"""
        if self.action == "create":
            return [IsAuthenticated(), IsProjectDeveloper(), IsNotProjectMaintainer()]
        if self.action == "revoke":
            return [IsAuthenticated(), IsNotProjectMaintainer()]
        return super().get_permissions()

    def create(self, request: Request, *args, **kwargs) -> Response:
        """创建流程实例"""
        definition_id = request.data.get("definition_id")
        biz_type = request.data.get("biz_type", "release")
        biz_id = request.data.get("biz_id")

        if not definition_id or not biz_id:
            return error_response(40001, "definition_id 和 biz_id 不能为空")

        try:
            definition = visible_workflow_definitions(request.user).select_related(
                "project", "repository"
            ).get(id=definition_id, is_active=True)
        except WorkflowDefinition.DoesNotExist:
            return error_response(
                40401,
                "流程定义不存在或已停用",
                status_code=404,
            )

        developer_permission = IsProjectDeveloper()
        release = resolve_release(WorkflowInstance(definition=definition, biz_type=biz_type, biz_id=biz_id))
        if release is not None and not developer_permission._check(release.project, request.user):
            return error_response(40301, "没有在该发布所属项目发起审批的权限", status_code=403)
        projects = Project.objects.none()
        if definition.repository_id:
            projects = Project.objects.filter(
                Q(id=definition.project_id)
                | Q(
                    project_components__repository_id=definition.repository_id,
                    project_components__is_active=True,
                )
            ).distinct()
        elif definition.project_id:
            projects = Project.objects.filter(id=definition.project_id)
        if not any(developer_permission._check(project, request.user) for project in projects):
            return error_response(
                40301,
                "只有项目开发人员或管理员可以发起流程",
                status_code=403,
            )

        instance = WorkflowEngine.create_instance(
            definition=definition,
            biz_type=biz_type,
            biz_id=biz_id,
            user=request.user,
        )
        serializer = self.get_serializer(instance)
        return success_response(serializer.data, message="创建成功", status=201)

    def retrieve(self, request: Request, *args, **kwargs) -> Response:
        """查询实例详情"""
        try:
            uuid.UUID(str(kwargs["pk"]))
        except ValueError:
            return error_response(40400, "流程实例不存在或不可见", status_code=404)
        instance = self.get_queryset().filter(pk=kwargs["pk"]).first()
        if instance is None:
            instance = WorkflowInstance.objects.filter(pk=kwargs["pk"], review_scope__isnull=False).first()
            if instance is None or not instance.source_project_id or not _snapshot_assigns_user(instance, request.user):
                return error_response(40400, "流程实例不存在或不可见", status_code=404)
        serializer = self.get_serializer(instance)
        return success_response(serializer.data)

    @action(detail=True, methods=["get"], url_path="review-scope")
    def review_scope(self, request: Request, pk=None) -> Response:
        """按项目有效角色和本轮审批分配读取固定审查依据。"""
        from django.shortcuts import get_object_or_404

        from apps.project.models import ProjectMember
        from apps.release.models import ReleaseReviewScope
        from utils.permissions import ProjectRolePermission

        instance = get_object_or_404(WorkflowInstance.objects.select_related("source_project"), pk=pk)
        project = _review_source_project(instance)
        if not request.user.is_superuser and project is None:
            return error_response(40400, "本轮审查范围不存在或不可见", status_code=404)
        member = project and ProjectMember.objects.filter(project=project, user=request.user).exists()
        assigned = instance.tasks.filter(approver=request.user).exists() or _snapshot_assigns_user(instance, request.user)
        if not (request.user.is_superuser or member or assigned):
            return error_response(40400, "本轮审查范围不存在或不可见", status_code=404)
        scope = ReleaseReviewScope.objects.filter(instance=instance).first()
        if scope is None:
            return error_response(40400, "本轮未固定审查范围", status_code=404)
        role = ProjectRolePermission._effective_role(project, request.user) if member else None
        full_access = request.user.is_superuser or role in ("manager", "software_admin", "developer", "tester", "auditor")
        if not member and assigned:
            full_access = True
        data = {
            "status": scope.status, "base_tag": scope.base_tag, "base_git_hash": scope.base_git_hash,
            "head_git_hash": scope.head_git_hash,
            "warnings": scope.warnings if full_access else (["审查范围存在未覆盖内容"] if scope.warnings else []),
            "created_at": scope.created_at,
        }
        if full_access:
            from apps.workflow.ai_review_presentation import review_diff_payload

            data.update(context=scope.context, context_is_requirement=scope.context_is_requirement,
                        documents=scope.documents, **review_diff_payload(scope, instance.ai_reviews.all()))
        return success_response(data)

    @action(detail=True, methods=["get"], url_path="ai-review")
    def ai_review(self, request: Request, pk=None) -> Response:
        """摘要及完整报告按目标项目和本轮审批分配分别授权。"""
        from django.shortcuts import get_object_or_404

        from apps.project.models import ProjectMember
        from utils.permissions import ProjectRolePermission

        instance = get_object_or_404(WorkflowInstance.objects.select_related("source_project"), pk=pk)
        project = _review_source_project(instance)
        if not request.user.is_superuser and project is None:
            return error_response(40400, "本轮审查不存在或不可见", status_code=404)
        member = bool(project and ProjectMember.objects.filter(project=project, user=request.user).exists())
        assigned = instance.tasks.filter(approver=request.user).exists() or _snapshot_assigns_user(instance, request.user)
        if not (request.user.is_superuser or member or assigned):
            return error_response(40400, "本轮审查不存在或不可见", status_code=404)
        role = ProjectRolePermission._effective_role(project, request.user) if member else None
        full = request.user.is_superuser or role in ("manager", "software_admin", "developer", "tester", "auditor")
        if not member and assigned:
            full = True
        from apps.workflow.ai_review import _authorized_manager, _current, lease_expired
        from apps.workflow.ai_review_presentation import present_coverage

        node_names = {node.get("node_id"): node.get("node_name", "AI 代码审查") for node in (instance.node_config_snapshot or [])}
        reviews = []
        for run in instance.ai_reviews.select_related("skipped_by", "settings_version").order_by("created_at"):
            expired = lease_expired(run)
            if full:
                policy_version = (run.batch_results.get("__plan__") or {}).get("policy_version", 0)
                coverage = present_coverage(run.coverage, policy_version)
                summary = "审查执行中断或超时，等待重试" if expired else run.summary
            else:
                coverage = {key: run.coverage.get(key, 0) for key in ("total_files", "reviewed_files", "total_fragments", "reviewed_fragments", "eligible_files", "excluded_files")}
                if "manifest_complete" in run.coverage:
                    coverage["manifest_complete"] = run.coverage["manifest_complete"]
                coverage["warnings"] = ["审查存在提示或未覆盖内容"] if run.coverage.get("warnings") else []
                # 摘要使用固定文案，避免模型或后续执行记录将源码混入低权限响应。
                summary = {
                    "queued": "等待审查", "running": "审查进行中", "completed": "审查完成，等待人工决定",
                    "partial": "部分审查完成，未覆盖范围请由人工核查",
                    "failed": "审查未完成", "incomplete": "审查未完成", "first_release": "首次发布，已跳过 AI 审查",
                    "filtered": "全部文件按策略跳过，未执行 AI 审查，请人工核查",
                    "no_changes": "无代码变更", "skipped": "管理员已留理由跳过 AI 审查",
                    "canceled": "本轮已退回修改，未完成的审查已取消",
                }.get("failed" if expired else run.status, "审查状态未知")
            data = {"node_id": run.node_id, "node_name": node_names.get(run.node_id, "AI 代码审查"),
                    "status": "failed" if expired else run.status, "summary": summary, "coverage": coverage,
                    "can_recover": bool(_authorized_manager(request.user, project) and _current(instance, run.node_id)
                                        and (run.status in ("failed", "incomplete") or expired))}
            if full:
                from apps.system.review_settings import skill_metadata

                config = run.settings_version
                data["configuration"] = {"version_id": str(config.id), "model": config.model,
                                         "protocol": config.protocol, "skill": skill_metadata(config)}
                history = [{**item, "coverage": present_coverage(item.get("coverage") or {}, policy_version)} for item in run.history]
                data.update(dimensions=run.dimensions, findings=run.findings, history=history,
                            skip_reason=run.skip_reason, skipped_at=run.skipped_at,
                            skipped_by=str(run.skipped_by_id) if run.skipped_by_id else None,
                            skipped_by_name=(run.skipped_by.nickname or run.skipped_by.username) if run.skipped_by else "")
            reviews.append(data)
        return success_response({"reviews": reviews})

    @action(detail=True, methods=["get"], url_path="review-diff")
    def review_diff(self, request: Request, pk=None) -> Response:
        """仅向当前有完整审查权限的用户返回本轮固定代码差异。"""
        from django.shortcuts import get_object_or_404

        from apps.project.models import ProjectMember
        from apps.release.models import ReleaseReviewScope
        from utils.permissions import ProjectRolePermission

        instance = get_object_or_404(WorkflowInstance.objects.select_related("source_project"), pk=pk)
        project = _review_source_project(instance)
        member = bool(project and ProjectMember.objects.filter(project=project, user=request.user).exists())
        assigned = instance.tasks.filter(approver=request.user).exists() or _snapshot_assigns_user(instance, request.user)
        role = ProjectRolePermission._effective_role(project, request.user) if member else None
        full = request.user.is_superuser or role in ("manager", "software_admin", "developer", "tester", "auditor")
        if not member and project and assigned:
            full = True
        if not full or (not request.user.is_superuser and not project):
            return error_response(40400, "本轮代码差异不存在或不可见", status_code=404)
        scope = ReleaseReviewScope.objects.filter(instance=instance).first()
        if scope is None:
            return error_response(40400, "本轮未固定代码差异", status_code=404)
        from apps.workflow.ai_review_presentation import review_diff_payload

        return success_response({"status": scope.status, "base_git_hash": scope.base_git_hash,
                                 "head_git_hash": scope.head_git_hash,
                                 **review_diff_payload(scope, instance.ai_reviews.all())})
    @action(detail=True, methods=["get", "post"], url_path="remediations")
    def remediations(self, request: Request, pk=None) -> Response:
        """采纳意见和读取、处理跨轮整改项。"""
        from django.shortcuts import get_object_or_404

        from apps.workflow.remediation import list_items, mutate

        instance = get_object_or_404(WorkflowInstance, pk=pk)
        if request.method == "GET":
            return success_response(list_items(instance, request.user))

        class Input(serializers.Serializer):
            action = serializers.ChoiceField(choices=("adopt", "fix", "resolve", "dismiss"))
            node_id = serializers.CharField(required=False, max_length=100)
            finding_id = serializers.CharField(required=False, max_length=100)
            id = serializers.UUIDField(required=False)
            comment = serializers.CharField(required=False, allow_blank=True, max_length=4000, trim_whitespace=False)

            def validate(self, attrs):
                if attrs["action"] == "adopt" and not (attrs.get("node_id") and attrs.get("finding_id")):
                    raise serializers.ValidationError("请选择审查节点与意见")
                if attrs["action"] != "adopt" and not attrs.get("id"):
                    raise serializers.ValidationError("请选择整改项")
                return attrs

        data = Input(data=request.data)
        data.is_valid(raise_exception=True)
        return success_response({"item": mutate(instance.pk, request.user, data.validated_data)})

    @action(detail=True, methods=["post"], url_path="ai-review-retry")
    def ai_review_retry(self, request: Request, pk=None) -> Response:
        """重试当前失败审查，保留本轮依据。"""
        from rest_framework import serializers

        from apps.workflow.ai_review import recover_review

        class Input(serializers.Serializer):
            node_id = serializers.CharField(max_length=100)

        data = Input(data=request.data)
        data.is_valid(raise_exception=True)
        recover_review(pk, data.validated_data["node_id"], request.user)
        return success_response(message="已安排重新审查")

    @action(detail=True, methods=["post"], url_path="ai-review-skip")
    def ai_review_skip(self, request: Request, pk=None) -> Response:
        """由管理员留理由跳过当前失败审查，继续人工审批。"""
        from rest_framework import serializers

        from apps.workflow.ai_review import recover_review

        class Input(serializers.Serializer):
            node_id = serializers.CharField(max_length=100)
            reason = serializers.CharField(max_length=2000, trim_whitespace=True)

        data = Input(data=request.data)
        data.is_valid(raise_exception=True)
        recover_review(pk, data.validated_data["node_id"], request.user, skip_reason=data.validated_data["reason"])
        return success_response(message="已记录原因并转交人工审批")

    @action(detail=False, methods=["get"], url_path="initiated")
    def initiated(self, request: Request) -> Response:
        """我发起的：返回当前用户创建的流程实例列表，支持 status 过滤。"""
        queryset = self.get_queryset().filter(created_by=request.user)
        status = request.query_params.get("status")
        if status:
            queryset = queryset.filter(status=status)
        page = self.paginate_queryset(queryset)
        serializer = self.get_serializer(page, many=True)
        return self.get_paginated_response(serializer.data)

    @action(detail=True, methods=["post"], url_path="revoke")
    def revoke(self, request: Request, pk=None) -> Response:
        """发起人撤销实例"""
        instance = self.get_object()
        try:
            instance = WorkflowEngine.revoke_instance(instance, request.user)
        except Exception as exc:
            return error_response(40001, str(exc))
        serializer = self.get_serializer(instance)
        return success_response(serializer.data, message="流程已终止，发布申请已恢复草稿")


class WorkflowTaskViewSet(StandardReadOnlyModelViewSet):
    """
    审批任务视图集

    提供我的待办、我的已办以及审批操作 API。
    """

    queryset = WorkflowTask.objects.all()
    serializer_class = WorkflowTaskSerializer
    permission_classes = [IsAuthenticated]
    filter_backends = [DjangoFilterBackend, filters.OrderingFilter]
    filterset_fields = ["instance", "node_id", "status"]
    ordering_fields = ["created_at", "action_time"]
    ordering = ["-created_at"]

    def get_permissions(self):
        """任务分配仍需服从关联发布项目的维保写操作限制。"""
        if self.action in ("approve", "reject", "transfer", "rollback", "return_for_revision"):
            return [IsAuthenticated(), IsNotProjectMaintainer()]
        return super().get_permissions()

    def get_queryset(self):
        """根据用户身份返回可见任务"""
        if getattr(self, "swagger_fake_view", False):
            return WorkflowTask.objects.none()
        user = self.request.user
        queryset = WorkflowTask.objects.select_related("instance", "approver", "transferred_from")
        if user.is_superuser:
            return queryset.all()
        return queryset.filter(approver=user)

    @action(detail=False, methods=["get"], url_path="todo")
    def todo(self, request: Request) -> Response:
        """我的待办（严格按审批人过滤，超管也不放开全量）"""
        queryset = self.filter_queryset(
            self.get_queryset().filter(approver=request.user, status="pending")
        )
        page = self.paginate_queryset(queryset)
        serializer = self.get_serializer(page, many=True)
        return self.get_paginated_response(serializer.data)

    @action(detail=False, methods=["get"], url_path="done")
    def done(self, request: Request) -> Response:
        """我的已办（同样只限本人审批过的任务）"""
        queryset = self.get_queryset().filter(approver=request.user).exclude(status="pending")
        page = self.paginate_queryset(queryset)
        serializer = self.get_serializer(page, many=True)
        return self.get_paginated_response(serializer.data)

    @action(detail=True, methods=["post"], url_path="approve")
    def approve(self, request: Request, pk=None) -> Response:
        """审批通过"""
        task = self.get_object()
        comment = request.data.get("comment", "")
        try:
            instance = WorkflowEngine.process_task(task, "approve", comment, actor=request.user)
            if instance.status == "completed":
                ReleaseService.handle_workflow_completed(instance)
        except serializers.ValidationError as exc:
            # 抛出审批校验异常中的首条可读信息，避免前端仅看到 "'node_id'" 这类字段名
            message = self._extract_validation_message(exc)
            return error_response(40001, message)
        except Exception as exc:
            return error_response(40001, str(exc))
        serializer = self.get_serializer(task)
        return success_response(serializer.data, message="审批通过")

    @action(detail=True, methods=["post"], url_path="reject")
    def reject(self, request: Request, pk=None) -> Response:
        """审批驳回"""
        task = self.get_object()
        comment = request.data.get("comment", "")
        try:
            WorkflowEngine.process_task(task, "reject", comment, actor=request.user)
        except serializers.ValidationError as exc:
            message = self._extract_validation_message(exc)
            return error_response(40001, message)
        except Exception as exc:
            return error_response(40001, str(exc))
        serializer = self.get_serializer(task)
        return success_response(serializer.data, message="审批驳回")

    @action(detail=True, methods=["post"], url_path="transfer")
    def transfer(self, request: Request, pk=None) -> Response:
        """转交他人"""
        task = self.get_object()
        comment = request.data.get("comment", "")
        to_user_id = request.data.get("to_user_id")
        if not to_user_id:
            return error_response(40001, "to_user_id 不能为空")
        to_user = User.objects.filter(id=to_user_id).first()
        if not to_user:
            return error_response(40401, "目标用户不存在")
        try:
            WorkflowEngine.process_task(task, "transfer", comment, to_user)
        except serializers.ValidationError as exc:
            message = self._extract_validation_message(exc)
            return error_response(40001, message)
        except Exception as exc:
            return error_response(40001, str(exc))
        serializer = self.get_serializer(task)
        return success_response(serializer.data, message="转交成功")

    @action(detail=True, methods=["post"], url_path="return-for-revision")
    def return_for_revision(self, request: Request, pk=None) -> Response:
        """兼容旧退回接口，按驳回结束申请并保留审批记录。"""
        task = self.get_object()
        try:
            WorkflowEngine.process_task(task, "return_for_revision", request.data.get("comment", ""), actor=request.user)
        except serializers.ValidationError as exc:
            return error_response(40001, self._extract_validation_message(exc))
        task.refresh_from_db()
        return success_response(self.get_serializer(task).data, message="审批驳回")

    @action(detail=True, methods=["post"], url_path="rollback")
    def rollback(self, request: Request, pk=None) -> Response:
        """回退到上一节点或初始节点"""
        task = self.get_object()
        comment = request.data.get("comment", "")
        rollback_target = request.data.get("rollback_target")
        try:
            instance = WorkflowEngine.process_task(
                task,
                "rollback",
                comment,
                rollback_target=rollback_target,
            )
        except serializers.ValidationError as exc:
            message = self._extract_validation_message(exc)
            return error_response(40001, message)
        except Exception as exc:
            return error_response(40001, str(exc))

        serializer = self.get_serializer(task)

        if instance.status == "revoked":
            return success_response(serializer.data, message="已回退到初始节点，审批历史已保留")

        return success_response(serializer.data, message="回退成功")

    def _extract_validation_message(self, exc: serializers.ValidationError) -> str:
        """从 DRF ValidationError 中提取第一条可读错误信息。"""
        if not exc.detail:
            return "参数校验失败"
        first = exc.detail[0] if isinstance(exc.detail, list) else next(iter(exc.detail.values()))
        if isinstance(first, list):
            first = first[0]
        return str(first) if first else "参数校验失败"
