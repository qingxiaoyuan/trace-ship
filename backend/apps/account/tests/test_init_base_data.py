"""后端升级时重复初始化基础数据的权限回归测试。"""
from io import StringIO

import pytest
from django.core.management import call_command
from rest_framework.test import APIClient

from apps.account.models import Permission, Role, User


@pytest.mark.django_db
@pytest.mark.parametrize(
    ("code", "expected"),
    [
        ("developer", {"project.view", "project.create"}),
        ("tester", set()),
        ("auditor", {"release.view"}),
        ("viewer", {"project.view", "workflow.view"}),
        ("super_admin", {"system.role"}),
    ],
)
def test_upgrade_preserves_saved_permissions(code: str, expected: set[str]) -> None:
    """从角色管理保存新增、撤销或清空权限，升级后按同一角色回读。"""
    call_command("init_base_data", stdout=StringIO())
    role = Role.objects.get(code=code)
    client = APIClient()
    client.force_authenticate(user=User.objects.get(username="admin"))
    url = f"/api/account/roles/{role.pk}/"
    response = client.put(url, {
        "code": code,
        "name": role.name,
        "permission_ids": [str(p.pk) for p in Permission.objects.filter(code__in=expected)],
    }, format="json")
    assert response.status_code == 200, response.data

    def saved_codes() -> set[str]:
        result = client.get(url)
        assert result.status_code == 200, result.data
        return {item["code"] for item in result.data["data"]["permissions"]}

    assert saved_codes() == expected
    call_command("init_base_data", stdout=StringIO())
    assert saved_codes() == expected


@pytest.mark.django_db
def test_initialization_creates_missing_defaults() -> None:
    """补建缺失的权限和角色时，已有空角色仍保持为空。"""
    existing = Role.objects.create(code="tester", name="测试人员")
    call_command("init_base_data", stdout=StringIO())
    developer = Role.objects.get(code="developer")
    assert developer.permissions.filter(code="release.create").exists()
    assert Role.objects.get(code="super_admin").permissions.filter(code="system.role").exists()
    assert not existing.permissions.exists()
