import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, it, expect, vi } from "vitest";
import { api } from "@/lib/api";
import { Outputs } from "./outputs";

const workspace = {
  user: { role: "student" },
  state: {
    outputs: [],
    output_workflows: {
      论文: { stages: ["选题", "撰写"] },
      专利: { stages: ["构思", "技术交底"] },
    },
    output_other_workflow: { stages: ["进行中"] },
  },
  search: "",
  refresh: vi.fn(),
  go: vi.fn(),
};
vi.mock("@/lib/workspace", () => ({ useWorkspace: () => workspace }));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  api: vi.fn(),
}));
const person = {
  id: 2,
  name: "陈思远",
  group: "影像组",
  status: "未确认",
  works: [],
  added: [],
  drafts: [],
  submitted: "",
  streak: 0,
  level: "",
  history: [],
};
const page = {
  current: "2026-12",
  month: "2026-12",
  months: ["2026-12"],
  open: true,
  deadline: "2026-12-31",
  opens: "2026-12-25",
  rows: [person],
};
beforeEach(() => {
  vi.resetAllMocks();
  workspace.user.role = "student";
  vi.mocked(api).mockResolvedValue(page);
});
const button = (name: string) => screen.getByRole("button", { name });
it("requires an explicit answer even without ongoing work and shows the receipt", async () => {
  const user = userEvent.setup();
  render(<Outputs />);
  await user.click(button("月度确认"));
  expect(await screen.findByText("当前没有进行中的成果")).toBeVisible();
  expect(button("提交本月确认")).toBeDisabled();
  expect(screen.queryByText(/催办/)).not.toBeInTheDocument();
  vi.mocked(api).mockResolvedValueOnce({
    ...page,
    rows: [{ ...person, answer: "no", status: "部分更新" }],
  });
  await user.click(screen.getByRole("button", { name: /暂无新增成果/ }));
  vi.mocked(api).mockResolvedValueOnce({
    ...page,
    rows: [
      {
        ...person,
        answer: "no",
        submitted: "2026-12-29",
        status: "已确认无新增",
      },
    ],
  });
  await user.click(button("提交本月确认"));
  expect(await screen.findByText("本月已确认")).toBeVisible();
  expect(api).toHaveBeenLastCalledWith(
    "/monthly-outputs",
    expect.objectContaining({
      action: "submit",
      answer: "no",
      month: "2026-12",
    }),
    "POST",
    expect.anything(),
  );
});

it("adds a new patent and can remove the draft without deleting existing outputs", async () => {
  const user = userEvent.setup();
  render(<Outputs />);
  await user.click(button("月度确认"));
  await user.click(await screen.findByRole("button", { name: /^有新增成果/ }));
  const form = within(screen.getByRole("dialog"));
  await user.selectOptions(form.getByLabelText("成果类型"), "专利");
  expect(form.getByLabelText("当前阶段")).toHaveValue("构思");
  await user.type(form.getByLabelText("成果名称"), "影像识别");
  await user.type(form.getByLabelText("本月进展"), "技术调研");
  const draft = {
    type: "专利",
    stage: "构思",
    title: "影像识别",
    info: "技术调研",
    next_action: "",
  };
  vi.mocked(api).mockResolvedValueOnce({
    ...page,
    rows: [{ ...person, answer: "yes", drafts: [draft] }],
  });
  await user.click(form.getByText("添加到本月清单"));
  expect(api).toHaveBeenLastCalledWith(
    "/monthly-outputs",
    expect.objectContaining({ action: "save", answer: "yes", drafts: [draft] }),
    "POST",
    expect.anything(),
  );
  expect(button("提交本月确认")).toBeEnabled();
  await user.click(button("移除"));
  expect(button("提交本月确认")).toBeDisabled();
});

it("asks for a recovery date and reason when pausing a work", async () => {
  const user = userEvent.setup();
  vi.mocked(api).mockResolvedValue({
    ...page,
    rows: [
      {
        ...person,
        works: [
          { id: "o1", type: "论文", title: "论文一", stage: "撰写", info: "" },
        ],
      },
    ],
  });
  render(<Outputs />);
  await user.click(button("月度确认"));
  await user.click(await screen.findByRole("button", { name: "更新进展" }));
  await user.click(button("暂停推进"));
  expect(screen.getByLabelText("预计恢复时间")).toBeRequired();
  expect(screen.getByLabelText("暂停原因")).toBeRequired();
  await user.click(button("暂无变化"));
  expect(screen.queryByLabelText("预计恢复时间")).not.toBeInTheDocument();
  await user.type(screen.getByLabelText("暂无变化的原因"), "外审中");
  await user.click(button("保存进展"));
  expect(api).toHaveBeenLastCalledWith(
    "/monthly-outputs",
    expect.objectContaining({
      action: "progress",
      id: "o1",
      mode: "暂无变化",
      info: "外审中",
    }),
    "POST",
    expect.anything(),
  );
});

it.each([
  [2, "", ""],
  [3, "yellow", "黄色提醒"],
  [4, "yellow", "黄色提醒"],
  [5, "red", "红色提醒"],
] as const)(
  "shows the correct follow-up after %i consecutive months",
  async (streak, level, label) => {
    workspace.user.role = "teacher";
    const user = userEvent.setup();
    vi.mocked(api).mockResolvedValue({
      ...page,
      rows: [
        {
          ...person,
          submitted: "2026-12-26",
          status: "已确认无新增",
          streak,
          level,
          since: "2026-08",
          until: "2026-12",
        },
      ],
    });
    render(<Outputs />);
    await user.click(button("月度确认"));
    const details = await screen.findByRole("button", { name: "陈思远详情" });
    if (label)
      expect(
        screen.getByText(label + " · 连续 " + streak + " 个月"),
      ).toBeVisible();
    else expect(screen.queryByText(/色提醒 · 连续/)).toBeNull();
    await user.click(details);
    const modal = within(screen.getByRole("dialog"));
    if (label)
      expect(
        modal.getByText(label + " · 连续 " + streak + " 个月"),
      ).toBeVisible();
    else expect(modal.queryByText(/色提醒 · 连续/)).toBeNull();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: /需关注/ }));
    expect(!!screen.queryByText("陈思远")).toBe(!!label);
  },
);

it("previews only matching pending students before reminding and allows cancellation", async () => {
  workspace.user.role = "teacher";
  const user = userEvent.setup();
  vi.mocked(api).mockResolvedValue({
    ...page,
    rows: [
      person,
      { ...person, id: 3, name: "林清", group: "语言组" },
      {
        ...person,
        id: 4,
        name: "陈林",
        submitted: "2026-12-28",
        status: "已确认无新增",
      },
    ],
  });
  render(<Outputs />);
  await user.click(button("月度确认"));
  await user.type(await screen.findByPlaceholderText("搜索学生姓名"), "陈");
  await user.click(screen.getByRole("button", { name: /一键催办/ }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText("陈思远")).toBeVisible();
  expect(dialog.queryByText("林清")).toBeNull();
  expect(dialog.queryByText("陈林")).toBeNull();
  await user.click(dialog.getByText("取消"));
  expect(api).toHaveBeenCalledTimes(1);
  await user.click(button("陈思远详情"));
  await user.click(button("催办"));
  await user.click(button("确认催办"));
  expect(api).toHaveBeenLastCalledWith(
    "/monthly-outputs",
    expect.objectContaining({ action: "remind", ids: [2] }),
    "POST",
    expect.anything(),
  );
});
