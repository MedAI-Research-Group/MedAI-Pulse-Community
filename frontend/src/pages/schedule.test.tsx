import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { api, download } from "@/lib/api";
import type { Entity } from "@/lib/types";
import { SchedulePage } from "./schedule";

const workspace = {
  user: { role: "teacher", id: 1 },
  state: {
    events: [] as Entity[],
    members: [],
    accounts: [
      { role: "student", id: 2, name: "学生甲", username: "jia", active: true },
    ],
  },
  refresh: vi.fn(),
  search: "",
};
vi.mock("@/lib/workspace", () => ({ useWorkspace: () => workspace }));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  api: vi.fn(),
  download: vi.fn(),
}));
const base = {
  id: "m1",
  title: "讨论模型",
  type: "appointment",
  status: "待确认",
  date: "2099-06-03",
  time: "15:00",
  duration: 45,
  participants: "学生甲",
  note: "请讨论实验结果",
  _version: "v1",
};
const button = (name: string) => screen.findByRole("button", { name });
const mutations = () =>
  vi
    .mocked(api)
    .mock.calls.filter((c) => c[0] === "/schedule")
    .map((c) => c[1]);
beforeEach(() => {
  workspace.user.role = "teacher";
  workspace.state.events = [base];
  workspace.refresh.mockReset();
  vi.mocked(api)
    .mockReset()
    .mockImplementation(async (path) => {
      if (path === "/tencent-meetings") return { events: [] };
      if (path.startsWith("/schedule/manual/"))
        return workspace.state.events.find((i) => path.endsWith(i.id));
      return { ok: true };
    });
});

it("filters visible Tencent meetings by classification and saves corrections separately from sharing", async () => {
  const user = userEvent.setup();
  const item = {
    ...base,
    id: "tm_test",
    type: "组会",
    status: "已完成",
    title: "实验周会",
    mine: true,
    audience: "仅自己",
    meeting_group: "sub:医学视觉组",
    _version: 4,
  };
  vi.mocked(api).mockImplementation(async (path) => {
    if (path === "/tencent-meetings")
      return {
        events: [
          item,
          { ...item, id: "tm_other", title: "全体例会", meeting_group: "all" },
        ],
      };
    if (path === "/tencent-meetings/tm_test") return item;
    return { ok: true };
  });
  render(<SchedulePage />);
  await screen.findByText("实验周会");
  const filter = screen.getByRole("combobox", { name: "腾讯组会分类" });
  await user.click(filter);
  await user.click(await screen.findByRole("option", { name: "全体组会" }));
  expect(screen.getAllByRole("article")).toHaveLength(1);
  expect(screen.getByText("全体例会")).toBeVisible();
  await user.click(filter);
  await user.click(await screen.findByRole("option", { name: "医学视觉组" }));
  expect(screen.getAllByRole("article")).toHaveLength(1);
  expect(screen.getByText("仅自己可见")).toBeVisible();
  await user.click(await button("更多操作"));
  await user.click(
    await screen.findByRole("menuitem", { name: "调整组会分类" }),
  );
  await user.click(await screen.findByRole("combobox", { name: "组会分类" }));
  await user.click(await screen.findByRole("option", { name: "全体组会" }));
  await user.click(await button("保存"));
  expect(api).toHaveBeenCalledWith(
    "/tencent-meetings/classify",
    { id: item.id, version: 4, group_override: "all" },
    "POST",
    expect.anything(),
  );
  await user.click(await button("重置"));
  expect(screen.getAllByRole("article")).toHaveLength(3);
});

it("requires confirmation on the latest application and keeps stale submissions visible", async () => {
  const user = userEvent.setup();
  render(<SchedulePage />);
  await user.click(await button("同意"));
  expect(await screen.findByText(base.note)).toBeVisible();
  expect(mutations()).toHaveLength(0);
  vi.mocked(api).mockRejectedValueOnce(new Error("日程已有变化"));
  await user.click(await button("确认同意预约"));
  expect(await screen.findByRole("alert")).toHaveTextContent("日程已有变化");
  expect(mutations()[0]).toMatchObject({
    id: base.id,
    version: "v1",
    action: "approve",
  });
  await user.click(await button("刷新"));
  await user.click(await button("确认同意预约"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(workspace.refresh).toHaveBeenCalled();
});

it("books the selected opening without exposing any approval controls", async () => {
  workspace.user.role = "student";
  workspace.state.events = [
    { ...base, type: "开放预约", status: "可预约", location: "A楼" },
  ];
  const user = userEvent.setup();
  render(<SchedulePage />);
  expect(screen.queryByText("同意")).toBeNull();
  await user.click(await button("立即预约"));
  const title = await screen.findByLabelText("日程主题");
  expect(title).toHaveValue("");
  expect(screen.getByLabelText("开始时间")).toBeDisabled();
  expect(screen.getByLabelText("地点 / 会议链接")).toHaveValue("A楼");
  await user.type(title, "讨论基线");
  await user.dblClick(await button("提交预约"));
  await waitFor(() => expect(mutations()).toHaveLength(1));
  expect(mutations()[0]).toMatchObject({
    action: "create",
    type: "appointment",
    slot_id: "m1",
    slot_version: "v1",
    title: "讨论基线",
    duration: 45,
  });
});

it("filters by status and participant and only links valid confirmed online meetings", async () => {
  workspace.state.events = [
    base,
    {
      ...base,
      id: "m2",
      status: "已确认",
      location: "https://meeting.tencent.com/example",
    },
    { ...base, id: "m3", status: "已确认", location: "腾讯会议" },
  ];
  const user = userEvent.setup();
  render(<SchedulePage />);
  expect(screen.getAllByRole("link", { name: "进入会议" })).toHaveLength(1);
  await user.click(screen.getByRole("button", { name: /即将开始.*2/ }));
  expect(screen.getAllByRole("article")).toHaveLength(2);
  await user.type(screen.getByRole("searchbox"), "学生乙{Enter}");
  expect(screen.getByText("暂无匹配日程")).toBeVisible();
  await user.click(await button("重置"));
  expect(screen.getAllByRole("article")).toHaveLength(3);
});

it("loads notes on demand for downloads and assigns editable meeting points", async () => {
  const user = userEvent.setup();
  workspace.state.events = [
    {
      ...base,
      type: "组会",
      status: "已完成",
      _has_note: true,
      supplement: "补充结论",
      related: [
        { id: "t1", owner: "学生甲", title: "原任务", completed: true },
      ],
    },
  ];
  render(<SchedulePage />);
  await user.click(await button("查看纪要"));
  expect(await screen.findByText("原任务")).toBeVisible();
  await user.click(await button("下载纪要"));
  await waitFor(() =>
    expect(download).toHaveBeenCalledWith(
      expect.stringContaining("讨论模型"),
      expect.stringContaining("手动补充纪要\n\n补充结论"),
      expect.stringContaining("utf-8"),
    ),
  );
  await user.click(await button("创建待办"));
  await user.click(screen.getByText(/查看纪要 ·/));
  await user.click(await button("补充结论"));
  expect(screen.getByLabelText("任务内容")).toHaveValue("补充结论");
  await user.click(screen.getByRole("combobox", { name: "负责人" }));
  await user.click(screen.getByRole("option", { name: /学生甲/ }));
  await user.click(await button("再加一项"));
  await user.type(screen.getAllByLabelText("任务内容")[1], "核对图表");
  await user.click(screen.getAllByRole("combobox", { name: "负责人" })[1]);
  await user.click(screen.getByRole("option", { name: /学生甲/ }));
  expect(mutations()).toHaveLength(0);
  await user.click(await button("分配待办"));
  expect(mutations()[0]).toMatchObject({
    action: "assign",
    tasks: [
      { assignee_id: 2, title: "补充结论" },
      { assignee_id: 2, title: "核对图表" },
    ],
  });
});

it("prepares an independent meeting one week later and allows keyboard cancellation", async () => {
  const user = userEvent.setup();
  workspace.state.events = [
    {
      ...base,
      type: "组会",
      status: "已完成",
      attachments: [{ id: "a", filename: "附件.txt" }],
    },
  ];
  render(<SchedulePage />);
  await user.click(await button("更多操作"));
  await user.click(await screen.findByRole("menuitem", { name: "再次召开" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(await dialog.findByLabelText("日期")).toHaveValue("2099-06-10");
  expect(dialog.getByLabelText("日程主题")).toHaveValue(base.title);
  expect(dialog.getByLabelText("讨论主题与备注")).toHaveValue("");
  expect(dialog.queryByText("附件.txt")).toBeNull();
  await user.keyboard("{Escape}");
  expect(mutations()).toHaveLength(0);
});
