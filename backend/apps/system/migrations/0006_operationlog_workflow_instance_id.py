from uuid import UUID

from django.db import migrations, models


def link_existing_decisions(apps, schema_editor):
    """按仍存在的原始任务绑定审批轮次，无法核验的日志保留原状。"""
    database = schema_editor.connection.alias
    logs = apps.get_model("system", "OperationLog").objects.using(database)
    tasks = apps.get_model("workflow", "WorkflowTask").objects.using(database)
    decisions = logs.filter(module="工作流审批", resource_type="workflow_task", action__in=["approve", "reject"],
                            workflow_instance_id__isnull=True)
    last_pk = None
    while True:
        batch = decisions if last_pk is None else decisions.filter(pk__gt=last_pk)
        rows = list(batch.order_by("pk").select_related("user").only(
            "id", "resource_id", "user__nickname", "user__username", "action", "detail",
        )[:500])
        if not rows:
            break
        last_pk = rows[-1].pk
        task_ids = {}
        for log in rows:
            try:
                task_ids[log.pk] = UUID(log.resource_id)
            except (TypeError, ValueError):
                continue
        targets = tasks.only("id", "instance_id", "approver_id").in_bulk(set(task_ids.values()))
        updated = []
        for log in rows:
            task = targets.get(task_ids.get(log.pk))
            if task is None:
                continue
            log.workflow_instance_id = task.instance_id
            if log.user_id and isinstance(log.detail, dict):
                log.detail["recorded_user_name"] = log.user.nickname or log.user.username
                log.detail["recorded_user_id"] = str(log.user_id)
                # 旧版驳回日志可能只记指派人；与指派人不同的账号才可辨认为代办人。
                if log.action == "reject" and log.user_id != task.approver_id:
                    log.detail.setdefault("actor_recorded", True)
            updated.append(log)
        logs.bulk_update(updated, ["workflow_instance_id", "detail"], batch_size=500)


class Migration(migrations.Migration):
    dependencies = [("system", "0005_reviewskillversion"), ("workflow", "0019_aireviewremediation_and_more")]

    operations = [
        migrations.AddField(
            model_name="operationlog",
            name="workflow_instance_id",
            field=models.UUIDField(blank=True, db_index=True, editable=False, null=True, verbose_name="审批决策所属流程"),
        ),
        migrations.RunPython(link_existing_decisions, migrations.RunPython.noop),
    ]
