"""从 0011 的实际应用时间区分历史推定归属与登记时保存的创建者。"""
from datetime import timedelta
from importlib import import_module

import pytest
from django.apps import apps
from django.db import connection, connections
from django.db.backends.sqlite3.base import DatabaseWrapper
from django.db.migrations.executor import MigrationExecutor
from django.db.migrations.recorder import MigrationRecorder
from django.utils import timezone
from rest_framework.test import APIClient

from apps.repository.models import Repository


@pytest.fixture
def upgrade_database(tmp_path, django_db_blocker):
    """在独立数据库重放历史迁移，默认连接也指向该库，兼容早期迁移中的 ORM 调用。"""
    original = connections["default"]
    database = DatabaseWrapper({
        **original.settings_dict, "ENGINE": "django.db.backends.sqlite3",
        "NAME": str(tmp_path / "upgrade.sqlite3"), "OPTIONS": {},
    }, alias="default")
    with django_db_blocker.unblock():
        connections["default"] = database
        try:
            yield database
        finally:
            database.close()
            connections["default"] = original


def test_real_upgrade_keeps_inferred_owners_read_only(upgrade_database):
    def migrate(name):
        executor = MigrationExecutor(upgrade_database)
        return executor.migrate([("repository", name)]).apps

    old = migrate("0010_repository_uniq_physical_repository_identity")
    users = old.get_model("account", "User").objects
    lender = users.create(username="lender")
    leader = users.create(username="leader")
    credential = old.get_model("credential", "Credential").objects.create(
        name="旧凭证", owner=lender, cred_type="gitlab_token", auth_mode="token",
    )
    project = old.get_model("project", "Project").objects.create(code="OLD", name="旧项目", leader=leader)
    repos = old.get_model("repository", "Repository").objects
    with_credential = repos.create(name="凭证归属", url="https://git.example/lender.git", vendor="gitlab",
                                   repo_type="git", credential=credential, project=project)
    with_project = repos.create(name="负责人归属", url="https://git.example/leader.git", vendor="gitlab",
                                repo_type="git", project=project)
    inferred = migrate("0011_repository_created_by").get_model("repository", "Repository").objects
    assert inferred.get(pk=with_credential.pk).created_by_id == lender.pk
    assert inferred.get(pk=with_project.pk).created_by_id == leader.pk

    before_upgrade = migrate("0013_remove_repository_project")
    # 当时的登记接口保存规范化地址、项目路径和实际登录用户。
    registered = before_upgrade.get_model("repository", "Repository").objects.create(
        name="实际登记", url="https://git.example", external_identity="team/registered", repo_type="git", vendor="gitlab",
        created_by_id=lender.pk, credential_id=credential.pk,
    )
    executor = MigrationExecutor(upgrade_database)
    executor.migrate(executor.loader.graph.leaf_nodes())
    from apps.account.models import User

    for repo, user_id, granted in [(with_credential, lender.pk, False), (with_project, leader.pk, False),
                                   (registered, lender.pk, True)]:
        assert Repository.objects.get(pk=repo.pk).creator_recorded is granted
        client = APIClient()
        client.force_authenticate(User.objects.get(pk=user_id))
        url = f"/api/repositories/{repo.pk}/"
        assert client.get(url).data["data"]["can_delete"] is granted
        response = client.patch(url, {"name": "更新名称"})
        assert response.status_code == (200 if granted else 403), response.data


@pytest.mark.django_db
@pytest.mark.parametrize("has_receipt", [True, False])
def test_upgrade_receipt_and_timestamp_boundary(user, credential, has_receipt):
    api_client = APIClient()
    api_client.force_authenticate(user)
    receipt = MigrationRecorder(connection).migration_qs.filter(app="repository", name="0011_repository_created_by")
    applied = timezone.now() - timedelta(days=3)
    if has_receipt:
        receipt.update(applied=applied)
    else:
        receipt.delete()
    samples = [
        ("boundary", 0, user, credential),
        ("registered", 1, user, credential),
        ("unknown", 1, None, credential),
    ]
    repositories = {}
    for name, days, creator, bound_credential in samples:
        repo = Repository.objects.create(name=name, url=f"https://git.example/{name}.git",
                                         created_by=creator, credential=bound_credential)
        Repository.objects.filter(pk=repo.pk).update(created_at=applied + timedelta(days=days))
        repositories[name] = repo

    migration = import_module("apps.repository.migrations.0014_repository_creator_recorded")
    migration.mark_recorded_creators(apps, connection.schema_editor())

    for name, repo in repositories.items():
        repo.refresh_from_db()
        granted = has_receipt and name == "registered"
        assert repo.creator_recorded is granted
        if repo.created_by_id:
            url = f"/api/repositories/{repo.pk}/"
            assert api_client.get(url).data["data"]["can_test_connection"] is granted
            response = api_client.patch(url, {"name": "已改名", "creator_recorded": True}, format="json")
            assert response.status_code == (200 if granted else 403)
