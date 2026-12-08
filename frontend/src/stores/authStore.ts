import { create } from 'zustand';
import type { UserInfo, MenuItem } from '@/types';
import { authApi } from '@/api/auth';

interface AuthState {
  token: string | null;
  refreshToken: string | null;
  user: UserInfo | null;
  /** 内存会话代次，用于隔离账号或令牌变化前后的敏感查询缓存。 */
  sessionVersion: number;
  menus: MenuItem[];
  isAuthenticated: boolean;
  isInitializing: boolean;
  login: (username: string, password: string) => Promise<void>;
  ssoLogin: (token: string) => Promise<void>;
  logout: () => Promise<void>;
  clearAuth: () => void;
  fetchUserInfo: () => Promise<void>;
  initializeAuth: () => Promise<boolean>;
  setTokens: (token: string, refreshToken?: string) => void;
  setUser: (user: UserInfo) => void;
}

// 旧版本另存了一份令牌快照；所有标签页和请求现在共用同一对存储键。
localStorage.removeItem('auth-storage');

export const useAuthStore = create<AuthState>((set, get) => ({
  token: localStorage.getItem('accessToken'),
  refreshToken: localStorage.getItem('refreshToken'),
  user: null,
  sessionVersion: 0,
  menus: [],
  isAuthenticated: false,
  isInitializing: false,

  login: async (username, password) => {
    const data = await authApi.login({ username, password });
    get().setTokens(data.access_token, data.refresh_token);
    try {
      await get().fetchUserInfo();
    } catch (e) {
      console.warn('获取用户信息失败，已保持登录状态', e);
    }
  },

  ssoLogin: async (token) => {
    const data = await authApi.ssoLogin(token);
    get().setTokens(data.access_token, data.refresh_token);
    try {
      await get().fetchUserInfo();
    } catch (e) {
      console.warn('获取用户信息失败，已保持登录状态', e);
    }
  },

  logout: async () => {
    try {
      await authApi.logout();
    } finally {
      get().clearAuth();
    }
  },

  clearAuth: () => {
    localStorage.removeItem('accessToken');
    localStorage.removeItem('refreshToken');
    set((state) => ({ token: null, refreshToken: null, user: null, menus: [], isAuthenticated: false, sessionVersion: state.sessionVersion + 1 }));
  },

  setTokens: (token, refreshToken) => {
    localStorage.setItem('accessToken', token);
    if (refreshToken) {
      localStorage.setItem('refreshToken', refreshToken);
    }
    set((state) => ({ token, ...(refreshToken ? { refreshToken } : {}), isAuthenticated: true, sessionVersion: state.sessionVersion + 1 }));
  },

  initializeAuth: async () => {
    set({ isInitializing: true });
    const originalRefresh = localStorage.getItem('refreshToken');
    try {
      if (!originalRefresh) {
        get().clearAuth();
        return false;
      }
      try {
        const data = await authApi.refresh(originalRefresh);
        if (localStorage.getItem('refreshToken') === originalRefresh) {
          get().setTokens(data.access, data.refresh || originalRefresh);
        }
      } catch (error) {
        if (localStorage.getItem('refreshToken') === originalRefresh) {
          console.warn('恢复会话失败', error);
          get().clearAuth();
          return false;
        }
      }

      // 等待刷新期间，其他标签页可能已轮换令牌，或已退出登录。
      const token = localStorage.getItem('accessToken');
      const refreshToken = localStorage.getItem('refreshToken');
      if (!token || !refreshToken) {
        get().clearAuth();
        return false;
      }
      if (get().token !== token || get().refreshToken !== refreshToken || !get().isAuthenticated) {
        set(state => ({ token, refreshToken, user: null, menus: [], isAuthenticated: true, sessionVersion: state.sessionVersion + 1 }));
      }
      try {
        await get().fetchUserInfo();
      } catch (error) {
        console.warn('恢复用户信息失败', error);
      }
      return true;
    } finally {
      set({ isInitializing: false });
    }
  },

  fetchUserInfo: async () => {
    const [user, menus] = await Promise.all([
      authApi.getUserInfo(),
      authApi.getMenus(),
    ]);
    set((state) => ({ user, menus, sessionVersion: state.sessionVersion + 1 }));
  },

  setUser: (user) => set((state) => ({ user, sessionVersion: state.sessionVersion + 1 })),
}));

let menusRequest = 0;

/** 返回应用或保存菜单后重查授权，较早的请求不能覆盖新账号或新配置。 */
export async function refreshMenus() {
  const userId = useAuthStore.getState().user?.id;
  if (!userId) return;
  const request = ++menusRequest;
  try {
    const menus = await authApi.getMenus();
    if (request === menusRequest && useAuthStore.getState().user?.id === userId) {
      useAuthStore.setState({ menus });
    }
  } catch {
    // 请求层提示失败，保留已加载的菜单；打开外链时仍须服务端核验。
  }
}
