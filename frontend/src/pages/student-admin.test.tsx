import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import App from "@/App";
import { TooltipProvider } from "@/components/ui/tooltip";
import { download } from "@/lib/api";
import type {
  PlatformOverview,
  PlatformSessionItem,
  User,
  WorkspaceState,
} from "@/lib/types";
import { WorkspaceProvider } from "@/lib/workspace";
import { Accounts } from "./admin";

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  download: vi.fn(),
}));
vi.mock("@/pages/dashboard", () => ({
  Dashboard: () => <h1>课题组总览</h1>,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const now = "2026-12-06T11:00:00+08:00";
const password = "test-password-123";

function account(
  id: number,
  name: string,
  overrides: Partial<User> = {},
): User {
  return {
    id: String(id),
    name,
    username: "user" + id,
    role: "student",
    roles: ["student"],
    group_id: 10,
    force_password: false,
    active: true,
    created_at: now,
    ...overrides,
  };
}

const teacherAdmin = account(1, "教师管理员", {
  role: "teacher",
  roles: ["teacher"],
  is_platform_admin: 1,
});
const studentAdmin = account(2, "学生管理员", {
  roles: ["student", "admin"],
});
const student = account(3, "普通学生", { roles: ["student", "finance"] });
const teacher = account(4, "本组教师", { role: "teacher", roles: ["teacher"] });
const otherAdmin = account(5, "协管同学", { extra_roles: ["admin"] });
const groupOwner = account(6, "课题组负责人");
const workspaceOwner = account(7, "工作空间负责人", { owns_workspace: true });
const platformAdmin = account(8, "平台保护账号", { is_platform_admin: true });
const ordinaryStudent = account(9, "普通成员");

function session(
  account: User,
  sessionId: string,
  protectedAccount: boolean,
): PlatformSessionItem {
  return {
    session_id: sessionId,
    user_id: Number(account.id),
    name: account.name,
    username: account.username,
    role: account.role,
    is_platform_admin: Boolean(account.is_platform_admin),
    is_admin_role:
      account.extra_roles?.includes("admin") ?? account.roles.includes("admin"),
    protected: protectedAccount,
    client_ip: "192.0.2.1",
    user_agent: "",
    device_summary: "Chrome / Windows",
    created_at: now,
    last_seen_at: now,
    expires_at: "2027-01-01T11:00:00+08:00",
    is_current: sessionId === "current",
  };
}

function renderWorkspace(
  user: User,
  {
    canManageTeachers = user === teacherAdmin,
    content = <App />,
  }: { canManageTeachers?: boolean; content?: ReactNode } = {},
) {
  const accounts = [
    user,
    ...[
      student,
      teacher,
      otherAdmin,
      groupOwner,
      workspaceOwner,
      platformAdmin,
    ].filter((member) => member.id !== user.id),
  ];
  const state: WorkspaceState = {
    user,
    research_group: {
      id: "10",
      name: "测试课题组",
      join_code: "ABC234",
      owner_user_id: 6,
    },
    accounts,
    teacher_registrations: [
      {
        id: 21,
        name: "申请教师",
        username: "applicant",
        institution: "医学院",
        group_name: "新课题组",
        email: "",
        status: "pending",
        created_at: now,
      },
    ],
    platform_teachers: [],
    reports: [],
    report_schedule: {
      week: 1,
      report_year: 2026,
      week_start: "2026-11-30",
      week_end: "2026-12-06",
      opens_at: "2026-12-06T10:00:00+08:00",
      closes_at: "2026-12-07T15:00:00+08:00",
      server_now: now,
      is_open: true,
      numbering: "medai-annual-v1",
    },
    members: [],
    projects: [],
    outputs: [],
    events: [],
    announcements: [],
    todos: [],
    literature: [],
    resource_projects: [],
    conference_watches: [],
  };
  const sessions = [
    session(user, "current", true),
    session(user, "own-other", true),
    session(teacher, "teacher-browser", true),
    session(otherAdmin, "admin-browser", true),
    session(workspaceOwner, "owner-browser", true),
    session(student, "student-browser", false),
  ];
  const overview: PlatformOverview = {
    can_manage_teachers: canManageTeachers,
    service: {
      python_version: "3.12.8",
      sqlite_version: "3.45.1",
      started_at: now,
      server_now: now,
    },
    storage: {
      db_size: 4096,
      wal_size: 0,
      shm_size: 0,
      integrity: "ok",
      attachments_count: 0,
      attachments_bytes: 0,
      disk_free_bytes: 1048576,
      disk_total_bytes: 2097152,
    },
    metrics: {
      workspaces: 1,
      total_users: accounts.length,
      active_users: accounts.length,
      active_teachers: 1,
      active_students: accounts.length - 1,
      active_sessions: sessions.length,
      pending_teacher_registrations: 0,
      pending_student_registrations: 0,
      pending_output_claims: 0,
    },
    workspaces: [],
    config: {
      cookie_secure: false,
      trust_proxy: false,
      admin_contact_email: "",
      smtp_configured: false,
      smtp_host: "",
      backup_dir: "/srv/backups",
      backup_dir_exists: true,
    },
  };
  const writes: { path: string; method: string; body: unknown }[] = [];
  const getResponses: Record<string, unknown> = {
    "/api/me": { user, csrf: "csrf" },
    "/api/state": state,
    "/api/workbench": {
      items: [
        {
          key: "projects:team",
          source: "projects",
          title: "团队里程碑",
          mine: false,
        },
        {
          key: "report_review:peer",
          source: "reports",
          category: "周报批阅",
          title: "批阅同伴周报",
          mine: true,
        },
      ],
      counts: {},
    },
    "/api/reports/draft": {
      week: state.report_schedule.week,
      report_year: state.report_schedule.report_year,
      week_start: state.report_schedule.week_start,
      submission_window: state.report_schedule,
    },
    "/api/health": { ok: true },
    "/api/platform/overview": overview,
    "/api/platform/pending-outputs": { items: [], candidates_by_group: {} },
    "/api/platform/sessions": {
      current_session_id: "current",
      items: sessions,
    },
    "/api/platform/audit-logs": {
      items: [],
      total: 0,
      page: 1,
      page_size: 25,
      categories: [],
      actions: [],
    },
    "/api/platform/backups": {
      items: [],
      backup_dir: overview.config.backup_dir,
    },
  };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const path = new URL(String(input), window.location.origin).pathname;
    const method = init?.method ?? "GET";
    if (method !== "GET") {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      writes.push({ path, method, body });
      return Response.json({ ok: true, revoked: 2 });
    }
    if (Object.hasOwn(getResponses, path))
      return Response.json(getResponses[path]);
    return Response.json({ error: "Unexpected test request" }, { status: 404 });
  });

  render(
    <WorkspaceProvider>
      <TooltipProvider>{content}</TooltipProvider>
    </WorkspaceProvider>,
  );
  return writes;
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.clearAllMocks();
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
});

async function nav() {
  return within(await screen.findByRole("navigation", { name: "主导航" }));
}

function row(name: string) {
  return within(screen.getByRole("row", { name: new RegExp(name) }));
}

async function openAccountMenu(
  clicker: ReturnType<typeof userEvent.setup>,
  name: string,
) {
  await clicker.click(row(name).getByRole("button", { name: "更多操作" }));
  return within(screen.getByRole("menu"));
}

it("lets a teacher platform admin grant the extra admin role only to student accounts", async () => {
  const user = userEvent.setup();
  const writes = renderWorkspace(teacherAdmin, { content: <Accounts /> });
  await screen.findByRole("heading", { name: "账号与权限" });
  expect(row("协管同学").getByText("管理员")).toBeVisible();

  const studentMenu = await openAccountMenu(user, "普通学生");
  await user.click(studentMenu.getByRole("menuitem", { name: "设置附加身份" }));
  const studentDialog = within(
    await screen.findByRole("dialog", { name: "设置附加身份" }),
  );
  expect(
    studentDialog.getByRole("checkbox", { name: "财务管理" }),
  ).toBeChecked();
  await user.click(studentDialog.getByRole("checkbox", { name: "管理员" }));
  await user.click(studentDialog.getByRole("button", { name: "保存" }));
  expect(writes).toContainEqual({
    path: "/api/accounts/3",
    method: "PUT",
    body: { extra_roles: ["finance", "admin"] },
  });

  const teacherMenu = await openAccountMenu(user, "本组教师");
  await user.click(teacherMenu.getByRole("menuitem", { name: "设置附加身份" }));
  const teacherDialog = within(
    screen.getByRole("dialog", { name: "设置附加身份" }),
  );
  expect(
    teacherDialog.getByRole("checkbox", { name: "财务管理" }),
  ).toBeVisible();
  expect(
    teacherDialog.queryByRole("checkbox", { name: "管理员" }),
  ).not.toBeInTheDocument();
});

it("lets a teacher platform admin revoke the extra admin role", async () => {
  const user = userEvent.setup();
  const writes = renderWorkspace(teacherAdmin, { content: <Accounts /> });
  await screen.findByRole("heading", { name: "账号与权限" });

  const administratorMenu = await openAccountMenu(user, "协管同学");
  await user.click(
    administratorMenu.getByRole("menuitem", { name: "设置附加身份" }),
  );
  const administratorDialog = within(
    screen.getByRole("dialog", { name: "设置附加身份" }),
  );
  expect(
    administratorDialog.getByRole("checkbox", { name: "管理员" }),
  ).toBeChecked();
  await user.click(
    administratorDialog.getByRole("checkbox", { name: "管理员" }),
  );
  await user.click(administratorDialog.getByRole("button", { name: "保存" }));
  expect(writes).toContainEqual({
    path: "/api/accounts/5",
    method: "PUT",
    body: { extra_roles: [] },
  });
});

it("lets a group teacher edit finance while preserving an existing admin role", async () => {
  const user = userEvent.setup();
  const writes = renderWorkspace(teacher, { content: <Accounts /> });
  await screen.findByRole("heading", { name: "账号与权限" });

  const menu = await openAccountMenu(user, "协管同学");
  await user.click(menu.getByRole("menuitem", { name: "设置附加身份" }));
  const dialog = within(screen.getByRole("dialog", { name: "设置附加身份" }));
  expect(
    dialog.queryByRole("checkbox", { name: "管理员" }),
  ).not.toBeInTheDocument();
  await user.click(dialog.getByRole("checkbox", { name: "财务管理" }));
  await user.click(dialog.getByRole("button", { name: "保存" }));
  expect(writes).toContainEqual({
    path: "/api/accounts/5",
    method: "PUT",
    body: { extra_roles: ["finance", "admin"] },
  });
});

it("lets a student admin create and manage ordinary students with role-free account edits", async () => {
  const user = userEvent.setup();
  const writes = renderWorkspace(studentAdmin);
  const navigation = await nav();
  expect(navigation.getByRole("button", { name: "平台管理" })).toBeVisible();
  expect(
    navigation.queryByRole("button", { name: "工作空间设置" }),
  ).not.toBeInTheDocument();
  expect(
    navigation.queryByRole("button", { name: "财务管理" }),
  ).not.toBeInTheDocument();
  await user.click(navigation.getByRole("button", { name: "账号与权限" }));
  expect(
    await screen.findByRole("button", { name: "前往平台管理" }),
  ).toBeVisible();
  expect(screen.queryByText(/教师注册申请等待审核/)).not.toBeInTheDocument();

  for (const protectedAccount of [
    teacher,
    groupOwner,
    workspaceOwner,
    platformAdmin,
    otherAdmin,
    studentAdmin,
  ]) {
    expect(
      row("@" + protectedAccount.username).queryByRole("button", {
        name: "更多操作",
      }),
    ).not.toBeInTheDocument();
  }

  await user.click(screen.getByRole("button", { name: "创建账号" }));
  const create = within(
    await screen.findByRole("dialog", { name: "创建课题组账号" }),
  );
  expect(create.queryByRole("combobox")).not.toBeInTheDocument();
  expect(create.queryByRole("checkbox")).not.toBeInTheDocument();
  await user.type(create.getByLabelText(/登录账号/), "new.student");
  await user.type(create.getByLabelText(/姓名/), "新同学");
  await user.type(create.getByLabelText(/初始密码/), password);
  await user.click(create.getByRole("button", { name: "保存" }));

  const menu = await openAccountMenu(user, "普通学生");
  expect(
    menu.queryByRole("menuitem", { name: "设置附加身份" }),
  ).not.toBeInTheDocument();
  expect(menu.getByRole("menuitem", { name: "删除账号" })).toBeVisible();
  await user.click(menu.getByRole("menuitem", { name: "停用账号" }));
  const reset = await openAccountMenu(user, "普通学生");
  await user.click(reset.getByRole("menuitem", { name: "重置密码" }));
  const dialog = within(
    await screen.findByRole("dialog", { name: "重置账号密码" }),
  );
  await user.type(dialog.getByLabelText("临时密码"), password);
  await user.click(dialog.getByRole("button", { name: "保存" }));

  expect(writes).toEqual([
    {
      path: "/api/accounts",
      method: "POST",
      body: {
        username: "new.student",
        name: "新同学",
        role: "student",
        password,
      },
    },
    { path: "/api/accounts/3", method: "PUT", body: { active: false } },
    { path: "/api/accounts/3", method: "PUT", body: { password } },
  ]);
});

it("opens all platform tabs with read-only teachers and guarded sessions for a student admin", async () => {
  const user = userEvent.setup();
  const writes = renderWorkspace({
    ...studentAdmin,
    extra_roles: ["admin"],
    roles: ["student"],
  });
  await user.click((await nav()).getByRole("button", { name: "账号与权限" }));
  await user.click(await screen.findByRole("button", { name: "前往平台管理" }));
  expect(
    await screen.findByRole("heading", { name: "服务与存储" }),
  ).toBeVisible();

  await user.click(screen.getByRole("tab", { name: "账号与审批" }));
  expect(screen.getByRole("heading", { name: "平台教师账号" })).toBeVisible();
  expect(screen.getByText(/仅教师平台管理员可以修改教师账号/)).toBeVisible();
  expect(row("本组教师").queryByRole("button")).not.toBeInTheDocument();
  expect(
    screen.queryByRole("heading", { name: "教师注册申请" }),
  ).not.toBeInTheDocument();

  await user.click(screen.getByRole("tab", { name: "会话管理" }));
  await screen.findByText("teacher-browser");
  for (const sessionId of [
    "teacher-browser",
    "admin-browser",
    "owner-browser",
  ]) {
    expect(row(sessionId).getByText("受保护")).toBeVisible();
    expect(row(sessionId).queryByRole("button")).not.toBeInTheDocument();
  }
  expect(row("admin-browser").getByText("管理员")).toBeVisible();
  expect(
    row("own-other").getByRole("button", { name: "强制下线" }),
  ).toBeEnabled();
  expect(
    row("own-other").getByRole("button", { name: "下线其他会话" }),
  ).toBeEnabled();
  expect(
    row("current").getByRole("button", { name: "强制下线" }),
  ).toBeDisabled();
  expect(
    row("student-browser").getByRole("button", { name: "下线该账号全部" }),
  ).toBeEnabled();
  expect(screen.getByText(/会跳过其他教师、管理员/)).toBeVisible();
  await user.click(
    screen.getByRole("button", { name: "下线除当前外全部会话" }),
  );
  await user.click(
    within(screen.getByRole("alertdialog")).getByRole("button", {
      name: "确认下线",
    }),
  );
  await waitFor(() =>
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
  );
  expect(writes).toEqual([
    {
      path: "/api/platform/sessions/revoke",
      method: "POST",
      body: { mode: "others" },
    },
  ]);

  await user.click(screen.getByRole("tab", { name: "审计日志" }));
  expect(await screen.findByText("没有符合筛选条件的记录")).toBeVisible();
  await user.click(screen.getByRole("tab", { name: "备份管理" }));
  expect(await screen.findByText("/srv/backups")).toBeVisible();
});

it("honors the overview teacher management flag for a teacher platform admin", async () => {
  const user = userEvent.setup();
  renderWorkspace(teacherAdmin, { canManageTeachers: false });
  await user.click((await nav()).getByRole("button", { name: "平台管理" }));
  await screen.findByRole("heading", { name: "服务与存储" });
  await user.click(screen.getByRole("tab", { name: "账号与审批" }));
  expect(row("本组教师").queryByRole("button")).not.toBeInTheDocument();
  expect(screen.queryByText("申请教师")).not.toBeInTheDocument();
});

it("keeps weekly report submission in student mode while enabling team follow-up", async () => {
  const user = userEvent.setup();
  renderWorkspace(studentAdmin);
  const navigation = await nav();
  await user.click(navigation.getByRole("button", { name: "我的待办" }));
  await user.click(await screen.findByRole("tab", { name: "全组跟进" }));
  expect(screen.getByRole("heading", { name: "团队里程碑" })).toBeVisible();
  expect(
    screen.queryByRole("heading", { name: "批阅同伴周报" }),
  ).not.toBeInTheDocument();

  await user.click(navigation.getByRole("button", { name: "我的周报" }));
  expect(
    await screen.findByRole("heading", { name: "我的周报" }),
  ).toBeVisible();
  expect(
    navigation.queryByRole("button", { name: "周报批阅" }),
  ).not.toBeInTheDocument();
  const [writeReport] = screen.getAllByRole("button", { name: "填写本周周报" });
  await user.click(writeReport);
  expect(await screen.findByRole("button", { name: "提交周报" })).toBeVisible();
});

it("lets a student admin import and export group data from Accounts with reports excluded", async () => {
  const user = userEvent.setup();
  const writes = renderWorkspace(studentAdmin);
  await user.click((await nav()).getByRole("button", { name: "账号与权限" }));
  await user.click(
    await screen.findByRole("button", { name: "导出 JSON 备份" }),
  );
  const exported = vi.mocked(download).mock.calls[0][1];
  expect(JSON.parse(exported)).toHaveProperty("members", []);
  expect(JSON.parse(exported)).not.toHaveProperty("reports");

  const members = [{ id: "member1", name: "导入成员" }];
  const content = JSON.stringify({ members, reports: [{ id: "report1" }] });
  const file = new File([content], "backup.json", { type: "application/json" });
  Object.defineProperty(file, "text", { value: async () => content });
  await user.upload(screen.getByLabelText("选择研究数据备份"), file);
  expect(await screen.findByText("已识别 1 条记录")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "导入数据" }));
  expect(writes).toEqual([
    {
      path: "/api/import",
      method: "POST",
      body: { data: { members }, replace: false },
    },
  ]);
});

it("hides Accounts and platform navigation from an ordinary student", async () => {
  renderWorkspace(ordinaryStudent);
  const navigation = await nav();
  expect(
    navigation.queryByRole("button", { name: "账号与权限" }),
  ).not.toBeInTheDocument();
  expect(
    navigation.queryByRole("button", { name: "平台管理" }),
  ).not.toBeInTheDocument();
  expect(navigation.getByRole("button", { name: "我的周报" })).toBeVisible();
});
