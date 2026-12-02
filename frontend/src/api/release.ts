import { del, get, patch, post } from './request';
import type {
  PaginatedData,
  RcCandidate,
  Release,
  ReleaseType,
  FormalChangesPreviewData,
  ChangesPreview,
  ReleaseCommit,
  ReleaseReviewIssue,
  SvnSyncResult,
} from '@/types';

export interface CleanupCandidate {
  id: string; tag_name: string; git_hash: string; allowed: boolean; reason: string;
  protected_by: string; cleanup_status: string;
}
export interface CleanupResult {
  id: string; tag_name?: string; status: string; reason: string; protected_by?: string;
}
export interface BranchUpdatePreview {
  old_hash: string;
  new_hash: string;
  commits: { hash: string; message: string; author: string }[];
  diffs: { old_path: string; new_path: string; diff: string }[];
  formal_changes?: FormalChangesPreviewData & { diffs: BranchUpdatePreview['diffs'] | null };
}

export interface BranchSource {
  project: string;
  repository: string;
  branch: string;
}

interface BranchCommitPage {
  snapshot: string;
  next_page: number | null;
  results: { hash: string; message: string; committed_at: string | null }[];
}

export type HistoryRecord = Pick<Release, 'id' | 'version' | 'tag_name' | 'released_at'> & { releases_at_time: number };
export interface HistoryScope {
  project: string;
  repository: string;
  release_type: ReleaseType;
}

export const releaseApi = {
  getVersionHistory: (scope: HistoryScope, signal?: AbortSignal) =>
    get<HistoryRecord[]>('/releases/version-history/', { params: scope, signal }),
  getVersionChanges: (scope: HistoryScope, start: string, end: string, page: number, signal?: AbortSignal) =>
    get<PaginatedData<HistoryRecord & { release_doc: string }>>('/releases/version-history/changes/', {
      params: { ...scope, start, end, page, page_size: 8 }, signal,
    }),
  getBranchCommits: (source: BranchSource, page: number, snapshot?: string) =>
    get<BranchCommitPage>('/releases/branch-commits/', { params: { ...source, page, snapshot } }),
  previewFormalBranch: (source: BranchSource, tagName?: string, sourceCommit?: string) =>
    get<ChangesPreview>('/releases/formal-branch-preview/', {
      params: { ...source, tag_name: tagName, source_commit: sourceCommit }, timeout: 300_000,
    }),
  previewBranchUpdate: (id: string, sourceCommit?: string) => get<BranchUpdatePreview>(`/releases/${id}/branch-update/`, {
    params: { source_commit: sourceCommit }, timeout: 300_000,
  }),
  confirmBranchUpdate: (id: string, oldHash: string, newHash: string, sourceCommit?: string) =>
    post<Release>(`/releases/${id}/branch-update/`, { old_hash: oldHash, new_hash: newHash, source_commit: sourceCommit }),
  getCleanupCandidates: (params: Record<string, unknown>) => get<PaginatedData<CleanupCandidate>>('/releases/cleanup-candidates/', { params }),
  cleanupTags: (items: { id: string; tag_name: string }[]) => post<CleanupResult[]>('/releases/cleanup-tags/', { items }, { timeout: 300_000 }),
  getSourceReference: (id: string) => get<{ available: boolean; reference: string; reason: string }>(`/releases/${id}/source-reference/`),
  getFormalChanges: (id: string) =>
    get<FormalChangesPreviewData>(`/releases/${id}/changes-preview/`, { timeout: 300_000 }),
  getRcCandidates: (params: Record<string, unknown>) =>
    get<PaginatedData<RcCandidate>>('/releases/rc-candidates/', { params }),
  updateSource: (id: string, sourceRc: string) =>
    patch<Release>(`/releases/${id}/`, { source_rc: sourceRc }),
  updateReviewContext: (id: string, reviewContext: string, reviewDocumentPaths: string[], isRequirement = false) =>
    patch<Release>(`/releases/${id}/`, { review_context: reviewContext, review_document_paths: reviewDocumentPaths, review_context_is_requirement: isRequirement }),
  getReleases: (params?: Record<string, unknown>) =>
    get<PaginatedData<Release>>('/releases/', { params }),
  getRelease: (id: string) => get<Release>(`/releases/${id}/`),
  createRelease: (data: Record<string, unknown>) =>
    post<Release>('/releases/', data),
  /** 删除草稿 / 已驳回发布（仅草稿、已驳回状态可删） */
  deleteRelease: (id: string) => del<null>(`/releases/${id}/`),
  generateDoc: (id: string, data?: { commit_ids?: string[]; merge_similar?: boolean }) =>
    post<string>(`/releases/${id}/generate-doc/`, data || {}, {
      // 发布说明内容较多时生成耗时较长，放宽到 5 分钟，避免默认 30s 超时失败
      timeout: 300_000,
    }),
  updateDoc: (id: string, releaseDoc: string) =>
    post<Release & { svn_sync_results?: SvnSyncResult[] }>(`/releases/${id}/update-doc/`, {
      release_doc: releaseDoc,
    }),
  submitAudit: (id: string) =>
    post<{ id: string; status: Release['status']; workflow_instance_id: string | null }>(`/releases/${id}/submit-audit/`, {}),
  pushTag: (id: string) => post<Release>(`/releases/${id}/push-tag/`, {}),
  /** 推 tag 失败后重试（仅审批已通过、推 tag 环节失败的已驳回发布可用） */
  retryPushTag: (id: string) => post<Release>(`/releases/${id}/retry-push-tag/`, {}),
  /** 删除已发布版本：需输入完整 tag 名称二次确认 */
  deleteReleased: (id: string, tagName: string) =>
    post<{ tag_name: string; remote_deleted: boolean }>(`/releases/${id}/delete-released/`, {
      tag_name: tagName,
    }),
  exportPdf: (id: string) =>
    get<Blob>(`/releases/${id}/export-pdf/`, { responseType: 'blob' }),
  exportWord: (id: string) =>
    get<Blob>(`/releases/${id}/export-word/`, { responseType: 'blob' }),
  exportMd: (id: string) =>
    get<Blob>(`/releases/${id}/export-md/`, { responseType: 'blob' }),
  getCatalog: () => get<{ formal: Release[]; rc: Release[]; beta: Release[] }>('/releases/catalog/'),
  /** 发布关联提交快照（分页） */
  getCommits: (id: string, params?: Record<string, unknown>) =>
    get<PaginatedData<ReleaseCommit>>(`/releases/${id}/commits/`, { params }),
  /** 获取发布文档整改意见列表 */
  getReviewIssues: (id: string) => get<ReleaseReviewIssue[]>(`/releases/${id}/review-issues/`),
  /** 发起整改意见（审查员） */
  createReviewIssue: (id: string, content: string) =>
    post<ReleaseReviewIssue>(`/releases/${id}/review-issues/`, { content }),
  /** 发布人回复整改意见 */
  replyReviewIssue: (id: string, issueId: string, content: string) =>
    post<ReleaseReviewIssue>(`/releases/${id}/review-issues/${issueId}/reply/`, { content }),
  /** 审查员通过整改意见 */
  resolveReviewIssue: (id: string, issueId: string) =>
    post<ReleaseReviewIssue>(`/releases/${id}/review-issues/${issueId}/resolve/`, {}),
  /** 审查员驳回整改意见（可填备注） */
  rejectReviewIssue: (id: string, issueId: string, comment?: string) =>
    post<ReleaseReviewIssue>(`/releases/${id}/review-issues/${issueId}/reject/`, { comment }),
};
