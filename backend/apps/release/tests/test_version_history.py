"""维保发布历史按项目隔离，比较已保存说明的左开右闭区间。"""
from datetime import timedelta
from uuid import UUID

import pytest
from django.utils import timezone
from rest_framework.test import APIClient

from apps.account.models import User
from apps.project.models import Project, ProjectMember
from apps.release.models import ReleaseRecord
from apps.repository.models import Repository

pytestmark = pytest.mark.django_db
URL = "/api/releases/version-history/"


@pytest.mark.parametrize("release_type", ["formal", "rc", "beta"])
def test_scoped_history_and_changes(user, project, repository, release_type):
    reader = User.objects.create_user(username="history-reader")
    member = ProjectMember.objects.create(project=project, user=reader, role="maintainer")
    other_project = Project.objects.create(code="HISTORY-HIDDEN", name="另一项目")
    other_repo = Repository.objects.create(name="另一仓库", url="https://example.invalid/other", created_by=user)
    published = timezone.now()

    def record(index, **overrides):
        fields = dict(project=project, repository=repository, publisher=user, version=f"V{index}",
                      id=UUID(int=index), tag_name=f"tag-{index}", status="released", release_type=release_type,
                      released_at=published + timedelta(minutes=index), release_doc=f"保存的文档{index}")
        return ReleaseRecord.objects.create(**{**fields, **overrides})

    older = record(20, released_at=published - timedelta(days=1))
    start = record(2)
    middle = record(3, release_doc="人工修订" * 130 + "尾部")
    end = record(4)
    newer = record(5)
    undated = record(6, released_at=None)
    hidden = record(7, project=other_project, released_at=start.released_at)
    another_type = record(8, release_type="rc" if release_type == "formal" else "formal", released_at=end.released_at)
    draft = record(9, status="draft", released_at=end.released_at)
    other = record(10, repository=other_repo, released_at=start.released_at)

    client = APIClient()
    scope = {"project": str(project.id), "repository": str(repository.id), "release_type": release_type}
    assert client.get(URL, scope).status_code == 401
    client.force_authenticate(reader)
    summary = client.get("/api/releases/dashboard/maintainer-summary/").json()["data"]
    assert [row["id"] for row in summary["projects"]] == [str(project.id)]
    assert summary["software_count"] == 1
    project_scope = summary["projects"][0]
    assert [item["id"] for item in project_scope["software"]] == [str(repository.pk)]
    assert project_scope["historical_repositories"] == [{"id": str(other_repo.pk), "name": other_repo.name}]
    historical_scope = {**scope, "repository": str(other_repo.pk)}
    assert [row["id"] for row in client.get(URL, historical_scope).json()["data"]] == [str(other.pk)]
    assert client.get(URL, {}).status_code == 400
    records = client.get(URL, scope).json()["data"]
    assert [row["id"] for row in records] == [str(item.pk) for item in (newer, end, middle, start, older, undated)]
    assert "release_doc" not in records[0]
    assert [row["releases_at_time"] for row in records] == [1, 1, 1, 1, 1, 0]

    compare = {**scope, "start": str(start.pk), "end": str(end.pk), "page_size": 1}
    changes_url = URL + "changes/"
    first = client.get(changes_url, compare).json()["data"]
    assert first["total"] == 2
    assert first["results"][0]["release_doc"] == middle.release_doc
    assert client.get(changes_url, {**compare, "page": 2}).json()["data"]["results"][0]["id"] == str(end.pk)
    for invalid in (hidden, another_type, draft, other):
        assert client.get(changes_url, {**compare, "start": str(invalid.pk)}).status_code == 404
    for invalid in (end, newer, undated):
        assert client.get(changes_url, {**compare, "start": str(invalid.pk)}).status_code == 400
    # 在区间内部同刻发布的两版必须完整收录。任一版作端点都无法证明先后。
    twin = record(1, released_at=middle.released_at)
    interval = client.get(changes_url, {**compare, "page_size": 10}).json()["data"]["results"]
    assert [(row["id"], row["releases_at_time"]) for row in interval] == [
        (str(twin.pk), 2), (str(middle.pk), 2), (str(end.pk), 1),
    ]
    for boundary in (middle, twin):
        for field in ("start", "end"):
            response = client.get(changes_url, {**compare, field: str(boundary.pk)})
            assert response.status_code == 400
            assert "相同发布时间" in response.content.decode()
    assert client.get(changes_url, {**compare, "start": str(twin.pk), "end": str(middle.pk)}).status_code == 400
    member.delete()
    assert client.get(URL, scope).json()["data"] == []
    assert client.get(changes_url, compare).status_code == 404
