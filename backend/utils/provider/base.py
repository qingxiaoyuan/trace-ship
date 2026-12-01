"""
Provider 抽象基类与数据类

定义 Git 平台统一适配器接口以及 Commit/Branch/Tag 信息的数据结构。
"""
import re
from abc import ABC, abstractmethod
from dataclasses import dataclass
from datetime import datetime
from typing import TypeGuard


def is_full_commit_hash(value: object) -> TypeGuard[str]:
    """Git 的 SHA-1 或 SHA-256 完整提交号。"""
    return isinstance(value, str) and re.fullmatch(r"[0-9a-fA-F]{40}|[0-9a-fA-F]{64}", value) is not None


@dataclass
class CommitInfo:
    """
    提交信息数据类

    Attributes:
        hash: 提交哈希
        author: 提交人姓名
        author_email: 提交人邮箱
        message: 提交信息
        committed_at: 提交时间
        files_changed: 变更文件列表（可选）
    """

    hash: str
    author: str
    author_email: str
    message: str
    committed_at: datetime
    files_changed: list[str] | None = None


@dataclass
class BranchInfo:
    """
    分支信息数据类

    Attributes:
        name: 分支名称
        is_default: 是否为默认分支
        last_commit_hash: 最新提交哈希
        last_commit_author: 最新提交人姓名
        last_commit_message: 最新提交信息
        last_commit_at: 最新提交时间
    """

    name: str
    is_default: bool = False
    last_commit_hash: str | None = None
    last_commit_author: str = ""
    last_commit_message: str = ""
    last_commit_at: datetime | None = None


@dataclass
class TagInfo:
    """
    Tag 信息数据类

    Attributes:
        name: Tag 名称
        commit_hash: 关联提交哈希
        created_at: 创建时间
    """

    name: str
    commit_hash: str | None = None
    created_at: datetime | None = None
    message: str = ""


@dataclass
class MergeRequestInfo:
    """
    Merge Request / Pull Request 信息数据类

    Attributes:
        number: MR 编号（GitLab 为 iid 如 42）
        title: MR 标题
        description: MR 描述正文（用于正则解析更新内容）
        author: MR 作者
        source_branch: 源分支
        target_branch: 目标分支
        web_url: MR 页面链接
        merged_at: 合并时间
    """

    number: str
    title: str = ""
    description: str = ""
    author: str = ""
    source_branch: str = ""
    target_branch: str = ""
    web_url: str = ""
    merged_at: datetime | None = None
    merge_commit_sha: str = ""
    squash_commit_sha: str = ""


class GitProvider(ABC):
    """
    Git 平台统一适配器抽象基类

    所有 Git 类 Provider（如 GitLab）应继承此类并实现抽象方法。
    """

    def __init__(self, server_url: str, credential_data: dict):
        """
        Args:
            server_url: 服务器地址
            credential_data: 解密后的凭证数据
        """
        self.server_url = server_url.rstrip("/")
        self.credential_data = credential_data

    def write_source_zip(self, repo_identity: str, commit: str, destination) -> None:
        """将固定提交的主仓库源码 ZIP 写入可定位的文件。"""
        from .exceptions import NotSupportedError

        raise NotSupportedError("当前代码平台不支持源码 ZIP 下载")

    @abstractmethod
    def test_connection(self) -> bool:
        """测试连通性，成功返回 True，失败抛出异常"""
        pass

    @abstractmethod
    def list_branches(self, repo_identity: str) -> list[BranchInfo]:
        """列出分支"""
        pass

    def get_branch(self, repo_identity: str, branch_name: str) -> BranchInfo:
        """读取真实分支及其 HEAD，不接受 Tag、SHA 或提交范围替代分支。"""
        from .exceptions import NotSupportedError

        raise NotSupportedError("当前代码平台不支持分支详情查询")

    @abstractmethod
    def list_commits(
        self,
        repo_identity: str,
        branch: str,
        since: datetime | None = None,
        until: datetime | None = None,
        per_page: int = 100,
        page: int = 1,
    ) -> list[CommitInfo]:
        """拉取 commit 列表"""
        pass

    @abstractmethod
    def get_commit(self, repo_identity: str, commit_hash: str) -> CommitInfo:
        """获取单个 commit"""
        pass

    @abstractmethod
    def list_tags(self, repo_identity: str) -> list[TagInfo]:
        """列出 tag"""
        pass

    @abstractmethod
    def create_tag(self, repo_identity: str, tag_name: str, commit_hash: str, message: str = "") -> TagInfo:
        """创建 tag"""
        pass

    @abstractmethod
    def delete_tag(self, repo_identity: str, tag_name: str) -> None:
        """删除 tag（远端不存在时抛出 NotFoundError）"""
        pass

    @abstractmethod
    def compare_commits(self, repo_identity: str, base: str, head: str) -> list[CommitInfo]:
        """比较两个 ref 之间的差异"""
        pass

    def get_merge_base(self, repo_identity: str, refs: list[str]) -> str | None:
        """
        获取多个 ref 的 merge base（共同祖先）commit hash

        用于校验 tag 是否位于目标分支历史上。默认实现返回 None，
        表示该 Provider 不支持此能力，调用方应采用保守回退策略。

        Args:
            repo_identity: 仓库标识
            refs: 待比较的 ref 列表（分支名 / tag 名 / commit hash）

        Returns:
            共同祖先 commit hash，不支持或查询失败时返回 None
        """
        return None

    def list_release_commits(self, repo_identity: str, base: str, head: str) -> list[CommitInfo]:
        """完整拉取固定提交区间；无基线时返回 head 的全部可达历史。"""
        from .exceptions import NotSupportedError

        raise NotSupportedError("当前代码平台不支持完整发布区间")

    def list_release_merge_requests(self, repo_identity: str) -> list[MergeRequestInfo]:
        """完整拉取已合并 MR，包含可用于核验区间的提交证据。"""
        from .exceptions import NotSupportedError

        raise NotSupportedError("当前代码平台不支持发布 MR 核验")

    @abstractmethod
    def list_merge_requests(
        self,
        repo_identity: str,
        target_branch: str | None = None,
        since: datetime | None = None,
    ) -> list[MergeRequestInfo]:
        """
        拉取已合并的 Merge Request / Pull Request 列表

        Args:
            repo_identity: 仓库标识
            target_branch: 仅返回合并到该目标分支的 MR，为空时返回全部
            since: 仅返回该时间之后合并的 MR，为空时不限时间

        Returns:
            MergeRequestInfo 列表
        """
        pass
