import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { api, APIError, download } from "@/lib/api";
import { Outputs } from "./outputs";

const paper = {
  id: "paper",
  type: "论文",
  title: "表格导入的论文",
  responsible: "原负责人姓名",
  owner_id: 10,
  stage: "撰写",
  next_action: "补充数据",
  deadline: "2027-03-10",
  _can_edit: true,
};
const dataset = {
  ...paper,
  id: "dataset",
  type: "数据集",
  title: "外部验证数据集",
  group: "医学视觉组",
  stage: "进行中",
  year: 2027,
};
const workspace = {
  user: { id: 1, name: "教师", role: "teacher" },
  state: {
    outputs: [paper],
    output_workflows: {
      论文: {
        stages: ["撰写", "已投稿", "返修"],
        fields: [],
        authors_label: "作者",
      },
    },
    output_completed_stages: ["发表", "授权", "登记完成", "已完成", "已结束"],
    output_member_groups: { paper: "医学视觉组" },
    member_group_options: ["医学视觉组"],
  },
  search: "",
  refresh: vi.fn(async () => {}),
};
vi.mock("@/lib/workspace", () => ({ useWorkspace: () => workspace }));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  api: vi.fn(),
  download: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api).mockResolvedValue({ id: paper.id });
  workspace.state.outputs = [paper];
  workspace.search = "";
});

function expectStat(label: string, count: number, note?: string) {
  const card = screen
    .getAllByRole("article")
    .find((article) => within(article).queryByText(label));
  expect(card).toBeDefined();
  expect(within(card!).getByText(String(count))).toBeVisible();
  if (note) expect(within(card!).getByText(note)).toBeVisible();
}

it("uses applied output filters for statistics, list, and export", async () => {
  workspace.state.outputs = [
    paper,
    { ...paper, id: "patent", type: "专利", stage: "授权", title: "校验专利" },
    {
      ...paper,
      id: "software",
      type: "软著",
      stage: "登记完成",
      title: "实验软件",
    },
    dataset,
  ];
  const user = userEvent.setup();
  render(<Outputs />);
  const tabs = within(screen.getByRole("tablist"));
  const expectTabs = () => {
    for (const name of ["全部 4", "论文 1", "专利 1", "软著 1", "数据集 1"]) {
      expect(tabs.getByRole("tab", { name })).toBeVisible();
    }
  };
  expectTabs();
  expectStat("成果总数", 4, "论文 · 专利 · 软著 · 其他 1");
  expectStat("论文", 1);
  expectStat("专利与软著", 2, "专利 1 · 软著 1");
  expectStat("正在推进", 2, "已完成 / 已结束 2 项");
  expect(screen.getByText("4 项成果")).toBeVisible();

  await user.click(screen.getByRole("combobox", { name: "当前阶段" }));
  await user.click(screen.getByRole("option", { name: "授权" }));
  expectStat("成果总数", 4);
  expect(screen.getByRole("button", { name: paper.title })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "导出" }));
  const unfilteredExport = vi.mocked(download).mock.lastCall![1];
  expect(JSON.parse(unfilteredExport)).toHaveLength(4);

  await user.click(screen.getByRole("button", { name: "查询" }));
  expectTabs();
  expectStat("当前筛选成果", 1, "全空间共 4 项");
  expectStat("论文", 0);
  expectStat("专利与软著", 1, "专利 1 · 软著 0");
  expectStat("正在推进", 0, "已完成 / 已结束 1 项");
  expect(
    screen.queryByRole("button", { name: paper.title }),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "导出" }));
  expect(JSON.parse(vi.mocked(download).mock.lastCall![1])).toEqual([
    expect.objectContaining({ id: "patent" }),
  ]);

  await user.click(tabs.getByRole("tab", { name: "数据集 1" }));
  expect(screen.getByRole("combobox", { name: "成果类型" })).toHaveTextContent(
    "数据集",
  );
  expect(screen.getByRole("combobox", { name: "当前阶段" })).toHaveTextContent(
    "全部阶段",
  );
  expect(screen.getByRole("button", { name: dataset.title })).toBeVisible();
  expect(screen.getByText("显示 1 / 4 项成果")).toBeVisible();
  expectStat("当前筛选成果", 1, "全空间共 4 项 · 含其他类型 1 项");
  expectStat("专利与软著", 0, "专利 0 · 软著 0");
  expectStat("正在推进", 1, "已完成 / 已结束 0 项");

  await user.click(tabs.getByRole("tab", { name: "全部 4" }));
  expect(
    tabs.getByRole("tab", { name: "全部 4", selected: true }),
  ).toBeVisible();
  expectStat("成果总数", 4, "论文 · 专利 · 软著 · 其他 1");
  expect(screen.getByText("4 项成果")).toBeVisible();
});

it("updates stage options for the draft output type before applying both filters", async () => {
  workspace.state.outputs = [paper, dataset];
  const user = userEvent.setup();
  render(<Outputs />);
  const tabs = within(screen.getByRole("tablist"));
  const stage = screen.getByRole("combobox", { name: "当前阶段" });

  await user.click(stage);
  await user.click(screen.getByRole("option", { name: "进行中" }));
  await user.click(screen.getByRole("combobox", { name: "成果类型" }));
  await user.click(screen.getByRole("option", { name: "论文" }));
  expect(stage).toHaveTextContent("全部阶段");
  await user.click(stage);
  expect(
    screen.queryByRole("option", { name: "进行中" }),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole("option", { name: "撰写" }));
  expect(
    tabs.getByRole("tab", { name: "全部 2", selected: true }),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: dataset.title })).toBeVisible();
  expectStat("成果总数", 2);

  await user.click(screen.getByRole("button", { name: "查询" }));
  expect(tabs.getByRole("tab", { name: "论文 1" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expectStat("论文", 1, "从选题到发表");
  expect(
    screen.queryByRole("button", { name: dataset.title }),
  ).not.toBeInTheDocument();
});

it("applies stage selection to the board on query", async () => {
  const user = userEvent.setup();
  render(<Outputs />);
  await user.click(screen.getByRole("button", { name: "看板" }));
  await user.click(screen.getByRole("switch", { name: "显示空阶段" }));
  await user.click(screen.getByRole("combobox", { name: "当前阶段" }));
  await user.click(screen.getByRole("option", { name: "撰写" }));
  expect(screen.getByRole("region", { name: "论文 · 已投稿" })).toBeVisible();

  await user.click(screen.getByRole("button", { name: "查询" }));
  expect(screen.getByRole("region", { name: "论文 · 撰写" })).toBeVisible();
  expect(
    screen.queryByRole("region", { name: "论文 · 已投稿" }),
  ).not.toBeInTheDocument();
});

it("switches type tabs immediately while keeping other draft filters pending", async () => {
  workspace.state.outputs = [
    dataset,
    { ...dataset, id: "paper", type: "论文", title: "验证论文", year: 2026 },
    {
      ...dataset,
      id: "patent",
      type: "专利",
      title: "验证专利",
      group: "算法组",
    },
    {
      ...dataset,
      id: "software",
      type: "软著",
      title: "验证软件",
      responsible: "另一位负责人",
    },
    { ...dataset, id: "no-query", title: "训练数据集" },
  ];
  workspace.search = "验证";
  const user = userEvent.setup();
  render(<Outputs />);
  const tabs = within(screen.getByRole("tablist"));
  expect(tabs.getByRole("tab", { name: "全部 4" })).toBeVisible();

  await user.click(screen.getByRole("combobox", { name: "所属小组" }));
  await user.click(screen.getByRole("option", { name: "医学视觉组" }));
  await user.click(screen.getByRole("combobox", { name: "负责人" }));
  await user.click(screen.getByRole("option", { name: dataset.responsible }));
  await user.click(screen.getByRole("combobox", { name: "年份" }));
  await user.click(screen.getByRole("option", { name: "2027" }));
  expect(
    tabs.getByRole("tab", { name: "全部 4", selected: true }),
  ).toBeVisible();
  expect(screen.getByText("显示 4 / 5 项成果")).toBeVisible();

  await user.click(tabs.getByRole("tab", { name: "专利 1" }));
  expect(screen.getByRole("button", { name: "验证专利" })).toBeVisible();
  expect(
    screen.queryByRole("button", { name: dataset.title }),
  ).not.toBeInTheDocument();
  expect(screen.getByRole("combobox", { name: "所属小组" })).toHaveTextContent(
    "医学视觉组",
  );
  expect(screen.getByRole("combobox", { name: "年份" })).toHaveTextContent(
    "2027",
  );

  await user.click(tabs.getByRole("tab", { name: "全部 4" }));
  expect(screen.getByRole("button", { name: "验证论文" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "查询" }));
  expect(tabs.getByRole("tab", { name: "全部 1" })).toBeVisible();
  expect(tabs.getByRole("tab", { name: "论文 0" })).toBeVisible();
  expect(tabs.getByRole("tab", { name: "专利 0" })).toBeVisible();
  expect(tabs.getByRole("tab", { name: "软著 0" })).toBeVisible();
  expect(tabs.getByRole("tab", { name: "数据集 1" })).toBeVisible();
  expect(screen.getByText("显示 1 / 5 项成果")).toBeVisible();

  await user.click(tabs.getByRole("tab", { name: "数据集 1" }));
  await user.click(screen.getByRole("combobox", { name: "当前阶段" }));
  await user.click(screen.getByRole("option", { name: "进行中" }));
  await user.click(screen.getByRole("button", { name: "重置" }));
  for (const [name, placeholder] of [
    ["成果类型", "全部类型"],
    ["所属小组", "全部小组"],
    ["负责人", "全部负责人"],
    ["当前阶段", "全部阶段"],
    ["年份", "全部年份"],
  ]) {
    expect(screen.getByRole("combobox", { name })).toHaveTextContent(
      placeholder,
    );
  }
  expect(
    tabs.getByRole("tab", { name: "全部 4", selected: true }),
  ).toBeVisible();
  expect(screen.getByText("显示 4 / 5 项成果")).toBeVisible();
});

it("keeps the subgroup fallback and leaves an undated import undated when saving edits", async () => {
  const user = userEvent.setup();
  workspace.refresh.mockRejectedValueOnce(new Error("列表暂时不可用"));
  render(<Outputs />);
  await user.click(screen.getByRole("combobox", { name: "所属小组" }));
  await user.click(screen.getByRole("option", { name: "医学视觉组" }));
  await user.click(screen.getByRole("button", { name: "查询" }));
  await user.click(screen.getByRole("button", { name: paper.title }));
  await user.click(screen.getByRole("button", { name: "编辑资料" }));
  expect(screen.getByRole("spinbutton", { name: "归属年份" })).toHaveValue(
    null,
  );
  await user.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() =>
    expect(
      screen.queryByRole("dialog", { name: "编辑成果资料" }),
    ).not.toBeInTheDocument(),
  );
  expect(vi.mocked(api).mock.lastCall?.[1]).not.toHaveProperty("year");
  expect(toast.success).toHaveBeenCalledWith("成果档案已保存");
  const retry = vi.mocked(toast.error).mock.lastCall?.[1]?.action;
  expect(retry).toMatchObject({ label: "重试刷新" });
  if (retry && typeof retry === "object" && "onClick" in retry) {
    const { container } = render(
      <button onClick={retry.onClick}>重试刷新</button>,
    );
    fireEvent.click(container.querySelector("button")!);
  }
  expect(workspace.refresh).toHaveBeenCalledTimes(2);
  expect(api).toHaveBeenCalledOnce();
});

it("clears the prior activity draft and files and only sends fields for the new activity", async () => {
  const user = userEvent.setup();
  render(<Outputs />);
  await user.click(screen.getByRole("button", { name: paper.title }));
  await user.click(screen.getByRole("button", { name: "记录进展" }));
  await user.click(screen.getByRole("combobox", { name: "记录类型" }));
  await user.click(screen.getByRole("option", { name: "本轮投稿 / 转投" }));
  await user.type(
    screen.getByRole("textbox", { name: "过程说明" }),
    "投稿说明",
  );
  await user.type(
    screen.getByRole("textbox", { name: "稿件 / 材料版本" }),
    "稿件 v2",
  );
  await user.upload(
    document.querySelector<HTMLInputElement>('input[type="file"]')!,
    new File(["proof"], "original.txt"),
  );
  expect(screen.getByText("original.txt")).toBeVisible();

  await user.click(screen.getByRole("combobox", { name: "记录类型" }));
  await user.click(screen.getByRole("option", { name: "新增待办任务" }));
  expect(screen.queryByText("original.txt")).not.toBeInTheDocument();
  expect(
    screen.queryByRole("textbox", { name: "下一步计划" }),
  ).not.toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: /任务名称/ })).toHaveValue("");
  await user.type(
    screen.getByRole("textbox", { name: /任务名称/ }),
    "核对目录",
  );
  await user.click(screen.getByRole("button", { name: "保存" }));
  expect(api).toHaveBeenCalledWith(
    "/outputs/paper/activity",
    {
      kind: "task",
      content: "核对目录",
      attachments: [],
      assignee: paper.responsible,
      deadline: "",
    },
    "POST",
    expect.objectContaining({ workspaceId: expect.any(String) }),
  );
});

it("confirms experiment evidence and hides it after a revoked download", async () => {
  const user = userEvent.setup();
  const row = {
    run: "12345678-abcd",
    experimentId: "aa11bb22cc33",
    status: "success",
    finishedAt: "2026-06-01T00:00:00Z",
    cursor: 1,
  };
  vi.mocked(api)
    .mockResolvedValueOnce({ items: [] })
    .mockResolvedValueOnce({ items: [row] })
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce({ items: [{ ...row, id: "link" }] })
    .mockRejectedValueOnce(new APIError("实验不可用或未获授权", 403));
  render(<Outputs />);
  await user.click(screen.getByRole("button", { name: paper.title }));
  await user.click(screen.getByRole("tab", { name: "关联实验" }));
  await user.click(await screen.findByRole("button", { name: "选择实验" }));
  await user.click(await screen.findByRole("checkbox", { name: /aa11bb22/ }));
  await user.click(screen.getByRole("button", { name: "确认关联（1）" }));
  expect(api).toHaveBeenCalledWith("/outputs/paper/experiments", {
    action: "link",
    runs: [row.run],
  });
  await user.click(await screen.findByRole("button", { name: "下载摘要" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("未获授权");
  expect(screen.queryByText(/aa11bb22/)).toBeNull();
  expect(download).not.toHaveBeenCalled();
});

it("bounds experiment selection across pages and keeps it on retryable errors", async () => {
  const user = userEvent.setup();
  const choices = Array.from({ length: 51 }, (_, i) => ({
    run: "run-" + i,
    experimentId: "experiment",
    status: "success",
    finishedAt: "2026-06-01T00:00:00Z",
    cursor: 51 - i,
  }));
  const items = Array.from({ length: 199 }, (_, i) => ({ id: String(i) }));
  vi.mocked(api)
    .mockResolvedValueOnce({ items })
    .mockResolvedValueOnce({ items: choices.slice(0, 50) })
    .mockResolvedValueOnce({ items: choices.slice(50) })
    .mockRejectedValueOnce(new APIError("服务暂不可用", 503))
    .mockRejectedValueOnce(new APIError("未获授权", 403));
  render(<Outputs />);
  await user.click(screen.getByRole("button", { name: paper.title }));
  await user.click(screen.getByRole("tab", { name: "关联实验" }));
  await user.click(await screen.findByText("选择实验"));
  fireEvent.click(await screen.findByLabelText(/批次 run-0 /));
  fireEvent.click(screen.getByText("更早批次"));
  expect(await screen.findByLabelText(/批次 run-50 /)).toBeDisabled();
  fireEvent.click(screen.getByText("确认关联（1）"));
  await screen.findByText("服务暂不可用");
  expect(screen.getByLabelText(/批次 run-0 /)).toBeChecked();
  expect(screen.getAllByText("解除关联")).toHaveLength(199);
  fireEvent.click(screen.getByText("确认关联（1）"));
  await screen.findByText("未获授权");
  expect(screen.queryByText("解除关联")).toBeNull();
  expect(screen.queryByLabelText(/批次 run-0 /)).toBeNull();
});
