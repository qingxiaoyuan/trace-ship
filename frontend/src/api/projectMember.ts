import { fetchAllPages } from '@/utils/fetchAllPages';
import { get, post, patch, del } from './request';
import type { PaginatedData } from '@/types';

export type ProjectMemberRole =
  | 'developer'
  | 'tester'
  | 'manager'
  | 'auditor'
  | 'viewer'
  | 'software_admin'
  | 'maintainer';

export interface ProjectMemberUser {
  id: string;
  username: string;
  nickname: string;
  department?: string;
}

export interface ProjectMember {
  id: string;
  user: ProjectMemberUser;
  user_id: string;
  role: ProjectMemberRole;
  created_at: string;
}

export interface AddProjectMemberData {
  user_id: string;
  role: ProjectMemberRole;
}

export interface BatchAddProjectMemberData {
  user_ids: string[];
  role: ProjectMemberRole;
}

export interface BatchAddProjectMemberResult {
  created: ProjectMember[];
  skipped: number;
}

export const projectMemberApi = {
  getMembers: (projectId: string) =>
    fetchAllPages((page, page_size) => get<PaginatedData<ProjectMember>>(`/projects/${projectId}/members/`, {
      params: { page, page_size },
    })),
  addMember: (projectId: string, data: AddProjectMemberData) =>
    post<ProjectMember>(`/projects/${projectId}/members/`, data),
  addMembers: (projectId: string, data: BatchAddProjectMemberData) =>
    post<BatchAddProjectMemberResult>(`/projects/${projectId}/members/`, data),
  updateMember: (
    projectId: string,
    memberId: string,
    data: { role: ProjectMemberRole }
  ) => patch<ProjectMember>(`/projects/${projectId}/members/${memberId}/`, data),
  removeMember: (projectId: string, memberId: string) =>
    del<null>(`/projects/${projectId}/members/${memberId}/`),
};
