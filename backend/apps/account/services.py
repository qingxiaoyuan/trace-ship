"""账号登录时的角色初始化。"""
from apps.account.models import Role, User, UserRole


def initialize_login_roles(user: User, *, created: bool) -> None:
    """仅为本次登录自动创建的账号设置默认角色，已有账号允许保留空角色。"""
    if not created or user.user_roles.exists():
        return
    developer = Role.objects.filter(code="developer").first()
    if developer:
        UserRole.objects.get_or_create(user=user, role=developer)
