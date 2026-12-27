import { needsTeacherAction, teacherReportAction } from "@/lib/report-actions";
import {
  Component,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import {
  LayoutDashboard,
  ClipboardList,
  CalendarClock,
  Megaphone,
  CalendarDays,
  MessagesSquare,
  FolderOpen,
  FolderKanban,
  ClipboardCheck,
  Users,
  GraduationCap,
  Wallet,
  UserRoundCog,
  ShieldCheck,
  Settings,
  PanelLeft,
  Search,
  Moon,
  Sun,
  Bell,
  MessageSquareText,
  ChevronRight,
  ChevronDown,
  LogOut,
  UserRound,
  KeyRound,
  ArrowUpRight,
  Loader2,
  Server,
  ChartColumn,
  Command as CommandIcon,
  RefreshCw,
  History,
} from "lucide-react";
import { useWorkspace } from "./lib/workspace";
import { WorkspaceSwitcher } from "./components/workspace-switcher";
import type {
  Page,
  Entity,
  ReleaseNote,
  ReleaseNoteAudience,
} from "./lib/types";
import { api, captureWorkspace, dateTime } from "./lib/api";
import {
  canManageGroup,
  hasExtraRole,
  isPlatformAdmin,
} from "./lib/permissions";
import { refreshAfterWrite } from "./lib/refresh-after-write";
import { Button, Empty, Modal, Status } from "./components/shared";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "./components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from "./components/ui/tooltip";
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
} from "./components/ui/popover";
import {
  CommandDialog,
  CommandInput,
  CommandList,
  CommandGroup,
  CommandItem,
  CommandEmpty,
  CommandSeparator,
} from "./components/ui/command";
const Dashboard = lazy(() =>
  import("./pages/dashboard").then((module) => ({ default: module.Dashboard })),
);
const Reports = lazy(() =>
  import("./pages/reports").then((module) => ({ default: module.Reports })),
);
const ReportEditor = lazy(() =>
  import("./pages/reports").then((module) => ({
    default: module.ReportEditor,
  })),
);
const Outputs = lazy(() =>
  import("./pages/outputs").then((module) => ({ default: module.Outputs })),
);
const Resources = lazy(() =>
  import("./pages/resources").then((module) => ({ default: module.Resources })),
);
const Finance = lazy(() =>
  import("./pages/finance").then((module) => ({ default: module.Finance })),
);
const Conferences = lazy(() =>
  import("./pages/conferences").then((module) => ({
    default: module.Conferences,
  })),
);
const Workbench = lazy(() =>
  import("./pages/workbench").then((module) => ({ default: module.Workbench })),
);
const Planner = lazy(() =>
  import("./pages/workbench").then((module) => ({ default: module.Planner })),
);
const CollectionPage = lazy(() =>
  import("./pages/collections").then((module) => ({
    default: module.CollectionPage,
  })),
);
const Announcements = lazy(() =>
  import("./pages/collections").then((module) => ({
    default: module.Announcements,
  })),
);
const Accounts = lazy(() =>
  import("./pages/admin").then((module) => ({ default: module.Accounts })),
);
const PlatformAdmin = lazy(() =>
  import("./pages/platform-admin").then((module) => ({
    default: module.PlatformAdmin,
  })),
);
const SettingsPage = lazy(() =>
  import("./pages/admin").then((module) => ({ default: module.Settings })),
);
const ProfileDialog = lazy(() =>
  import("./pages/admin").then((module) => ({ default: module.ProfileDialog })),
);
const Auth = lazy(() =>
  import("./pages/auth").then((module) => ({ default: module.Auth })),
);
const PasswordChangeRequired = lazy(() =>
  import("./pages/auth").then((module) => ({
    default: module.PasswordChangeRequired,
  })),
);

const navigation: {
  page: Page | "compute-platform" | "compute-usage";
  label: string;
  icon: typeof Users;
  section: string;
  teacher?: boolean;
  groupManager?: boolean;
  finance?: boolean;
  platformAdmin?: boolean;
}[] = [
  {
    page: "dashboard",
    label: "总览",
    icon: LayoutDashboard,
    section: "工作空间",
  },
  {
    page: "workbench",
    label: "我的待办",
    icon: ClipboardList,
    section: "工作空间",
  },
  {
    page: "conferences",
    label: "会议倒计时",
    icon: CalendarClock,
    section: "工作空间",
  },
  {
    page: "announcements",
    label: "公告",
    icon: Megaphone,
    section: "工作空间",
  },
  {
    page: "planner",
    label: "日历与计划",
    icon: CalendarDays,
    section: "工作空间",
  },
  {
    page: "events",
    label: "日程预约",
    icon: MessagesSquare,
    section: "工作空间",
  },
  {
    page: "literature",
    label: "组内共享资源",
    icon: FolderOpen,
    section: "研究协作",
  },
  {
    page: "projects",
    label: "研究项目",
    icon: FolderKanban,
    section: "研究协作",
  },
  { page: "reports", label: "周报", icon: ClipboardCheck, section: "研究协作" },
  { page: "members", label: "成员", icon: Users, section: "研究协作" },
  {
    page: "outputs",
    label: "科研成果",
    icon: GraduationCap,
    section: "研究协作",
  },
  {
    page: "finance",
    label: "财务管理",
    icon: Wallet,
    section: "研究协作",
    finance: true,
  },
  {
    page: "compute-platform",
    label: "算力平台",
    icon: Server,
    section: "计算平台",
  },
  {
    page: "compute-usage",
    label: "导师用量大屏",
    icon: ChartColumn,
    section: "计算平台",
  },
  {
    page: "accounts",
    label: "账号与权限",
    icon: UserRoundCog,
    section: "管理设置",
    groupManager: true,
  },
  {
    page: "settings",
    label: "工作空间设置",
    icon: Settings,
    section: "管理设置",
    teacher: true,
  },
  {
    page: "platform-admin",
    label: "平台管理",
    icon: ShieldCheck,
    section: "管理设置",
    platformAdmin: true,
  },
];
class PageBoundary extends Component<
  { children: ReactNode },
  { error: boolean }
> {
  state = { error: false };
  static getDerivedStateFromError() {
    return { error: true };
  }
  render() {
    return this.state.error ? (
      <Empty
        title="这个页面暂时无法显示"
        description="数据仍保存在服务器，可以刷新后重试。"
        action={
          <Button onClick={() => window.location.reload()}>
            <RefreshCw />
            刷新页面
          </Button>
        }
      />
    ) : (
      this.props.children
    );
  }
}
export default function App() {
  const { user, state, loading, refresh, logout } = useWorkspace();
  if (loading)
    return (
      <div
        role="status"
        aria-label="正在加载工作空间"
        className="flex min-h-dvh flex-col items-center justify-center gap-5"
      >
        <img src="/assets/medai-logo.png" alt="MedAI" className="size-12" />
        <Loader2 className="size-5 animate-spin text-muted-foreground" />
      </div>
    );
  if (!user || user.force_password)
    return (
      <PageBoundary>
        <Suspense fallback={<PageLoading />}>
          {user ? <PasswordChangeRequired /> : <Auth />}
        </Suspense>
      </PageBoundary>
    );
  if (!state)
    return (
      <Empty
        title="暂时无法加载工作空间"
        action={
          <div className="flex gap-2">
            <Button onClick={() => refresh().catch(showError)}>重试加载</Button>
            <Button variant="outline" onClick={() => logout().catch(showError)}>
              退出登录
            </Button>
          </div>
        }
      />
    );
  return <WorkspaceShell key={`${user.id}:${user.group_id}`} />;
}

function showError(error: unknown) {
  toast.error((error as Error).message);
}

const mobileQuery = "(max-width: 800px)";
const FeedbackDialog = lazy(() =>
  import("./pages/platform-feedback").then((module) => ({
    default: module.FeedbackDialog,
  })),
);

function WorkspaceShell() {
  const {
    user,
    state,
    page,
    go,
    workbench,
    refresh,
    theme,
    setTheme,
    search,
    setSearch,
    logout,
    outputResponsible,
  } = useWorkspace();
  const [collapsed, setCollapsed] = useState(
      localStorage.getItem("medai-sidebar-collapsed") === "true",
    ),
    [mobileOpen, setMobileOpen] = useState(false),
    [isMobile, setIsMobile] = useState(
      () => window.matchMedia(mobileQuery).matches,
    ),
    [navTooltip, setNavTooltip] = useState<
      Page | "compute-platform" | "compute-usage"
    >(),
    [command, setCommand] = useState(false),
    [computePending, setComputePending] = useState(false),
    [profile, setProfile] = useState<
      "profile" | "password" | "release-notes"
    >(),
    [noticesOpen, setNoticesOpen] = useState(false);
  const [feedback, setFeedback] = useState<"new" | "history">();
  const [feedbackUnread, setFeedbackUnread] = useState(0);
  const [scheduleAlerts, setScheduleAlerts] = useState<Entity[]>([]);
  const scheduleSequence = useRef(0);
  const refreshSchedule = useCallback(async () => {
    const seq = ++scheduleSequence.current;
    const scope = captureWorkspace();
    try {
      const data = await api<{ items: Entity[] }>(
        "/schedule/notices",
        undefined,
        "GET",
        scope,
      );
      if (
        seq === scheduleSequence.current &&
        scope.isCurrent() &&
        Array.isArray(data?.items)
      )
        setScheduleAlerts(data.items.filter((a) => a.id && a.token));
    } catch {
      /* Keep the last successful list while offline. */
    }
  }, []);
  async function openAlert(item: Entity) {
    setNoticesOpen(false);
    const scope = captureWorkspace();
    try {
      await refresh();
      if (!scope.isCurrent()) return;
      select(item.source === "events" ? "events" : "workbench", {
        id: item.id,
      });
      await api(
        "/schedule",
        { action: "read", token: item.token },
        "POST",
        scope,
      );
      if (scope.isCurrent()) {
        scheduleSequence.current++;
        setScheduleAlerts((list) => list.filter((a) => a.token !== item.token));
      }
    } catch (error) {
      if (scope.isCurrent()) showError(error);
    }
  }
  const feedbackSequence = useRef(0);
  const refreshFeedback = useCallback(async () => {
    const sequence = ++feedbackSequence.current;
    try {
      const result = await api<{ unread: number }>("/feedback/unread");
      if (
        sequence === feedbackSequence.current &&
        typeof result?.unread === "number"
      )
        setFeedbackUnread(result.unread);
    } catch {
      // Leave existing reminders intact until the next successful refresh.
    }
  }, []);
  useEffect(() => {
    feedbackSequence.current++;
    setFeedbackUnread(workbench.feedback_unread || 0);
  }, [workbench]);
  useEffect(() => {
    scheduleSequence.current++;
    setScheduleAlerts(workbench.schedule_notices || []);
  }, [workbench.schedule_notices, user?.group_id]);
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!document.hidden) {
        void refreshFeedback();
        void refreshSchedule();
      }
    }, 60000);
    return () => window.clearInterval(timer);
  }, [refreshFeedback, refreshSchedule]);
  const dismissKey = "medai-release-notes-dismissed-" + user?.id;
  const [updatesDismissed, setUpdatesDismissed] = useState(
    () => sessionStorage.getItem(dismissKey) === "true",
  );
  const [acknowledgedUpdates, setAcknowledgedUpdates] = useState<number[]>([]);
  const unreadUpdates = (state?.unread_release_notes ?? []).filter(
    (note) => !acknowledgedUpdates.includes(note.id),
  );
  const showUpdates = !updatesDismissed && unreadUpdates.length > 0 && !profile;
  const searchRef = useRef<HTMLInputElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const closeMobile = useCallback(() => {
    if (!mobileOpen) return;
    setMobileOpen(false);
    toggleRef.current?.focus({ preventScroll: true });
  }, [mobileOpen]);
  useEffect(() => {
    const media = window.matchMedia(mobileQuery);
    const update = () => setIsMobile(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    if (!isMobile) closeMobile();
    else if (mobileOpen)
      sidebarRef.current
        ?.querySelector<HTMLElement>(".nav-link.active")
        ?.focus();
  }, [isMobile, mobileOpen, closeMobile]);
  const teacher = user?.role === "teacher";
  const groupManager = canManageGroup(user);
  const platformAdmin = isPlatformAdmin(user);
  const financeAccess = hasExtraRole(user, "finance");
  const computeEnabled =
    user?.active !== 0 &&
    user?.active !== false &&
    state?.compute_platform?.enabled;
  const nav = navigation
    .filter(
      (n) =>
        (!n.teacher || teacher) &&
        (!n.groupManager || groupManager) &&
        (!n.finance || financeAccess) &&
        (!n.platformAdmin || platformAdmin) &&
        (n.page !== "compute-platform" || computeEnabled) &&
        (n.page !== "compute-usage" ||
          (computeEnabled && (teacher || platformAdmin))),
    )
    .map((n) => ({
      ...n,
      label:
        n.page === "reports"
          ? teacher
            ? "周报批阅"
            : "我的周报"
          : n.page === "compute-usage" && platformAdmin
            ? "用量与教师授权"
            : n.page === "compute-platform"
              ? state?.compute_platform?.label || n.label
              : n.label,
    }));
  // Restore only a permitted navigation entry, never a record, modal or external link.
  const pagePrefix = user?.id + ":" + user?.group_id + ":";
  const [restore, setRestore] = useState(() => {
    if (page !== "dashboard") return;
    const saved = sessionStorage.getItem("medai-last-page");
    const entry = nav.find((item) => pagePrefix + item.page === saved);
    if (
      entry &&
      entry.page !== "compute-platform" &&
      entry.page !== "compute-usage" &&
      entry.page !== "dashboard"
    )
      return entry.page;
  });
  useLayoutEffect(() => {
    if (restore) {
      setRestore(undefined);
      go(restore);
      return;
    }
    sessionStorage.setItem(
      "medai-last-page",
      pagePrefix + (page === "report-editor" ? "reports" : page),
    );
  }, [restore, go, page, pagePrefix]);
  const current =
    nav.find((n) => n.page === page)?.label ||
    (page === "report-editor" ? "填写周报" : "研究工作空间");
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommand((v) => !v);
      } else if (
        e.key === "/" &&
        !e.ctrlKey &&
        !e.metaKey &&
        !(e.target as HTMLElement).closest(
          "input,textarea,[contenteditable=true],[role=combobox]",
        ) &&
        !document.querySelector("[role=dialog]")
      ) {
        e.preventDefault();
        searchRef.current?.focus();
      } else if (e.key === "Escape" && !e.defaultPrevented) closeMobile();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [closeMobile]);
  useEffect(() => {
    if (!user || user.force_password) return;
    const timer = setInterval(() => {
      if (
        !document.hidden &&
        !document.querySelector("[role=dialog]") &&
        page !== "report-editor"
      )
        refresh().catch(() => {});
    }, 60000);
    return () => clearInterval(timer);
  }, [user?.id, user?.force_password, page, refresh]);
  useEffect(() => {
    document.title = `${current} · ${state?.research_group?.workspace_label || state?.research_group?.name || "MedAI课题组"}`;
  }, [
    page,
    current,
    state?.research_group?.name,
    state?.research_group?.workspace_label,
  ]);
  useEffect(() => {
    setNavTooltip(undefined);
  }, [collapsed, page, user?.group_id]);
  useEffect(() => {
    setProfile(undefined);
    setCommand(false);
    setNoticesOpen(false);
  }, [user?.group_id]);
  useEffect(() => {
    if (page === "platform-admin" && !platformAdmin) {
      toast.error("仅平台管理员可访问该功能");
      go("dashboard");
      return;
    }
    if (
      (page === "finance" && !financeAccess) ||
      (page === "accounts" && !groupManager) ||
      (page === "settings" && !teacher)
    )
      go("dashboard");
  }, [page, financeAccess, groupManager, teacher, platformAdmin, go]);
  if (restore || !user || !state) return null;
  const pendingReports = teacher
    ? state.reports.filter(needsTeacherAction)
    : [];
  const bellCount = teacher
    ? pendingReports.length
    : workbench.counts?.unread || 0;
  const bellItems = teacher
    ? pendingReports.map((report) => ({
        key: report.id,
        title: `${report.member} · 第 ${report.week} 周周报`,
        detail: teacherReportAction(report),
        target: report,
      }))
    : ((workbench.items || []) as Entity[])
        .filter(
          (item) =>
            item.notice && !scheduleAlerts.some((a) => a.id === item.record_id),
        )
        .slice(0, 5)
        .map((item) => ({
          key: item.key,
          title: item.title,
          detail: [
            item.submission ? dateTime(item.deadline) : item.deadline,
            item.overdue ? "已逾期" : item.category,
          ]
            .filter(Boolean)
            .join(" · "),
          target: item,
        }));
  function select(
    next: Page | "compute-platform" | "compute-usage",
    item?: Entity,
  ) {
    setCommand(false);
    closeMobile();
    if (next === "compute-platform" || next === "compute-usage")
      void launchCompute(next === "compute-usage");
    else go(next, item);
  }
  async function launchCompute(usage: boolean) {
    if (computePending || !user) return;
    const workspace = captureWorkspace();
    let tab: Window | null = null;
    setComputePending(true);
    try {
      tab = window.open("about:blank", "_blank");
      if (tab) tab.opener = null;
      const { launch_url } = await api<{ launch_url: string }>(
        usage ? "/compute-platform/usage" : "/compute-platform/launch",
        {},
        "POST",
        { workspaceId: usage ? user.group_id : "" },
      );
      if (usage) workspace.requireCurrent();
      (tab && !tab.closed ? tab : window).location.replace(launch_url);
    } catch (error) {
      tab?.close();
      showError(error);
    } finally {
      setComputePending(false);
    }
  }
  const avatar = (
    <span className="user-avatar">
      {user.avatar_url ? (
        <img src={user.avatar_url} alt={user.name} />
      ) : (
        user.name.slice(0, 1)
      )}
    </span>
  );
  const userMenu = (trigger: ReactNode) => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel>
          <strong className="font-semibold">{user.name}</strong>
          <p className="mt-1 text-[11px] font-normal text-muted-foreground">
            @{user.username} · {teacher ? "教师" : "学生"}
            {financeAccess ? " / 财务管理" : ""}
          </p>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => setProfile("profile")}>
          <UserRound />
          个人资料
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => setProfile("password")}>
          <KeyRound />
          修改密码
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => setProfile("release-notes")}>
          <History />
          更新日志
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={() => void logout().catch(showError)}
          className="text-destructive"
        >
          <LogOut />
          退出登录
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
  let section = "";
  return (
    <div
      className={
        "app-shell " +
        (collapsed ? "sidebar-collapsed " : "") +
        (mobileOpen ? "mobile-nav-open" : "")
      }
    >
      <aside
        id="app-sidebar"
        className="app-sidebar"
        ref={sidebarRef}
        inert={isMobile && !mobileOpen}
      >
        <div className="app-brand">
          <img src="/assets/medai-logo.png" alt="MedAI 实验室图标" />
          <div>
            <strong>{state.research_group.name}</strong>
            <small>
              {state.research_group.workspace_label || "Research workspace"}
            </small>
          </div>
        </div>
        <WorkspaceSwitcher collapsed={collapsed} />
        <nav aria-label="主导航">
          {nav.map((n) => {
            const group = n.section !== section ? n.section : "";
            section = n.section;
            const count =
              n.page === "reports" && teacher
                ? pendingReports.length
                : n.page === "workbench"
                  ? workbench.counts?.mine || 0
                  : n.page === "announcements"
                    ? state.unread_announcements?.length || 0
                    : 0;
            const active =
              n.page === page ||
              (n.page === "reports" && page === "report-editor");
            const outside =
              n.page === "compute-platform" || n.page === "compute-usage";
            return (
              <div key={n.page}>
                {group && <p className="nav-group">{group}</p>}
                <Tooltip
                  open={collapsed && !mobileOpen && navTooltip === n.page}
                  onOpenChange={(open) =>
                    setNavTooltip((current) =>
                      open ? n.page : current === n.page ? undefined : current,
                    )
                  }
                  disableHoverableContent
                >
                  <TooltipTrigger asChild>
                    <button
                      className={"nav-link " + (active ? "active" : "")}
                      aria-label={n.label}
                      aria-busy={outside && computePending ? true : undefined}
                      disabled={outside && computePending}
                      onClick={() => {
                        setNavTooltip(undefined);
                        select(n.page);
                      }}
                      aria-current={active ? "page" : undefined}
                    >
                      <n.icon />
                      <span>{n.label}</span>
                      {count > 0 && <em>{count}</em>}
                      {outside &&
                        (computePending ? (
                          <Loader2
                            className="nav-outside-progress animate-spin"
                            aria-hidden="true"
                          />
                        ) : (
                          <ArrowUpRight
                            className="nav-outside-arrow"
                            aria-hidden="true"
                          />
                        ))}
                    </button>
                  </TooltipTrigger>
                  {collapsed && !mobileOpen && navTooltip === n.page && (
                    <TooltipContent side="right" sideOffset={8}>
                      {n.label}
                    </TooltipContent>
                  )}
                </Tooltip>
              </div>
            );
          })}
        </nav>
        <div className="sidebar-footer">
          {userMenu(
            <button className="sidebar-user">
              {avatar}
              <div className="flex-1">
                <strong>{user.name}</strong>
                <small>{teacher ? "教师工作空间" : "学生工作空间"}</small>
              </div>
              <ChevronDown size={14} />
            </button>,
          )}
        </div>
      </aside>
      {mobileOpen && (
        <button
          className="nav-overlay"
          aria-label="关闭导航"
          onClick={closeMobile}
        />
      )}
      <main className="app-main">
        <header className="app-topbar">
          <div className="breadcrumbs">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  ref={toggleRef}
                  variant="ghost"
                  size="icon"
                  className="size-8"
                  aria-label="切换侧栏"
                  aria-controls="app-sidebar"
                  aria-expanded={isMobile ? mobileOpen : !collapsed}
                  onClick={() => {
                    if (isMobile) {
                      if (mobileOpen) closeMobile();
                      else setMobileOpen(true);
                    } else {
                      setCollapsed(!collapsed);
                      localStorage.setItem(
                        "medai-sidebar-collapsed",
                        String(!collapsed),
                      );
                    }
                  }}
                >
                  <PanelLeft size={17} />
                </Button>
              </TooltipTrigger>
              <TooltipContent>切换侧栏</TooltipContent>
            </Tooltip>
            <div className="h-4 w-px bg-border" />
            <span>{state.research_group.workspace_label || "工作空间"}</span>
            <ChevronRight size={12} className="text-muted-foreground" />
            <strong className="font-medium">{current}</strong>
          </div>
          <div className="flex items-center gap-2">
            <div className="relative hidden items-center sm:flex">
              <Search className="absolute left-3 size-3.5 text-muted-foreground" />
              <input
                ref={searchRef}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索当前页面…"
                aria-label="搜索当前页面"
                className="h-8 w-[min(230px,24vw)] rounded-md border bg-muted/30 pl-9 pr-8 text-xs outline-none focus:ring-2 focus:ring-ring/30"
              />
              <button
                className="absolute right-2 text-[10px] text-muted-foreground"
                aria-label="打开全局搜索"
                onClick={() => setCommand(true)}
              >
                ⌘K
              </button>
            </div>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-8"
                  aria-label="全局搜索"
                  onClick={() => setCommand(true)}
                >
                  <CommandIcon size={16} />
                </Button>
              </TooltipTrigger>
              <TooltipContent>搜索与导航 · Ctrl K</TooltipContent>
            </Tooltip>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="bg-[var(--medai-soft)] text-[var(--medai-blue)] hover:text-[var(--medai-blue)] max-sm:px-1.5"
              aria-label="平台反馈"
              onClick={() => setFeedback("new")}
            >
              <MessageSquareText />
              <span className="max-sm:hidden">平台反馈</span>
              <span className="sm:hidden">反馈</span>
            </Button>
            <Popover
              open={noticesOpen}
              onOpenChange={(open) => {
                setNoticesOpen(open);
                if (open) {
                  void refreshFeedback();
                  void refreshSchedule();
                }
              }}
            >
              <PopoverTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="relative size-8"
                  aria-label={
                    (teacher ? `待处理周报 ${bellCount} 份` : "截止提醒") +
                    (feedbackUnread ? `，${feedbackUnread} 条反馈有更新` : "") +
                    (scheduleAlerts.length
                      ? `，${scheduleAlerts.length} 条日程通知`
                      : "")
                  }
                >
                  <Bell size={17} />
                  {(feedbackUnread > 0 || scheduleAlerts.length > 0) && (
                    <span className="absolute top-0 left-0 size-2 rounded-full bg-orange-500 ring-2 ring-background" />
                  )}
                  {bellCount > 0 &&
                    (teacher ? (
                      <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-blue-600 px-1 text-[10px] font-semibold leading-none text-white ring-2 ring-background">
                        {bellCount}
                      </span>
                    ) : (
                      <span className="absolute right-1 top-1 size-1.5 rounded-full bg-blue-600" />
                    ))}
                </Button>
              </PopoverTrigger>
              <PopoverContent
                align="end"
                className="max-h-[80dvh] w-80 max-w-[95vw] overflow-y-auto p-0"
              >
                {scheduleAlerts.length > 0 && (
                  <section aria-label="日程通知" className="border-b">
                    <h3 className="px-4 pt-3 text-sm font-semibold">
                      日程通知 · {scheduleAlerts.length}
                    </h3>
                    <div className="max-h-52 overflow-y-auto">
                      {scheduleAlerts.map((a) => (
                        <button
                          key={a.token}
                          className="block w-full px-4 py-2 text-left text-xs wrap-anywhere hover:bg-muted"
                          onClick={() => void openAlert(a)}
                        >
                          <strong className="font-medium">
                            {a.message} · {a.title}
                          </strong>
                          <span className="mt-1 block text-muted-foreground">
                            {[a.date, a.time, a.reason]
                              .filter(Boolean)
                              .join(" · ")}
                          </span>
                        </button>
                      ))}
                    </div>
                  </section>
                )}
                {feedbackUnread > 0 && (
                  <button
                    className="flex w-full items-center gap-2 border-b bg-[var(--medai-soft)] px-4 py-3 text-sm font-medium text-[var(--medai-blue)]"
                    onClick={() => {
                      setNoticesOpen(false);
                      setFeedback("history");
                    }}
                  >
                    <MessageSquareText size={16} />
                    {feedbackUnread} 条平台反馈有更新
                    <ChevronRight className="ml-auto" size={14} />
                  </button>
                )}
                <div className="flex justify-between border-b px-4 py-3 text-sm font-semibold">
                  <span>{teacher ? "待处理周报" : "截止与协作提醒"}</span>
                  <span className="text-xs font-normal text-muted-foreground">
                    {teacher ? `共 ${bellCount} 份` : `${bellCount} 条未读`}
                  </span>
                </div>
                <div className="max-h-80 overflow-y-auto">
                  {bellItems.map((item) => (
                    <button
                      className="block w-full border-b px-4 py-3 text-left hover:bg-muted/50"
                      key={item.key}
                      onClick={() => {
                        setNoticesOpen(false);
                        select(
                          teacher
                            ? "reports"
                            : item.target.source === "events"
                              ? "events"
                              : "workbench",
                          item.target,
                        );
                      }}
                    >
                      <strong className="block text-xs font-medium leading-5">
                        {item.title}
                      </strong>
                      <small className="mt-1 block text-[11px] text-muted-foreground">
                        {item.detail}
                      </small>
                    </button>
                  ))}
                  {!bellItems.length && (
                    <Empty
                      title={teacher ? "暂无待处理周报" : "暂无截止提醒"}
                      description={
                        teacher
                          ? "待批阅周报和学生新回复会显示在这里。"
                          : "重要截止事项会在这里提醒你。"
                      }
                    />
                  )}
                </div>
                <Button
                  variant="ghost"
                  className="w-full rounded-none text-xs"
                  onClick={() => {
                    setNoticesOpen(false);
                    select("workbench");
                  }}
                >
                  查看全部待办
                  <ArrowUpRight size={13} />
                </Button>
              </PopoverContent>
            </Popover>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-8"
                  aria-label="切换深浅主题"
                  onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
                >
                  {theme === "dark" ? <Sun size={17} /> : <Moon size={17} />}
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                {theme === "dark" ? "切换浅色主题" : "切换深色主题"}
              </TooltipContent>
            </Tooltip>
            {userMenu(
              <button
                className="ml-1 rounded-full outline-none ring-ring/50 focus-visible:ring-2"
                aria-label="打开个人菜单"
              >
                {avatar}
              </button>,
            )}
          </div>
        </header>
        <div className="app-content">
          <PageBoundary key={`${user.group_id}:${page}`}>
            <Suspense fallback={<PageLoading />}>
              <div className="page-entrance" key={page}>
                {page === "dashboard" ? (
                  <Dashboard />
                ) : page === "workbench" ? (
                  <Workbench />
                ) : page === "reports" ? (
                  <Reports />
                ) : page === "report-editor" ? (
                  <ReportEditor />
                ) : page === "outputs" ? (
                  <Outputs
                    key={outputResponsible}
                    initialResponsible={outputResponsible}
                  />
                ) : page === "literature" ? (
                  <Resources />
                ) : page === "finance" ? (
                  <Finance />
                ) : page === "conferences" ? (
                  <Conferences />
                ) : page === "planner" ? (
                  <Planner />
                ) : page === "announcements" ? (
                  <Announcements />
                ) : page === "accounts" ? (
                  <Accounts />
                ) : page === "platform-admin" ? (
                  platformAdmin && <PlatformAdmin />
                ) : page === "settings" ? (
                  <SettingsPage />
                ) : (
                  <CollectionPage collection={page} />
                )}
              </div>
            </Suspense>
          </PageBoundary>
        </div>
      </main>
      {feedback && (
        <PageBoundary>
          <Suspense fallback={null}>
            <FeedbackDialog
              initialHistory={feedback === "history"}
              close={() => setFeedback(undefined)}
              refreshUnread={refreshFeedback}
            />
          </Suspense>
        </PageBoundary>
      )}
      <CommandDialog open={command} onOpenChange={setCommand}>
        <CommandInput placeholder="搜索页面、成员、项目或成果…" />
        <CommandList>
          <CommandEmpty>没有找到匹配的内容。</CommandEmpty>
          <CommandGroup heading="前往页面">
            {nav.map((n) => (
              <CommandItem
                key={n.page}
                value={n.label}
                disabled={
                  (n.page === "compute-platform" ||
                    n.page === "compute-usage") &&
                  computePending
                }
                onSelect={() => select(n.page)}
              >
                <n.icon size={16} />
                {n.label}
                {(n.page === "compute-platform" ||
                  n.page === "compute-usage") && (
                  <ArrowUpRight className="ml-auto" aria-hidden="true" />
                )}
              </CommandItem>
            ))}
          </CommandGroup>
          <CommandSeparator />
          {[
            ["研究成果", "outputs", state.outputs],
            ["项目", "projects", state.projects],
            ["成员", "members", state.members],
            ["周报", "reports", state.reports],
          ].map(([label, destination, records]) => (
            <CommandGroup heading={label as string} key={label as string}>
              {(records as Entity[]).slice(0, 30).map((item) => (
                <CommandItem
                  key={item.id}
                  value={
                    (item.title || item.name || item.member) +
                    " " +
                    (item.week || "")
                  }
                  onSelect={() => select(destination as Page, item)}
                >
                  <Search size={13} />
                  <span className="truncate">
                    {item.title || item.name || item.member}
                    {destination === "reports"
                      ? " · 第 " + item.week + " 周"
                      : ""}
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          ))}
        </CommandList>
      </CommandDialog>
      {profile === "release-notes" ? (
        <Modal
          open
          onOpenChange={(open) => !open && setProfile(undefined)}
          title="更新日志"
          description="查看面向你的已发布功能更新。"
          wide
        >
          <ReleaseNoteList notes={state.release_notes ?? []} />
        </Modal>
      ) : (
        profile && (
          <PageBoundary>
            <Suspense fallback={null}>
              <ProfileDialog
                mode={profile}
                onClose={() => setProfile(undefined)}
              />
            </Suspense>
          </PageBoundary>
        )
      )}
      {showUpdates && (
        <LoginReleaseNotes
          notes={unreadUpdates}
          onDismiss={() => {
            sessionStorage.setItem(dismissKey, "true");
            setUpdatesDismissed(true);
          }}
          onRead={(ids) =>
            setAcknowledgedUpdates((current) => [...current, ...ids])
          }
        />
      )}
      <LoginAnnouncements blocked={showUpdates || Boolean(profile)} />
    </div>
  );
}

const releaseAudienceLabels: Record<ReleaseNoteAudience, string> = {
  admin: "管理端更新",
  student: "学生端更新",
  all: "全员更新",
};

function ReleaseNoteList({ notes }: { notes: ReleaseNote[] }) {
  if (!notes.length) return <Empty title="暂无已发布的更新" />;
  return (
    <div className="max-h-[60dvh] space-y-5 overflow-y-auto pr-2">
      {notes.map((note) => (
        <article key={note.id} className="rounded-lg border p-4">
          <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            {note.version && <Status value={note.version} />}
            <Status value={releaseAudienceLabels[note.audience]} />
            {note.published_at && (
              <time dateTime={note.published_at}>
                {dateTime(note.published_at)}
              </time>
            )}
          </div>
          <h3 className="mt-3 font-semibold">{note.title}</h3>
          <div className="mt-2 whitespace-pre-wrap break-words text-sm leading-7">
            {note.content.split("\n").map((line, index) =>
              /^\s*[-*•]\s+/.test(line) ? (
                <div key={index} className="flex gap-2">
                  <span aria-hidden="true">•</span>
                  <span>{line.replace(/^\s*[-*•]\s+/, "")}</span>
                </div>
              ) : (
                <div key={index}>{line || "\u00a0"}</div>
              ),
            )}
          </div>
        </article>
      ))}
    </div>
  );
}

function LoginReleaseNotes({
  notes,
  onDismiss,
  onRead,
}: {
  notes: ReleaseNote[];
  onDismiss: () => void;
  onRead: (ids: number[]) => void;
}) {
  const { refresh } = useWorkspace();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function acknowledge() {
    setBusy(true);
    setError("");
    try {
      const ids = notes.map((note) => note.id);
      await api("/release-notes/read", { ids });
      onRead(ids);
      void refreshAfterWrite(refresh);
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      open
      wide
      title="功能更新"
      description={null}
      onOpenChange={(open) => !open && !busy && onDismiss()}
    >
      <ReleaseNoteList notes={notes} />
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="outline" disabled={busy} onClick={onDismiss}>
          稍后提醒
        </Button>
        <Button disabled={busy} onClick={() => void acknowledge()}>
          {busy && <Loader2 className="animate-spin" />}我知道了
        </Button>
      </div>
    </Modal>
  );
}

function LoginAnnouncements({ blocked }: { blocked: boolean }) {
  const { state, refresh } = useWorkspace();
  const [dismissed, setDismissed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const announcement = state?.unread_announcements?.[0];
  if (!announcement || dismissed || blocked) return null;
  return (
    <Modal
      open
      onOpenChange={(open) => !open && setDismissed(true)}
      title={announcement.title}
      description={`${announcement.author || "课题组教师"} · ${dateTime(announcement.published_at)}`}
    >
      <Status value={announcement.level || "普通"} />
      <p className="mt-4 whitespace-pre-wrap text-sm leading-7">
        {announcement.content}
      </p>
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      <div className="mt-6 flex justify-end gap-2">
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => setDismissed(true)}
        >
          稍后阅读
        </Button>
        <Button
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError("");
            try {
              await api("/announcements/" + announcement.id + "/read", {});
              setDismissed(true);
              void refreshAfterWrite(refresh);
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy && <Loader2 className="animate-spin" />}我已阅读
        </Button>
      </div>
    </Modal>
  );
}

function PageLoading() {
  return (
    <div role="status" aria-label="正在加载页面" className="space-y-6 py-5">
      <div className="h-8 w-52 animate-pulse rounded bg-muted" />
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {[1, 2, 3, 4].map((n) => (
          <div
            key={n}
            className="h-28 animate-pulse rounded-lg border bg-muted/40"
          />
        ))}
      </div>
      <div className="h-64 animate-pulse rounded-lg border bg-muted/30" />
    </div>
  );
}
