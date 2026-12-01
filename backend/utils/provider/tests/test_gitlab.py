"""
GitLabProvider 单元测试

使用 responses 库模拟 GitLab REST API。
"""
import json
from urllib.parse import quote

import pytest
import responses

from utils.provider.exceptions import AuthenticationError, NotFoundError, ProviderError
from utils.provider.gitlab import GitLabProvider


@pytest.fixture
def provider():
    """GitLabProvider 实例"""
    return GitLabProvider("https://gitlab.example.com", {"token": "glpat-test"})


@responses.activate
def test_test_connection_success(provider):
    """测试连通性成功"""
    responses.add(
        responses.GET,
        "https://gitlab.example.com/api/v4/user",
        json={"id": 1, "username": "test"},
        status=200,
    )
    assert provider.test_connection() is True


@responses.activate
def test_test_connection_auth_failure(provider):
    """测试 Token 认证失败"""
    responses.add(
        responses.GET,
        "https://gitlab.example.com/api/v4/user",
        json={"message": "401 Unauthorized"},
        status=401,
    )
    with pytest.raises(AuthenticationError):
        provider.test_connection()


@pytest.mark.parametrize("status", [400, 403, 404, 422, 500, 502])
@responses.activate
def test_http_error_retains_redacted_response_and_request_id(provider, status):
    """各种 HTTP 失败均保留定位信息，不记录返回内容中回显的认证数据。"""
    responses.add(
        responses.POST,
        "https://gitlab.example.com/api/v4/projects/group%2Fproject/repository/tags",
        status=status,
        json={"message": f"服务端错误 {provider.token}", "nested": {"authorization": "Bearer other-test-secret"}},
        headers={"X-Request-Id": "gitlab-request-test"},
    )
    with pytest.raises(ProviderError) as captured:
        provider.create_tag("group/project", "VA.1.0.0", "a" * 40)
    diagnostic = captured.value.diagnostic
    assert diagnostic["method"] == "POST" and diagnostic["path"].endswith("/repository/tags")
    assert diagnostic["status_code"] == status and diagnostic["request_id"] == "gitlab-request-test"
    assert "服务端错误" in diagnostic["response_body"]
    assert provider.token not in json.dumps(diagnostic)
    assert "other-test-secret" not in json.dumps(diagnostic)
    assert "gitlab-request-test" in str(captured.value)
    assert len(responses.calls) == 1


@responses.activate
def test_non_json_error_is_bounded_and_redacted_before_truncation(provider):
    """网关 HTML、过长正文与缺失请求编号不应覆盖原始 HTTP 错误。"""
    responses.add(
        responses.POST,
        "https://gitlab.example.com/api/v4/projects/group%2Fproject/repository/tags",
        status=500,
        body="<html>" + "x" * 1985 + provider.token + "y" * 2000 + "</html>",
        content_type="text/html",
    )
    with pytest.raises(ProviderError, match="HTTP 500") as captured:
        provider.create_tag("group/project", "VA.1.0.0", "a" * 40)
    diagnostic = captured.value.diagnostic
    assert len(diagnostic["response_body"]) <= 2000
    assert provider.token[:4] not in diagnostic["response_body"]
    assert diagnostic["request_id"] == ""


@responses.activate
def test_get_branch_reads_exact_head_and_encodes_branch_path(provider):
    """分支专用接口返回准确 HEAD，不能通过提交排序推测分支头。"""
    url = "https://gitlab.example.com/api/v4/projects/group%2Fproject/repository/branches/feature%2Fnested"
    responses.add(responses.GET, url, json={"name": "feature/nested", "default": False,
                  "commit": {"id": "a" * 40, "author_name": "开发", "message": "当前分支头"}}, status=200)
    branch = provider.get_branch("group/project", "feature/nested")
    assert branch.name == "feature/nested" and branch.last_commit_hash == "a" * 40
    assert len(responses.calls) == 1 and responses.calls[0].request.url == url


@pytest.mark.parametrize("ref", ["only-tag", "a" * 40, "main..only-tag"])
@responses.activate
def test_get_branch_rejects_other_git_refs_without_fallback(provider, ref):
    """通用 commits 接口即使可解析该 ref，分支接口 404 仍必须拒绝。"""
    encoded = quote(ref, safe="")
    responses.add(responses.GET,
                  f"https://gitlab.example.com/api/v4/projects/group%2Fproject/repository/branches/{encoded}",
                  json={"message": "404 Branch Not Found"}, status=404)
    responses.add(responses.GET, "https://gitlab.example.com/api/v4/projects/group%2Fproject/repository/commits",
                  json=[{"id": "a" * 40}], status=200)
    with pytest.raises(NotFoundError):
        provider.get_branch("group/project", ref)
    assert len(responses.calls) == 1


@responses.activate
def test_list_branches(provider):
    """测试分支列表"""
    encoded = quote("group/project", safe="")
    responses.add(
        responses.GET,
        f"https://gitlab.example.com/api/v4/projects/{encoded}/repository/branches",
        json=[
            {"name": "main", "default": True, "commit": {"id": "abc123"}},
            {"name": "develop", "default": False, "commit": {"id": "def456"}},
        ],
        status=200,
    )
    branches = provider.list_branches("group/project")
    assert len(branches) == 2
    assert branches[0].name == "main"
    assert branches[0].is_default is True


@responses.activate
def test_list_branches_paginates_all_pages(provider):
    """测试分支列表自动翻页，突破单页 100 条限制"""
    encoded = quote("group/project", safe="")
    url = f"https://gitlab.example.com/api/v4/projects/{encoded}/repository/branches"
    responses.add(
        responses.GET,
        url,
        json=[{"name": f"feature-{i}", "default": False, "commit": {"id": f"h{i}"}} for i in range(100)],
        headers={"X-Next-Page": "2"},
        status=200,
    )
    responses.add(
        responses.GET,
        url,
        json=[{"name": "main", "default": True, "commit": {"id": "abc123"}}],
        status=200,
    )
    branches = provider.list_branches("group/project")
    assert len(branches) == 101
    assert responses.calls[0].request.params["page"] == "1"
    assert responses.calls[1].request.params["page"] == "2"


@responses.activate
def test_list_commits(provider):
    """测试 commit 列表"""
    encoded = quote("group/project", safe="")
    responses.add(
        responses.GET,
        f"https://gitlab.example.com/api/v4/projects/{encoded}/repository/commits",
        json=[
            {
                "id": "abc123",
                "author_name": "张三",
                "author_email": "zhangsan@example.com",
                "message": "变更类型：\n☑ 无配置项改动 □有配置项改动\n\n更新内容：\n1. A xxx",
                "committed_date": "2026-06-20T10:00:00.000Z",
            }
        ],
        status=200,
    )
    commits = provider.list_commits("group/project", "develop")
    assert len(commits) == 1
    assert commits[0].hash == "abc123"
    assert commits[0].author == "张三"


@responses.activate
def test_list_commits_not_found(provider):
    """测试仓库不存在"""
    encoded = quote("group/notfound", safe="")
    responses.add(
        responses.GET,
        f"https://gitlab.example.com/api/v4/projects/{encoded}/repository/commits",
        json={"message": "404 Project Not Found"},
        status=404,
    )
    with pytest.raises(ProviderError):
        provider.list_commits("group/notfound", "develop")


@responses.activate
def test_delete_tag_success(provider):
    """删除远端 tag 成功（tag 名需 URL 编码）"""
    encoded = quote("group/project", safe="")
    encoded_tag = quote("VA.1.0.0_20260814", safe="")
    url = f"https://gitlab.example.com/api/v4/projects/{encoded}/repository/tags/{encoded_tag}"
    responses.add(responses.DELETE, url, status=204)

    provider.delete_tag("group/project", "VA.1.0.0_20260814")

    assert responses.calls[0].request.method == "DELETE"
    assert responses.calls[0].request.url == url


@responses.activate
def test_delete_tag_not_found(provider):
    """远端 tag 不存在时抛出 NotFoundError，供调用方幂等处理"""
    encoded = quote("group/project", safe="")
    encoded_tag = quote("VA.1.0.0_20260814", safe="")
    responses.add(
        responses.DELETE,
        f"https://gitlab.example.com/api/v4/projects/{encoded}/repository/tags/{encoded_tag}",
        json={"message": "404 Tag Not Found"},
        status=404,
    )

    with pytest.raises(NotFoundError):
        provider.delete_tag("group/project", "VA.1.0.0_20260814")


@pytest.mark.parametrize("payload", [
    {"diffs": []},
    {"compare_timeout": False, "diffs": [{"old_path": "a.bin", "new_path": "a.bin", "diff": "Binary files a/a.bin and b/a.bin differ"}]},
])
@responses.activate
def test_review_diff_discloses_unknown_or_binary_coverage(provider, payload):
    responses.add(responses.GET, "https://gitlab.example.com/api/v4/projects/group%2Fproject/repository/compare", json=payload, status=200)
    result = provider.review_diff("group/project", "a" * 40, "b" * 40)
    assert result["complete"] is False
    assert result["warnings"]
    assert result["manifest_complete"] is (payload.get("compare_timeout") is False)


@responses.activate
def test_review_response_limit_preserves_unknown_scope_without_leaking_content(provider, monkeypatch):
    from utils.provider import gitlab

    monkeypatch.setattr(gitlab, "REVIEW_RESPONSE_BYTES", 100)
    responses.add(responses.GET, "https://gitlab.example.com/api/v4/projects/group%2Fproject/repository/compare",
                  body='{"diffs": [' + "私有源码" * 100, status=200)
    result = provider.review_diff("group/project", "a" * 40, "b" * 40)
    assert result["diffs"] == [] and result["manifest_complete"] is False
    assert "私有源码" not in str(result)
    assert "容量" in result["warnings"][0]


@responses.activate
def test_review_comparison_does_not_follow_redirects(provider):
    responses.add(responses.GET, "https://gitlab.example.com/api/v4/projects/group%2Fproject/repository/compare",
                  headers={"Location": "https://unexpected.example/"}, status=302)
    with pytest.raises(ProviderError, match="代码差异请求失败"):
        provider.review_diff("group/project", "a" * 40, "b" * 40)
    assert len(responses.calls) == 1


def test_slow_review_response_closes_and_reports_unknown_manifest(provider, monkeypatch):
    from apps.release.tests.test_ai_review_model_limits import FakeResponse
    from utils.provider import gitlab

    response = FakeResponse([b"{}"])
    times = iter([0, 1, 61])
    monkeypatch.setattr(gitlab.time, "monotonic", lambda: next(times))
    monkeypatch.setattr(gitlab._NoRedirectSession, "get", lambda *args, **kwargs: response)
    result = provider.review_diff("group/project", "a" * 40, "b" * 40)
    assert result["manifest_complete"] is False and response.closed


@pytest.mark.parametrize("reader", ["read1", "read"])
@pytest.mark.parametrize("failure", ["timeout", "disconnect"])
def test_interrupted_review_body_preserves_unknown_scope(provider, monkeypatch, reader, failure):
    from types import SimpleNamespace
    from unittest.mock import Mock

    from urllib3.exceptions import ProtocolError, ReadTimeoutError

    from utils.provider import gitlab

    marker = "不可回显的响应片段"
    error = ReadTimeoutError(None, "/compare", marker) if failure == "timeout" else ProtocolError(marker)
    raw = SimpleNamespace(**{reader: Mock(side_effect=[b"{", error])})
    response = SimpleNamespace(status_code=200, headers={}, raw=raw, close=Mock())
    monkeypatch.setattr(gitlab._NoRedirectSession, "get", lambda *args, **kwargs: response)
    result = provider.review_diff("group/project", "a" * 40, "b" * 40)
    assert result["diffs"] == [] and result["complete"] is False and result["manifest_complete"] is False
    assert "读取中断" in result["warnings"][0] and marker not in str(result)
    response.close.assert_called_once()


@pytest.mark.parametrize("fields", [{}, {"diff": None}, {"diff": 123}])
@responses.activate
def test_missing_rename_body_is_not_proof_of_pure_rename(provider, fields):
    from apps.workflow.ai_review_policy import diff_exclusion

    responses.add(responses.GET, "https://gitlab.example.com/api/v4/projects/group%2Fproject/repository/compare",
                  json={"compare_timeout": False, "diffs": [
                      {"old_path": "a.py", "new_path": "b.py", "renamed_file": True, **fields},
                  ]}, status=200)
    result = provider.review_diff("group/project", "a" * 40, "b" * 40)
    assert result["diffs"][0]["diff_missing"] is True
    assert diff_exclusion(result["diffs"][0]) is None


@responses.activate
def test_list_tags_probes_next_page_when_full_page_lacks_pagination_header(provider):
    url = "https://gitlab.example.com/api/v4/projects/group%2Fproject/repository/tags"
    first = [{"name": f"tag-{index}", "commit": {"id": f"{index:040x}"}} for index in range(100)]
    responses.add(responses.GET, url, json=first, status=200)
    responses.add(responses.GET, url, json=[{"name": "last", "commit": {"id": "f" * 40}}], status=200)
    result = provider.list_tags("group/project")
    assert len(result) == 101 and result[-1].name == "last"
    assert "page=2" in responses.calls[1].request.url


@pytest.mark.parametrize("mode", ["duplicate", "invalid_next", "missing_name", "bad_json"])
@responses.activate
def test_list_tags_rejects_incomplete_or_repeated_pages(provider, mode):
    url = "https://gitlab.example.com/api/v4/projects/group%2Fproject/repository/tags"
    if mode == "duplicate":
        first = [{"name": f"tag-{index}", "commit": {"id": f"{index:040x}"}} for index in range(100)]
        responses.add(responses.GET, url, json=first, status=200)
        responses.add(responses.GET, url, json=first, status=200)
    elif mode == "invalid_next":
        responses.add(responses.GET, url, json=[{"name": "tag"}], headers={"X-Next-Page": "3"}, status=200)
    elif mode == "missing_name":
        responses.add(responses.GET, url, json=[{"commit": {"id": "a" * 40}}], status=200)
    else:
        responses.add(responses.GET, url, body="not json", status=200)
    with pytest.raises(ProviderError):
        provider.list_tags("group/project")
