import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import App from "./App";
import { TooltipProvider } from "./components/ui/tooltip";
import { WorkspaceProvider } from "./lib/workspace";

vi.mock("./pages/dashboard", () => ({
  Dashboard: () => <h1>研究工作总览</h1>,
}));

const teacher = {
  id: 1,
  username: "teacher",
  name: "教师",
  role: "teacher",
  roles: [],
  group_id: 1,
};
const workspace = {
  user: teacher,
  research_group: { id: 1, name: "课题组" },
  members: [],
  projects: [],
  outputs: [],
  reports: [],
  workspaces: [],
};
function response(data: unknown, status = 200) {
  return { ok: status < 400, status, json: async () => data } as Response;
}
function renderApp() {
  return render(
    <WorkspaceProvider>
      <TooltipProvider>
        <App />
      </TooltipProvider>
    </WorkspaceProvider>,
  );
}
beforeEach(() => {
  sessionStorage.clear();
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
});

it("restores the current workspace page on reload and checks the new permissions", async () => {
  const user = userEvent.setup();
  let account = teacher;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    if (url === "/api/me") return response({ user: account, csrf: "test" });
    if (url === "/api/state") return response({ ...workspace, user: account });
    return response({ items: [], counts: {}, events: [] });
  });
  const first = renderApp();
  await user.click(await screen.findByRole("button", { name: "日程预约" }));
  first.unmount();
  const second = renderApp();
  const currentPage = () => document.querySelector("nav .active");
  await waitFor(() => expect(currentPage()).toHaveTextContent("日程预约"));
  await user.click(screen.getByRole("button", { name: "工作空间设置" }));
  second.unmount();
  account = { ...teacher, role: "student" };
  const third = renderApp();
  await waitFor(() => expect(currentPage()).toHaveTextContent("总览"));
  await user.click(screen.getByRole("button", { name: "日程预约" }));
  third.unmount();
  account = { ...teacher, id: 2 };
  renderApp();
  await waitFor(() => expect(currentPage()).toHaveTextContent("总览"));
});

it("keeps feedback updates separate from the teacher's report count", async () => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    if (url === "/api/me") return response({ user: teacher, csrf: "test" });
    if (url === "/api/state") return response(workspace);
    if (url === "/api/feedback/unread") return response({ unread: 1 });
    if (url === "/api/feedback?page=1")
      return response({ total: 0, pages: 0, items: [] });
    return response({ items: [], counts: {}, feedback_unread: 1 });
  });
  const user = userEvent.setup();
  renderApp();
  expect(await screen.findByRole("button", { name: "平台反馈" })).toBeVisible();
  await user.click(
    await screen.findByRole("button", {
      name: "待处理周报 0 份，1 条反馈有更新",
    }),
  );
  await user.click(
    await screen.findByRole("button", { name: /1 条平台反馈有更新/ }),
  );
  expect(await screen.findByRole("dialog", { name: "我的反馈" })).toBeVisible();
});

it("blocks workspace navigation until the temporary password is changed and surfaces a failed logout", async () => {
  const fetcher = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (url) => {
      if (url === "/api/me")
        return response({
          user: { ...teacher, force_password: 1 },
          csrf: "session-csrf",
        });
      if (url === "/api/logout")
        return response({ error: "退出登录暂时失败" }, 503);
      if (url === "/api/change-password") return response({ ok: true });
      if (url === "/api/state") return response(workspace);
      return response({ items: [], counts: {} });
    });
  const user = userEvent.setup();
  renderApp();
  await screen.findByRole("heading", { name: "请修改临时密码" });
  expect(
    screen.queryByRole("navigation", { name: "主导航" }),
  ).not.toBeInTheDocument();
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual(["/api/me"]);

  await user.click(screen.getByRole("button", { name: "退出登录" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "退出登录暂时失败",
  );
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
    "/api/me",
    "/api/logout",
  ]);

  fireEvent.change(screen.getByLabelText("当前密码"), {
    target: { value: "temporary-test" },
  });
  fireEvent.change(screen.getByLabelText("新密码"), {
    target: { value: "updated-test1" },
  });
  fireEvent.change(screen.getByLabelText("再次输入新密码"), {
    target: { value: "updated-test1" },
  });
  await user.click(screen.getByRole("button", { name: "修改密码" }));
  await screen.findByRole("heading", { name: "研究工作总览" });
  expect(fetcher).toHaveBeenCalledWith(
    "/api/change-password",
    expect.objectContaining({
      method: "POST",
      headers: expect.objectContaining({ "X-CSRF-Token": "session-csrf" }),
      body: JSON.stringify({
        current_password: "temporary-test",
        new_password: "updated-test1",
      }),
    }),
  );
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
    "/api/me",
    "/api/logout",
    "/api/change-password",
    "/api/state",
    "/api/workbench",
  ]);
});

it("displays the configured admin contact and returns focus after closing registration", async () => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url) =>
    response(
      url === "/api/public-config"
        ? { admin_contact_email: "team@example.test" }
        : { user: null },
    ),
  );
  const user = userEvent.setup();
  renderApp();
  expect(
    await screen.findByRole("link", { name: "team@example.test" }),
  ).toHaveAttribute("href", "mailto:team@example.test");
  const open = screen.getByRole("button", { name: "学生申请入组" });
  await user.click(open);
  expect(screen.getByRole("dialog", { name: "申请加入课题组" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "取消" }));
  await waitFor(() => expect(open).toHaveFocus());
});

it("counts all personal tasks but lists only pending reports in the teacher bell, including those beyond five", async () => {
  const reports = Array.from({ length: 7 }, (_, i) => ({
    id: "report-" + i,
    member: "学生" + i,
    week: 2,
    status: i < 5 ? "待批阅" : "已批阅",
    student_reply: i >= 4 ? "已更新进展" : "",
    teacher_seen_reply: i === 6,
  }));
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    if (url === "/api/me") return response({ user: teacher, csrf: "csrf" });
    if (url === "/api/state") return response({ ...workspace, reports });
    return response({
      counts: { mine: 7, unread: 3 },
      items: [
        { key: "todos:t1", title: "其他截止提醒", notice: { read: false } },
      ],
    });
  });
  const user = userEvent.setup();
  renderApp();
  expect(
    await screen.findByRole("button", { name: "我的待办" }),
  ).toHaveTextContent("我的待办7");
  expect(screen.getByRole("button", { name: "周报批阅" })).toHaveTextContent(
    "周报批阅6",
  );
  const bell = screen.getByRole("button", { name: "待处理周报 6 份" });
  expect(bell).toHaveTextContent("6");
  await user.click(bell);
  expect(screen.getByText("共 6 份")).toBeVisible();
  expect(screen.getAllByRole("button", { name: /第 2 周周报/ })).toHaveLength(
    6,
  );
  expect(screen.queryByText("其他截止提醒")).toBeNull();
  expect(screen.queryByText(/学生6/)).toBeNull();
  await user.click(screen.getByRole("button", { name: /学生5.*查看回复/ }));
  expect(
    await screen.findByRole("heading", { name: "学生回复" }),
  ).toHaveFocus();
});

it("opens the matching application directly from the bell without changing the report count", async () => {
  const event = {
    id: "a1",
    type: "appointment",
    status: "待确认",
    title: "讨论实验",
    participants: "学生甲",
    date: "2099-01-01",
    time: "10:00",
    note: "需要反馈",
  };
  const alert = {
    id: event.id,
    source: "events",
    token: "abc",
    message: "预约待确认",
    title: event.title,
  };
  const fetcher = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (url) => {
      if (url === "/api/me") return response({ user: teacher, csrf: "test" });
      if (url === "/api/state")
        return response({ ...workspace, events: [event], todos: [] });
      if (url === "/api/schedule/notices") return response({ items: [alert] });
      if (url === "/api/schedule/manual/a1") return response(event);
      if (url === "/api/tencent-meetings") return response({ events: [] });
      return response({ items: [], counts: {}, schedule_notices: [alert] });
    });
  const user = userEvent.setup();
  renderApp();
  await user.click(
    await screen.findByRole("button", {
      name: "待处理周报 0 份，1 条日程通知",
    }),
  );
  await user.click(
    await screen.findByRole("button", { name: /预约待确认.*讨论实验/ }),
  );
  expect(await screen.findByText(event.note)).toBeVisible();
  expect(screen.getByRole("button", { name: "同意预约" })).toBeVisible();
  expect(fetcher).toHaveBeenCalledWith(
    "/api/schedule",
    expect.objectContaining({
      body: JSON.stringify({ action: "read", token: "abc" }),
    }),
  );
});

it("keeps deadline notices in the student bell", async () => {
  const student = { ...teacher, role: "student", name: "学生甲" };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    if (url === "/api/me") return response({ user: student, csrf: "csrf" });
    if (url === "/api/state") return response({ ...workspace, user: student });
    return response({
      counts: { mine: 2, unread: 1 },
      items: [{ key: "todos:t1", title: "提交材料", notice: { read: false } }],
    });
  });
  const user = userEvent.setup();
  renderApp();
  await user.click(await screen.findByRole("button", { name: "截止提醒" }));
  expect(screen.getByText("1 条未读")).toBeVisible();
  expect(screen.getByText("提交材料")).toBeVisible();
});

it("routes a teacher's reply task to the reply and refreshes the report badge and workbench", async () => {
  let read = false;
  const task = {
    key: "report_review:r1",
    source: "reports",
    record_id: "r1",
    mine: true,
    report_action: "reply",
    category: "学生回复",
    title: "学生甲回复了评语",
    assignee: "教师",
    group: "医学语言组",
    context: "已补充实验记录",
    notice: { level: "reply", read: false },
  };
  const reviews = [
    {
      ...task,
      record_id: "r2",
      key: "report_review:r2",
      title: "批阅学生乙的周报",
      report_action: "review",
      category: "周报批阅",
      notice: null,
      context: "实验进展",
    },
    {
      ...task,
      record_id: "r3",
      key: "report_review:r3",
      title: "学生丙重新提交了周报",
      report_action: "resubmission",
      category: "周报复审",
      notice: null,
      context: "修改后的实验进展",
    },
  ];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    if (url === "/api/me")
      return response({ user: teacher, csrf: "session-csrf" });
    if (url === "/api/state")
      return response({
        ...workspace,
        reports: [
          {
            id: "r1",
            member: "学生甲",
            week: 1,
            status: "已批阅",
            comment: "请补充记录",
            student_reply: task.context,
            teacher_seen_reply: read,
          },
          { id: "r2", member: "学生乙", week: 1, status: "待批阅" },
          {
            id: "r3",
            member: "学生丙",
            week: 1,
            status: "待批阅",
            resubmitted_at: "2026-12-08T12:00:00Z",
          },
        ],
      });
    if (url === "/api/reports/r1/reply-read") {
      read = true;
      return response({ ok: true });
    }
    return response({
      items: read ? reviews : [task, ...reviews],
      counts: { mine: read ? 2 : 3, unread: read ? 0 : 1 },
    });
  });
  const user = userEvent.setup();
  renderApp();
  const badge = await screen.findByRole("button", { name: "周报批阅" });
  expect(badge).toHaveTextContent("周报批阅3");
  expect(screen.getByRole("button", { name: "我的待办" })).toHaveTextContent(
    "我的待办3",
  );
  expect(
    screen.getByRole("button", { name: "待处理周报 3 份" }),
  ).toHaveTextContent("3");
  await user.click(screen.getByRole("button", { name: "我的待办" }));
  expect(await screen.findByRole("button", { name: "去批阅" })).toBeVisible();
  expect(screen.getByRole("button", { name: "重新批阅" })).toBeVisible();
  expect(screen.getByText(task.context)).toBeVisible();
  expect(screen.getAllByText("学生小组：医学语言组")).toHaveLength(3);
  expect(screen.getAllByText("处理人：教师")).toHaveLength(3);
  expect(screen.queryByRole("button", { name: "已读" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "查看回复" }));
  const heading = await screen.findByRole("heading", { name: "学生回复" });
  expect(heading).toHaveFocus();
  expect(heading.scrollIntoView).toHaveBeenCalledWith({ block: "center" });
  expect(read).toBe(false);
  await user.click(screen.getByRole("button", { name: "标为已读" }));
  expect(await screen.findByText("导师已读")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "关闭" }));
  expect(
    await screen.findByRole("button", { name: "周报批阅" }),
  ).toHaveTextContent("周报批阅2");
  expect(screen.getByRole("button", { name: "我的待办" })).toHaveTextContent(
    "我的待办2",
  );
  expect(
    screen.getByRole("button", { name: "待处理周报 2 份" }),
  ).toHaveTextContent("2");
  await user.click(screen.getByRole("button", { name: "我的待办" }));
  expect(await screen.findByRole("button", { name: "重新批阅" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "查看回复" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "重新批阅" }));
  expect(
    await screen.findByRole("tab", { name: "进展与计划" }),
  ).toHaveAttribute("aria-selected", "true");
});

it("opens a fresh feedback form when Ctrl+K selects a different weekly report", async () => {
  const reports = [
    { id: "r1", member: "学生甲", week: 1, comment: "甲的原评语" },
    { id: "r2", member: "学生乙", week: 1, comment: "乙的原评语" },
  ];
  const fetcher = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (url) => {
      if (url === "/api/me")
        return response({ user: teacher, csrf: "session-csrf" });
      if (url === "/api/state") return response({ ...workspace, reports });
      return response({ items: [], counts: {} });
    });
  const user = userEvent.setup();
  renderApp();
  await user.click(await screen.findByRole("button", { name: "周报批阅" }));
  await user.click(
    (await screen.findAllByRole("button", { name: "查看详情" }))[0],
  );
  await user.click(screen.getByRole("tab", { name: "导师反馈" }));
  fireEvent.change(screen.getByRole("textbox", { name: "导师评语" }), {
    target: { value: "甲的未保存评语" },
  });

  await user.keyboard("{Control>}k{/Control}");
  await user.type(
    screen.getByPlaceholderText("搜索页面、成员、项目或成果…"),
    "学生乙",
  );
  await user.click(screen.getByRole("option", { name: /学生乙/ }));
  await screen.findByRole("heading", { name: /学生乙 · 第 1 周/ });
  await user.click(screen.getByRole("tab", { name: "导师反馈" }));
  expect(screen.getByRole("textbox", { name: "导师评语" })).toHaveValue(
    "乙的原评语",
  );
  await user.click(screen.getByRole("button", { name: "保存评语" }));
  expect(fetcher).toHaveBeenCalledWith(
    "/api/records/reports/r2",
    expect.objectContaining({
      method: "PUT",
      body: expect.stringContaining("乙的原评语"),
    }),
  );
});
