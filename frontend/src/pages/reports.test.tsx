import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { set as storeDraft } from "idb-keyval";
import { setWorkspaceId } from "@/lib/api";
import type {
  Attachment,
  Entity,
  Report,
  ReportScheduleOverrideTarget,
  ReportingWindow,
  User,
} from "@/lib/types";
import { ReportEditor, Reports } from "./reports";

const workspace = {
  workbench: { items: [] as Entity[] },
  state: {
    reports: [] as Report[],
    report_schedule: undefined as ReportingWindow | undefined,
  },
  user: {
    id: 1,
    name: "学生",
    role: "student",
    extra_roles: undefined as User["extra_roles"],
  },
  target: undefined as Entity | undefined,
  search: "",
  go: vi.fn(),
  refresh: vi.fn(async () => {}),
};
vi.mock("@/lib/workspace", () => ({ useWorkspace: () => workspace }));
const drafts = new Map<string, unknown>();
vi.mock("idb-keyval", () => ({
  get: vi.fn(async (key: string) => drafts.get(key)),
  set: vi.fn(async (key: string, value: unknown) => {
    drafts.set(key, value);
  }),
  del: vi.fn(async (key: string) => {
    drafts.delete(key);
  }),
}));

const windowData = {
  week: 2,
  report_year: 2026,
  week_start: "2026-12-07",
  week_end: "2026-12-13",
  opens_at: "2026-12-13T10:00:00+08:00",
  closes_at: "2026-12-14T15:00:00+08:00",
  server_now: "2026-12-13T11:00:00+08:00",
  numbering: "medai-annual-v1",
  is_open: true,
};
const upcomingTarget: ReportScheduleOverrideTarget = {
  week: 2,
  report_year: 2026,
  week_start: windowData.week_start,
  week_end: windowData.week_end,
  opens_at: windowData.opens_at,
  closes_at: windowData.closes_at,
  default_opens_at: windowData.opens_at,
  default_closes_at: windowData.closes_at,
  max_closes_at: "2026-12-20T09:59:00+08:00",
  status: "upcoming",
  override_active: false,
  recommended: false,
};
const closedTarget: ReportScheduleOverrideTarget = {
  ...upcomingTarget,
  week: 1,
  week_start: "2026-11-30",
  week_end: "2026-12-06",
  opens_at: "2026-12-06T10:00:00+08:00",
  closes_at: "2026-12-07T15:00:00+08:00",
  default_opens_at: "2026-12-06T10:00:00+08:00",
  default_closes_at: "2026-12-07T15:00:00+08:00",
  max_closes_at: "2026-12-13T09:59:00+08:00",
  status: "closed",
  recommended: true,
};
const afterCutoffWindow: ReportingWindow = {
  ...windowData,
  is_open: false,
  server_now: "2026-12-07T16:32:00+08:00",
  override_targets: [closedTarget, upcomingTarget],
};
const reopenedWindow: ReportingWindow = {
  ...afterCutoffWindow,
  week: closedTarget.week,
  week_start: closedTarget.week_start,
  week_end: closedTarget.week_end,
  opens_at: closedTarget.opens_at,
  closes_at: "2026-12-07T18:32:00+08:00",
  is_open: true,
  is_custom: true,
  override_active: true,
  override_targets: [
    {
      ...closedTarget,
      closes_at: "2026-12-07T18:32:00+08:00",
      status: "open",
      override_active: true,
    },
    upcomingTarget,
  ],
};
const draft = {
  week: 2,
  report_year: 2026,
  week_start: windowData.week_start,
  submission_window: windowData,
};
const customWindow = {
  ...windowData,
  opens_at: "2026-12-12T09:00:00+08:00",
  closes_at: "2026-12-13T22:00:00+08:00",
  is_custom: true,
  rule_label: "每周六 09:00 至周日 22:00",
};
const pausedWindow = {
  ...customWindow,
  paused: true,
  pause_note: "实验室假期安排",
};
const report = {
  id: "report-a",
  member: "学生甲",
  week: 1,
  report_year: 2026,
  week_start: "2026-11-30",
  comment: "甲的原评语",
  revision_requested: true,
  revision_required: true,
  revision_due_at: "",
  feedback_status: "needs_revision",
  _can_edit: true,
  owner_id: 1,
  task_progress: [
    { id: "task", title: "整理数据", status: "未开始", images: [] },
  ],
  next_tasks: [],
  attachments: [],
} as unknown as Report;

function response(data: unknown) {
  return { ok: true, status: 200, json: async () => data } as Response;
}

function file(id: string, filename: string, mime_type?: string): Attachment {
  return { id, filename, mime_type, size: 100 };
}

beforeEach(() => {
  workspace.workbench.items = [];
  drafts.clear();
  workspace.user.id = 1;
  setWorkspaceId(1);
  workspace.state.reports = [];
  workspace.state.report_schedule = undefined;
  workspace.target = undefined;
  workspace.user.role = "student";
  workspace.user.extra_roles = undefined;
  vi.clearAllMocks();
});
afterEach(() => vi.unstubAllGlobals());

it.each(["getRandomValues", "counter"])(
  "initializes a weekly report and adds task and plan rows without randomUUID (%s)",
  async (fallback) => {
    const getRandomValues = crypto.getRandomValues.bind(crypto);
    vi.stubGlobal(
      "crypto",
      fallback === "getRandomValues" ? { getRandomValues } : {},
    );
    vi.spyOn(globalThis, "fetch").mockResolvedValue(response(draft));
    const user = userEvent.setup();
    render(<ReportEditor />);

    expect(
      await screen.findByRole("textbox", { name: "任务 1 名称" }),
    ).toBeVisible();
    const [addTask, addPlan] = screen.getAllByRole("button", {
      name: "添加一行",
    });
    await user.click(addTask);
    await user.click(addPlan);
    await user.type(
      screen.getByRole("textbox", { name: "任务 2 名称" }),
      "分析数据",
    );
    await user.type(
      screen.getByRole("textbox", { name: "下周任务 2" }),
      "梳理结果",
    );
    expect(screen.getByRole("textbox", { name: "任务 1 名称" })).toHaveValue(
      "",
    );
    expect(screen.getByRole("textbox", { name: "下周任务 1" })).toHaveValue("");
    expect(screen.getByRole("textbox", { name: "任务 2 名称" })).toHaveValue(
      "分析数据",
    );
    expect(screen.getByRole("textbox", { name: "下周任务 2" })).toHaveValue(
      "梳理结果",
    );
  },
);

it("prefills unfinished tasks with their previous status and progress on a new report", async () => {
  const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(
    response({
      ...draft,
      source_week_start: "2026-11-30",
      source_week_end: "2026-12-06",
      source_version: "previous-report-version",
      task_progress: [
        {
          id: "not-started",
          title: "整理数据",
          source: "未完成结转",
          previous_progress: 0,
        },
        {
          id: "in-progress",
          title: "验证模型",
          source: "未完成结转",
          previous_progress: 42,
        },
        {
          id: "planned",
          title: "补充实验",
          source: "上期下周计划",
          previous_progress: 0,
        },
      ],
    }),
  );
  const user = userEvent.setup();
  render(<ReportEditor />);

  expect(
    await screen.findByRole("combobox", { name: "任务 1 状态" }),
  ).toHaveTextContent("未开始");
  expect(screen.getByText("2026-12-07 至 2026-12-13")).toBeVisible();
  expect(
    screen.getByText("任务承接自 2026-11-30 至 2026-12-06 所在周。"),
  ).toBeVisible();
  expect(
    screen.getByRole("combobox", { name: "任务 2 状态" }),
  ).toHaveTextContent("进行中");
  expect(screen.getByRole("spinbutton", { name: "任务 2 完成度" })).toHaveValue(
    42,
  );
  const plannedStatus = screen.getByRole("combobox", { name: "任务 3 状态" });
  expect(plannedStatus).toHaveTextContent("请选择");
  expect(screen.getByText("继续整理数据")).toBeVisible();
  expect(screen.getByText("继续验证模型")).toBeVisible();
  expect(screen.queryByText("继续补充实验")).not.toBeInTheDocument();
  await user.click(plannedStatus);
  await user.click(screen.getByRole("option", { name: "未开始" }));
  expect(screen.getByText("继续补充实验")).toBeVisible();
  await user.type(
    screen.getByLabelText("延续任务 2 下周具体安排"),
    "补充对照组",
  );
  const manual = screen.getByLabelText("下周任务 1");
  for (const value of ["验证模型", "继续验证模型"]) {
    fireEvent.change(manual, { target: { value } });
    expect(screen.getByRole("alert")).toHaveTextContent("已自动延续");
    await user.click(screen.getByRole("button", { name: "提交周报" }));
    expect(manual).toHaveFocus();
    expect(fetcher).toHaveBeenCalledTimes(1);
  }
  fireEvent.change(manual, { target: { value: "撰写论文" } });
  await user.click(screen.getByRole("button", { name: "提交周报" }));

  await waitFor(() => expect(workspace.go).toHaveBeenCalledWith("reports"));
  const write = fetcher.mock.calls.find(
    ([, options]) => options?.method === "POST",
  );
  expect(write?.[0]).toBe("/api/records/reports");
  expect(JSON.parse(write?.[1]?.body as string)).toMatchObject({
    source_version: "previous-report-version",
    task_progress: [
      { id: "not-started", status: "未开始", progress: 0 },
      {
        id: "in-progress",
        status: "进行中",
        progress: 42,
        continuation_note: "补充对照组",
      },
      { id: "planned", status: "未开始", progress: 0 },
    ],
    next_tasks: [{ id: "", title: "撰写论文" }],
  });
});

it("derives continuation names from each task and keeps arrangements on rename, draft restore and removal of other rows", async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(response(draft));
  const user = userEvent.setup();
  const view = render(<ReportEditor />);
  const title = await screen.findByLabelText("任务 1 名称");
  fireEvent.change(title, { target: { value: "标注病灶" } });
  const select = async (i: number, value: string) => {
    await user.click(screen.getByLabelText(`任务 ${i} 状态`));
    await user.click(screen.getByRole("option", { name: value }));
  };
  await select(1, "进行中");
  fireEvent.change(screen.getByLabelText("任务 1 完成度"), {
    target: { value: "63" },
  });
  expect(screen.getByText("继续标注病灶")).toBeVisible();
  expect(screen.getByText("自动延续 · 63%")).toBeVisible();
  fireEvent.change(screen.getByLabelText("延续任务 1 下周具体安排"), {
    target: { value: "检查边界" },
  });
  fireEvent.change(title, { target: { value: "标注图像" } });
  expect(screen.queryByText("继续标注病灶")).not.toBeInTheDocument();
  expect(screen.getByText("继续标注图像")).toBeVisible();
  await user.click(screen.getAllByRole("button", { name: "添加一行" })[0]);
  fireEvent.change(screen.getByLabelText("任务 2 名称"), {
    target: { value: "继续分析报告" },
  });
  await select(2, "未开始");
  expect(screen.getByText("继续分析报告")).toBeVisible();
  fireEvent.change(screen.getByLabelText("下周任务 1"), {
    target: { value: "汇报结果" },
  });
  view.unmount();
  render(<ReportEditor />);
  expect(await screen.findByLabelText("延续任务 1 下周具体安排")).toHaveValue(
    "检查边界",
  );
  await select(1, "已完成");
  expect(screen.queryByText("继续标注图像")).not.toBeInTheDocument();
  expect(screen.getByLabelText("延续任务 1 下周具体安排")).toHaveValue("");
  await user.click(screen.getAllByRole("button", { name: "删除任务行" })[1]);
  expect(screen.queryByText("继续分析报告")).not.toBeInTheDocument();
  expect(screen.getByLabelText("下周任务 1")).toHaveValue("汇报结果");
});

it("shows the reporting week in the list, detail, and alongside the submission window", async () => {
  workspace.state.report_schedule = windowData;
  workspace.state.reports = [{ ...report, week_start: "2026-12-28" }];
  const user = userEvent.setup();
  render(<Reports />);

  expect(screen.getByText("2026-12-28 至 2027-01-03")).toBeVisible();
  expect(screen.getByText(/2026-12-07 至 2026-12-13/)).toBeVisible();
  expect(screen.getByText(/12\/13.*10:00.*12\/14.*15:00/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "查看" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText(/^2026-12-28 至 2027-01-03 · 2026 年/)).toBeVisible();
  expect(dialog.getByRole("heading", { name: "本周进展" })).toBeVisible();
  expect(
    dialog.queryByRole("heading", { name: "上周周报" }),
  ).not.toBeInTheDocument();
});

it("labels each current task's recorded source separately from its completion status for teachers", async () => {
  workspace.user.role = "teacher";
  const task = { ...report.task_progress[0], status: "已完成", progress: 100 };
  const current = {
    ...report,
    id: "current",
    week: 2,
    week_start: "2026-12-07",
    source_report_id: report.id,
    source_week_start: report.week_start,
    task_progress: [
      { ...task, id: "carry", source: "未完成结转" },
      { ...task, id: "plan", source: "上期下周计划" },
      { ...task, id: "added", source: "本周新增" },
      { ...task, id: "legacy" },
    ],
  };
  workspace.state.reports = [
    current,
    { ...report, task_progress: [{ ...task, source: "本周新增" }] },
  ];
  workspace.target = current;
  render(<Reports />);
  const dialog = within(await screen.findByRole("dialog"));
  for (const [index, label] of [
    "上周未完成",
    "上周制定的计划",
    "本周新增",
  ].entries()) {
    const title = dialog.getByText(`${index + 1}. 整理数据`, {
      selector: ".report-detail-section strong",
    });
    expect(title.parentElement).toHaveTextContent(label);
    expect(title.parentElement?.parentElement).toHaveTextContent("已完成");
  }
  expect(dialog.getByText("4. 整理数据").parentElement).toHaveTextContent(
    /^4\. 整理数据$/,
  );
  expect(dialog.getByTitle("来自上周周报的「下周计划」")).toBeVisible();
  expect(dialog.queryByRole("region", { name: "上周周报" })).toBeNull();
});

it("traces a task from its first report and lets teachers toggle individual or all histories", async () => {
  workspace.user.role = "teacher";
  const user = userEvent.setup();
  const task = {
    ...report.task_progress[0],
    status: "进行中",
    progress: 20,
    source: "本周新增",
  };
  const first = { ...report, task_progress: [task] };
  const carry = { ...task, source: "未完成结转", origin_report_id: first.id };
  const second = {
    ...report,
    id: "second",
    week: 2,
    week_start: "2026-12-07",
    source_report_id: first.id,
    task_progress: [{ ...carry, progress: 40 }],
    next_tasks: [{ id: "plan", title: task.title }],
  };
  const current = {
    ...report,
    id: "current",
    week: 3,
    week_start: "2026-12-14",
    source_report_id: second.id,
    source_week_start: second.week_start,
    task_progress: [
      { ...carry, progress: 55 },
      {
        ...task,
        id: "plan",
        source: "上期下周计划",
        origin_report_id: second.id,
        status: "已完成",
        progress: 100,
      },
      { ...task, id: "another" },
    ],
  };
  workspace.state.reports = [current, second, first];
  workspace.target = current;
  const view = render(<Reports />);
  const dialog = within(await screen.findByRole("dialog"));
  const age = dialog.getByRole("button", { name: "2 周前提出" });
  expect(age.parentElement).toHaveTextContent("上周未完成");
  expect(age).toHaveAttribute("aria-expanded", "true");
  const timeline = within(dialog.getByRole("list", { name: "任务历程" }));
  const steps = timeline.getAllByRole("listitem");
  expect(steps).toHaveLength(3);
  expect(steps[0]).toHaveTextContent(/第 1 周.*11\/30 – 12\/06.*首次提出.*20%/);
  expect(steps[1]).toHaveTextContent(/第 2 周.*进行中.*40%/);
  expect(steps[2]).toHaveTextContent(/第 3 周 · 本周.*55%/);
  await user.click(age);
  expect(dialog.queryByRole("list", { name: "任务历程" })).toBeNull();
  await user.click(dialog.getByRole("button", { name: "1 周前提出" }));
  expect(dialog.getByText("列入下周计划")).toBeVisible();
  expect(dialog.getByText("100%")).toBeVisible();
  await user.click(dialog.getByRole("button", { name: "展开全部历程" }));
  expect(dialog.getAllByRole("list", { name: "任务历程" })).toHaveLength(2);
  await user.click(dialog.getByRole("button", { name: "收起全部历程" }));
  expect(dialog.queryByRole("list", { name: "任务历程" })).toBeNull();
  workspace.user.role = "student";
  view.rerender(<Reports />);
  expect(dialog.queryByText(/周前提出|全部历程/)).toBeNull();
});

it("switches between all recorded weeks, isolating each task's plans, progress and images", async () => {
  workspace.user.role = "teacher";
  const user = userEvent.setup();
  const task = {
    ...report.task_progress[0],
    source: "未完成结转",
    origin_report_id: report.id,
    status: "进行中",
    progress: 60,
    note: "查询排序初测",
    images: [file("early", "初测.png"), file("more", "初测详情.jpg")],
  };
  const first = {
    ...report,
    task_progress: [],
    next_tasks: [
      { id: "other-plan", title: "另一项计划" },
      { id: task.id, title: "按相同预算搭建对照" },
    ],
  };
  const second = {
    ...report,
    id: "second",
    week: 2,
    week_start: "2026-12-07",
    task_progress: [{ ...task, source: "上期下周计划" }],
    next_tasks: [{ id: "other", title: "试标原文" }],
  };
  const current = {
    ...report,
    id: "current",
    week: 3,
    week_start: "2026-12-14",
    source_report_id: second.id,
    task_progress: [
      {
        ...task,
        note: "完成对照实验",
        progress: 100,
        status: "已完成",
        images: [file("final", "对照结果.png")],
      },
      {
        ...task,
        id: "other",
        title: "试标原文",
        source: "上期下周计划",
        origin_report_id: second.id,
        note: "试标完成",
        images: [],
      },
    ],
  };
  workspace.state.reports = [current, first, second];
  workspace.target = current;
  render(<Reports />);
  const sheet = await screen.findByRole("dialog", { name: "学生甲 · 第 3 周" });
  const dialog = within(sheet);
  await user.click(dialog.getByRole("button", { name: "展开全部历程" }));
  const [a, b] = dialog.getAllByRole("list", { name: "任务历程" });
  const panel = within(a.parentElement!);
  const [plan, progress, latest] = within(a).getAllByRole("button");
  expect(latest).toHaveAttribute("aria-pressed", "true");
  expect(panel.getByText("完成对照实验")).toBeVisible();
  await user.click(progress);
  expect(progress).toHaveAttribute("aria-pressed", "true");
  expect(latest).toHaveAttribute("aria-pressed", "false");
  expect(panel.getByText("查询排序初测")).toBeVisible();
  expect(panel.getByText("进行中 60%")).toBeVisible();
  expect(panel.queryByText("完成对照实验")).toBeNull();
  expect(panel.queryByRole("img", { name: "对照结果.png" })).toBeNull();
  await user.click(panel.getByRole("button", { name: "预览 初测.png" }));
  const preview = within(screen.getByRole("dialog", { name: "图片预览" }));
  expect(preview.getByText("1 / 2")).toBeVisible();
  await user.keyboard("{ArrowRight}");
  expect(preview.getByRole("img", { name: "初测详情.jpg" })).toBeVisible();
  await user.keyboard("{Escape}");
  expect(progress).toHaveAttribute("aria-pressed", "true");
  await user.click(within(b).getByRole("button", { name: /第 2 周/ }));
  expect(within(b.parentElement!).getByText("试标原文")).toBeVisible();
  expect(panel.getByText("查询排序初测")).toBeVisible();
  await user.click(plan);
  expect(panel.getByText("第 1 周 · 下周计划")).toBeVisible();
  expect(panel.getByText("按相同预算搭建对照")).toBeVisible();
  expect(panel.queryByRole("img")).toBeNull();
  expect(panel.queryByText("查询排序初测")).toBeNull();
  await user.click(panel.getByRole("button", { name: "回到本周" }));
  expect(latest).toHaveFocus();
  expect(panel.getByRole("img", { name: "对照结果.png" })).toBeVisible();
  expect(within(b.parentElement!).getByText("试标原文")).toBeVisible();
  await user.click(progress);
  const toggle = dialog.getByRole("button", { name: "2 周前提出" });
  await user.click(toggle);
  expect(dialog.getByText("完成对照实验")).toBeVisible();
  await user.click(toggle);
  expect(panel.getByText("第 3 周 · 任务进展")).toBeVisible();
  expect(sheet).toHaveAttribute("data-state", "open");
});

it("counts elapsed weeks across years and missing reports without mixing students or later updates", async () => {
  workspace.user.role = "teacher";
  const task = {
    ...report.task_progress[0],
    status: "进行中",
    progress: 35,
    source: "未完成结转",
    origin_report_id: report.id,
  };
  const first = {
    ...report,
    week_start: "2026-12-21",
    week: 4,
    task_progress: [],
    next_tasks: [{ id: task.id, title: task.title }],
  };
  const current = {
    ...report,
    id: "current",
    week_start: "2027-01-04",
    report_year: 2027,
    week: 1,
    source_report_id: first.id,
    source_week_start: first.week_start,
    task_progress: [
      task,
      { ...task, id: "missing", origin_report_id: "deleted" },
    ],
  };
  workspace.state.reports = [
    current,
    first,
    { ...current, id: "other", owner_id: 2, week_start: "2026-12-28" },
    { ...current, id: "later", week_start: "2027-01-11", week: 2 },
  ];
  workspace.target = current;
  render(<Reports />);
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByRole("button", { name: "2 周前提出" })).toBeVisible();
  const log = within(dialog.getByRole("list", { name: "任务历程" }));
  expect(log.getAllByRole("listitem")).toHaveLength(2);
  expect(log.getByText("中间 1 周无记录")).toBeVisible();
  expect(log.getByText("2026 年")).toBeVisible();
  expect(log.getByText("2027 年")).toBeVisible();
  expect(dialog.getAllByText(/周前提出/)).toHaveLength(1);
});

it("uses the previous reporting period for gaps and hides source labels in student details", async () => {
  workspace.user.role = "teacher";
  workspace.target = {
    ...report,
    week: 3,
    week_start: "2026-12-14",
    source_week_start: "2026-11-30",
    task_progress: [{ ...report.task_progress[0], source: "未完成结转" }],
  };
  const view = render(<Reports />);
  expect(await screen.findByText("上期未完成")).toBeVisible();
  workspace.user.role = "student";
  view.rerender(<Reports />);
  expect(screen.getByText("1. 整理数据")).toBeVisible();
  expect(screen.queryByText("上期未完成")).toBeNull();
});

it("uses progress wording for the empty list and empty submission", async () => {
  const { unmount } = render(<Reports />);
  expect(screen.getByText("本周进展将从上次计划自动带入。")).toBeVisible();
  unmount();

  vi.spyOn(globalThis, "fetch").mockResolvedValue(response(draft));
  const user = userEvent.setup();
  render(<ReportEditor />);
  await user.click(await screen.findByRole("button", { name: "删除任务行" }));
  await user.click(screen.getByRole("button", { name: "提交周报" }));
  expect(screen.getByRole("alert")).toHaveTextContent("请至少添加一项本周进展");
});

async function openPreviousReport(user = userEvent.setup()) {
  await user.click(screen.getByRole("tab", { name: "导师反馈" }));
  await user.click(screen.getByRole("button", { name: "查看上周完整周报" }));
  return within(await screen.findByRole("region", { name: "上周周报" }));
}

it("previews current and previous task screenshots and closes only the image dialog", async () => {
  workspace.user.role = "teacher";
  const current = {
    ...report,
    id: "current",
    week: 2,
    week_start: windowData.week_start,
    source_report_id: report.id,
    task_progress: [
      {
        ...report.task_progress[0],
        images: [
          file("current-one", "本周实验.png", "image/png"),
          file("current-two", "本周分析.jpg", "image/jpeg"),
        ],
      },
    ],
  };
  const previous = {
    ...report,
    task_progress: [
      {
        ...report.task_progress[0],
        images: [file("previous-one", "上周实验.png", "image/png")],
      },
    ],
  };
  workspace.state.reports = [current, previous];
  workspace.target = current;
  const user = userEvent.setup();
  render(<Reports />);

  const sheet = screen.getByRole("dialog", { name: "学生甲 · 第 2 周" });
  const first = within(sheet).getByRole("button", {
    name: "预览 本周实验.png",
  });
  expect(within(first).getByRole("img").closest("a")).toBeNull();
  await user.click(first);
  const lightbox = within(screen.getByRole("dialog", { name: "图片预览" }));
  expect(lightbox.getByText("1 / 2")).toBeVisible();
  expect(lightbox.getByRole("img", { name: "本周实验.png" })).toBeVisible();
  await user.keyboard("{ArrowRight}");
  expect(lightbox.getByText("2 / 2")).toBeVisible();
  const download = lightbox.getByRole("link", { name: "下载原图" });
  expect(download).toHaveAttribute(
    "href",
    "/api/attachments/current-two?workspace_id=1",
  );
  expect(download).toHaveAttribute("download", "本周分析.jpg");
  await user.click(lightbox.getByRole("button", { name: "上一张" }));
  expect(lightbox.getByRole("img", { name: "本周实验.png" })).toBeVisible();
  await user.click(lightbox.getByRole("button", { name: "下一张" }));
  expect(lightbox.getByRole("img", { name: "本周分析.jpg" })).toBeVisible();
  await user.keyboard("{ArrowLeft}");
  expect(lightbox.getByText("1 / 2")).toBeVisible();
  await user.keyboard("{Escape}");
  expect(
    screen.queryByRole("dialog", { name: "图片预览" }),
  ).not.toBeInTheDocument();
  expect(sheet).toHaveAttribute("data-state", "open");
  await waitFor(() => expect(first).toHaveFocus());

  const comparison = await openPreviousReport(user);
  await user.click(
    comparison.getByRole("button", { name: "预览 上周实验.png" }),
  );
  const previousLightbox = within(
    screen.getByRole("dialog", { name: "图片预览" }),
  );
  expect(
    previousLightbox.getByRole("img", { name: "上周实验.png" }),
  ).toBeVisible();
  expect(
    previousLightbox.queryByRole("button", { name: "下一张" }),
  ).not.toBeInTheDocument();
  await user.click(previousLightbox.getByRole("button", { name: "关闭窗口" }));
  expect(
    screen.queryByRole("dialog", { name: "图片预览" }),
  ).not.toBeInTheDocument();
  expect(
    comparison.getByRole("button", { name: "预览 上周实验.png" }),
  ).toBeVisible();
  await user.keyboard("{Escape}");
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: "上周周报" })).toBeNull(),
  );
  expect(screen.getByRole("dialog", { name: "学生甲 · 第 2 周" })).toBe(sheet);
  expect(sheet).toHaveAttribute("data-state", "open");
});

it("previews raster attachments and keeps documents and SVGs as download links", async () => {
  workspace.target = {
    ...report,
    attachments: [
      file("raster", "结果.PNG", "IMAGE/PNG"),
      file("legacy", "旧图.BMP"),
      file("pdf", "实验记录.pdf", "application/pdf"),
      file("svg-mime", "图像.png", "image/svg+xml"),
      file("svg-extension", "旧图.svg"),
      file("svg-with-raster-mime", "图表.SVG", "image/png"),
      file("unknown", "文档.png", "application/octet-stream"),
    ],
  };
  const user = userEvent.setup();
  render(<Reports />);
  const sheet = screen.getByRole("dialog", { name: "学生甲 · 第 1 周" });
  for (const [id, filename] of [
    ["pdf", "实验记录.pdf"],
    ["svg-mime", "图像.png"],
    ["svg-extension", "旧图.svg"],
    ["svg-with-raster-mime", "图表.SVG"],
    ["unknown", "文档.png"],
  ]) {
    const link = within(sheet).getByRole("link", {
      name: new RegExp(filename),
    });
    expect(link).toHaveAttribute(
      "href",
      `/api/attachments/${id}?workspace_id=1`,
    );
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noreferrer");
  }
  await user.click(
    within(sheet).getByRole("button", { name: "预览 旧图.BMP" }),
  );
  const lightbox = within(screen.getByRole("dialog", { name: "图片预览" }));
  expect(lightbox.getByRole("img", { name: "旧图.BMP" })).toBeVisible();
  expect(lightbox.getByText("2 / 2")).toBeVisible();
  await user.click(lightbox.getByRole("button", { name: "上一张" }));
  expect(lightbox.getByRole("img", { name: "结果.PNG" })).toBeVisible();
});

it("checks images per completed task and submits pasted and dropped images with the right rows", async () => {
  const user = userEvent.setup();
  const fetcher = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (path, init) => {
      if (path === "/api/reports/draft")
        return response({
          ...draft,
          task_progress: [
            { id: "a", title: "任务甲" },
            { id: "b", title: "任务乙" },
          ],
        });
      if (path === "/api/attachments") {
        const { filename, mime_type } = JSON.parse(init?.body as string);
        return response({ attachment: file(filename, filename, mime_type) });
      }
      return response({});
    });
  const view = render(<ReportEditor />);
  for (const i of [1, 2]) {
    await user.click(
      await screen.findByRole("combobox", { name: "任务 " + i + " 状态" }),
    );
    await user.click(screen.getByRole("option", { name: "已完成" }));
  }
  const first = screen.getByLabelText("任务 1 成果图片");
  const second = screen.getByLabelText("任务 2 成果图片");
  const note = screen.getByLabelText("任务 1 详细进展");
  await user.click(note);
  await user.paste("保留这段文字");
  fireEvent.drop(second, {
    dataTransfer: {
      files: [new File(["second"], "结果.jpg", { type: "image/jpeg" })],
    },
  });
  expect(screen.getAllByText("至少一张图片")).toHaveLength(1);
  expect(within(second).getByText("已添加 1 张")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "提交周报" }));
  expect(screen.getByRole("alert")).toHaveTextContent("第 1 行「任务甲」");
  expect(first).toHaveFocus();
  expect(fetcher).toHaveBeenCalledTimes(1);
  const image = new File(["first"], "截图", { type: "image/png" });
  fireEvent.paste(note, {
    clipboardData: { items: [{ kind: "file", getAsFile: () => image }] },
  });
  expect(note).toHaveValue("保留这段文字");
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.queryByText("至少一张图片")).not.toBeInTheDocument();
  await user.click(
    within(first).getByRole("button", { name: "移除 截图.png" }),
  );
  expect(within(first).getByText("至少一张图片")).toBeVisible();
  await user.click(within(first).getByText("Ctrl+V 粘贴图片"));
  expect(first).toHaveFocus();
  fireEvent.paste(first, { clipboardData: { files: [image] } });
  expect(within(first).getByText("已添加 1 张")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "返回周报" }));
  expect(drafts.size).toBe(1);
  view.unmount();
  workspace.go.mockClear();
  render(<ReportEditor />);
  expect(await screen.findByText("已恢复本浏览器的草稿")).toBeVisible();
  expect(screen.getByLabelText("任务 1 详细进展")).toHaveValue("保留这段文字");
  expect(screen.getAllByText("已添加 1 张")).toHaveLength(2);
  await user.click(screen.getByRole("button", { name: "提交周报" }));
  await waitFor(() => expect(workspace.go).toHaveBeenCalledWith("reports"));
  expect(drafts.size).toBe(0);
  const write = fetcher.mock.calls.find(
    ([path]) => path === "/api/records/reports",
  );
  expect(JSON.parse(write?.[1]?.body as string).task_progress).toMatchObject([
    { id: "a", images: [{ filename: "截图.png", mime_type: "image/png" }] },
    { id: "b", images: [{ filename: "结果.jpg", mime_type: "image/jpeg" }] },
  ]);
});

it("saves unfinished work on navigation and isolates drafts by account, workspace, period and task version", async () => {
  const user = userEvent.setup();
  const source = {
    ...draft,
    source_version: "v1",
    task_progress: [
      {
        id: "carry",
        title: "清理数据",
        source: "未完成结转",
        previous_progress: 50,
      },
    ],
  };
  vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
    response(source),
  );
  const view = render(<ReportEditor />);
  const progress = await screen.findByLabelText("任务 1 完成度");
  fireEvent.change(progress, { target: { value: "80" } });
  fireEvent.change(screen.getByLabelText("任务 1 详细进展"), {
    target: { value: "尚未完成" },
  });
  await screen.findByText("草稿已保存在本浏览器");
  fireEvent.change(screen.getByLabelText("下周任务 1"), {
    target: { value: "整理结果" },
  });
  view.unmount();
  const checkEmpty = async () => {
    const other = render(<ReportEditor />);
    expect(await screen.findByLabelText("任务 1 详细进展")).toHaveValue("");
    other.unmount();
  };
  workspace.user.id = 2;
  await checkEmpty();
  workspace.user.id = 1;
  setWorkspaceId(2);
  await checkEmpty();
  setWorkspaceId(1);
  source.week_start = "2026-12-14";
  await checkEmpty();
  source.week_start = draft.week_start;
  source.source_version = "v2";
  await checkEmpty();
  source.source_version = "v1";
  render(<ReportEditor />);
  expect(await screen.findByLabelText("任务 1 完成度")).toHaveValue(80);
  expect(screen.getByLabelText("任务 1 详细进展")).toHaveValue("尚未完成");
  expect(screen.getByLabelText("下周任务 1")).toHaveValue("整理结果");
  await user.click(screen.getByRole("button", { name: "返回" }));
  expect(workspace.go).toHaveBeenCalledWith("reports");
});

it("warns before leaving when the browser cannot save a draft", async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(response(draft));
  vi.mocked(storeDraft).mockRejectedValueOnce(new Error("quota"));
  const confirm = vi.spyOn(globalThis, "confirm").mockReturnValue(false);
  const user = userEvent.setup();
  render(<ReportEditor />);
  await user.type(await screen.findByLabelText("任务 1 名称"), "留在此页");
  await user.click(screen.getByRole("button", { name: "返回周报" }));
  expect(await screen.findByText(/草稿未能保存/)).toBeVisible();
  expect(confirm).toHaveBeenCalled();
  expect(workspace.go).not.toHaveBeenCalled();
  expect(screen.getByLabelText("任务 1 名称")).toHaveValue("留在此页");
});

it("previews saved and local task images in the editor and removes either independently", async () => {
  workspace.target = {
    ...report,
    task_progress: [
      {
        ...report.task_progress[0],
        status: "已完成",
        images: [file("saved", "已上传.png", "image/png")],
      },
    ],
  };
  vi.spyOn(globalThis, "fetch").mockResolvedValue(response(draft));
  const user = userEvent.setup();
  const { container } = render(<ReportEditor />);
  const saved = await screen.findByRole("button", { name: "预览 已上传.png" });
  expect(screen.getByText("已添加 1 张")).toBeVisible();
  expect(screen.queryByText("至少一张图片")).not.toBeInTheDocument();
  await user.upload(
    container.querySelector<HTMLInputElement>(
      '.report-task-table input[type="file"]',
    )!,
    new File(["image"], "刚添加.png", { type: "image/png" }),
  );
  await user.click(saved);
  let lightbox = within(screen.getByRole("dialog", { name: "图片预览" }));
  expect(lightbox.getByText("1 / 2")).toBeVisible();
  await user.click(lightbox.getByRole("button", { name: "下一张" }));
  expect(lightbox.getByRole("img", { name: "刚添加.png" })).toHaveAttribute(
    "src",
    "blob:test-preview",
  );
  expect(lightbox.getByRole("link", { name: "下载原图" })).toHaveAttribute(
    "download",
    "刚添加.png",
  );
  await user.keyboard("{Escape}");

  await user.click(screen.getByRole("button", { name: "预览 刚添加.png" }));
  lightbox = within(screen.getByRole("dialog", { name: "图片预览" }));
  expect(lightbox.getByText("2 / 2")).toBeVisible();
  await user.click(lightbox.getByRole("button", { name: "关闭窗口" }));
  await user.click(screen.getByRole("button", { name: "移除 已上传.png" }));
  expect(
    screen.queryByRole("dialog", { name: "图片预览" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "预览 已上传.png" }),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "移除 刚添加.png" }));
  expect(screen.getByText("至少一张图片")).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "预览 刚添加.png" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("dialog", { name: "图片预览" }),
  ).not.toBeInTheDocument();
});

it.each([
  ["teacher", []],
  ["student", ["admin"]],
] as const)(
  "lets a workspace manager (%s) save or reset the submission schedule",
  async (role, extraRoles) => {
    workspace.user.role = role;
    workspace.user.extra_roles = [...extraRoles];
    const override = {
      week_start: windowData.week_start,
      opens_at: windowData.opens_at,
      closes_at: "2026-12-14T16:00:00+08:00",
    };
    workspace.state.report_schedule = {
      ...windowData,
      ...override,
      override_active: true,
      config: {
        paused: false,
        pause_note: "",
        open_day: 6,
        open_time: "10:00",
        close_day: 7,
        close_time: "15:00",
        override,
      },
    };
    const settings = {
      paused: true,
      pause_note: pausedWindow.pause_note,
      open_day: 5,
      open_time: "09:00",
      close_day: 6,
      close_time: "22:00",
    };
    const updated = {
      ...pausedWindow,
      ...override,
      is_open: false,
      override_active: true,
      config: { ...settings, override },
    };
    const fetcher = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(response({ ok: true, report_schedule: updated }))
      .mockResolvedValueOnce(
        response({ ok: true, report_schedule: windowData }),
      );
    workspace.refresh
      .mockImplementationOnce(async () => {
        workspace.state.report_schedule = updated;
      })
      .mockImplementationOnce(async () => {
        workspace.state.report_schedule = windowData;
      });
    const user = userEvent.setup();
    const view = render(<Reports />);
    await user.click(screen.getByRole("button", { name: "调整提交时间" }));
    let dialog = within(screen.getByRole("dialog", { name: "调整提交时间" }));
    expect(dialog.getByRole("tab", { name: "每周与暂停" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await user.click(dialog.getByRole("switch", { name: "暂停周报提交" }));
    await user.type(
      dialog.getByLabelText("暂停原因（选填）"),
      pausedWindow.pause_note,
    );
    await user.click(dialog.getByRole("combobox", { name: "每周开放日" }));
    await user.click(screen.getByRole("option", { name: "周六" }));
    await user.click(dialog.getByRole("combobox", { name: "每周截止日" }));
    await user.click(screen.getByRole("option", { name: "周日" }));
    fireEvent.change(dialog.getByLabelText("开放时间"), {
      target: { value: "09:00" },
    });
    fireEvent.change(dialog.getByLabelText("截止时间"), {
      target: { value: "22:00" },
    });
    expect(dialog.getByText(/每周安排 周六 09:00 至 周日 22:00/)).toBeVisible();
    await user.click(dialog.getByRole("button", { name: "保存设置" }));
    await waitFor(() => expect(workspace.refresh).toHaveBeenCalledTimes(1));
    expect(fetcher).toHaveBeenNthCalledWith(
      1,
      "/api/report-schedule",
      expect.objectContaining({
        method: "PUT",
        headers: expect.objectContaining({ "X-Workspace-ID": "1" }),
        body: JSON.stringify(settings),
      }),
    );
    view.rerender(<Reports />);
    expect(screen.getByText("提交已暂停")).toHaveClass("status-orange");
    expect(screen.getByText(pausedWindow.pause_note)).toBeVisible();
    expect(screen.getByText("本期临时调整")).toBeVisible();
    expect(screen.getByText(customWindow.rule_label)).toBeVisible();

    await user.click(screen.getByRole("button", { name: "调整提交时间" }));
    dialog = within(screen.getByRole("dialog", { name: "调整提交时间" }));
    expect(dialog.getByRole("switch", { name: "暂停周报提交" })).toBeChecked();
    await user.click(dialog.getByRole("tab", { name: "临时延时" }));
    expect(
      dialog.getByRole("combobox", { name: "汇报周期" }),
    ).toHaveTextContent("第 2 周（2026-12-07 至 2026-12-13 · 提交已开放）");
    expect(dialog.getByLabelText("临时截止时间")).toHaveValue(
      "2026-12-14T16:00",
    );
    expect(dialog.getByRole("button", { name: "取消本次延时" })).toBeVisible();
    await user.click(dialog.getByRole("tab", { name: "每周与暂停" }));
    await user.click(dialog.getByRole("button", { name: "恢复默认" }));
    await waitFor(() => expect(workspace.refresh).toHaveBeenCalledTimes(2));
    expect(fetcher).toHaveBeenNthCalledWith(
      2,
      "/api/report-schedule",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ reset: true }),
      }),
    );
    view.rerender(<Reports />);
    expect(screen.getByText("提交已开放")).toBeVisible();
    expect(screen.queryByText(pausedWindow.pause_note)).not.toBeInTheDocument();
  },
);

it("shows the paused schedule to an ordinary student without manager actions", () => {
  workspace.state.report_schedule = pausedWindow;
  render(<Reports />);
  expect(screen.getByText("提交已暂停")).toHaveClass("status-orange");
  expect(screen.getByText(pausedWindow.pause_note)).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "调整提交时间" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "延时提交" }),
  ).not.toBeInTheDocument();
});

it.each([
  ["teacher", []],
  ["student", ["admin"]],
] as const)(
  "lets a %s reopen the just-closed week with a quick extension",
  async (role, extraRoles) => {
    workspace.user.role = role;
    workspace.user.extra_roles = [...extraRoles];
    workspace.state.report_schedule = afterCutoffWindow;
    const fetcher = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        response({ ok: true, report_schedule: reopenedWindow }),
      );
    workspace.refresh.mockImplementationOnce(async () => {
      workspace.state.report_schedule = reopenedWindow;
    });
    const user = userEvent.setup();
    const view = render(<Reports />);
    expect(screen.getByText("待开放")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "延时提交" }));
    const dialog = within(screen.getByRole("dialog", { name: "延时提交" }));
    expect(dialog.getByRole("tab", { name: "临时延时" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(
      dialog.getByRole("combobox", { name: "汇报周期" }),
    ).toHaveTextContent(
      "第 1 周（2026-11-30 至 2026-12-06 · 已截止，可延时补交）",
    );
    expect(dialog.getByLabelText("临时开放时间")).toHaveValue(
      "2026-12-06T10:00",
    );
    const deadline = dialog.getByLabelText("临时截止时间");
    expect(deadline).toHaveValue("2026-12-07T15:00");
    expect(deadline).toHaveAccessibleDescription(
      "最晚可延至 2026-12-13 09:59（下一期开放前）",
    );

    await user.click(dialog.getByRole("button", { name: "延至今晚 23:59" }));
    expect(deadline).toHaveValue("2026-12-07T23:59");
    await user.click(dialog.getByRole("button", { name: "+2 小时" }));
    expect(deadline).toHaveValue("2026-12-07T18:32");
    expect(
      dialog.getByText(
        "第 1 周（2026-11-30 至 2026-12-06） · 提交开放至 2026-12-07 18:32（北京时间）",
      ),
    ).toBeVisible();
    await user.click(dialog.getByRole("button", { name: "确认延时" }));
    await waitFor(() => expect(workspace.refresh).toHaveBeenCalledTimes(1));
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      "/api/report-schedule",
      expect.objectContaining({
        method: "PUT",
        headers: expect.objectContaining({ "X-Workspace-ID": "1" }),
        body: JSON.stringify({
          override: {
            week_start: "2026-11-30",
            opens_at: "2026-12-06T10:00+08:00",
            closes_at: "2026-12-07T18:32+08:00",
          },
        }),
      }),
    );
    view.rerender(<Reports />);
    expect(screen.getByText("提交已开放")).toBeVisible();
    expect(screen.getByText("本期临时调整")).toBeVisible();
    expect(screen.getByText(/提交时间 .*18:32/)).toBeVisible();
  },
);

it("disables quick deadlines outside the selected period's remaining extension time", async () => {
  workspace.user.role = "teacher";
  workspace.state.report_schedule = {
    ...afterCutoffWindow,
    server_now: "2026-12-12T23:59:30+08:00",
    override_targets: [
      { ...upcomingTarget, recommended: true },
      { ...closedTarget, recommended: false },
    ],
  };
  const user = userEvent.setup();
  render(<Reports />);
  await user.click(screen.getByRole("button", { name: "延时提交" }));
  const dialog = within(screen.getByRole("dialog", { name: "延时提交" }));
  const selector = dialog.getByRole("combobox", { name: "汇报周期" });
  expect(selector).toHaveTextContent(/第 2 周/);
  await user.click(selector);
  await user.click(
    screen.getByRole("option", { name: /第 1 周.*已截止，可延时补交/ }),
  );

  expect(dialog.getByRole("button", { name: "+24 小时" })).toBeDisabled();
  expect(dialog.getByRole("button", { name: "延至今晚 23:59" })).toBeDisabled();
  expect(dialog.getByRole("button", { name: "延至明日 15:00" })).toBeDisabled();
  await user.click(dialog.getByRole("button", { name: "+6 小时" }));
  expect(dialog.getByLabelText("临时截止时间")).toHaveValue("2026-12-13T05:59");
});

it("cancels an active extension on the selected week", async () => {
  workspace.user.role = "teacher";
  workspace.state.report_schedule = reopenedWindow;
  const fetcher = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(
      response({ ok: true, report_schedule: afterCutoffWindow }),
    );
  workspace.refresh.mockImplementationOnce(async () => {
    workspace.state.report_schedule = afterCutoffWindow;
  });
  const user = userEvent.setup();
  const view = render(<Reports />);
  await user.click(screen.getByRole("button", { name: "延时提交" }));
  const dialog = within(screen.getByRole("dialog", { name: "延时提交" }));
  expect(dialog.getByLabelText("临时截止时间")).toHaveValue("2026-12-07T18:32");
  await user.click(dialog.getByRole("button", { name: "取消本次延时" }));
  await waitFor(() => expect(workspace.refresh).toHaveBeenCalledTimes(1));
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(
    "/api/report-schedule",
    expect.objectContaining({
      method: "PUT",
      body: JSON.stringify({ override: null }),
    }),
  );
  view.rerender(<Reports />);
  expect(screen.getByText("待开放")).toBeVisible();
  expect(screen.queryByText("本期临时调整")).not.toBeInTheDocument();
});

it("can resume a paused workspace when confirming an extension", async () => {
  workspace.user.role = "teacher";
  workspace.state.report_schedule = { ...afterCutoffWindow, paused: true };
  const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(response({}));
  const user = userEvent.setup();
  render(<Reports />);
  await user.click(screen.getByRole("button", { name: "延时提交" }));
  const dialog = within(screen.getByRole("dialog", { name: "延时提交" }));
  expect(
    dialog.getByText("当前已暂停周报提交，恢复后学生才能补交。"),
  ).toBeVisible();
  const resume = dialog.getByRole("checkbox", {
    name: "保存时同时恢复周报提交",
  });
  expect(resume).not.toBeChecked();
  await user.click(resume);
  await user.click(dialog.getByRole("button", { name: "延至明日 15:00" }));
  await user.click(dialog.getByRole("button", { name: "确认延时" }));
  await waitFor(() => expect(workspace.refresh).toHaveBeenCalledTimes(1));
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(
    "/api/report-schedule",
    expect.objectContaining({
      method: "PUT",
      body: JSON.stringify({
        override: {
          week_start: "2026-11-30",
          opens_at: "2026-12-06T10:00+08:00",
          closes_at: "2026-12-08T15:00+08:00",
        },
        paused: false,
      }),
    }),
  );
});

it("loads and saves the selected upcoming week's times", async () => {
  workspace.user.role = "teacher";
  workspace.state.report_schedule = afterCutoffWindow;
  const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(response({}));
  const user = userEvent.setup();
  render(<Reports />);
  await user.click(screen.getByRole("button", { name: "延时提交" }));
  const dialog = within(screen.getByRole("dialog", { name: "延时提交" }));
  await user.click(dialog.getByRole("button", { name: "延至今晚 23:59" }));
  await user.click(dialog.getByRole("combobox", { name: "汇报周期" }));
  await user.click(
    screen.getByRole("option", {
      name: "第 2 周（2026-12-07 至 2026-12-13 · 待开放）",
    }),
  );

  const opening = dialog.getByLabelText("临时开放时间");
  const deadline = dialog.getByLabelText("临时截止时间");
  expect(opening).toHaveValue("2026-12-13T10:00");
  expect(deadline).toHaveValue("2026-12-14T15:00");
  await user.click(dialog.getByRole("button", { name: "+2 小时" }));
  expect(deadline).toHaveValue("2026-12-14T17:00");
  fireEvent.change(opening, { target: { value: "2026-12-13T11:30" } });
  fireEvent.change(deadline, { target: { value: "2026-12-14T17:20" } });
  await user.click(dialog.getByRole("button", { name: "确认延时" }));
  await waitFor(() => expect(workspace.refresh).toHaveBeenCalledTimes(1));
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(
    "/api/report-schedule",
    expect.objectContaining({
      method: "PUT",
      body: JSON.stringify({
        override: {
          week_start: "2026-12-07",
          opens_at: "2026-12-13T11:30+08:00",
          closes_at: "2026-12-14T17:20+08:00",
        },
      }),
    }),
  );
});

it("rejects saving an extension from a dialog opened in a different workspace", async () => {
  workspace.user.role = "teacher";
  workspace.state.report_schedule = afterCutoffWindow;
  const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(response({}));
  const user = userEvent.setup();
  render(<Reports />);
  await user.click(screen.getByRole("button", { name: "延时提交" }));
  await user.click(screen.getByRole("button", { name: "+2 小时" }));
  setWorkspaceId(2);
  await user.click(screen.getByRole("button", { name: "确认延时" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("工作空间已切换");
  expect(fetcher).not.toHaveBeenCalled();
});

it("disables regular submissions when paused even during the configured hours", async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    response({ ...draft, submission_window: pausedWindow }),
  );
  render(<ReportEditor />);
  expect(
    await screen.findByRole("button", { name: "提交已暂停" }),
  ).toBeDisabled();
  const sidebar = within(screen.getByRole("complementary"));
  expect(sidebar.getByText("提交已暂停")).toHaveClass("status-orange");
  expect(sidebar.getByText(pausedWindow.pause_note)).toBeVisible();
  expect(
    screen.getByText(`提交已暂停。 ${pausedWindow.pause_note}`),
  ).toBeVisible();
});

it("shows the customized weekly rule in the editor footer", async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    response({
      ...draft,
      submission_window: {
        ...customWindow,
        server_now: "2026-12-12T08:00:00+08:00",
      },
    }),
  );
  render(<ReportEditor />);
  expect(
    await screen.findByRole("button", { name: "未到提交时间" }),
  ).toBeDisabled();
  expect(
    screen.getByText(`${customWindow.rule_label}（北京时间）开放提交。`),
  ).toBeVisible();
});

it("keeps prior reports out of progress and opens the linked report on demand from feedback", async () => {
  workspace.user.role = "teacher";
  const current = {
    ...report,
    week: 3,
    week_start: "2026-12-14",
    source_report_id: "linked",
    status: "待批阅",
    comment: "",
  };
  const linked = {
    ...report,
    id: "linked",
    owner_id: null,
    _member_user_id: report.owner_id,
    week_end: "2026-12-06",
    status: "已批阅",
    task_progress: [
      {
        ...report.task_progress[0],
        title: "上周已验证模型",
        status: "进行中",
        progress: 60,
        continuation_note: "补充三折交叉验证",
      },
    ],
    summary: "对照实验有提升",
    next_tasks: [{ id: "plan", title: "增加外部验证" }],
    blocker: "需要更多样本",
    comment: "注意记录分层结果",
  };
  const newer = {
    ...report,
    id: "newer",
    week: 2,
    week_start: "2026-12-07",
    summary: "未关联的较近周报",
  };
  workspace.state.reports = [newer, current, linked];
  workspace.workbench.items = [
    {
      id: "review",
      record_id: current.id,
      report_action: "review",
      deadline: "2026-12-28T15:00:00+08:00",
    },
  ];
  workspace.target = { ...current, key: "report_review:" + current.id };

  const user = userEvent.setup();
  render(<Reports />);
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByText(/批阅截止：.*12\/28.*15:00.*下期周报/)).toBeVisible();
  expect(dialog.getByRole("tab", { name: "进展与计划" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(dialog.getByRole("heading", { name: "本周进展" })).toBeVisible();
  expect(dialog.queryByRole("region", { name: "上周周报" })).toBeNull();
  expect(dialog.queryByText("1. 上周已验证模型")).toBeNull();
  expect(dialog.queryByText("上周的下周计划")).toBeNull();
  expect(dialog.getByRole("heading", { name: "下周计划" })).toBeVisible();
  expect(dialog.getByRole("heading", { name: "问题与沟通" })).toBeVisible();
  await user.click(dialog.getByRole("tab", { name: "导师反馈" }));
  const reference = within(
    dialog.getByRole("complementary", { name: "上周周报参考" }),
  );
  expect(reference.getByText("1. 增加外部验证")).toBeVisible();
  expect(reference.getByText("注意记录分层结果")).toBeVisible();
  expect(reference.getByText("学生暂未回复")).toBeVisible();
  expect(dialog.getByRole("textbox", { name: "导师评语" })).toBeVisible();
  await user.click(reference.getByRole("button", { name: "查看上周完整周报" }));
  const previous = within(
    await screen.findByRole("region", { name: "上周周报" }),
  );
  expect(
    previous.getByText(/2026 年第 1 周.*2026-11-30 至 2026-12-06/),
  ).toBeVisible();
  for (const text of [
    "已批阅",
    "1. 上周已验证模型",
    "补充说明",
    "对照实验有提升",
    "上周的下周计划",
    "继续上周已验证模型",
    "补充三折交叉验证",
    "1. 增加外部验证",
    "上周问题与沟通",
    "需要更多样本",
    "上周导师评语",
    "注意记录分层结果",
  ]) {
    expect(previous.getByText(text)).toBeVisible();
  }
  expect(previous.queryByText("未关联的较近周报")).not.toBeInTheDocument();
});

it("shows last week's reply in both references and marks only that reply without submitting the draft", async () => {
  workspace.user.role = "teacher";
  const prior = {
    ...report,
    student_reply: "已按建议增加对照组",
    student_replied_at: "2026-12-08T02:00:00Z",
    teacher_seen_reply: false,
    status: "已批阅",
  };
  const current = {
    ...report,
    id: "current",
    week: 2,
    week_start: "2026-12-07",
    comment: "",
    status: "待批阅",
  };
  workspace.state.reports = [current, prior];
  workspace.target = current;
  const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(response({}));
  const user = userEvent.setup();
  const view = render(<Reports />);
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.queryByText(prior.student_reply)).toBeNull();
  await user.click(dialog.getByRole("tab", { name: "导师反馈" }));
  const reference = within(
    dialog.getByRole("complementary", { name: "上周周报参考" }),
  );
  expect(reference.getByText(prior.student_reply)).toBeVisible();
  expect(reference.getByText(/2026\/12\/8.*10:00/)).toBeVisible();
  const draft = dialog.getByRole("textbox", { name: "导师评语" });
  await user.type(draft, "本周暂未保存");
  await user.click(reference.getByRole("button", { name: "查看上周完整周报" }));
  const full = within(
    await screen.findByRole("dialog", { name: "学生甲 · 第 1 周周报" }),
  );
  expect(full.getByText(prior.student_reply)).toBeVisible();
  expect(full.getByText("1. 整理数据")).toBeVisible();
  await user.keyboard("{Escape}");
  await user.click(reference.getByRole("button", { name: "标为已读" }));
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher).toHaveBeenCalledWith(
    "/api/reports/report-a/reply-read",
    expect.objectContaining({ method: "POST" }),
  );
  workspace.state.reports = [current, { ...prior, teacher_seen_reply: true }];
  view.rerender(<Reports />);
  expect(reference.getByText("导师已读")).toBeVisible();
  expect(draft).toHaveValue("本周暂未保存");
});

it("filters unread replies, opens the current reply and clears the filtered list after reading", async () => {
  workspace.user.role = "teacher";
  const unread = {
    ...report,
    status: "已批阅",
    student_reply: "已补充数据",
    teacher_seen_reply: false,
  };
  const seen = {
    ...unread,
    id: "seen",
    owner_id: 2,
    member: "学生乙",
    teacher_seen_reply: true,
  };
  const pending = {
    ...report,
    id: "pending",
    owner_id: 3,
    member: "学生丙",
    status: "待批阅",
  };
  workspace.state.reports = [unread, seen, pending];
  const user = userEvent.setup();
  const view = render(<Reports />);
  expect(screen.getByText("有新回复")).toBeVisible();
  expect(screen.getByRole("button", { name: "查看详情" })).toBeVisible();
  expect(screen.getByRole("button", { name: "去批阅" })).toBeVisible();
  await user.click(screen.getByRole("tab", { name: /未读回复.*1/ }));
  expect(screen.queryByRole("button", { name: "查看详情" })).toBeNull();
  expect(screen.queryByRole("button", { name: "去批阅" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "查看回复" }));
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByRole("tab", { name: "导师反馈" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(dialog.getByRole("heading", { name: "学生回复" })).toHaveFocus();
  workspace.state.reports = [
    { ...unread, teacher_seen_reply: true },
    seen,
    pending,
  ];
  view.rerender(<Reports />);
  expect(dialog.getByText("导师已读")).toBeVisible();
  await user.click(dialog.getByRole("button", { name: "关闭" }));
  expect(await screen.findByRole("tab", { name: /未读回复.*0/ })).toBeVisible();
  expect(screen.getByText("暂无未读回复")).toBeVisible();
});

it("uses the closest earlier period and ignores same-name reports from other accounts", async () => {
  workspace.user.role = "teacher";
  const current = {
    ...report,
    week: 1,
    report_year: 2027,
    week_start: "2027-01-04",
    source_report_id: "different-user",
  };
  const previous = {
    ...report,
    id: "legacy",
    report_year: 0,
    week_start: "",
    week: 52,
    created_at: "2026-12-28T10:00:00+08:00",
    task_progress: [],
    summary: "同账号历史进展",
    next: "历史计划",
  };
  workspace.state.reports = [
    current,
    { ...previous, id: "older", week: 51, summary: "更早的历史进展" },
    {
      ...previous,
      id: "different-user",
      owner_id: 8,
      summary: "同名他人的进展",
    },
    {
      ...previous,
      id: "no-owner",
      owner_id: null,
      summary: "无账号的同名进展",
    },
    {
      ...current,
      id: "same-week",
      task_progress: [],
      summary: "同一周的另一份周报",
    },
    {
      ...current,
      id: "later",
      week_start: "2027-01-11",
      task_progress: [],
      summary: "后续周报",
    },
    previous,
  ];
  workspace.target = current;
  render(<Reports />);

  const comparison = await openPreviousReport();
  expect(comparison.getByText("2026 年第 52 周")).toBeVisible();
  expect(comparison.getByText(previous.summary)).toBeVisible();
  expect(comparison.getByText(previous.next)).toBeVisible();
});

it("omits the comparison and feedback shortcut when only a namesake has an older report", async () => {
  workspace.user.role = "teacher";
  workspace.target = report;
  workspace.state.reports = [
    report,
    { ...report, id: "same-name", owner_id: 8, week_start: "2026-11-23" },
  ];
  render(<Reports />);
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.queryByText(/上周周报/)).toBeNull();
  await userEvent.click(dialog.getByRole("tab", { name: "导师反馈" }));
  expect(dialog.queryByRole("button", { name: "查看上周完整周报" })).toBeNull();
});

it("uses submission times for name-only legacy reports with no comparable week", async () => {
  workspace.user.role = "teacher";
  const current = {
    ...report,
    owner_id: null,
    week: 0,
    week_start: "",
    created_at: "2026-12-14T03:30:00Z",
    submitted_at: "2026-12-14T04:00:00Z",
  };
  workspace.state.reports = [
    current,
    {
      ...current,
      id: "same-time",
      submitted_at: "2026-12-14T12:00:00+08:00",
      summary: "同一提交时间",
    },
    {
      ...current,
      id: "future",
      submitted_at: "2026-12-14T04:30:00Z",
      summary: "更晚提交",
    },
    {
      ...current,
      id: "chronological-previous",
      week: 2,
      submitted_at: "2026-12-14T11:45:00+08:00",
      task_progress: [],
      summary: "更早提交的历史进展",
    },
  ];
  workspace.target = current;
  render(<Reports />);
  const comparison = await openPreviousReport();
  expect(comparison.getByText("更早提交的历史进展")).toBeVisible();
});

it.each(["report_revision", "report_feedback"])(
  "opens the feedback tab from a %s workbench item",
  async (kind) => {
    workspace.state.reports = [report];
    workspace.target = { ...report, key: kind + ":" + report.id };
    render(<Reports />);
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByRole("tab", { name: "导师反馈" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(dialog.getByText(report.comment)).toBeVisible();
  },
);

it("lets teachers mark a student reply as read from the reply header", async () => {
  workspace.user.role = "teacher";
  const unread = {
    ...report,
    student_reply: "已补充实验结果",
    teacher_seen_reply: false,
  };
  workspace.state.reports = [unread];
  workspace.target = { ...unread, key: "report_feedback:" + report.id };
  const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(response({}));
  const user = userEvent.setup();
  const view = render(<Reports />);
  const dialog = within(await screen.findByRole("dialog"));
  const header = dialog
    .getByRole("heading", { name: "学生回复" })
    .closest("header")!;
  expect(header).not.toHaveTextContent(unread.student_reply);
  await user.click(within(header).getByRole("button", { name: "标为已读" }));
  expect(fetcher).toHaveBeenCalledWith(
    "/api/reports/report-a/reply-read",
    expect.objectContaining({ method: "POST" }),
  );
  expect(workspace.refresh).toHaveBeenCalled();

  workspace.state.reports = [{ ...unread, teacher_seen_reply: true }];
  view.rerender(<Reports />);
  expect(dialog.getByText("导师已读")).toBeVisible();
  expect(dialog.queryByRole("button", { name: "标为已读" })).toBeNull();
  expect(dialog.getByText(unread.student_reply)).toBeVisible();
});

it("keeps the teacher's read action out of the student view", async () => {
  workspace.target = {
    ...report,
    key: "report_feedback:" + report.id,
    student_reply: "已补充实验结果",
    teacher_seen_reply: false,
  };
  render(<Reports />);
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByRole("heading", { name: "学生回复" })).toBeVisible();
  expect(dialog.queryByRole("button", { name: "标为已读" })).toBeNull();
});

it("uses the command palette navigation target to open a fresh feedback form", async () => {
  workspace.user.role = "teacher";
  const second = {
    ...report,
    id: "report-b",
    member: "学生乙",
    comment: "乙的原评语",
  };
  workspace.target = report;
  workspace.state.reports = [report, second];
  const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(response({}));
  const user = userEvent.setup();
  const view = render(<Reports />);
  await user.click(screen.getByRole("tab", { name: "导师反馈" }));
  await user.clear(screen.getByRole("textbox", { name: "导师评语" }));
  await user.type(
    screen.getByRole("textbox", { name: "导师评语" }),
    "甲的未保存评语",
  );

  workspace.target = second;
  view.rerender(<Reports />);
  await screen.findByRole("heading", { name: /学生乙/ });
  await user.click(screen.getByRole("tab", { name: "导师反馈" }));
  expect(screen.getByRole("textbox", { name: "导师评语" })).toHaveValue(
    "乙的原评语",
  );
  await user.click(screen.getByRole("button", { name: "保存评语" }));
  expect(fetcher).toHaveBeenCalledWith(
    "/api/records/reports/report-b",
    expect.objectContaining({
      method: "PUT",
      body: expect.stringContaining("乙的原评语"),
    }),
  );
});

it("saves then resubmits a requested revision while regular submissions are paused", async () => {
  workspace.target = report;
  const fetcher = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (path) =>
      response(
        path === "/api/reports/draft"
          ? { ...draft, submission_window: pausedWindow }
          : {},
      ),
    );
  const user = userEvent.setup();
  render(<ReportEditor />);
  await screen.findByRole("textbox", { name: "任务 1 名称" });
  await user.click(screen.getByRole("button", { name: "提交修改" }));

  await waitFor(() => expect(workspace.go).toHaveBeenCalledWith("reports"));
  const writes = fetcher.mock.calls.filter(
    ([, init]) => init?.method !== "GET",
  );
  expect(writes).toEqual([
    [
      "/api/records/reports/report-a",
      expect.objectContaining({
        method: "PUT",
        body: expect.stringContaining('"week_start":"2026-11-30"'),
      }),
    ],
    [
      "/api/reports/report-a/resubmit",
      expect.objectContaining({ method: "POST", body: "{}" }),
    ],
  ]);
});

it("retries a failed resubmission without sending the committed edits again", async () => {
  workspace.target = report;
  const failed = {
    ok: false,
    status: 503,
    json: async () => ({ error: "服务暂时不可用" }),
  } as Response;
  let resubmits = 0;
  const fetcher = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (path) => {
      if (path === "/api/reports/draft") return response(draft);
      if (path === "/api/reports/report-a/resubmit" && ++resubmits === 1)
        return failed;
      return response({});
    });
  const user = userEvent.setup();
  render(<ReportEditor />);
  await user.click(await screen.findByRole("button", { name: "提交修改" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("修改已保存");
  await user.click(screen.getByRole("button", { name: "重试提交修改" }));
  expect(
    fetcher.mock.calls.filter(([, options]) => options?.method === "PUT"),
  ).toHaveLength(1);
  expect(resubmits).toBe(2);
  expect(workspace.go).toHaveBeenCalledWith("reports");
});

it("disambiguates identical report names using the recorded owner identity", async () => {
  workspace.user.role = "teacher";
  workspace.state.reports = [
    { ...report, member: "同名同学", owner_id: 19, summary: "第一个人的报告" },
    {
      ...report,
      id: "report-b",
      member: "同名同学",
      owner_id: null,
      _member_user_id: 27,
      summary: "第二个人的报告",
    },
  ];
  const user = userEvent.setup();
  render(<Reports />);
  await user.click(screen.getByRole("combobox", { name: "汇报成员" }));
  await user.click(screen.getByRole("option", { name: "同名同学（账号 27）" }));
  expect(screen.getByText("第一个人的报告")).toBeVisible();
  expect(screen.getByText("第二个人的报告")).toBeVisible();

  const query = screen.getByRole("button", { name: "查询" });
  expect(query).toHaveAttribute("type", "submit");
  query.focus();
  await user.keyboard("{Enter}");
  expect(screen.getByText("第二个人的报告")).toBeVisible();
  expect(screen.queryByText("第一个人的报告")).not.toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "重置" }));
  expect(screen.getByRole("combobox", { name: "汇报成员" })).toHaveTextContent(
    "全部成员",
  );
  expect(screen.getByText("第一个人的报告")).toBeVisible();
  expect(screen.getByText("第二个人的报告")).toBeVisible();
});

it("lists distinct weeks by most recent reporting period across years", async () => {
  workspace.state.reports = [
    {
      ...report,
      id: "older",
      week: 9,
      week_start: "2027-03-01",
      report_year: 2027,
    },
    {
      ...report,
      id: "latest",
      week: 1,
      week_start: "2028-01-03",
      report_year: 2028,
    },
    {
      ...report,
      id: "previous",
      week: 10,
      week_start: "2027-03-08",
      report_year: 2027,
    },
    {
      ...report,
      id: "second",
      week: 2,
      week_start: "2027-01-11",
      report_year: 2027,
    },
    report,
  ];
  const user = userEvent.setup();
  render(<Reports />);
  await user.click(screen.getByRole("combobox", { name: "周次" }));
  expect(screen.getAllByRole("option").map((item) => item.textContent)).toEqual(
    ["全部周次", "第 1 周", "第 10 周", "第 9 周", "第 2 周"],
  );
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("combobox", { name: "年份" }));
  await user.click(screen.getByRole("option", { name: "2027" }));
  await user.click(screen.getByRole("combobox", { name: "周次" }));
  expect(screen.getAllByRole("option").map((item) => item.textContent)).toEqual(
    ["全部周次", "第 10 周", "第 9 周", "第 2 周"],
  );
  await user.click(screen.getByRole("option", { name: "第 10 周" }));
  await user.click(screen.getByRole("combobox", { name: "年份" }));
  await user.click(screen.getByRole("option", { name: "2028" }));
  expect(screen.getByRole("combobox", { name: "周次" })).toHaveTextContent(
    "全部周次",
  );
});

it("applies the selected subgroup, year, and week together", async () => {
  const selected = {
    ...report,
    _member_group: "医学视觉组",
    summary: "本周实验结果",
  };
  workspace.user.role = "teacher";
  workspace.state.reports = [
    selected,
    {
      ...selected,
      id: "other-group",
      _member_group: "算法组",
      summary: "其他小组结果",
    },
    {
      ...selected,
      id: "other-year",
      report_year: 2027,
      summary: "其他年份结果",
    },
    { ...selected, id: "other-week", week: 2, summary: "其他周次结果" },
  ];
  const user = userEvent.setup();
  render(<Reports />);

  for (const [name, option] of [
    ["所属小组", "医学视觉组"],
    ["年份", "2026"],
    ["周次", "第 1 周"],
  ]) {
    await user.click(screen.getByRole("combobox", { name }));
    await user.click(screen.getByRole("option", { name: option }));
  }
  expect(screen.getAllByText(/结果$/)).toHaveLength(4);
  await user.click(screen.getByRole("button", { name: "查询" }));
  expect(screen.getByText(selected.summary)).toBeVisible();
  expect(screen.queryByText(/其他.*结果$/)).not.toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "重置" }));
  expect(screen.getByRole("combobox", { name: "所属小组" })).toHaveTextContent(
    "全部小组",
  );
  expect(screen.getByRole("combobox", { name: "年份" })).toHaveTextContent(
    "全部年份",
  );
  expect(screen.getByRole("combobox", { name: "周次" })).toHaveTextContent(
    "全部周次",
  );
  expect(screen.getAllByText(/结果$/)).toHaveLength(4);
});

it("pins report uploads and aborts the write when the workspace changes mid-save", async () => {
  const user = userEvent.setup();
  let finishUpload: (result: Response) => void = () => {};
  const uploadResponse = new Promise<Response>((resolve) => {
    finishUpload = resolve;
  });
  const fetcher = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (path) => {
      if (path === "/api/reports/draft") return response(draft);
      if (path === "/api/attachments") return uploadResponse;
      return response({});
    });
  const { container } = render(<ReportEditor />);
  await user.type(
    await screen.findByRole("textbox", { name: "任务 1 名称" }),
    "分析",
  );
  await user.click(screen.getByRole("combobox", { name: "任务 1 状态" }));
  await user.click(screen.getByRole("option", { name: "未开始" }));
  const input =
    container.querySelectorAll<HTMLInputElement>('input[type="file"]')[1];
  await user.upload(
    input,
    new File(["note"], "note.txt", { type: "text/plain" }),
  );
  await user.click(screen.getByRole("button", { name: "提交周报" }));
  await waitFor(() =>
    expect(fetcher).toHaveBeenCalledWith(
      "/api/attachments",
      expect.objectContaining({
        headers: expect.objectContaining({ "X-Workspace-ID": "1" }),
      }),
    ),
  );

  setWorkspaceId(2);
  finishUpload(response({ attachment: { id: "proof", filename: "note.txt" } }));
  expect(await screen.findByRole("alert")).toHaveTextContent("工作空间已切换");
  expect(fetcher.mock.calls.map(([path]) => path)).not.toContain(
    "/api/records/reports",
  );
  expect(workspace.go).not.toHaveBeenCalled();
});

it("keeps the weekly draft editable while overdue and opens the missing month", async () => {
  const user = userEvent.setup();
  vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
    response({ ...draft, monthly_due: ["2026-12"] }),
  );
  render(<ReportEditor />);
  await user.type(await screen.findByLabelText("任务 1 名称"), "保留草稿");
  expect(screen.getByRole("button", { name: "待补月度确认" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "补确认 2026-12" }));
  expect(workspace.go).toHaveBeenCalledWith(
    "outputs",
    expect.objectContaining({ monthly: "2026-12", fromReport: true }),
  );
  expect(drafts.size).toBe(1);
});

it("previews weekly compute once, preserves edits on refresh and submits offline", async () => {
  let calls = 0;
  const fetcher = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (path) => {
      if (path === "/api/reports/draft")
        return response({
          ...draft,
          compute_weekly: true,
          task_progress: [
            {
              id: "t",
              title: "验证",
              source: "未完成结转",
              previous_progress: 30,
            },
          ],
        });
      if (
        path === "/api/reports/compute-weekly?week_start=2026-12-07&after=9"
      ) {
        if (calls === 2) throw new Error("page two offline");
        return response({
          card_hours: calls,
          next_after: calls === 1 ? "503" : "504",
          runs: [
            { id: "501", status: calls === 1 ? "运行中" : "成功" },
            ...(calls === 1 ? [{ id: "502", status: "失败" }] : []),
            { id: calls === 1 ? "503" : "504", status: "中断" },
          ],
        });
      }
      if (String(path).includes("&after=")) throw new Error("unread page");
      if (path === "/api/reports/compute-weekly?week_start=2026-12-07") {
        calls++;
        if (calls === 4) throw new Error("offline");
        return response({
          card_hours: calls,
          next_after: "9",
          runs: [
            { id: "8", status: "成功" },
            { id: "8", status: "成功" },
            { id: "9", status: "失败" },
          ],
        });
      }
      return response({});
    });
  render(<ReportEditor />);
  fireEvent.change(await screen.findByDisplayValue("训练 #8 · 成功"), {
    target: { value: "训练 #8 · 完成对照" },
  });
  fireEvent.change(screen.getByLabelText("其他补充说明（选填）"), {
    target: { value: "手写进展" },
  });
  fireEvent.click(screen.getByLabelText("包含训练 #9"));
  fireEvent.change(screen.getByLabelText("其他补充说明（选填）"), {
    target: { value: "长".repeat(5970) },
  });
  fireEvent.click(screen.getByText("加载更多训练"));
  await screen.findByDisplayValue("训练 #501 · 运行中");
  expect(screen.getByLabelText("包含训练 #501")).not.toBeChecked();
  fireEvent.change(screen.getByLabelText("训练 #503"), {
    target: { value: "第二页手写记录" },
  });
  fireEvent.change(screen.getByLabelText("其他补充说明（选填）"), {
    target: { value: "手写进展" },
  });
  fireEvent.click(screen.getByText("刷新算力摘要"));
  await screen.findByText(/算力摘要暂不可用/);
  expect(screen.getByDisplayValue("本周用量 · 1.00 卡时")).toBeVisible();
  expect(screen.getByDisplayValue("训练 #502 · 失败")).toBeVisible();
  fireEvent.click(screen.getByText("刷新算力摘要"));
  await screen.findByDisplayValue("训练 #501 · 成功");
  expect(screen.getByDisplayValue("本周用量 · 3.00 卡时")).toBeVisible();
  expect(screen.getByLabelText("包含训练 #501")).not.toBeChecked();
  expect(screen.queryByLabelText("训练 #502")).toBeNull();
  expect(screen.getByDisplayValue("第二页手写记录")).toBeVisible();
  expect(screen.getByDisplayValue("训练 #504 · 中断")).toBeVisible();
  fireEvent.click(screen.getByLabelText("包含训练 #504"));
  expect(screen.getByText("加载更多训练")).toBeVisible();
  fireEvent.click(screen.getByText("刷新算力摘要"));
  await screen.findByText(/算力摘要暂不可用/);
  fireEvent.change(screen.getByLabelText("下周任务 1"), {
    target: { value: "论文" },
  });
  fireEvent.click(screen.getByRole("button", { name: "提交周报" }));
  await waitFor(() => expect(workspace.go).toHaveBeenCalledWith("reports"));
  const write = fetcher.mock.calls.find(
    ([path]) => path === "/api/records/reports",
  );
  expect(JSON.parse(write?.[1]?.body as string).summary).toBe(
    "手写进展\n\n本周用量 · 3.00 卡时\n训练 #8 · 完成对照",
  );
});
