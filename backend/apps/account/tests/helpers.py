"""账号接口测试共用的用户创建和列表回读操作。"""
from rest_framework.test import APIClient

from apps.account.models import Role, User


def get_user_row(client: APIClient, username: str) -> dict:
    """通过管理列表按用户名回读授权结果。"""
    response = client.get("/api/account/users/", {"keyword": username})
    assert response.status_code == 200, response.data
    rows = response.data["data"]["results"]
    matches = [row for row in rows if row["username"] == username]
    assert len(matches) == 1, f"列表应包含唯一账号 {username}"
    return matches[0]


def precreate_ldap_user(username: str, role_codes: list[str]) -> User:
    """通过管理员接口预建从未登录的 LDAP 账号，确保默认开发角色可用。"""
    Role.objects.create(name="开发人员", code="developer")
    Role.objects.create(name="测试人员", code="tester")
    admin = APIClient()
    admin.force_authenticate(user=User.objects.create_user(username="admin", is_superuser=True))
    response = admin.post("/api/account/users/", {
        "username": username,
        "source": "ldap",
        "password": "testpass123",
        "role_ids": [str(role.id) for role in Role.objects.filter(code__in=role_codes)],
    }, format="json")
    assert response.status_code == 200, response.data
    user = User.objects.get(username=username, source="ldap")
    assert user.last_login is None
    assert list(user.user_roles.values_list("role__code", flat=True)) == role_codes
    return user
