from django.db import migrations, models
from django.db.migrations.recorder import MigrationRecorder


def mark_recorded_creators(apps, schema_editor):
    """0011 仅在迁移时推定旧仓库的归属，此后的登记接口才记录实际操作者。"""
    connection = schema_editor.connection
    applied = MigrationRecorder(connection).migration_qs.filter(
        app="repository", name="0011_repository_created_by",
    ).values_list("applied", flat=True).first()
    if applied is not None:
        repository = apps.get_model("repository", "Repository")
        repository.objects.using(connection.alias).filter(
            created_at__gt=applied, created_by__isnull=False,
        ).update(creator_recorded=True)


class Migration(migrations.Migration):
    dependencies = [("repository", "0013_remove_repository_project")]
    operations = [
        migrations.AddField(
            model_name="repository", name="creator_recorded",
            field=models.BooleanField(default=False, db_default=False, editable=False, verbose_name="已记录实际录入人"),
        ),
        migrations.RunPython(mark_recorded_creators, migrations.RunPython.noop),
    ]
