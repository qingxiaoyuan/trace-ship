"""跨项目 OA 归档目录。跨项目授权只作用于此目录的已建单正式发布。"""

from django.db.models import Exists, OuterRef, Prefetch, Subquery
from django.http import FileResponse
from django.utils.decorators import method_decorator
from django.views.decorators.cache import never_cache
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import extend_schema
from rest_framework import serializers
from rest_framework.decorators import action
from rest_framework.permissions import BasePermission, IsAuthenticated

from apps.release.archive_source import collect_download, start_download
from apps.release.models import OaArchiveApplication, ReleaseRecord
from utils.permissions import IsFromDownloadNetwork
from utils.provider.exceptions import ProviderError
from utils.response import error_response, success_response
from utils.viewsets import StandardReadOnlyModelViewSet


class IsArchiveAdmin(BasePermission):
    message = "仅归档管理员和超级管理员可查看 OA 归档"

    def has_permission(self, request, view):
        return request.user.is_superuser or request.user.is_archive_admin


class ArchiveReleaseSerializer(serializers.ModelSerializer):
    project_name = serializers.CharField(source="project.name")
    repository_name = serializers.CharField(source="repository.name")
    software_name = serializers.CharField(read_only=True)
    archived_at = serializers.DateTimeField(read_only=True)

    class Meta:
        model = ReleaseRecord
        fields = ["id", "project_name", "repository_name", "software_name", "version",
                  "tag_name", "released_at", "archived_at"]


class ArchiveApplicationSerializer(serializers.ModelSerializer):
    software_name = serializers.CharField(source="form.soft_name", default="", read_only=True)
    operator = serializers.SerializerMethodField()

    class Meta:
        model = OaArchiveApplication
        fields = ["id", "status", "created_at", "operator", "software_name", "soft_number", "message"]

    def get_operator(self, record) -> str:
        return record.operator_snapshot.get("nickname") or record.operator_snapshot.get("username", "")


class ArchiveDetailSerializer(ArchiveReleaseSerializer):
    applications = ArchiveApplicationSerializer(source="oa_applications", many=True, read_only=True)

    class Meta(ArchiveReleaseSerializer.Meta):
        fields = [*ArchiveReleaseSerializer.Meta.fields, "release_doc", "git_hash", "applications"]


@method_decorator(never_cache, name="dispatch")
class ArchiveCatalogViewSet(StandardReadOnlyModelViewSet):
    serializer_class = ArchiveReleaseSerializer
    permission_classes = [IsAuthenticated, IsArchiveAdmin]
    lookup_value_regex = "[0-9a-fA-F-]{36}"

    def get_serializer_class(self):
        return ArchiveDetailSerializer if self.action == "retrieve" else ArchiveReleaseSerializer

    def get_permissions(self):
        permissions = super().get_permissions()
        if self.action == "source":
            permissions.append(IsFromDownloadNetwork())
        return permissions

    def get_queryset(self):
        successes = OaArchiveApplication.objects.filter(release_id=OuterRef("pk"), status="success")
        releases = ReleaseRecord.objects.filter(
            Exists(successes), release_type="formal", status="released"
        ).select_related("project", "repository").annotate(
            software_name=Subquery(successes.values("form__soft_name")[:1]),
            archived_at=Subquery(successes.values("created_at")[:1]),
        ).order_by("-archived_at", "-pk")

        if self.action == "retrieve":
            history = OaArchiveApplication.objects.only(
                "id", "release_id", "status", "created_at", "operator_snapshot", "form", "soft_number", "message",
            )
            return releases.prefetch_related(Prefetch("oa_applications", queryset=history))
        return releases.defer("release_doc")

    @extend_schema(responses={(200, "application/zip"): OpenApiTypes.BINARY, 202: OpenApiTypes.OBJECT})
    @action(detail=True, methods=["get"])
    def source(self, request, pk=None):
        release = self.get_object()
        try:
            ticket = request.query_params.get("ticket")
            if ticket:
                archive = collect_download(release, request.user, ticket)
            else:
                ticket = start_download(release, request.user)
                archive = None if request.headers.get("Prefer") == "respond-async" else collect_download(release, request.user, ticket)
        except ProviderError as exc:
            return error_response(40901, str(exc), status_code=409)
        if archive is None:
            response = success_response({"ticket": ticket}, "源码正在准备", status=202)
            response["Retry-After"] = "2"
            return response
        return FileResponse(archive, as_attachment=True, filename=f"{release.version}-{release.git_hash}.zip",
                            content_type="application/zip")
