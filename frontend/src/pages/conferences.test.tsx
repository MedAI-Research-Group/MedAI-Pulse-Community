import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConferenceEditor } from "./conferences";
import { api } from "@/lib/api";

const workspace = vi.hoisted(() => ({
  user: { id: 1, role: "student" },
  state: {
    member_group_options: ["医学视觉组", "医学语言组"],
    accounts: [
      { id: 2, name: "李同学", username: "20260002", active: 1 },
      { id: 3, name: "停用成员", username: "20260003", active: 0 },
    ],
  },
  refresh: vi.fn(),
}));
vi.mock("@/lib/workspace", () => ({ useWorkspace: () => workspace }));
vi.mock("@/lib/api", async (load) => ({
  ...(await load<typeof import("@/lib/api")>()),
  api: vi.fn().mockResolvedValue({}),
}));
const year = new Date().getFullYear() + 1;
function edition(title: string, offset = 0) {
  const id = title.toLowerCase() + (year + offset);
  return {
    id,
    title,
    year: year + offset,
    description:
      title === "MICCAI"
        ? "Medical Image Computing and Computer Assisted Intervention"
        : "Computer Vision and Pattern Recognition",
    category: "AI",
    rank: "A",
    conference_dates: "June 20–24",
    events: [
      {
        id: id + "-abstract",
        phase: "abstract_deadline",
        label: "摘要提交截止",
        deadline: "2027-03-01T10:00:00Z",
        original_time: "2027-03-01 10:00:00",
        round_label: "第 1 轮",
      },
      {
        id: id + "-paper",
        phase: "deadline",
        label: "全文投稿截止",
        deadline: "2027-03-08T10:00:00Z",
        original_time: "2027-03-08 10:00:00",
        round_label: "第 1 轮",
      },
    ],
  };
}
const catalog = {
  id: "catalog",
  editions: [edition("CVPR"), edition("MICCAI", -1), edition("MICCAI")],
};
beforeEach(() => {
  workspace.user.role = "student";
  vi.mocked(api).mockClear();
});

describe("conference autocomplete", () => {
  it("browses by area and rank without typing, then saves the nearest open paper round", async () => {
    const user = userEvent.setup();
    const soon = edition("ZETA");
    const later = edition("ALPHA", 1);
    const expired = edition("EARLY");
    const unknown = edition("TBD");
    const other = { ...edition("DATA"), category: "DB" };
    const lower = { ...edition("BETA"), rank: "B" };
    expired.events[1].deadline = "2026-12-01T12:00:00Z";
    unknown.events[1].deadline = "";
    soon.events[1].deadline = expired.events[1].deadline;
    soon.events.push({
      ...soon.events[1],
      id: "second",
      round_label: "第 2 轮",
      deadline: "2027-01-10T10:00:00Z",
    });
    render(
      <ConferenceEditor
        now={Date.parse("2026-12-18T00:00:00Z")}
        catalog={{
          id: "mixed",
          editions: [expired, later, unknown, lower, other, soon],
        }}
        onClose={vi.fn()}
      />,
    );
    const choose = async (name: string, option: string) => {
      await user.click(screen.getByRole("combobox", { name }));
      await user.click(screen.getByRole("option", { name: option }));
    };
    expect(screen.getAllByRole("option")[0]).toHaveTextContent("ZETA");
    await choose("会议类别", "人工智能");
    await choose("CCF 等级", "CCF A");
    const results = screen.getAllByRole("option");
    expect(results).toHaveLength(4);
    ["ZETA", "ALPHA", "TBD", "EARLY"].forEach((name, index) =>
      expect(results[index]).toHaveTextContent(name),
    );
    expect(results[0]).toHaveTextContent("第 2 轮");
    expect(results[2]).toHaveTextContent("日期待公布");
    expect(results[3]).toHaveTextContent("已截止");
    await user.click(results[0]);
    expect(
      screen.getByRole("combobox", { name: "投稿轮次" }),
    ).toHaveTextContent("第 2 轮");
    await user.click(screen.getByRole("button", { name: "保存会议" }));
    expect(api).toHaveBeenCalledWith(
      "/records/conference_watches",
      expect.objectContaining({ event_id: "second" }),
      "POST",
    );
    await choose("会议类别", "数据库、数据挖掘与信息检索");
    expect(screen.getByRole("option")).toHaveTextContent("DATA");
    expect(screen.getByRole("button", { name: "保存会议" })).toBeDisabled();
  });

  it("reopens the exact catalog node with the edition's other rounds available", async () => {
    const current = edition("CVPR");
    const [abstract, paper] = current.events;
    const user = userEvent.setup();
    const item = {
      id: "saved",
      mode: "auto",
      event_id: abstract.id,
      snapshot: {
        ...abstract,
        title: current.title,
        year,
        edition_key: current.id,
      },
    };
    render(
      <ConferenceEditor catalog={catalog} item={item} onClose={vi.fn()} />,
    );
    const rounds = screen.getByRole("combobox", { name: "投稿轮次" });
    expect(rounds).toBeEnabled();
    expect(rounds).toHaveTextContent("摘要提交截止");
    expect(screen.getByText(/北京时间：/)).toHaveTextContent(
      new Date(abstract.deadline).toLocaleString("zh-CN", {
        timeZone: "Asia/Shanghai",
        hour12: false,
      }),
    );
    await user.click(rounds);
    await user.click(screen.getByRole("option", { name: /全文投稿截止/ }));
    await user.click(screen.getByRole("button", { name: "保存会议" }));
    expect(api).toHaveBeenCalledWith(
      "/records/conference_watches/saved",
      expect.objectContaining({
        mode: "auto",
        event_id: paper.id,
      }),
      "PUT",
    );
  });

  it("preserves the seconds in a saved manual deadline when editing its note", async () => {
    const item = {
      id: "manual",
      mode: "manual",
      snapshot: {
        title: "研讨会",
        year,
        original_time: "2027-03-01 12:03:42",
        timezone: "UTC+8",
        label: "投稿",
      },
    };
    const user = userEvent.setup();
    render(
      <ConferenceEditor catalog={catalog} item={item} onClose={vi.fn()} />,
    );
    expect(screen.getByLabelText(/截止日期与时刻/)).toHaveValue(
      "2027-03-01T12:03:42",
    );
    await user.type(screen.getByRole("textbox", { name: "备注" }), "更新备注");
    await user.click(screen.getByRole("button", { name: "保存会议" }));
    expect(api).toHaveBeenCalledWith(
      "/records/conference_watches/manual",
      expect.objectContaining({
        original_time: "2027-03-01T12:03:42",
        note: "更新备注",
      }),
      "PUT",
    );
  });
  it("shows matching editions while typing and fills the paper deadline on selection", async () => {
    const user = userEvent.setup();
    const close = vi.fn();
    render(<ConferenceEditor catalog={catalog} onClose={close} />);
    expect(
      screen.queryByRole("combobox", { name: "可见范围" }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("可见范围 · 仅自己")).toBeVisible();
    const input = screen.getByRole("combobox", { name: "搜索会议与年份" });
    expect(screen.getByRole("button", { name: "保存会议" })).toBeDisabled();
    await user.type(input, "mi");
    expect(screen.getAllByRole("option")).toHaveLength(2);
    expect(screen.getAllByRole("option")[0]).toHaveTextContent(
      `MICCAI ${year}`,
    );
    expect(
      screen.queryByRole("option", { name: /CVPR/ }),
    ).not.toBeInTheDocument();
    await user.click(
      screen.getByRole("option", { name: new RegExp(`^MICCAI ${year}`) }),
    );
    expect(input).toHaveValue(`MICCAI ${year}`);
    expect(
      screen.getByRole("combobox", { name: "投稿轮次" }),
    ).toHaveTextContent("全文投稿截止");
    expect(screen.getByText(/北京时间：/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "保存会议" }));
    await waitFor(() =>
      expect(api).toHaveBeenCalledWith(
        "/records/conference_watches",
        expect.objectContaining({
          mode: "auto",
          event_id: `miccai${year}-paper`,
          visibility: "personal",
        }),
        "POST",
      ),
    );
    expect(close).toHaveBeenCalledOnce();
  });

  it("supports full names, year filtering and keyboard selection without submitting", async () => {
    const user = userEvent.setup();
    render(<ConferenceEditor catalog={catalog} onClose={() => {}} />);
    const input = screen.getByRole("combobox", { name: "搜索会议与年份" });
    await user.type(input, `medical ${year}`);
    expect(screen.getAllByRole("option")).toHaveLength(1);
    await user.keyboard("{ArrowDown}{Enter}");
    expect(input).toHaveValue(`MICCAI ${year}`);
    expect(api).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "保存会议" })).toBeEnabled();
    await user.clear(input);
    await user.type(input, "unknown-conference");
    expect(screen.getByText(/未找到匹配会议/)).toBeVisible();
    expect(screen.getByRole("button", { name: "保存会议" })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "投稿轮次" })).toBeDisabled();
    expect(screen.queryByText(/北京时间：/)).not.toBeInTheDocument();
  });

  it("closes suggestions with Escape without closing the editor and explains an unavailable catalog", async () => {
    const user = userEvent.setup();
    const close = vi.fn();
    render(
      <ConferenceEditor
        catalog={{ id: "empty", editions: [] }}
        onClose={close}
      />,
    );
    await user.type(
      screen.getByRole("combobox", { name: "搜索会议与年份" }),
      "mi",
    );
    expect(screen.getByText(/会议库尚无可用数据/)).toBeVisible();
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBeVisible();
    expect(close).not.toHaveBeenCalled();
    expect(screen.getByRole("listbox", { hidden: true })).toHaveClass("hidden");
    expect(
      screen.getByRole("combobox", { name: "搜索会议与年份" }),
    ).toHaveAttribute("aria-expanded", "false");
  });

  it("ranks abbreviation matches before description matches and labels unknown deadlines", async () => {
    const user = userEvent.setup();
    const pending = edition("MICCAI");
    pending.events[1].deadline = "";
    const unrelated = { ...edition("DATA", 1), description: "Data Mining" };
    render(
      <ConferenceEditor
        catalog={{ id: "mixed", editions: [unrelated, pending] }}
        onClose={() => {}}
      />,
    );
    await user.type(
      screen.getByRole("combobox", { name: "搜索会议与年份" }),
      "mi",
    );
    expect(screen.getAllByRole("option")[0]).toHaveTextContent("MICCAI");
    await user.click(screen.getAllByRole("option")[0]);
    expect(screen.getByText(/投稿截止时间待公布/)).toBeVisible();
  });
});

it.each([
  [
    "指定小组",
    "选择小组",
    "医学视觉组",
    { visibility: "subgroup", shared_group: "医学视觉组" },
  ],
  [
    "指定个人",
    "选择个人",
    "李同学（20260002）",
    { visibility: "personal", recipient_user_id: 2 },
  ],
])(
  "lets teachers save a meeting watch for %s",
  async (scope, selector, choice, audience) => {
    workspace.user.role = "teacher";
    const user = userEvent.setup();
    render(<ConferenceEditor catalog={catalog} onClose={vi.fn()} />);
    await user.click(screen.getByRole("combobox", { name: "可见范围" }));
    expect(
      screen.getByRole("option", { name: "全课题组" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("option", { name: scope }));
    await user.click(screen.getByRole("combobox", { name: selector }));
    expect(
      screen.queryByRole("option", { name: /停用成员/ }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("option", { name: choice }));
    await user.type(
      screen.getByRole("combobox", { name: "搜索会议与年份" }),
      `CVPR ${year}`,
    );
    await user.click(
      screen.getByRole("option", { name: new RegExp(`^CVPR ${year}`) }),
    );
    await user.click(screen.getByRole("button", { name: "保存会议" }));
    expect(api).toHaveBeenCalledWith(
      "/records/conference_watches",
      expect.objectContaining(audience),
      "POST",
    );
  },
);
