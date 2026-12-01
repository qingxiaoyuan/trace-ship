import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Bell, ChevronLeft, ChevronRight, LogOut, Plus, Search, User } from "lucide-react";
import { useLocation, useMatches, useNavigate } from "react-router-dom";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { tokens } from "@/styles/theme";
import { useAuthStore } from "@/stores/authStore";
import { usePageMetaStore } from "@/stores/pageMetaStore";
import { useCommandPaletteStore } from "@/components/CommandPalette/store";
import { notificationApi } from "@/api/notification";
import { getRoleLabel } from "@/utils/role";
import { useCurrentRouteTitle } from "./useCurrentRouteTitle";
import { useDashboardContext } from '@/hooks/useDashboardContext';
import { useCompactReleaseHeader } from '@/hooks/useCompactReleaseHeader';
import { BrandMark } from './BrandMark';
import { getNavLabel } from './navMenu';

const typeMap: Record<string, string> = {
  audit: "审批",
  build: "打包",
  release: "发布",
  review: "审查整改",
  system: "系统",
};

export function TopHeader() {
  const matches = useMatches();
  const maintainer = useDashboardContext()?.layout_mode === 'maintainer';
  const navigate = useNavigate();
  const location = useLocation();
  const { user, logout } = useAuthStore();
  const entityTitle = usePageMetaStore((state) => state.entityTitle);
  const setEntityTitle = usePageMetaStore((state) => state.setEntityTitle);
  const openCommandPalette = useCommandPaletteStore((state) => state.setOpen);
  const queryClient = useQueryClient();

  // 路由切换时清空上一页的实体名；详情页加载到数据后会重新写入
  useEffect(() => {
    setEntityTitle(null);
  }, [location.pathname, setEntityTitle]);
  const [bellOpen, setBellOpen] = useState(false);
  const [userOpen, setUserOpen] = useState(false);
  const bellRef = useRef<HTMLButtonElement>(null);
  const bellPanelRef = useRef<HTMLDivElement>(null);
  const userRef = useRef<HTMLButtonElement>(null);
  const userPanelRef = useRef<HTMLDivElement>(null);

  const { data: unreadCountData } = useQuery({
    queryKey: ["notification-unread-count"],
    queryFn: () => notificationApi.getUnreadCount(),
  });

  const { data: notificationData } = useQuery({
    queryKey: ["header-notifications"],
    queryFn: () => notificationApi.getNotifications({ page_size: 5 }),
    enabled: bellOpen,
  });

  const markReadMutation = useMutation({
    mutationFn: (id: string) => notificationApi.markRead(id),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ["notification-unread-count"],
      });
      queryClient.invalidateQueries({ queryKey: ["header-notifications"] });
    },
  });

  const unreadCount = unreadCountData?.count || 0;
  const notifications = notificationData?.results || [];

  useEffect(() => {
    function handleClick(e: MouseEvent) {
      const target = e.target as Node;
      if (
        bellOpen &&
        bellRef.current &&
        bellPanelRef.current &&
        !bellRef.current.contains(target) &&
        !bellPanelRef.current.contains(target)
      ) {
        setBellOpen(false);
      }
      if (
        userOpen &&
        userRef.current &&
        userPanelRef.current &&
        !userRef.current.contains(target) &&
        !userPanelRef.current.contains(target)
      ) {
        setUserOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [bellOpen, userOpen]);

  const breadcrumbItems = useMemo<{ title: string; path?: string }[]>(() => {
    const items: { title: string; path?: string }[] = [];
    matches.forEach((match, index) => {
      const title = (match.handle as { title?: string } | undefined)?.title;
      if (title) {
        items.push({
          title: getNavLabel(match.pathname, title, maintainer),
          path: index === matches.length - 1 ? undefined : match.pathname,
        });
      }
    });
    if (items.length === 0) {
      items.push({ title: "工作台" });
    }
    return items;
  }, [matches, maintainer]);

  const avatarLetter = (user?.nickname || user?.username)?.charAt(0) || "U";

  const currentTitle = useCurrentRouteTitle();
  const maintainerRelease = maintainer && currentTitle === '版本详情';
  const compactRelease = useCompactReleaseHeader(maintainerRelease);
  const isHome = ['/', '/dashboard'].includes(location.pathname);

  const handleMobileBack = () => {
    const historyIndex = window.history.state?.idx;
    if (typeof historyIndex === 'number' && historyIndex > 0) {
      navigate(-1);
      return;
    }

    // 深链首次进入时没有站内历史，优先恢复维保来源，否则返回对应列表或工作台。
    const source = (location.state as { maintainerFrom?: unknown } | null)?.maintainerFrom;
    if (typeof source === 'string' && /^\/(dashboard)?(?:\?|$)/.test(source)) {
      navigate(source, { replace: true });
      return;
    }
    const [section, detail] = location.pathname.split('/').filter(Boolean);
    if (detail && (section === 'oa-archives' || section === 'workflows')) {
      navigate({ pathname: `/${section}`, search: location.search }, { replace: true });
      return;
    }
    const listSections = ['projects', 'repositories', 'credentials', 'commits', 'releases', 'packages', 'workflows'];
    const fallback = detail && listSections.includes(section) && !(maintainer && section === 'releases')
      ? `/${section}` : '/dashboard';
    navigate(fallback, { replace: true });
  };

  const displayName = user?.nickname || user?.username || "未登录";

  const roleLabel = maintainer ? '维保人员' : getRoleLabel(user);

  return (
    <header
      className={`sticky top-0 z-30 flex h-[60px] items-center gap-3 border-b border-indigo-100/40 px-5 lg:px-7 ${maintainer ? 'bg-white max-md:h-14! max-md:shrink-0 max-md:border-b-0' : 'ts-header-glass'}`}
      style={{
        height: tokens.layout.headerHeight,
      }}
    >
      {/* 手机非首页提供返回；业务操作入口仍在底部操作栏（MobileTabBar）。 */}
      <div className={`flex min-w-0 flex-1 items-center md:hidden ${maintainerRelease ? 'gap-0.5' : 'gap-2.5'}`}>
        {isHome ? (
          maintainer ? <BrandMark small /> : <img src="/favicon.ico" alt="溯舟" className="h-7 w-7 rounded-lg object-contain" />
        ) : (
          <button
            type="button"
            aria-label="返回上一页"
            onClick={handleMobileBack}
            className={`flex shrink-0 items-center justify-center rounded-lg text-slate-600 transition-colors hover:bg-indigo-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500 ${maintainerRelease ? '-ml-3 h-11 w-11' : '-ml-2 h-10 w-10'}`}
          >
            {maintainerRelease ? <ChevronLeft className="h-5 w-5 text-[#24324b]" strokeWidth={1.65} aria-hidden /> : <ArrowLeft className="h-5 w-5" strokeWidth={1.75} aria-hidden />}
          </button>
        )}
        <span className={`truncate ${maintainer ? 'text-[16px] font-semibold text-[#24324b]' : 'text-[14px] font-medium text-slate-800'}`}>{compactRelease && entityTitle ? entityTitle : currentTitle}</span>
        {maintainer && !maintainerRelease && <span className="ml-auto flex h-[22px] shrink-0 items-center rounded-[5px] bg-[#f1f3f9] px-3 text-[11px] font-medium text-[#64748b]">维保</span>}
      </div>

      <div className="hidden items-center gap-1.5 text-[13px] md:flex">
        {breadcrumbItems.map((item, index) => (
          <div
            key={`${item.title}-${index}`}
            className="flex items-center gap-1.5"
          >
            {index > 0 ? (
              <ChevronRight
                className="h-3.5 w-3.5 text-slate-300"
                strokeWidth={1.5}
              />
            ) : null}
            {item.path ? (
              <button
                type="button"
                onClick={() => navigate(item.path!)}
                className="text-slate-400 transition-colors hover:text-indigo-600"
              >
                {item.title}
              </button>
            ) : (
              <span className="font-medium text-slate-800">{item.title}</span>
            )}
          </div>
        ))}
        {/* 详情页实体名（由 pageMetaStore 提供），追加在路由标题之后 */}
        {entityTitle ? (
          <div className="flex items-center gap-1.5">
            <ChevronRight className="h-3.5 w-3.5 text-slate-300" strokeWidth={1.5} />
            <span className="max-w-[240px] truncate font-medium text-slate-800">
              {entityTitle}
            </span>
          </div>
        ) : null}
      </div>

      <div className="ml-auto hidden items-center md:flex">
        <button
          type="button"
          onClick={() => openCommandPalette(true)}
          className="group flex w-[280px] items-center gap-2 rounded-lg border border-indigo-100 bg-indigo-50/40 px-3 py-1.5 text-[13px] text-slate-400 transition-colors hover:border-indigo-200 hover:bg-white hover:text-indigo-600"
        >
          <Search className="h-3.5 w-3.5" strokeWidth={1.5} />
          <span>搜索功能、项目、仓库、发布…</span>
          <span className="ml-auto flex items-center gap-0.5">
            <kbd className="rounded border border-indigo-100 bg-white px-1 py-0.5 text-[10px] font-medium text-slate-400">
              ⌘
            </kbd>
            <kbd className="rounded border border-indigo-100 bg-white px-1 py-0.5 text-[10px] font-medium text-slate-400">
              K
            </kbd>
          </span>
        </button>
      </div>

      <div className="ml-auto hidden items-center gap-2 lg:ml-0 lg:flex">
        {!maintainer && <button
          type="button"
          onClick={() => navigate("/releases/create")}
          className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-indigo-50 hover:text-indigo-600"
          aria-label="新建发布"
        >
          <Plus className="h-4 w-4" strokeWidth={1.5} />
        </button>}

        <div className="relative">
          <button
            ref={bellRef}
            type="button"
            onClick={() => setBellOpen((v) => !v)}
            className="relative flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-indigo-50 hover:text-indigo-600"
            aria-label="通知"
            aria-expanded={bellOpen}
          >
            <Bell className="h-4 w-4" strokeWidth={1.5} />
            {unreadCount > 0 ? (
              <span className="absolute right-0 top-0 flex h-4 min-w-[16px] -translate-y-1/3 translate-x-1/3 items-center justify-center rounded-full bg-rose-500 px-1 text-[9px] font-semibold leading-none text-white ring-2 ring-white">
                {unreadCount > 99 ? '99+' : unreadCount}
              </span>
            ) : null}
          </button>

          {bellOpen ? (
            <div
              ref={bellPanelRef}
              className="tech-card absolute right-0 top-full mt-2 w-[calc(100vw-2rem)] max-w-[320px] rounded-xl py-2 shadow-lg"
              style={{ boxShadow: "0 12px 40px -10px rgba(79,70,229,.15)" }}
            >
              <div className="flex items-center justify-between border-b border-indigo-50 px-4 pb-2">
                <span className="text-[13px] font-medium text-slate-800">
                  通知
                </span>
                <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-600">
                  {unreadCount} 未读
                </span>
              </div>
              <div className="max-h-[280px] overflow-y-auto py-1">
                {notifications.length === 0 ? (
                  <div className="px-4 py-6 text-center text-[13px] text-slate-400">
                    暂无通知
                  </div>
                ) : (
                  notifications.map((item) => (
                    <div
                      key={item.id}
                      className="group cursor-pointer px-4 py-2.5 transition-colors hover:bg-indigo-50/50"
                      onClick={() => navigate("/notifications")}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div
                          className={`text-[12px] font-medium ${item.is_read ? "text-slate-500" : "text-slate-900"}`}
                        >
                          [
                          {typeMap[item.notification_type] ||
                            item.notification_type}
                          ] {item.title}
                        </div>
                        {!item.is_read ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              markReadMutation.mutate(item.id);
                            }}
                            className="shrink-0 text-[11px] text-indigo-600 hover:text-indigo-500"
                          >
                            标为已读
                          </button>
                        ) : null}
                      </div>
                      <div className="mt-0.5 line-clamp-1 text-[11px] text-slate-400">
                        {item.content}
                      </div>
                    </div>
                  ))
                )}
              </div>
              <div className="border-t border-indigo-50 px-4 pt-2 text-center">
                <button
                  type="button"
                  onClick={() => navigate("/notifications")}
                  className="text-[12px] text-indigo-600 hover:text-indigo-500"
                >
                  查看全部通知
                </button>
              </div>
            </div>
          ) : null}
        </div>

        <div className="mx-2 h-5 w-px bg-indigo-100" />

        <div className="relative">
          <button
            ref={userRef}
            type="button"
            onClick={() => setUserOpen((v) => !v)}
            className="group flex h-10 min-w-28 items-center gap-2.5 rounded-lg bg-white pl-2.5 pr-3 shadow-[0_0_0_1px_rgba(99,102,241,0.12)] transition-all hover:shadow-[0_0_0_1px_rgba(99,102,241,0.12),0_16px_40px_-10px_rgba(79,70,229,0.18)] active:scale-[0.98]"
            style={{ border: "1px solid rgba(99, 102, 241, 0.15)" }}
            aria-label="用户信息"
            aria-haspopup="menu"
            aria-expanded={userOpen}
          >
            <span
              className="flex h-6 w-6 shrink-0 leading-[100%] items-center justify-center rounded-md text-[12px] font-semibold text-white"
              style={{
                background: maintainer ? '#6e5cff' : `linear-gradient(135deg, ${tokens.colors.primaryLight}, ${tokens.colors.cyan})`,
              }}
            >
              {avatarLetter}
            </span>

            <span className="flex min-w-0 flex-col items-start leading-tight">
              <span className="max-w-[96px] truncate text-[12px] font-semibold text-slate-800 transition-colors group-hover:text-indigo-600">
                {displayName}
              </span>
              <span className="mt-1 text-[10px] text-slate-500 transition-colors group-hover:text-indigo-500">
                {roleLabel}
              </span>
            </span>

            <svg
              className={`ml-auto h-3 w-3 shrink-0 text-slate-400 transition-transform group-hover:text-indigo-500 ${userOpen ? "rotate-180" : ""}`}
              fill="none"
              stroke="currentColor"
              strokeWidth={1.5}
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="m19.5 8.25-7.5 7.5-7.5-7.5"
              />
            </svg>
          </button>

          {userOpen ? (
            <div
              ref={userPanelRef}
              className="tech-card  absolute right-0 top-full mt-2 w-[160px] rounded-xl py-1 shadow-lg"
              style={{ boxShadow: "0 12px 40px -10px rgba(79,70,229,.15)" }}
            >
              <button
                type="button"
                onClick={() => {
                  setUserOpen(false);
                  navigate("/profile");
                }}
                className="flex w-full items-center gap-2 px-3 py-2 text-[13px] text-slate-600 transition-colors hover:bg-indigo-50/60 hover:text-indigo-600"
              >
                <User className="h-3.5 w-3.5" strokeWidth={1.5} />
                <span>个人中心</span>
              </button>
              {/* <button
                type="button"
                onClick={() => setUserOpen(false)}
                className="flex w-full items-center gap-2 px-3 py-2 text-[13px] text-slate-600 transition-colors hover:bg-indigo-50/60 hover:text-indigo-600"
              >
                <Settings className="h-3.5 w-3.5" strokeWidth={1.5} />
                <span>账号设置</span>
              </button> */}
              <div className="my-1 h-px bg-indigo-50" />
              <button
                type="button"
                onClick={() => {
                  setUserOpen(false);
                  logout();
                }}
                className="flex w-full items-center gap-2 px-3 py-2 text-[13px] text-rose-600 transition-colors hover:bg-rose-50"
              >
                <LogOut className="h-3.5 w-3.5" strokeWidth={1.5} />
                <span>退出登录</span>
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </header>
  );
}
