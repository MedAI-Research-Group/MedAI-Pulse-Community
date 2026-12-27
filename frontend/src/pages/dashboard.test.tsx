import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import type { ReportingWindow } from "@/lib/types";
import { Dashboard } from "./dashboard";

const workspace = {
  user: { id: 1, name: "老师", role: "teacher" },
  state: {
    reports: [],
    members: [],
    projects: [],
    events: [],
    report_schedule: undefined as ReportingWindow | undefined,
    outputs: [
      { id: "annual", year: 2027 },
      { id: "older", year: 2026 },
      { id: "missing" },
      { id: "blank", year: " " },
      { id: "null", year: null },
    ],
    dashboard_stats: { year: 2027, outputs_this_year: 1, weeks: [] },
  },
  workbench: { items: [], counts: {} },
  go: vi.fn(),
};

vi.mock("@/lib/workspace", () => ({ useWorkspace: () => workspace }));
vi.mock("recharts", async (original) => ({
  ...(await original<typeof import("recharts")>()),
  ResponsiveContainer: () => null,
}));

it("discloses missing output years alongside the annual total", () => {
  render(<Dashboard />);
  expect(screen.getByText("1 项 2027 年度成果 · 3 项未填年份")).toBeVisible();
});

it("opens the missing-student roster, counts revisions as submitted and filters by subgroup and reporting period", async () => {
  const user = userEvent.setup();
  const state = workspace.state;
  const original = { ...state };
  Object.assign(state, {
    reports: [
      {
        id: "a",
        member: "学生甲",
        owner_id: 1,
        week_start: "2026-12-07",
        revision_requested: true,
      },
      {
        id: "b",
        member: "学生乙",
        _member_user_id: 2,
        week_start: "2026-11-30",
      },
    ],
    dashboard_stats: {
      ...state.dashboard_stats,
      report_periods: [
        {
          week_start: "2026-12-07",
          report_year: 2026,
          week: 2,
          closes_at: "2026-12-14T15:00:00+08:00",
        },
        {
          week_start: "2026-11-30",
          report_year: 2026,
          week: 1,
          closes_at: "2026-12-07T15:00:00+08:00",
        },
      ],
      report_roster: [
        { id: 1, name: "学生甲", group: "一组" },
        { id: 2, name: "学生乙", group: "一组" },
        {
          id: 3,
          name: "学生丙",
          group: "二组",
          since: "2026-12-08T10:00:00+08:00",
        },
      ],
    },
  });
  try {
    workspace.user.role = "teacher";
    render(<Dashboard />);
    const card = screen.getByRole("button", { name: /本周未提交周报/ });
    expect(card).toHaveTextContent("第 2 周 · 应交 3 · 已交 1");
    await user.click(card);
    const dialog = within(
      screen.getByRole("dialog", { name: "未提交周报名单" }),
    );
    expect(dialog.getByText("未交 2 人")).toBeVisible();
    expect(dialog.queryByText("学生甲")).not.toBeInTheDocument();
    expect(dialog.getByText("学生乙")).toBeVisible();
    expect(dialog.getByText("学生丙")).toBeVisible();
    await user.click(dialog.getByRole("combobox", { name: "所属小组" }));
    await user.click(screen.getByRole("option", { name: "一组" }));
    expect(dialog.queryByText("学生丙")).not.toBeInTheDocument();
    expect(dialog.getByText("未交 1 人")).toBeVisible();
    await user.click(dialog.getByRole("combobox", { name: "周报周次" }));
    await user.click(screen.getByRole("option", { name: /第 1 周/ }));
    expect(dialog.getByText("学生甲")).toBeVisible();
    expect(dialog.queryByText("学生乙")).not.toBeInTheDocument();
  } finally {
    Object.assign(state, original);
  }
});

it("shows a student's pause notice and the active workspace's configured dates on resume", () => {
  workspace.user.role = "student";
  const schedule = {
    week: 1,
    report_year: 2026,
    week_start: "2026-11-30",
    week_end: "2026-12-06",
    opens_at: "2026-12-06T10:00:00+08:00",
    closes_at: "2026-12-08T18:00:00+08:00",
    server_now: "2026-12-06T12:00:00+08:00",
    is_open: false,
    numbering: "medai-annual-v1",
    is_custom: true,
    paused: true,
    pause_note: "组会延期",
  };
  workspace.state.report_schedule = schedule;
  const { rerender } = render(<Dashboard />);
  expect(screen.queryByText("本周未提交周报")).not.toBeInTheDocument();
  expect(screen.getByText("提交已暂停")).toHaveClass("status-orange");
  expect(screen.getByText("组会延期")).toBeVisible();

  workspace.state.report_schedule = {
    ...schedule,
    paused: false,
    is_open: true,
  };
  rerender(<Dashboard />);
  expect(screen.queryByText("提交已暂停")).not.toBeInTheDocument();
  expect(screen.queryByText("组会延期")).not.toBeInTheDocument();
  expect(screen.getByText(/12\/6.*10:00.*12\/8.*18:00/)).toBeVisible();
});
