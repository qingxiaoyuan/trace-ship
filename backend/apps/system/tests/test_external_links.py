"""菜单外链的配置、可见范围与站内推送回归。"""
import pytest
from rest_framework.test import APIClient

from apps.account.models import Permission, Role, User, UserRole

pytestmark = pytest.mark.django_db
BASE = "/api/system/external-links/"


def client_for(user):
    client = APIClient()
    client.force_authenticate(user=user)
    return client


def menus(client):
    return [
        item for item in client.get("/api/auth/menus/").data["data"]
        if item["path"].startswith("/external-links/")
    ]


def test_link_lifecycle_and_notification_audience():
    admin = User.objects.create(username="admin-links", is_superuser=True)
    manager = User.objects.create(username="配置员")
    sender = User.objects.create(username="通知员")
    member = User.objects.create(username="成员")
    outsider = User.objects.create(username="其他人")
    disabled = User.objects.create(username="停用人员", is_active=False)
    User.objects.create(username="停用超管", is_superuser=True, is_active=False)
    roles = [Role.objects.create(code=name, name=name) for name in ("研发一组", "研发二组")]
    for role in roles:
        UserRole.objects.create(user=member, role=role)
        UserRole.objects.create(user=disabled, role=role)
    for actor, code in [(manager, "system.config"), (sender, "system.notification")]:
        role = Role.objects.create(code=code, name=code)
        role.permissions.add(Permission.objects.get(code=code))
        UserRole.objects.create(user=actor, role=role)

    config = client_for(manager)
    reader = client_for(member)
    other = client_for(outsider)
    payload = {"name": "工单系统", "url": "http://tickets/help?tab=mine#today",
               "roles": [str(role.pk) for role in roles], "enabled": True}
    assert other.post(BASE, payload, format="json").status_code == 403
    created = config.post(BASE, payload, format="json").data["data"]
    link_id = created["id"]
    detail = f"{BASE}{link_id}/"
    target = detail + "target/"
    push = detail + "push/"
    assert len(menus(reader)) == 1
    assert menus(reader)[0]["path"] == f"/external-links/{link_id}"
    assert payload["url"] not in str(menus(reader))
    assert menus(other) == []
    assert len(menus(client_for(admin))) == 1
    assert other.get(target).status_code == 404
    assert other.get(detail).status_code == 403
    assert reader.get(BASE).status_code == 403
    assert reader.get(target).data["data"]["url"] == payload["url"]
    assert member.notifications.count() == 0
    assert config.post(push).status_code == 403
    assert client_for(sender).post(push).status_code == 403

    UserRole.objects.create(user=manager, role=sender.user_roles.get().role)
    assert config.post(push, {"user_ids": [str(outsider.pk)]}, format="json").data["data"]["count"] == 2
    notice = member.notifications.get()
    assert (notice.related_type, notice.related_id) == ("external_link", link_id)
    assert payload["url"] not in notice.content
    assert admin.notifications.count() == 1
    assert not outsider.notifications.exists()
    assert not disabled.notifications.exists()

    payload["url"] = "https://tickets.example.com/new"
    assert config.put(detail, payload, format="json").status_code == 200
    assert reader.get(target).data["data"]["url"] == payload["url"]
    member.user_roles.all().delete()
    assert reader.get(target).status_code == 404
    assert menus(reader) == []
    assert config.patch(detail, {"enabled": False}, format="json").status_code == 200
    assert menus(client_for(admin)) == []
    assert client_for(admin).get(target).status_code == 404
    refused = config.post(push)
    assert refused.status_code == 400
    assert (refused.data["code"], refused.data["message"]) == (40001, "请先启用此外链再推送")
    assert config.delete(detail).status_code == 200
    assert config.post(push).status_code == 404
    assert reader.get(target).status_code == 404
    assert member.notifications.filter(pk=notice.pk).exists()


@pytest.mark.parametrize("url", ["javascript:alert(1)", "//example.com", "ftp://example.com",
                                 "https://user:pass@example.com", "https://", "http://bad:port"])
def test_reject_invalid_external_target(url):
    client = client_for(User.objects.create(username="配置超管", is_superuser=True))
    role = Role.objects.create(code="viewer", name="读者")
    result = client.post(BASE, {"name": "链接", "url": url, "roles": [str(role.pk)]}, format="json")
    assert result.status_code == 400


def test_each_link_has_its_own_roles_and_changes_apply_immediately():
    admin = client_for(User.objects.create(username="管理员", is_superuser=True))
    member = User.objects.create(username="读者")
    reader = client_for(member)
    first = Role.objects.create(code="first", name="一组")
    second = Role.objects.create(code="second", name="二组")
    UserRole.objects.create(user=member, role=first)
    payload = {"name": "团队知识库", "url": "https://wiki.example.com"}
    assert admin.post(BASE, {**payload, "roles": []}, format="json").status_code == 400
    link_ids = [admin.post(BASE, {**payload, "roles": [str(role.id)]}, format="json").data["data"]["id"]
                for role in (first, second)]
    assert [item["path"] for item in menus(reader)] == [f"/external-links/{link_ids[0]}"]
    target = f"{BASE}{link_ids[0]}/target/"
    assert APIClient().get(target).status_code in (401, 403)
    assert "no-store" in reader.get(target)["Cache-Control"]
    assert admin.patch(f"{BASE}{link_ids[0]}/", {"roles": [str(second.id)]}, format="json").status_code == 200
    assert menus(reader) == []
    assert reader.get(target).status_code == 404
