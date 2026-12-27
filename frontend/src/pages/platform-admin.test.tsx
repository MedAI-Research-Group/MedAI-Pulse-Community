import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "@/App";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCsrf, setWorkspaceId } from "@/lib/api";
import type { Page, User } from "@/lib/types";
import { Accounts } from "./admin";
import { PlatformAdmin } from "./platform-admin";

vi.mock("@/lib/workspace", () => ({ useWorkspace: () => workspace }));
vi.mock("@/pages/dashboard", () => ({
  Dashboard: () => <h1>研究工作总览</h1>,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const time = "2026-12-04T08:00:00Z";
const sessionId = "0123456789abcdef";
const admin: User = {
  id: "1",
  username: "admin",
  name: "管理员",
  role: "teacher",
  roles: [],
  group_id: 10,
  force_password: false,
  is_platform_admin: 1,
};
const registration = {
  name: "李老师",
  username: "li",
  institution: "医学院",
  group_name: "临床研究组",
  email: "li@example.com",
  status: "pending",
  created_at: time,
};
const teacher = {
  id: 2,
  name: "王老师",
  username: "wang",
  group_name: "教师空间",
  active: true,
  is_platform_admin: false,
  created_at: time,
};
const backup = {
  id: "daily/20261204-080000",
  kind: "daily",
  name: "20261204-080000",
  kind_label: "自动",
  created_at: time,
  db_size: 4096,
  attachments_size: 0,
  has_attachments: false,
  integrity: "ok",
};
const manualBackup = {
  ...backup,
  id: "manual/20261205-080000",
  kind: "manual",
  kind_label: "手动",
};
const claim = {
  output_id: "out-1",
  title: "成果一",
  type: "论文",
  year: 2026,
  responsible: "原负责人",
  group_id: 10,
  group_name: "自有课题组",
  workspace_label: "研究生",
  student_name: "原负责人",
  expected_owner_id: 7,
  current_owner_id: 1,
  current_owner_name: admin.name,
  current_owner_username: admin.username,
};
const session = {
  session_id: sessionId,
  user_id: 1,
  name: admin.name,
  username: admin.username,
  role: "teacher",
  is_platform_admin: true,
  client_ip: "192.0.2.1",
  device_summary: "Chrome / Windows",
  created_at: time,
  last_seen_at: time,
  expires_at: "2027-01-01T08:00:00Z",
  is_current: true,
};

function makeWorkspace() {
  return {
    user: { ...admin },
    state: {
      research_group: {
        id: 10,
        name: "自有课题组",
        workspace_label: "研究生",
        join_code: "ABC234",
      },
      members: [],
      reports: [],
      outputs: [],
      projects: [],
      workspaces: [],
      unread_announcements: [],
      teacher_registrations: [
        { ...registration, id: 21 },
        { ...registration, id: 22, name: "张老师", username: "zhang" },
        {
          ...registration,
          id: 23,
          name: "已审核教师",
          username: "history",
          status: "approved",
        },
      ],
      platform_teachers: [
        {
          ...teacher,
          id: 1,
          username: admin.username,
          name: admin.name,
          is_platform_admin: true,
        },
        { ...teacher },
      ],
    },
    workbench: { items: [], counts: {} },
    page: "dashboard" as Page,
    loading: false,
    theme: "light",
    search: "",
    go: vi.fn(),
    refresh: vi.fn().mockResolvedValue(undefined),
    logout: vi.fn(),
    setTheme: vi.fn(),
    setSearch: vi.fn(),
  };
}

let workspace: ReturnType<typeof makeWorkspace>;
let requests: {
  path: string;
  method: string;
  params: URLSearchParams;
  body: unknown;
}[];
let downloads: string[];
const randomUUID = Object.getOwnPropertyDescriptor(window.crypto, "randomUUID");

beforeEach(() => {
  localStorage.clear();
  workspace = makeWorkspace();
  requests = [];
  downloads = [];
  setWorkspaceId(10);
  setCsrf("test-csrf");
  Object.defineProperty(window.crypto, "randomUUID", {
    configurable: true,
    value: undefined,
  });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloads.push(this.download);
  });
  let claims = [
    claim,
    { ...claim, output_id: "out-2", title: "成果二", group_id: 11 },
  ];
  let sessions = [
    session,
    { ...session, session_id: "own-other", is_current: false },
    {
      ...session,
      session_id: "teacher-1",
      user_id: teacher.id,
      name: teacher.name,
      username: teacher.username,
      is_current: false,
      is_platform_admin: false,
    },
    {
      ...session,
      session_id: "teacher-2",
      user_id: teacher.id,
      name: teacher.name,
      username: teacher.username,
      is_current: false,
      is_platform_admin: false,
    },
  ];
  let backups = [backup];
  let notes: Record<string, unknown>[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input), window.location.origin);
    const { pathname: path, searchParams: params } = url;
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ path, method, params, body });
    switch (path) {
      case "/api/health":
        return Response.json({ ok: true, service: "zhixing" });
      case "/api/platform/overview":
        return Response.json({
          service: {
            python_version: "3.12.8",
            sqlite_version: "3.45.1",
            started_at: time,
            server_now: "2026-12-04T10:00:00Z",
          },
          storage: {
            db_size: 4096,
            wal_size: 1024,
            integrity: "ok",
            attachments_count: 2,
            attachments_bytes: 2048,
            disk_free_bytes: 1048576,
            disk_total_bytes: 2097152,
          },
          metrics: {
            workspaces: 1,
            active_users: 3,
            active_sessions: sessions.length,
            active_teachers: 2,
            active_students: 1,
            pending_teacher_registrations:
              workspace.state.teacher_registrations.filter(
                (item) => item.status === "pending",
              ).length,
            pending_student_registrations: 0,
            pending_output_claims: claims.length,
          },
          workspaces: [
            {
              id: 10,
              name: "自有课题组",
              workspace_label: "研究生",
              owner_name: admin.name,
              owner_username: admin.username,
              active_users: 3,
              teacher_count: 2,
              student_count: 1,
              created_at: time,
              join_code: "PRIVATE-CODE",
            },
          ],
          config: {
            cookie_secure: false,
            trust_proxy: false,
            admin_contact_email: "admin@example.com",
            smtp_configured: true,
            smtp_host: "***.example.com",
            smtp_password: "SECRET-SMTP",
            backup_dir: "/srv/backups",
          },
        });
      case "/api/teacher-registrations/21/approve":
      case "/api/teacher-registrations/22/reject": {
        const [, , , id, action] = path.split("/");
        workspace.state.teacher_registrations =
          workspace.state.teacher_registrations.map((item) =>
            item.id === Number(id)
              ? {
                  ...item,
                  status: action === "approve" ? "approved" : "rejected",
                }
              : item,
          );
        return Response.json({ ok: true });
      }
      case "/api/platform/teachers/2":
        if ("active" in body)
          workspace.state.platform_teachers[1].active = body.active;
        return Response.json({ ok: true });
      case "/api/platform/pending-outputs":
        return Response.json({
          items: claims,
          candidates_by_group: {
            10: [{ id: 8, name: "赵同学", username: "zhao" }],
            11: [{ id: 9, name: "陈同学", username: "chen" }],
          },
        });
      case "/api/platform/pending-outputs/out-1/bind":
        claims = claims.filter(({ output_id }) => output_id !== "out-1");
        return Response.json({
          ok: true,
          output_id: "out-1",
          student_id: body.student_id,
        });
      case "/api/platform/pending-outputs/out-2":
        claims = claims.filter(({ output_id }) => output_id !== "out-2");
        return Response.json({ ok: true });
      case "/api/platform/sessions":
        return Response.json({
          current_session_id: sessionId,
          items: sessions,
        });
      case "/api/platform/sessions/revoke": {
        const before = sessions.length;
        sessions = sessions.filter(
          (item) =>
            item.is_current ||
            (body.mode === "single" && item.session_id !== body.session_id) ||
            (body.mode === "user" && item.user_id !== body.user_id),
        );
        return Response.json({ ok: true, revoked: before - sessions.length });
      }
      case "/api/platform/audit-logs": {
        const page = Number(params.get("page"));
        const pageSize = Number(params.get("page_size"));
        const logs = Array.from(
          { length: params.get("q") ? 1 : 26 },
          (_, index) => ({
            id: index + 1,
            created_at: time,
            action: "login",
            category_label: "安全认证",
            actor_username: admin.username,
            actor_name: admin.name,
            workspace_name: "自有课题组",
            client_ip: "192.0.2.1",
            target: `目标 ${index + 1}`,
          }),
        );
        return Response.json({
          items: logs.slice((page - 1) * pageSize, page * pageSize),
          total: logs.length,
          page,
          page_size: pageSize,
          categories: [{ value: "security", label: "安全认证" }],
          actions: ["login"],
        });
      }
      case "/api/platform/audit-logs/export":
        return new Response("audit file", {
          headers: {
            "Content-Disposition": `attachment; filename="audit.${params.get("format")}"`,
          },
        });
      case "/api/platform/backups":
        return Response.json({ items: backups, backup_dir: "/srv/backups" });
      case "/api/platform/release-notes":
        if (method === "GET") return Response.json({ items: notes });
        notes = [
          {
            ...body,
            id: 7,
            published_at: null,
            read_count: 0,
            target_count: 6,
          },
        ];
        return Response.json({ ok: true, item: notes[0] });
      case "/api/platform/release-notes/7":
        notes =
          method === "DELETE"
            ? []
            : notes.map((note) => ({
                ...note,
                ...body,
                published_at: time,
              }));
        return Response.json({ ok: true });
      case "/api/platform/backups/create":
        backups = [manualBackup, ...backups];
        return Response.json({ ok: true, backup: manualBackup });
      case "/api/platform/backups/download":
        if (body.password === "wrong")
          return Response.json({ error: "当前密码不正确" }, { status: 403 });
        if (body.password === "limited")
          return Response.json(
            { error: "尝试次数过多，请稍后重试" },
            { status: 429 },
          );
        return new Response("zip file", {
          headers: {
            "Content-Disposition": `attachment; filename="backup.zip"`,
          },
        });
      default:
        throw new Error(`Unexpected request ${method} ${path}`);
    }
  });
});

afterEach(() => {
  if (randomUUID)
    Object.defineProperty(window.crypto, "randomUUID", randomUUID);
  else Reflect.deleteProperty(window.crypto, "randomUUID");
  setWorkspaceId("");
  setCsrf("");
});

function renderApp() {
  return render(
    <TooltipProvider>
      <App />
    </TooltipProvider>,
  );
}

function requestsTo(path: string) {
  return requests.filter((request) => request.path === `/api${path}`);
}

async function openTab(name: string) {
  const user = userEvent.setup();
  render(<PlatformAdmin />);
  await screen.findByText("服务与存储");
  await user.click(screen.getByRole("tab", { name }));
  return user;
}

it("creates, publishes, edits and deletes an audience-targeted release note", async () => {
  const user = await openTab("更新公告");
  await user.click(await screen.findByRole("button", { name: "新建更新公告" }));
  let dialog = within(
    await screen.findByRole("dialog", { name: "新建更新公告" }),
  );
  await user.type(dialog.getByLabelText("标题"), "算力更新");
  await user.type(dialog.getByLabelText("内容"), "查看自己的实例");
  await user.selectOptions(dialog.getByLabelText("目标受众"), "student");
  await user.click(dialog.getByRole("button", { name: "保存" }));
  expect(await screen.findByText("算力更新")).toBeVisible();
  expect(screen.getByText("仅学生端")).toBeVisible();
  expect(screen.getByText("已读 0 / 6")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "编辑" }));
  dialog = within(await screen.findByRole("dialog", { name: "编辑更新公告" }));
  await user.selectOptions(dialog.getByLabelText("目标受众"), "admin");
  await user.selectOptions(dialog.getByLabelText("状态"), "published");
  await user.click(
    dialog.getByRole("checkbox", { name: "重新向目标成员弹窗提醒" }),
  );
  await user.click(dialog.getByRole("button", { name: "保存" }));
  expect(await screen.findByText("仅管理端")).toBeVisible();
  expect(requestsTo("/platform/release-notes/7").at(-1)).toMatchObject({
    method: "PUT",
    body: { audience: "admin", status: "published", reset_reads: true },
  });
  await user.click(screen.getByRole("button", { name: "撤回" }));
  expect(await screen.findByText("草稿")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "删除" }));
  dialog = within(
    await screen.findByRole("alertdialog", { name: "删除更新公告" }),
  );
  await user.click(dialog.getByRole("button", { name: "删除" }));
  await waitFor(() =>
    expect(screen.queryByText("算力更新")).not.toBeInTheDocument(),
  );
});

it.each([
  { role: "teacher", is_platform_admin: false },
  { role: "student", is_platform_admin: true },
] as const)(
  "hides platform management for $role without platform-admin access",
  async (permissions) => {
    Object.assign(workspace.user, permissions);
    const user = userEvent.setup();
    renderApp();
    expect(
      within(screen.getByRole("navigation", { name: "主导航" })).queryByRole(
        "button",
        { name: "平台管理" },
      ),
    ).not.toBeInTheDocument();
    await user.keyboard("{Control>}k{/Control}");
    expect(
      within(screen.getByRole("dialog")).queryByRole("option", {
        name: "平台管理",
      }),
    ).not.toBeInTheDocument();
  },
);

it("includes platform management in the sidebar and command palette for a platform admin", async () => {
  const user = userEvent.setup();
  renderApp();
  expect(
    within(screen.getByRole("navigation", { name: "主导航" })).getByRole(
      "button",
      { name: "平台管理" },
    ),
  ).toBeVisible();
  await user.keyboard("{Control>}k{/Control}");
  await user.click(
    within(screen.getByRole("dialog")).getByRole("option", {
      name: "平台管理",
    }),
  );
  expect(workspace.go).toHaveBeenCalledWith("platform-admin", undefined);
});

it("redirects an unauthorized route without requesting platform data", async () => {
  workspace.user.is_platform_admin = false;
  workspace.page = "platform-admin";
  renderApp();
  await waitFor(() => expect(workspace.go).toHaveBeenCalledWith("dashboard"));
  expect(requestsTo("/platform/overview")).toHaveLength(0);
});

it("renders the redirect banner in Accounts without the platform approval or teacher tables", async () => {
  const user = userEvent.setup();
  render(<Accounts />);
  expect(screen.getByText("当前有 2 条教师注册申请等待审核")).toBeVisible();
  expect(
    screen.queryByRole("heading", { name: "教师注册申请" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("heading", { name: "平台教师账号" }),
  ).not.toBeInTheDocument();
  expect(screen.queryByText(teacher.name)).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "前往平台管理" }));
  expect(workspace.go).toHaveBeenCalledWith("platform-admin");
});

it("renders all tabs and system metadata with randomUUID unavailable", async () => {
  workspace.page = "platform-admin";
  expect(window.crypto.randomUUID).toBeUndefined();
  renderApp();
  const tabs = await screen.findByRole("tablist", { name: "平台管理功能" });
  expect(
    within(tabs)
      .getAllByRole("tab")
      .map((tab) => tab.textContent),
  ).toEqual([
    "系统总览",
    "账号与审批",
    "反馈管理",
    "会话管理",
    "审计日志",
    "更新公告",
    "备份管理",
  ]);
  expect(
    await screen.findByText("自有课题组", { selector: "td" }),
  ).toBeVisible();
  expect(await screen.findByText("运行中")).toBeVisible();
  expect(screen.getByText("***.example.com")).toBeVisible();
  expect(screen.getByText("4 KiB / 1 KiB")).toBeVisible();
  expect(screen.queryByText("PRIVATE-CODE")).not.toBeInTheDocument();
  expect(screen.queryByText("SECRET-SMTP")).not.toBeInTheDocument();
});

it("reviews teacher registrations and manages teacher accounts while protecting self-disable", async () => {
  const user = await openTab("账号与审批");
  await user.click(
    within(screen.getByRole("row", { name: /李老师/ })).getByRole("button", {
      name: "同意",
    }),
  );
  await waitFor(() => expect(requestsTo("/platform/overview")).toHaveLength(2));
  expect(requestsTo("/teacher-registrations/21/approve")).toMatchObject([
    { method: "POST", body: {} },
  ]);
  expect(workspace.refresh).toHaveBeenCalledOnce();
  expect(
    within(screen.getByRole("row", { name: /李老师/ })).getByText("已通过"),
  ).toBeVisible();
  await user.click(
    within(screen.getByRole("row", { name: /张老师/ })).getByRole("button", {
      name: "拒绝",
    }),
  );
  expect(requestsTo("/teacher-registrations/22/reject")).toHaveLength(1);
  const ownAccount = within(
    screen.getByRole("row", { name: /@admin.*平台管理员/ }),
  );
  expect(
    ownAccount.queryByRole("button", { name: "停用" }),
  ).not.toBeInTheDocument();
  const otherAccount = within(screen.getByRole("row", { name: /王老师/ }));
  await user.click(otherAccount.getByRole("button", { name: "停用" }));
  await otherAccount.findByText("已停用");
  await user.click(otherAccount.getByRole("button", { name: "启用" }));
  await otherAccount.findByText("已启用");
  await user.click(otherAccount.getByRole("button", { name: "重置密码" }));
  const dialog = within(screen.getByRole("dialog", { name: "重置教师密码" }));
  await user.type(dialog.getByLabelText("临时密码"), "temporary8");
  await user.click(dialog.getByRole("button", { name: "重置密码" }));
  expect(requestsTo("/platform/teachers/2")).toMatchObject([
    { method: "PUT", body: { active: false } },
    { method: "PUT", body: { active: true } },
    { method: "PUT", body: { password: "temporary8" } },
  ]);
});

it("binds a same-workspace student and confirms dismissal of another pending output", async () => {
  const user = await openTab("账号与审批");
  const row = within(await screen.findByRole("row", { name: /成果一/ }));
  expect(row.getByRole("button", { name: "绑定归属" })).toBeDisabled();
  expect(row.getByText("原负责人")).toBeVisible();
  await user.click(row.getByRole("combobox", { name: "成果一的归属学生" }));
  expect(
    screen.queryByRole("option", { name: /陈同学/ }),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole("option", { name: "赵同学 @zhao" }));
  await user.click(row.getByRole("button", { name: "绑定归属" }));
  await waitFor(() =>
    expect(screen.queryByText("成果一")).not.toBeInTheDocument(),
  );
  expect(requestsTo("/platform/pending-outputs/out-1/bind")).toMatchObject([
    { method: "POST", body: { student_id: 8 } },
  ]);
  const other = within(screen.getByRole("row", { name: /成果二/ }));
  await user.click(other.getByRole("button", { name: "取消待认领" }));
  const dialog = within(
    screen.getByRole("alertdialog", { name: "取消待认领？" }),
  );
  await user.click(dialog.getByRole("button", { name: "确认取消待认领" }));
  expect(await screen.findByText("暂无待认领成果")).toBeVisible();
  expect(requestsTo("/platform/pending-outputs/out-2")).toMatchObject([
    { method: "DELETE" },
  ]);
});

it("revokes single, account and other sessions while preserving the current session", async () => {
  const user = await openTab("会话管理");
  const current = within(
    await screen.findByRole("row", { name: new RegExp(sessionId) }),
  );
  expect(current.getByText("当前会话")).toBeVisible();
  expect(current.getByRole("button", { name: "强制下线" })).toBeDisabled();
  const other = within(screen.getByRole("row", { name: /teacher-1/ }));
  expect(other.getByRole("button", { name: "下线该账号全部" })).toBeEnabled();
  async function confirm() {
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "确认下线",
      }),
    );
  }
  await user.click(other.getByRole("button", { name: "强制下线" }));
  await confirm();
  await waitFor(() =>
    expect(screen.queryByText("teacher-1")).not.toBeInTheDocument(),
  );
  await user.click(current.getByRole("button", { name: "下线其他会话" }));
  await confirm();
  await waitFor(() =>
    expect(screen.queryByText("own-other")).not.toBeInTheDocument(),
  );
  await user.click(
    screen.getByRole("button", { name: "下线除当前外全部会话" }),
  );
  await confirm();
  await screen.findByText("当前共有 1 个有效会话");
  expect(current.getByRole("button", { name: "下线其他会话" })).toBeDisabled();
  expect(requestsTo("/platform/sessions/revoke")).toMatchObject([
    { method: "POST", body: { mode: "single", session_id: "teacher-1" } },
    { method: "POST", body: { mode: "user", user_id: 1 } },
    { method: "POST", body: { mode: "others" } },
  ]);
});

it("uses server pagination and exports the applied audit filters as CSV and JSON", async () => {
  const user = await openTab("审计日志");
  expect(await screen.findByText("目标 20")).toBeVisible();
  expect(screen.getByText("共 26 条记录")).toBeVisible();
  expect(screen.queryByText("目标 21")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "下一页" }));
  expect(await screen.findByText("目标 21")).toBeVisible();
  expect(requestsTo("/platform/audit-logs").at(-1)?.params.get("page")).toBe(
    "2",
  );
  await user.click(screen.getByRole("button", { name: "上一页" }));
  await screen.findByText("目标 20");
  await user.click(screen.getByRole("combobox", { name: "每页条数" }));
  expect(screen.getByRole("option", { name: "100" })).toBeVisible();
  await user.click(screen.getByRole("option", { name: "50" }));
  await screen.findByText("目标 26");
  expect(
    requestsTo("/platform/audit-logs").at(-1)?.params.get("page_size"),
  ).toBe("50");
  fireEvent.change(screen.getByLabelText("开始日期"), {
    target: { value: "2026-12-01" },
  });
  fireEvent.change(screen.getByLabelText("结束日期"), {
    target: { value: "2026-12-05" },
  });
  await user.click(screen.getByRole("combobox", { name: "事件分类" }));
  await user.click(screen.getByRole("option", { name: "安全认证" }));
  await user.click(screen.getByRole("combobox", { name: "动作" }));
  await user.click(screen.getByRole("option", { name: "login" }));
  await user.type(screen.getByLabelText("关键词"), "登录 + admin");
  await user.click(screen.getByRole("button", { name: "查询" }));
  const filters = {
    from: "2026-12-01",
    to: "2026-12-05",
    category: "security",
    action: "login",
    q: "登录 + admin",
  };
  await screen.findByText("共 1 条记录");
  expect(
    Object.fromEntries(requestsTo("/platform/audit-logs").at(-1)!.params),
  ).toEqual({ ...filters, page: "1", page_size: "50" });
  await user.clear(screen.getByLabelText("关键词"));
  for (const format of ["csv", "json"]) {
    await user.click(
      screen.getByRole("button", { name: `导出 ${format.toUpperCase()}` }),
    );
    await waitFor(() => expect(downloads).toContain(`audit.${format}`));
    const request = requestsTo("/platform/audit-logs/export").at(-1)!;
    expect(request.method).toBe("GET");
    expect(Object.fromEntries(request.params)).toEqual({ ...filters, format });
  }
  await user.click(screen.getByRole("button", { name: "重置" }));
  await screen.findByText("共 26 条记录");
  expect(
    Object.fromEntries(requestsTo("/platform/audit-logs").at(-1)!.params),
  ).toEqual({ page: "1", page_size: "50" });
});

it("creates a manual backup and handles step-up rejection, throttling and successful download", async () => {
  const user = await openTab("备份管理");
  await screen.findByText(backup.id);
  await user.click(screen.getByRole("button", { name: "立即创建手动备份" }));
  const row = within(
    await screen.findByRole("row", { name: /manual\/20261205-080000/ }),
  );
  expect(requestsTo("/platform/backups/create")).toMatchObject([
    { method: "POST", body: {} },
  ]);
  const download = row.getByRole("button", { name: "下载备份" });
  await user.click(download);
  const dialog = within(screen.getByRole("dialog", { name: "下载备份" }));
  const password = dialog.getByLabelText("当前密码");
  expect(password).toHaveAttribute("type", "password");
  expect(password).toHaveAttribute("autocomplete", "current-password");
  await user.type(password, "wrong");
  await user.click(dialog.getByRole("button", { name: "确认下载" }));
  expect(await dialog.findByRole("alert")).toHaveTextContent("当前密码不正确");
  await user.clear(password);
  await user.type(password, "limited");
  await user.click(dialog.getByRole("button", { name: "确认下载" }));
  expect(await dialog.findByRole("alert")).toHaveTextContent("尝试次数过多");
  expect(downloads).toEqual([]);
  await user.click(dialog.getByRole("button", { name: "取消" }));
  await user.click(download);
  const reopened = within(screen.getByRole("dialog", { name: "下载备份" }));
  expect(reopened.getByLabelText("当前密码")).toHaveValue("");
  expect(reopened.queryByRole("alert")).not.toBeInTheDocument();
  await user.type(reopened.getByLabelText("当前密码"), "current8");
  await user.click(reopened.getByRole("button", { name: "确认下载" }));
  await waitFor(() =>
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
  );
  expect(downloads).toEqual(["backup.zip"]);
  expect(requestsTo("/platform/backups/download")).toMatchObject(
    ["wrong", "limited", "current8"].map((value) => ({
      method: "POST",
      body: { id: manualBackup.id, password: value },
    })),
  );
  await user.click(download);
  expect(screen.getByLabelText("当前密码")).toHaveValue("");
});
