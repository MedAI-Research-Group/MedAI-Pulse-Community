import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { api, today } from "@/lib/api";
import { Planner, Workbench } from "./workbench";
import type { Entity } from "@/lib/types";

const workspace = {
  user: { id: 1, role: "teacher" },
  state: {
    accounts: [
      {
        id: 2,
        name: "李同学",
        username: "20260002",
        role: "student",
        active: 1,
      },
      {
        id: 3,
        name: "停用学生",
        username: "20260003",
        role: "student",
        active: 0,
      },
      {
        id: 4,
        name: "其他老师",
        username: "teacher2",
        role: "teacher",
        active: 1,
      },
    ],
    events: [] as Entity[],
    todos: [] as Entity[],
  },
  workbench: { items: [] as Entity[], counts: {} },
  target: undefined as Entity | undefined,
  go: vi.fn(),
  refresh: vi.fn(),
  search: "",
  setSearch: vi.fn((search: string) => {
    workspace.search = search;
  }),
};

const personalTodo = {
  id: "personal",
  key: "todo:personal",
  source: "todos",
  mine: true,
  category: "个人计划",
  title: "整理实验笔记",
  deadline: "2027-01-05",
  overdue: true,
  notice: { id: "notice", read: false },
};

vi.mock("@/lib/workspace", () => ({ useWorkspace: () => workspace }));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  api: vi.fn(),
}));

beforeEach(() => {
  workspace.user.role = "teacher";
  workspace.state.events = [];
  workspace.state.todos = [];
  workspace.workbench.items = [];
  workspace.target = undefined;
  workspace.search = "";
  workspace.setSearch.mockClear();
  workspace.refresh.mockReset();
  vi.mocked(api).mockReset().mockResolvedValue({ ok: true });
});

it("shows the student both submission deadlines and links to the conference", async () => {
  workspace.user.role = "student";
  workspace.workbench.items = [
    {
      ...personalTodo,
      title: "投稿 · MICCAI",
      category: "指派待办",
      can_complete: true,
      deadline: "2099-03-04T19:59:59+08:00",
      submission: {
        official: "2099-03-11T11:59:59Z",
        website: "https://example.org/conf",
      },
    },
  ];
  render(<Workbench />);
  expect(screen.getByText(/内部截稿.*2099.3.4 19:59:59/)).toBeVisible();
  expect(screen.getByText(/会议截止.*2099.3.11 19:59:59/)).toBeVisible();
  expect(screen.getByRole("link", { name: /会议官网/ })).toHaveAttribute(
    "href",
    "https://example.org/conf",
  );
  await userEvent.click(screen.getByRole("button", { name: "完成" }));
  expect(api).toHaveBeenCalledWith(
    "/workbench/action",
    expect.objectContaining({ action: "complete", key: personalTodo.key }),
  );
});

it("applies todo category, deadline, and unread filters on query and clears them on reset", async () => {
  const excluded = [
    {
      ...personalTodo,
      key: "assignment",
      title: "指派的实验任务",
      category: "指派待办",
    },
    {
      ...personalTodo,
      key: "future",
      title: "未到期的实验计划",
      overdue: false,
    },
    {
      ...personalTodo,
      key: "read",
      title: "已读的实验计划",
      notice: { read: true },
    },
  ];
  workspace.workbench.items = [personalTodo, ...excluded];
  const user = userEvent.setup();
  render(<Workbench />);

  await user.click(screen.getByRole("combobox", { name: "事项类型" }));
  await user.click(screen.getByRole("option", { name: "个人计划" }));
  await user.click(screen.getByRole("combobox", { name: "截止情况" }));
  await user.click(screen.getByRole("option", { name: "已逾期" }));
  await user.click(screen.getByRole("checkbox", { name: "只看未读" }));
  for (const item of excluded) {
    expect(screen.getByRole("heading", { name: item.title })).toBeVisible();
  }

  await user.click(screen.getByRole("button", { name: "查询" }));
  expect(
    screen.getByRole("heading", { name: personalTodo.title }),
  ).toBeVisible();
  for (const item of excluded) {
    expect(
      screen.queryByRole("heading", { name: item.title }),
    ).not.toBeInTheDocument();
  }

  await user.click(screen.getByRole("button", { name: "重置" }));
  expect(screen.getByRole("combobox", { name: "事项类型" })).toHaveTextContent(
    "全部类型",
  );
  expect(screen.getByRole("combobox", { name: "截止情况" })).toHaveTextContent(
    "全部截止情况",
  );
  expect(screen.getByRole("checkbox", { name: "只看未读" })).not.toBeChecked();
  for (const item of excluded) {
    expect(screen.getByRole("heading", { name: item.title })).toBeVisible();
  }
});

it("shows the review deadline in Beijing time and excludes already overdue reviews from upcoming deadlines", async () => {
  const review = {
    id: "review",
    key: "report_review:r1",
    source: "reports",
    record_id: "r1",
    title: "批阅学生甲的周报",
    category: "周报批阅",
    mine: true,
    report_action: "review",
    deadline: "2026-12-21T07:00:00Z",
    days_left: 0,
    overdue: true,
  };
  workspace.workbench.items = [review];
  const user = userEvent.setup();
  render(<Workbench />);
  expect(screen.getByText(/12\/21.*15:00/)).toHaveAttribute(
    "datetime",
    review.deadline,
  );
  expect(screen.getByText("批阅截止：")).toBeVisible();
  await user.click(screen.getByRole("combobox", { name: "截止情况" }));
  await user.click(screen.getByRole("option", { name: "7 天内截止" }));
  await user.click(screen.getByRole("button", { name: "查询" }));
  expect(screen.queryByText(review.title)).not.toBeInTheDocument();
});

it("reveals a targeted team revision and sends the backend's workbench action key", async () => {
  const item = {
    id: "revision",
    key: "report_revision:r1",
    record_id: "r1",
    source: "reports",
    mine: false,
    category: "周报修改",
    title: "修改第 1 周周报",
    deadline: "",
    can_postpone: true,
  };
  workspace.workbench.items = [item];
  const user = userEvent.setup();
  const view = render(<Workbench />);
  await user.click(screen.getByRole("checkbox", { name: "只看未读" }));
  await user.click(screen.getByRole("button", { name: "查询" }));
  await user.click(screen.getByRole("combobox", { name: "截止情况" }));
  await user.click(screen.getByRole("option", { name: "已逾期" }));
  workspace.search = "不匹配的搜索";
  workspace.target = item;
  view.rerender(<Workbench />);
  const heading = await screen.findByRole("heading", { name: item.title });
  expect(heading).toHaveFocus();
  expect(screen.getByRole("tab", { name: "全组跟进" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(workspace.setSearch).toHaveBeenCalledWith("");
  expect(screen.getByRole("checkbox", { name: "只看未读" })).not.toBeChecked();
  expect(screen.getByRole("combobox", { name: "截止情况" })).toHaveTextContent(
    "全部截止情况",
  );
  await user.click(screen.getByRole("button", { name: "查询" }));
  expect(heading).toBeVisible();
  await user.click(screen.getByRole("button", { name: "设置截止" }));
  fireEvent.change(screen.getByLabelText(/新的截止日期/), {
    target: { value: "2027-12-01" },
  });
  await user.type(
    screen.getByRole("textbox", { name: /变更原因/ }),
    "等待补充实验结果",
  );
  await user.click(screen.getByRole("button", { name: "保存" }));
  expect(api).toHaveBeenCalledWith("/workbench/action", {
    key: "report_revision:r1",
    action: "postpone",
    expected_deadline: "",
    deadline: "2027-12-01",
    reason: "等待补充实验结果",
  });
});

it("opens confirmed appointments and hides cancelled or pending calendar entries", async () => {
  const user = userEvent.setup();
  const event = {
    id: "a",
    date: today(),
    time: "10:00",
    title: "导师答疑",
    status: "已确认",
  };
  workspace.state.events = [
    event,
    { ...event, id: "b", title: "旧时间", status: "已取消" },
    { ...event, id: "c", title: "未确定", status: "待确认" },
  ];
  vi.mocked(api)
    .mockResolvedValueOnce({ events: [] })
    .mockResolvedValueOnce({ ...event, note: "核对结果" });
  render(<Planner />);
  expect(screen.queryByText(/旧时间|未确定/)).toBeNull();
  await user.click(screen.getByRole("button", { name: "日程 10:00 导师答疑" }));
  expect(await screen.findByText("核对结果")).toBeVisible();
});

it("opens only authorized sources from assigned tasks", async () => {
  workspace.user.role = "student";
  workspace.workbench.items = [{ ...personalTodo, record_id: "t" }];
  workspace.state.todos = [
    { id: "t", _meeting: { id: "m", source: "tencent" } },
  ];
  const { rerender } = render(<Workbench />);
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: "查看会议" }));
  expect(workspace.go).toHaveBeenCalledWith("events", {
    id: "m",
    _source: "tencent",
  });
  workspace.state.todos = [{ id: "t" }];
  rerender(<Workbench />);
  expect(screen.queryByText("查看会议")).toBeNull();
});

it("opens the existing Tencent minutes from the correct calendar day and keeps adding plans separate", async () => {
  const user = userEvent.setup();
  const date = today().slice(0, 8) + "09";
  const meeting = {
    id: "tm_session",
    title: "模型组会",
    date,
    time: "14:00",
    location: "腾讯会议",
    duration: 35,
    audience: "仅自己",
    minute_status: "ready",
    mine: true,
  };
  workspace.state.events = [{ id: "manual", title: "预约讨论", date }];
  workspace.state.todos = [{ id: "plan", title: "整理数据", date }];
  vi.mocked(api)
    .mockResolvedValueOnce({ events: [meeting] })
    .mockResolvedValueOnce({ ...meeting, minutes: ["组会结论"] });
  render(<Planner />);
  const button = await screen.findByRole("button", {
    name: "腾讯会议 14:00 模型组会",
  });
  const add = screen.getByRole("button", { name: `在 ${date} 新增计划` });
  expect(add.parentElement).toContainElement(button);
  expect(add.parentElement).toHaveTextContent("预约讨论");
  expect(add.parentElement).toHaveTextContent("整理数据");
  expect(screen.getByText("腾讯会议 · 1 场")).toBeVisible();
  expect(api).toHaveBeenCalledTimes(1);
  await user.click(button);
  expect(await screen.findByText("组会结论")).toBeVisible();
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  expect(api).toHaveBeenLastCalledWith(
    "/tencent-meetings/tm_session",
    undefined,
    "GET",
    expect.anything(),
  );
  await user.keyboard("{Escape}");
  await user.click(add);
  expect(screen.getByRole("dialog", { name: "新建待办" })).toBeVisible();
  expect(screen.getByDisplayValue(date)).toBeVisible();
  expect(api).toHaveBeenCalledTimes(2);
});

it("shows shared meetings by month and time, including overflow, and hides revoked access", async () => {
  workspace.user.role = "student";
  const user = userEvent.setup();
  const month = new Date(today() + "T12:00:00");
  month.setMonth(month.getMonth() - 1, 1);
  const date = `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, "0")}-01`;
  const events = ["16:30", "10:00", "08:30", "12:00"].map((time, i) => ({
    id: "tm_" + i,
    time,
    date,
    title: "组会" + i,
    minute_status: "missing",
    mine: false,
    duration: 30,
    audience: "视觉小组",
  }));
  vi.mocked(api)
    .mockResolvedValueOnce({ events })
    .mockResolvedValueOnce({ ...events[0], minutes: [] })
    .mockResolvedValue({ events: [] });
  render(<Planner />);
  await user.click(screen.getByRole("button", { name: "上个月" }));
  expect(await screen.findByText("腾讯会议 · 4 场")).toBeVisible();
  expect(
    screen
      .getAllByRole("button", { name: /^腾讯会议 / })
      .map((b) => b.textContent),
  ).toEqual(["08:30组会2", "10:00组会1", "12:00组会3"]);
  await user.click(screen.getByRole("button", { name: "另有 1 项" }));
  await user.click(
    screen.getByRole("button", { name: "腾讯会议 16:30 组会0" }),
  );
  expect(await screen.findByText(/暂时没有可读取的回顾/)).toBeVisible();
  expect(screen.queryByText("从日程移除")).not.toBeInTheDocument();
  fireEvent.focus(window);
  await waitFor(() =>
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
  );
  expect(screen.queryByText("组会0")).not.toBeInTheDocument();
  expect(screen.queryByText("腾讯会议 · 4 场")).not.toBeInTheDocument();
});

it("lets a student confirm deletion of a manageable personal plan", async () => {
  workspace.user.role = "student";
  workspace.state.todos = [
    { id: "personal", title: "个人笔记", _can_edit: true, _mine: true },
    { id: "assigned", title: "导师任务", _can_edit: false, _mine: true },
  ];
  const user = userEvent.setup();
  render(<Planner />);
  expect(
    screen.queryByRole("button", { name: "删除 导师任务" }),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "删除 个人笔记" }));
  expect(
    screen.getByRole("alertdialog", { name: "删除个人计划？" }),
  ).toBeVisible();
  await user.click(screen.getByRole("button", { name: "确认删除" }));
  expect(api).toHaveBeenCalledWith("/records/todos/personal", {}, "DELETE");
});

it("assigns a new todo to the student selected by the teacher", async () => {
  const assignedTodo = {
    id: "assigned",
    key: "todo:assigned",
    mine: false,
    category: "指派待办",
    title: "核对实验记录",
  };
  workspace.workbench.items = [personalTodo];
  workspace.refresh.mockImplementationOnce(async () => {
    workspace.workbench.items = [personalTodo, assignedTodo];
  });
  const user = userEvent.setup();
  render(<Workbench />);
  await user.click(screen.getByRole("combobox", { name: "事项类型" }));
  await user.click(screen.getByRole("option", { name: "个人计划" }));
  await user.click(screen.getByRole("combobox", { name: "截止情况" }));
  await user.click(screen.getByRole("option", { name: "已逾期" }));
  await user.click(screen.getByRole("checkbox", { name: "只看未读" }));
  await user.click(screen.getByRole("button", { name: "查询" }));
  await user.click(screen.getByRole("button", { name: "新建待办" }));
  expect(
    screen.queryByRole("combobox", { name: "优先级" }),
  ).not.toBeInTheDocument();
  await user.type(
    screen.getByRole("textbox", { name: /待办事项/ }),
    assignedTodo.title,
  );
  await user.click(screen.getByRole("combobox", { name: "指派给" }));
  expect(
    screen.queryByRole("option", { name: /停用学生|其他老师/ }),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole("option", { name: "李同学（20260002）" }));
  await user.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => {
    expect(api).toHaveBeenCalledWith(
      "/records/todos",
      expect.objectContaining({ title: assignedTodo.title, assignee_id: 2 }),
      "POST",
      expect.objectContaining({ workspaceId: expect.any(String) }),
    );
    expect(vi.mocked(api).mock.calls[0][1]).not.toHaveProperty("priority");
    expect(screen.getByRole("tab", { name: "全组跟进" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });
  expect(
    await screen.findByRole("heading", { name: assignedTodo.title }),
  ).toBeVisible();
  expect(
    screen.queryByRole("heading", { name: personalTodo.title }),
  ).not.toBeInTheDocument();
  expect(screen.getByRole("combobox", { name: "事项类型" })).toHaveTextContent(
    "指派待办",
  );
  expect(screen.getByRole("combobox", { name: "截止情况" })).toHaveTextContent(
    "全部截止情况",
  );
  expect(screen.getByRole("checkbox", { name: "只看未读" })).not.toBeChecked();
});

it("lets a student create a personal todo without an assignee field", async () => {
  workspace.user.role = "student";
  const user = userEvent.setup();
  render(<Workbench />);
  await user.click(screen.getByRole("button", { name: "个人计划" }));
  expect(
    screen.queryByRole("combobox", { name: "指派给" }),
  ).not.toBeInTheDocument();
  await user.type(
    screen.getByRole("textbox", { name: /待办事项/ }),
    "整理个人笔记",
  );
  await user.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(api).toHaveBeenCalledTimes(1));
  expect(vi.mocked(api).mock.calls[0][1]).not.toHaveProperty("assignee_id");
});
