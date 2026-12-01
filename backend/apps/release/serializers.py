"""
发布管理序列化器

包含发布记录（ReleaseRecord）和发布关联提交（ReleaseCommit）的序列化器。
"""
from uuid import UUID

from django.db.models import Count, Q
from rest_framework import serializers

from apps.project.models import Project, ProjectComponent
from apps.release.models import (
    ReleaseCommit,
    ReleaseRecord,
    ReleaseReviewIssue,
    ReleaseReviewReply,
)
from apps.repository.models import Repository
from apps.system.models import OperationLog


class ReleaseRecordSerializer(serializers.ModelSerializer):
    """
    发布记录序列化器

    读取时展开项目/仓库/发布人信息，写入时校验项目归属与仓库一致性。
    详情场景下附带关联打包任务概要信息。
    """

    project_name = serializers.CharField(source="project.name", read_only=True)
    repository_name = serializers.CharField(source="repository.name", read_only=True)
    publisher_name = serializers.CharField(source="publisher.nickname", read_only=True, default="")
    status_display = serializers.CharField(source="get_status_display", read_only=True)
    release_type_display = serializers.CharField(source="get_release_type_display", read_only=True)
    version = serializers.CharField(required=False, allow_blank=True)
    tag_name = serializers.CharField(required=False, allow_blank=True)
    release_doc = serializers.CharField(required=False, allow_blank=True)
    review_context = serializers.CharField(required=False, allow_blank=True, max_length=20000, trim_whitespace=False)
    review_document_paths = serializers.ListField(
        child=serializers.CharField(max_length=500), required=False, allow_empty=True, max_length=20,
    )
    package_config_ids = serializers.ListField(
        child=serializers.UUIDField(),
        required=False,
        allow_empty=True,
    )
    branch = serializers.CharField(required=False, allow_blank=True)
    source_commit = serializers.CharField(required=False, write_only=True, max_length=64)
    source_rc = serializers.UUIDField(required=False, allow_null=True, write_only=True)
    package_tasks = serializers.SerializerMethodField()
    approval_summary = serializers.SerializerMethodField()
    review_issue_counts = serializers.SerializerMethodField()
    can_review = serializers.SerializerMethodField()
    can_reply = serializers.SerializerMethodField()
    cleanup_history = serializers.SerializerMethodField()
    revision_update_required = serializers.SerializerMethodField()

    def get_revision_update_required(self, obj):
        return bool(obj.status == "draft" and obj.revision_source_hash and obj.git_hash.lower() == obj.revision_source_hash.lower())

    def get_cleanup_history(self, obj):
        return [{"status": item.status, "message": item.message, "protected_by": item.protected_by,
                 "created_at": item.created_at, "actor_id": item.actor_id, "actor_name": str(item.actor) if item.actor else "已删除账号"}
                for item in obj.cleanup_attempts.select_related("actor").order_by("created_at")]

    def get_approval_summary(self, obj: ReleaseRecord) -> dict | None:
        """只展示本次发布的待办与决策记录，不把或签联动结束的任务计为人工审批。"""
        instance = obj.workflow_instance
        if (obj.status == "draft" or not instance or instance.biz_type != "release"
                or (instance.source_project_id and instance.source_project_id != obj.project_id)):
            return None
        try:
            if UUID(instance.biz_id) != obj.pk or (instance.source_biz_id and UUID(instance.source_biz_id) != obj.pk):
                return None
        except (ValueError, TypeError, AttributeError):
            return None

        pending = {}
        if instance.status == "running":
            tasks = instance.tasks.filter(status="pending", node_id=instance.current_node_id).select_related("approver")
            for task in tasks.order_by("created_at", "pk"):
                pending[task.approver_id] = str(task.approver)

        decisions = {"approved": {}, "rejected": {}, "historical_approved": {}, "historical_rejected": {}}
        logs = OperationLog.objects.filter(
            module="工作流审批", resource_type="workflow_task", workflow_instance_id=instance.pk,
            action__in=["approve", "reject"], result="success",
        ).order_by("created_at", "pk").values_list(
            "action", "user_id", "user__nickname", "user__username", "detail__actor_recorded",
            "detail__recorded_user_id", "detail__recorded_user_name", "pk",
        )
        for action, user_id, nickname, username, actor_recorded, recorded_id, recorded_name, log_id in logs:
            group = "approved" if action == "approve" else "rejected"
            if actor_recorded is not True:
                group = f"historical_{group}"
            decisions[group][str(recorded_id or user_id or log_id)] = recorded_name or nickname or username or "已删除账号"

        return {
            "status": instance.status,
            "pending": list(pending.values()),
            "ai_node": instance.status == "running" and not pending and instance.ai_reviews.filter(node_id=instance.current_node_id).exists(),
            **{key: list(names.values()) for key, names in decisions.items()},
        }

    class Meta:
        model = ReleaseRecord
        fields = [
            "id", "project", "project_name", "repository", "repository_name",
            "version", "tag_name", "redmine_url", "base_tag", "branch", "git_hash",
            "source_commit", "source_rc", "source_rc_version", "source_rc_tag", "source_rc_git_hash",
            "base_git_hash", "changes_initialized", "changes_warnings",
            "tag_cleanup_status", "tag_cleaned_at", "tag_cleaned_by", "tag_cleanup_reference", "cleanup_history",
            "release_type", "release_type_display", "status", "status_display", "workflow_instance",
            "release_doc", "review_context", "review_context_is_requirement", "review_document_paths", "doc_needs_regeneration", "revision_update_required", "has_revision_history", "related_changes", "updates",
            "has_config_changes", "config_change_doc",
            "impact_other", "impact_desc",
            "self_test_passed", "retest_passed",
            "package_config_ids",
            "review_issue_counts", "can_review", "can_reply",
            "publisher", "publisher_name",
            "package_tasks", "approval_summary",
            "rejected_reason", "released_at", "created_at", "updated_at",
        ]
        read_only_fields = [
            "id", "git_hash", "base_tag", "status", "workflow_instance", "doc_needs_regeneration", "has_revision_history",
            "base_git_hash", "changes_initialized", "changes_warnings",
            "tag_cleanup_status", "tag_cleaned_at", "tag_cleaned_by", "tag_cleanup_reference", "cleanup_history",
            "source_rc_version", "source_rc_tag", "source_rc_git_hash",
            "package_tasks", "rejected_reason",
            "released_at", "created_at", "updated_at",
        ]

    def to_representation(self, instance):
        data = super().to_representation(instance)
        data["source_rc"] = str(instance.source_rc_id) if instance.source_rc_id else None
        request = self.context.get("request")
        if request and not request.user.is_superuser:
            from utils.permissions import ProjectRolePermission

            role = ProjectRolePermission._effective_role(instance.project, request.user)
            if role in ("maintainer", "viewer"):
                data.pop("review_context", None)
                data.pop("review_context_is_requirement", None)
                data.pop("review_document_paths", None)
                if instance.workflow_instance_id and instance.workflow_instance.ai_reviews.exists():
                    # AI 审批驳回意见可能含源码，沿用审批意见的只读角色脱敏范围。
                    data["rejected_reason"] = "审批已驳回" if instance.status == "rejected" else ""
        return data

    def validate_review_document_paths(self, paths):
        from apps.release.review_scope import validate_document_paths

        return validate_document_paths(paths)

    def get_package_tasks(self, obj: ReleaseRecord) -> list[dict]:
        """返回该发布关联的打包任务概要。"""
        tasks = obj.package_tasks.all().order_by("-created_at") if hasattr(obj, "package_tasks") else []
        return [
            {
                "id": str(task.id),
                "name": task.name,
                "status": task.status,
                "status_display": task.get_status_display(),
                "build_type": task.build_type,
                "artifact_count": len(task.artifact_info or []),
                "started_at": task.started_at,
                "finished_at": task.finished_at,
                "created_at": task.created_at,
            }
            for task in tasks
        ]

    def get_review_issue_counts(self, obj: ReleaseRecord) -> dict:
        """整改意见聚合计数（total / open / replied / resolved）"""
        if not hasattr(obj, "_review_issue_counts_cache"):
            agg = obj.review_issues.aggregate(
                total=Count("id"),
                open_count=Count("id", filter=Q(status="open")),
                replied_count=Count("id", filter=Q(status="replied")),
                resolved_count=Count("id", filter=Q(status="resolved")),
            )
            obj._review_issue_counts_cache = {
                "total": agg["total"] or 0,
                "open": agg["open_count"] or 0,
                "replied": agg["replied_count"] or 0,
                "resolved": agg["resolved_count"] or 0,
            }
        return obj._review_issue_counts_cache

    def get_can_review(self, obj: ReleaseRecord) -> bool:
        """当前用户是否为审查员且发布已发布（可发起/判定整改）"""
        if obj.status != "released":
            return False
        request = self.context.get("request")
        user = request.user if request else None
        from apps.release.services import ReleaseReviewService
        from utils.permissions import IsNotProjectMaintainer

        permission = IsNotProjectMaintainer()
        return bool(request and permission.has_permission(request, None)
                    and permission.has_object_permission(request, None, obj) and ReleaseReviewService.can_review(user))

    def get_can_reply(self, obj: ReleaseRecord) -> bool:
        """当前用户是否为发布人（可回复整改意见）"""
        request = self.context.get("request")
        user = request.user if request else None
        if not user or user.is_anonymous:
            return False
        if user.is_superuser:
            return True
        from utils.permissions import IsNotProjectMaintainer

        permission = IsNotProjectMaintainer()
        return (str(obj.publisher_id) == str(user.id) and permission.has_permission(request, None)
                and permission.has_object_permission(request, None, obj))

    def validate_project(self, value: Project) -> Project:
        """
        校验用户必须是指定项目的开发者及以上（或超管）才能创建/修改发布

        Args:
            value: 项目实例

        Returns:
            项目实例

        Raises:
            serializers.ValidationError: 无权限时抛出
        """
        user = self.context["request"].user
        if user.is_superuser:
            return value
        from apps.project.services import visible_project_ids
        from utils.permissions import ProjectRolePermission

        if not visible_project_ids(user).filter(id=value.id).exists():
            raise serializers.ValidationError("只有项目成员才能创建/修改发布")
        role = ProjectRolePermission._effective_role(value, user)
        if role not in ("developer", "tester", "manager", "auditor", "software_admin"):
            raise serializers.ValidationError("只有项目成员才能创建/修改发布")
        return value

    def validate_repository(self, value: Repository) -> Repository:
        """
        校验仓库必须属于所选项目

        Args:
            value: 仓库实例

        Returns:
            仓库实例

        Raises:
            serializers.ValidationError: 项目不一致时抛出
        """
        project = self.initial_data.get("project") or getattr(self.instance, "project_id", None)
        if project and not ProjectComponent.objects.filter(
            project_id=project,
            repository=value,
            is_active=True,
        ).exists():
            raise serializers.ValidationError("该仓库未在当前项目中启用，请先关联仓库")
        return value

    def validate(self, attrs: dict) -> dict:
        """
        校验发布类型与分支一致性

        Args:
            attrs: 待校验属性

        Returns:
            校验通过的字典
        """
        if self.instance:
            if "source_commit" in attrs:
                raise serializers.ValidationError({"source_commit": "请预览并确认草稿的来源提交变更"})
            for field in ("project", "repository", "release_type"):
                if field in attrs and attrs[field] != getattr(self.instance, field):
                    raise serializers.ValidationError({field: "草稿不能更换项目、仓库或发布类型，请重新创建"})
        marked = attrs.get("review_context_is_requirement", getattr(self.instance, "review_context_is_requirement", False))
        context = attrs.get("review_context", getattr(self.instance, "review_context", ""))
        paths = attrs.get("review_document_paths", getattr(self.instance, "review_document_paths", []))
        if marked and not (context.strip() or paths):
            raise serializers.ValidationError({"review_context_is_requirement": "请先填写真实需求说明或文档路径"})
        release_type = attrs.get("release_type", getattr(self.instance, "release_type", "formal"))
        branch = attrs.get("branch", getattr(self.instance, "branch", ""))
        source_rc = attrs.get("source_rc", getattr(self.instance, "source_rc_id", None))
        if not branch and not (release_type == "formal" and source_rc):
            raise serializers.ValidationError({"branch": "请选择分支"})
        if release_type != "formal" and attrs.get("source_rc"):
            raise serializers.ValidationError({"source_rc": "只有正式版可选择来源 RC"})
        return attrs


class ReleaseListSerializer(serializers.ModelSerializer):
    """
    发布列表序列化器

    字段精简，适合列表展示。
    """

    project_name = serializers.CharField(source="project.name", read_only=True)
    component_name = serializers.CharField(read_only=True)
    repository_name = serializers.CharField(source="repository.name", read_only=True)
    publisher_name = serializers.CharField(source="publisher.nickname", read_only=True, default="")
    status_display = serializers.CharField(source="get_status_display", read_only=True)
    release_type_display = serializers.CharField(source="get_release_type_display", read_only=True)
    commit_total = serializers.SerializerMethodField(read_only=True)
    pass_count = serializers.SerializerMethodField(read_only=True)
    warning_count = serializers.SerializerMethodField(read_only=True)
    illegal_count = serializers.SerializerMethodField(read_only=True)
    has_doc = serializers.SerializerMethodField(read_only=True)
    update_summary = serializers.SerializerMethodField()
    package_summary = serializers.SerializerMethodField()
    # 待整改（open）/ 待复核（replied）整改意见数，由视图 get_queryset 注解提供
    open_review_count = serializers.IntegerField(read_only=True, default=0)
    replied_review_count = serializers.IntegerField(read_only=True, default=0)

    class Meta:
        model = ReleaseRecord
        fields = [
            "id", "project", "project_name", "repository", "repository_name", "component_name",
            "version", "tag_name", "redmine_url", "release_type", "release_type_display",
            "status", "status_display", "branch", "publisher_name", "released_at", "created_at",
            "commit_total", "pass_count", "warning_count", "illegal_count", "has_doc",
            "open_review_count", "replied_review_count", "update_summary", "package_summary",
        ]

    def get_update_summary(self, obj: ReleaseRecord) -> str:
        from apps.release.dashboard import release_update_summary

        return release_update_summary(obj)

    def get_package_summary(self, obj: ReleaseRecord) -> dict:
        from apps.release.dashboard import release_package_summary

        return release_package_summary(obj)

    def _review_counts(self, obj: ReleaseRecord) -> dict:
        """聚合该发布关联提交的审查结果计数（单次查询，结果缓存到实例上）"""
        if not hasattr(obj, "_review_counts_cache"):
            obj._review_counts_cache = obj.release_commits.aggregate(
                total=Count("id"),
                pass_count=Count("id", filter=Q(commit__review_status="pass")),
                warning_count=Count("id", filter=Q(commit__review_status="warning")),
                illegal_count=Count("id", filter=Q(commit__review_status="illegal")),
            )
        return obj._review_counts_cache

    def get_commit_total(self, obj: ReleaseRecord) -> int:
        """提交总数"""
        return self._review_counts(obj)["total"] or 0

    def get_pass_count(self, obj: ReleaseRecord) -> int:
        """通过数"""
        return self._review_counts(obj)["pass_count"] or 0

    def get_warning_count(self, obj: ReleaseRecord) -> int:
        """警告数"""
        return self._review_counts(obj)["warning_count"] or 0

    def get_illegal_count(self, obj: ReleaseRecord) -> int:
        """非法数"""
        return self._review_counts(obj)["illegal_count"] or 0

    def get_has_doc(self, obj: ReleaseRecord) -> bool:
        """是否已生成有效的发布说明文档（Markdown 两列表格）"""
        doc = (obj.release_doc or "").strip()
        if not doc:
            return False
        # 旧版 release_doc 为 JSON 格式，非有效 Markdown 表格，视为无文档
        return "| 项目 | 内容 |" in doc or doc.startswith("|")


class ReleaseCommitSerializer(serializers.ModelSerializer):
    """
    发布关联提交序列化器

    读取时展开 commit 的哈希、作者、消息和审查状态。
    """

    commit_id = serializers.UUIDField(source="commit.id", read_only=True)
    commit_hash = serializers.CharField(source="commit.commit_hash", read_only=True)
    author = serializers.CharField(source="commit.author", read_only=True)
    message = serializers.CharField(source="commit.message", read_only=True)
    review_status = serializers.CharField(source="commit.review_status", read_only=True)
    review_reason = serializers.CharField(source="commit.review_reason", read_only=True)
    parsed_result = serializers.JSONField(source="commit.parsed_message", read_only=True)
    committed_at = serializers.DateTimeField(source="commit.committed_at", read_only=True)

    class Meta:
        model = ReleaseCommit
        fields = [
            "id", "commit_id", "commit_hash", "author", "message",
            "review_status", "review_reason", "parsed_result",
            "committed_at", "is_included", "edited_content",
        ]
        read_only_fields = [
            "id", "commit_id", "commit_hash", "author", "message",
            "review_status", "review_reason", "parsed_result", "committed_at",
        ]


class ReleaseReviewReplySerializer(serializers.ModelSerializer):
    """
    整改意见回复序列化器
    """

    author_name = serializers.CharField(source="author.nickname", read_only=True, default="")
    author = serializers.UUIDField(read_only=True)

    class Meta:
        model = ReleaseReviewReply
        fields = ["id", "author", "author_name", "content", "created_at"]


class ReleaseReviewIssueSerializer(serializers.ModelSerializer):
    """
    发布文档整改意见序列化器

    附带回应对话时间线、状态展示与当前用户判定权限（can_judge）。
    """

    author_name = serializers.CharField(source="author.nickname", read_only=True, default="")
    status_display = serializers.CharField(source="get_status_display", read_only=True)
    resolved_by_name = serializers.CharField(source="resolved_by.nickname", read_only=True, default="")
    replies = ReleaseReviewReplySerializer(many=True, read_only=True)
    can_judge = serializers.SerializerMethodField()

    class Meta:
        model = ReleaseReviewIssue
        fields = [
            "id", "author", "author_name", "content", "status", "status_display",
            "resolved_by", "resolved_by_name", "resolved_at",
            "replies", "can_judge", "created_at", "updated_at",
        ]
        read_only_fields = fields

    def get_can_judge(self, obj: ReleaseReviewIssue) -> bool:
        """当前用户是否为意见发起人（或超管），可判定通过/驳回"""
        request = self.context.get("request")
        user = request.user if request else None
        if not user or user.is_anonymous:
            return False
        if user.is_superuser:
            return True
        from utils.permissions import IsNotProjectMaintainer

        return str(obj.author_id) == str(user.id) and IsNotProjectMaintainer().has_object_permission(request, None, obj.release)
