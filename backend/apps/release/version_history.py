"""按项目、物理仓库与发布类型读取已发布历史。"""

from django.db.models import Count, F, QuerySet, Window
from django.shortcuts import get_object_or_404
from rest_framework import serializers

from apps.account.models import User
from apps.project.services import visible_project_ids
from apps.release.models import ReleaseRecord


class HistoryScope(serializers.Serializer):
    project = serializers.UUIDField()
    repository = serializers.UUIDField()
    release_type = serializers.ChoiceField(choices=ReleaseRecord.RELEASE_TYPE_CHOICES)

    def releases(self, user: User) -> QuerySet:
        scope = self.validated_data
        return ReleaseRecord.objects.filter(
            project_id__in=visible_project_ids(user), project_id=scope["project"],
            repository_id=scope["repository"], release_type=scope["release_type"], status="released",
        ).annotate(releases_at_time=Window(Count("released_at"), partition_by=F("released_at")))

    def records(self, user: User) -> QuerySet:
        return self.releases(user).order_by(F("released_at").desc(nulls_last=True), "-id").values(
            "id", "version", "tag_name", "released_at", "releases_at_time",
        )


class HistoryRange(HistoryScope):
    start = serializers.UUIDField()
    end = serializers.UUIDField()

    def documents(self, user: User) -> QuerySet:
        releases = self.releases(user)
        endpoints = releases.only("id", "released_at")
        start = get_object_or_404(endpoints, pk=self.validated_data["start"])
        end = get_object_or_404(endpoints, pk=self.validated_data["end"])
        if not start.released_at or not end.released_at:
            raise serializers.ValidationError({"detail": "缺少发布时间的版本无法确定对比区间"})
        if start.pk == end.pk:
            raise serializers.ValidationError({"detail": "请选择两个不同的版本"})
        boundary_times = (start.released_at, end.released_at)
        same_time_versions = releases.filter(released_at__in=boundary_times).exclude(pk__in=(start.pk, end.pk))
        if start.released_at == end.released_at or same_time_versions.exists():
            raise serializers.ValidationError({"detail": "所选端点存在相同发布时间的其他版本，无法确定先后，请另选起止版本"})
        if start.released_at > end.released_at:
            raise serializers.ValidationError({"detail": "目标版本必须晚于起始版本"})
        # 区间仅按时间裁切。同刻的内部记录全部返回，主键只稳定分页。
        interval = releases.filter(released_at__gt=start.released_at, released_at__lte=end.released_at)
        return interval.order_by("released_at", "id").values(
            "id", "version", "tag_name", "released_at", "releases_at_time", "release_doc",
        )
