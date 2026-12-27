import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useRef,
  type ReactNode,
} from "react";
import {
  advanceSessionEpoch,
  api,
  APIError,
  captureWorkspace,
  getSessionEpoch,
  getWorkspaceId,
  setCsrf,
  setWorkspaceId,
} from "./api";
import type { Entity, Page, Session, User, WorkspaceState } from "./types";

type NavigationTarget = Entity | { outputResponsible: string };

interface Context {
  user: User | null;
  state: WorkspaceState | null;
  workbench: Entity;
  loading: boolean;
  refresh: () => Promise<void>;
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  changePassword: (
    currentPassword: string,
    newPassword: string,
  ) => Promise<void>;
  switchWorkspace: (id: number) => Promise<void>;
  page: Page;
  go: (page: Page, target?: NavigationTarget) => void;
  target?: Entity;
  outputResponsible?: string;
  search: string;
  setSearch: (s: string) => void;
  theme: string;
  setTheme: (s: string) => void;
}
const Workspace = createContext<Context>(null!);
export const useWorkspace = () => useContext(Workspace);
const emptyWorkbench: Entity = { id: "workbench", items: [], counts: {} };

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null),
    [state, setState] = useState<WorkspaceState | null>(null),
    [workbench, setWorkbench] = useState(emptyWorkbench),
    [loading, setLoading] = useState(true);
  const [page, setPage] = useState<Page>("dashboard"),
    [target, setTarget] = useState<NavigationTarget>(),
    [search, setSearch] = useState(""),
    [theme, setTheme] = useState(
      localStorage.getItem("zhixing-theme") || "light",
    );
  const sessionUser = useRef<User | null>(null);
  const refreshSequence = useRef(0);
  const updateUser = useCallback((next: User | null) => {
    sessionUser.current = next;
    setUser(next);
  }, []);
  const go = useCallback((next: Page, item?: NavigationTarget) => {
    setPage(next);
    setTarget(item ? { ...item } : undefined);
    setSearch("");
    window.scrollTo({ top: 0, behavior: "instant" });
  }, []);
  const clearWorkspace = useCallback(() => {
    refreshSequence.current++;
    setState(null);
    setWorkbench(emptyWorkbench);
    setTarget(undefined);
    setSearch("");
  }, []);
  const clearSession = useCallback(() => {
    sessionStorage.removeItem("medai-last-page");
    advanceSessionEpoch();
    setCsrf("");
    setWorkspaceId("");
    updateUser(null);
    clearWorkspace();
    setPage("dashboard");
    setLoading(false);
  }, [clearWorkspace, updateUser]);
  const requirePasswordChange = useCallback(() => {
    if (!sessionUser.current) return;
    sessionStorage.removeItem("medai-last-page");
    setWorkspaceId("");
    updateUser({ ...sessionUser.current, force_password: true });
    clearWorkspace();
    setPage("dashboard");
    setLoading(false);
  }, [clearWorkspace, updateUser]);

  const refresh = useCallback(async () => {
    if (!sessionUser.current || sessionUser.current.force_password) return;
    const scope = captureWorkspace();
    const sequence = ++refreshSequence.current;
    const latest = () =>
      scope.isCurrent() && sequence === refreshSequence.current;
    try {
      const next = await api<WorkspaceState>("/state", undefined, "GET", scope);
      if (!latest()) return;
      if (next.user.force_password) {
        requirePasswordChange();
        return;
      }
      setState(next);
      updateUser(next.user);
    } catch (error) {
      if (latest()) throw error;
      return;
    }
    try {
      const work = await api<Entity>("/workbench", undefined, "GET", scope);
      if (latest()) setWorkbench(work);
    } catch {
      if (latest())
        setWorkbench({ ...emptyWorkbench, error: "待办暂时无法加载" });
    }
  }, [requirePasswordChange, updateUser]);

  const restoreWorkspace = useCallback(
    async (user: User) => {
      if (user.force_password) return;
      const saved =
        user.role === "teacher"
          ? sessionStorage.getItem("medai-workspace-" + user.id)
          : null;
      setWorkspaceId(saved || user.group_id);
      const scope = captureWorkspace();
      try {
        await refresh();
      } catch (error) {
        if (
          !scope.isCurrent() ||
          !saved ||
          !(error instanceof APIError) ||
          error.status !== 403 ||
          error.code
        )
          throw error;
        sessionStorage.removeItem("medai-workspace-" + user.id);
        setWorkspaceId(user.group_id);
        await refresh();
      }
    },
    [refresh],
  );
  const loadWorkspace = useCallback(
    async (next: User) => {
      const epoch = getSessionEpoch();
      updateUser(next);
      if (next.force_password) {
        setLoading(false);
        return;
      }
      setLoading(true);
      try {
        await restoreWorkspace(next);
      } finally {
        if (epoch === getSessionEpoch()) setLoading(false);
      }
    },
    [restoreWorkspace, updateUser],
  );

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    localStorage.setItem("zhixing-theme", theme);
    document.documentElement.style.colorScheme = theme;
  }, [theme]);
  useEffect(() => {
    let live = true;
    const epoch = advanceSessionEpoch();
    setCsrf("");
    setWorkspaceId("");
    const synced = (event: Event) => {
      const { user: next, csrf } = (event as CustomEvent<Session>).detail;
      if (!next) return;
      const previous = sessionUser.current;
      if (next.id !== previous?.id) {
        clearSession();
        setCsrf(csrf || "");
        void loadWorkspace(next).catch(() => {});
      } else if (next.force_password) {
        requirePasswordChange();
      } else if (previous.force_password) {
        void loadWorkspace(next).catch(() => {});
      }
    };
    window.addEventListener("medai:unauthorized", clearSession);
    window.addEventListener("medai:force-password", requirePasswordChange);
    window.addEventListener("medai:session-refreshed", synced);
    api<Session>("/me", undefined, "GET", { workspaceId: "" })
      .then(async (result) => {
        if (!live || epoch !== getSessionEpoch()) return;
        setCsrf(result.csrf || "");
        if (result.user) await loadWorkspace(result.user);
      })
      .catch(() => {})
      .finally(() => {
        if (live && epoch === getSessionEpoch()) setLoading(false);
      });
    return () => {
      live = false;
      window.removeEventListener("medai:unauthorized", clearSession);
      window.removeEventListener("medai:force-password", requirePasswordChange);
      window.removeEventListener("medai:session-refreshed", synced);
    };
  }, [clearSession, loadWorkspace, requirePasswordChange]);

  const login = async (username: string, password: string) => {
    clearSession();
    const epoch = getSessionEpoch();
    const result = await api<Session>("/login", { username, password });
    if (epoch !== getSessionEpoch() || !result.user) return;
    sessionStorage.removeItem(
      "medai-release-notes-dismissed-" + result.user.id,
    );
    setCsrf(result.csrf || "");
    go("dashboard");
    await loadWorkspace(result.user);
  };
  const logout = async () => {
    const epoch = advanceSessionEpoch();
    const scope = captureWorkspace();
    if (!sessionUser.current?.force_password) setLoading(true);
    clearWorkspace();
    try {
      await api("/logout", {}, "POST", { workspaceId: "" });
      if (epoch === getSessionEpoch()) clearSession();
    } catch (error) {
      if (scope.isCurrent() && !sessionUser.current?.force_password) {
        setState(state);
        setWorkbench(workbench);
        setTarget(target);
        setSearch(search);
        setLoading(false);
      }
      throw error;
    }
  };
  const changePassword = async (
    currentPassword: string,
    newPassword: string,
  ) => {
    const epoch = getSessionEpoch();
    await api(
      "/change-password",
      {
        current_password: currentPassword,
        new_password: newPassword,
      },
      "POST",
      { workspaceId: "" },
    );
    const current = sessionUser.current;
    if (epoch === getSessionEpoch() && current?.force_password) {
      advanceSessionEpoch();
      // The password write succeeded. A failed snapshot can be retried from the workspace screen.
      void loadWorkspace({ ...current, force_password: false }).catch(() => {});
    }
  };
  const switchWorkspace = async (id: number) => {
    if (
      !state ||
      state.user.role !== "teacher" ||
      String(id) === getWorkspaceId()
    )
      return;
    const previous = getWorkspaceId();
    const previousState = state;
    const previousWorkbench = workbench;
    const epoch = getSessionEpoch();
    setLoading(true);
    setWorkspaceId(id);
    const scope = captureWorkspace();
    setTarget(undefined);
    setSearch("");
    try {
      await refresh();
      if (!scope.isCurrent() || sessionUser.current?.force_password) return;
      sessionStorage.setItem("medai-workspace-" + state.user.id, String(id));
      window.scrollTo({ top: 0, behavior: "instant" });
    } catch (error) {
      if (scope.isCurrent() && !sessionUser.current?.force_password) {
        setWorkspaceId(previous);
        setState(previousState);
        setWorkbench(previousWorkbench);
        updateUser(previousState.user);
      }
      throw error;
    } finally {
      if (epoch === getSessionEpoch()) setLoading(false);
    }
  };
  return (
    <Workspace.Provider
      value={{
        user,
        state,
        workbench,
        loading,
        refresh,
        login,
        logout,
        changePassword,
        switchWorkspace,
        page,
        go,
        target: target && "id" in target ? target : undefined,
        outputResponsible:
          target && !("id" in target) ? target.outputResponsible : undefined,
        search,
        setSearch,
        theme,
        setTheme,
      }}
    >
      {children}
    </Workspace.Provider>
  );
}
