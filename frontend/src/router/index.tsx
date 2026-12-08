import { createBrowserRouter, Navigate } from 'react-router-dom';
import type { RouteObject } from 'react-router-dom';
import { AuthLayout } from '@/layouts/AuthLayout';
import { MainLayout } from '@/layouts/MainLayout';
import Login from '@/pages/Login';
import { AuthGuard, PageLoader, RedirectRepositoryDefaultTab, SystemGuard, RequirePermission } from './components';
import Forbidden from '@/pages/Error/Forbidden';
import {
  ArchiveCatalog,
  BrowserUpgrade,
  CommitDetail,
  CommitList,
  CredentialDetail,
  CredentialList,
  Dashboard,
  Changelog,
  Feedback,
  ExternalLinkPage,
  Guide,
  PackageImage,
  PackageTask,
  Notification,
  Profile,
  ProjectDetail,
  ProjectList,
  ReleaseBoard,
  ReleaseCreate,
  ReleaseTagCleanup,
  ReleaseDetail,
  RepositoryDetail,
  RepositoryList,
  SsoEntry,
  SystemAccessTokenList,
  SystemConfig,
  SystemLogList,
  SystemNotificationSend,
  SystemRoleList,
  SystemUserList,
  Workflow,
} from './pages';

interface AppRouteHandle {
  title?: string;
}

type AppRouteObject = RouteObject & {
  handle?: AppRouteHandle;
  children?: AppRouteObject[];
};

const routes: AppRouteObject[] = [
  {
    path: '/login',
    element: (
      <AuthLayout>
        <Login />
      </AuthLayout>
    ),
  },
  {
    path: '/browser-upgrade',
    element: (
      <PageLoader>
        <BrowserUpgrade />
      </PageLoader>
    ),
  },
  {
    // EKP OA 单点登录免登录入口（OA 门户跳转携带一次性 token）
    path: '/sso',
    element: (
      <PageLoader>
        <SsoEntry />
      </PageLoader>
    ),
  },
  {
    element: <AuthGuard />,
    children: [
      { path: '/external-links/:id', element: <PageLoader><ExternalLinkPage /></PageLoader> },
      {
        path: '/',
        element: <MainLayout />,
        children: [
          { index: true, element: <PageLoader><Dashboard /></PageLoader>, handle: { title: '工作台' } },
          { path: 'dashboard', element: <PageLoader><Dashboard /></PageLoader>, handle: { title: '工作台' } },
          { path: 'projects', element: <PageLoader><ProjectList /></PageLoader>, handle: { title: '项目/产品' } },
          { path: 'projects/:id', element: <PageLoader><ProjectDetail /></PageLoader>, handle: { title: '项目/产品详情' } },
          { path: 'projects/:id/:tab', element: <PageLoader><ProjectDetail /></PageLoader>, handle: { title: '项目/产品详情' } },
          { path: 'repositories', element: <PageLoader><RepositoryList /></PageLoader>, handle: { title: '仓库' } },
          // 仓库详情 tab 已 URL 化，旧路径重定向到默认 tab 保证外链兼容
          { path: 'repositories/:id', element: <RedirectRepositoryDefaultTab />, handle: { title: '仓库' } },
          { path: 'repositories/:id/:tab', element: <PageLoader><RepositoryDetail /></PageLoader>, handle: { title: '仓库' } },
          { path: 'credentials', element: <PageLoader><CredentialList /></PageLoader>, handle: { title: '凭证' } },
          { path: 'credentials/:id', element: <PageLoader><CredentialDetail /></PageLoader>, handle: { title: '凭证详情' } },
          {
            path: 'commits',
            handle: { title: '提交审查' },
            children: [
              { index: true, element: <PageLoader><CommitList /></PageLoader> },
              { path: ':id', element: <PageLoader><CommitDetail /></PageLoader>, handle: { title: '查看详情' } },
            ],
          },
          { path: 'tags', element: <Navigate to="/releases/create" replace /> },
          { path: 'packages', element: <PageLoader><PackageTask /></PageLoader>, handle: { title: '打包看板' } },
          { path: 'packages/:id', element: <PageLoader><PackageTask /></PageLoader>, handle: { title: '打包看板' } },
          { path: 'oa-archives/:id?', element: <PageLoader><ArchiveCatalog /></PageLoader>, handle: { title: '归档管理员看板' } },
          { path: 'workflows', element: <PageLoader><Workflow /></PageLoader>, handle: { title: '审批中心' } },
          // 审批单详情深链（通知直达），:id 为流程实例 ID（兼容任务 ID 解析）
          { path: 'workflows/:id', element: <PageLoader><Workflow /></PageLoader>, handle: { title: '审批中心' } },
          { path: 'releases', element: <PageLoader><ReleaseBoard /></PageLoader>, handle: { title: '发布看板' } },
          { path: 'releases/create', element: <PageLoader><ReleaseCreate /></PageLoader>, handle: { title: '新建发布' } },
          { path: 'releases/cleanup', element: <PageLoader><ReleaseTagCleanup /></PageLoader>, handle: { title: 'RC Tag 清理' } },
          { path: 'releases/:id', element: <PageLoader><ReleaseDetail /></PageLoader>, handle: { title: '发布详情' } },
          { path: 'notifications', element: <PageLoader><Notification /></PageLoader>, handle: { title: '通知' } },
          { path: 'guide', element: <PageLoader><Guide /></PageLoader>, handle: { title: '使用说明' } },
          { path: 'feedback', element: <PageLoader><Feedback /></PageLoader>, handle: { title: '使用反馈' } },
          { path: 'changelog', element: <PageLoader><Changelog /></PageLoader>, handle: { title: '更新日志' } },
          {
            path: 'system',
            element: <SystemGuard />,
            handle: { title: '系统管理' },
            children: [
              { path: 'users', element: <RequirePermission permission="system.user"><PageLoader><SystemUserList /></PageLoader></RequirePermission>, handle: { title: '用户管理' } },
              { path: 'roles', element: <RequirePermission permission="system.role"><PageLoader><SystemRoleList /></PageLoader></RequirePermission>, handle: { title: '角色管理' } },
              { path: 'configs', element: <RequirePermission permission="system.config"><PageLoader><SystemConfig /></PageLoader></RequirePermission>, handle: { title: '系统配置' } },
              { path: 'access-tokens', element: <RequirePermission permission="system.access_token"><PageLoader><SystemAccessTokenList /></PageLoader></RequirePermission>, handle: { title: '访问令牌' } },
              { path: 'package-images', element: <RequirePermission permission="system.package_image"><PageLoader><PackageImage /></PageLoader></RequirePermission>, handle: { title: '打包镜像' } },
              { path: 'notifications', element: <RequirePermission permission="system.notification"><PageLoader><SystemNotificationSend /></PageLoader></RequirePermission>, handle: { title: '通知发送' } },
              { path: 'logs', element: <RequirePermission permission="system.log"><PageLoader><SystemLogList /></PageLoader></RequirePermission>, handle: { title: '操作日志' } },
            ],
          },
          { path: 'profile', element: <PageLoader><Profile /></PageLoader>, handle: { title: '个人中心' } },
          { path: '403', element: <PageLoader><Forbidden /></PageLoader>, handle: { title: '没有访问权限' } },
        ],
      },
    ],
  },
  { path: '*', element: <Navigate to="/" replace /> },
];

export const router = createBrowserRouter(routes as RouteObject[]);
