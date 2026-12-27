import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { api, APIError } from "@/lib/api";
import { CollectionPage } from "./collections";

const workspace = {
  user: { id: 7, role: "teacher", group_id: 3 },
  state: {
    members: [{ group: "医学视觉组" }, { group: "医学视觉组" }, { group: "" }],
    events: [
      { id: "hand", title: "手工预约", status: "已确认", type: "一对一" },
    ],
  },
  search: "",
};
const event = {
  id: "tm_test",
  title: "医学视觉组会",
  type: "组会",
  status: "已完成",
  date: "2026-12-12",
  time: "20:00",
  duration: 46,
  location: "腾讯会议",
  audience: "医学视觉组",
  minute_status: "ready",
};
const endpoint = "/tencent-meetings";
const auth =
  "https://meeting.tencent.com/marketplace/tencentmeeting-cli-auth.html?code=test";
vi.mock("@/lib/workspace", () => ({ useWorkspace: () => workspace }));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  api: vi.fn(),
}));
beforeEach(() => {
  workspace.user.role = "teacher";
  vi.mocked(api).mockReset();
});

it("keeps the Tencent authorization link on the official origin and waits for a rule", async () => {
  const user = userEvent.setup();
  const data = (status: string, auth_url?: string) => ({
    events: [],
    connection: { status, available: true, auth_url },
  });
  vi.mocked(api)
    .mockResolvedValueOnce(data("disconnected"))
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce(data("authorizing", auth))
    .mockResolvedValue(data("connected"));
  render(<CollectionPage collection="events" />);
  await user.click(await screen.findByRole("button", { name: "腾讯会议" }));
  await user.click(screen.getByRole("button", { name: "连接腾讯会议" }));
  const link = await screen.findByRole("link", { name: "前往腾讯会议授权" });
  expect(link).toHaveAttribute("href", auth);
  expect(link).toHaveAttribute("rel", "noopener noreferrer");
  window.dispatchEvent(new Event("focus"));
  expect(
    await screen.findByRole("button", { name: "开启自动同步" }),
  ).toBeVisible();
  expect(screen.getByText("已连接")).toBeVisible();
  expect(screen.queryByText(/自动同步已开启/)).not.toBeInTheDocument();
  expect(
    screen.getByRole("combobox", { name: "日程和 AI 纪要可见范围" }),
  ).toHaveTextContent("仅自己");
  expect(
    vi
      .mocked(api)
      .mock.calls.filter(([path]) => path === endpoint + "/configure"),
  ).toHaveLength(0);
});

it("separates the connected status from account actions and requires confirmation to disconnect", async () => {
  const user = userEvent.setup();
  const connected = {
    events: [],
    connection: {
      available: true,
      status: "active",
      nickname: "测试老师",
      mode: "all",
      visibility: "private",
    },
  };
  vi.mocked(api).mockResolvedValue(connected);
  render(<CollectionPage collection="events" />);
  await user.click(await screen.findByRole("button", { name: "腾讯会议" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText("已连接")).toHaveClass("status-green");
  expect(dialog.getByText("测试老师")).toBeVisible();
  expect(dialog.getByText(/自动同步已开启/)).toBeVisible();
  expect(screen.queryByText("断开连接")).not.toBeInTheDocument();
  async function openConfirmation() {
    await user.click(dialog.getByRole("button", { name: "账号管理" }));
    await user.click(await screen.findByRole("menuitem", { name: "断开连接" }));
    return within(await screen.findByRole("alertdialog"));
  }
  const prompt = await openConfirmation();
  await user.click(prompt.getByRole("button", { name: "取消" }));
  expect(dialog.getByText("已连接")).toBeVisible();
  expect(api).toHaveBeenCalledTimes(1);
  const secondPrompt = await openConfirmation();
  vi.mocked(api)
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValue({
      events: [],
      connection: { available: true, status: "disconnected" },
    });
  await user.click(secondPrompt.getByRole("button", { name: "断开连接" }));
  expect(
    await screen.findByRole("button", { name: "连接腾讯会议" }),
  ).toBeVisible();
  expect(screen.queryByText("已连接")).not.toBeInTheDocument();
  expect(api).toHaveBeenCalledWith(
    endpoint + "/disconnect",
    {},
    "POST",
    expect.anything(),
  );
});

it.each([
  ["expired", true, "授权已失效"],
  ["active", false, "服务不可用"],
] as const)(
  "doesn't show a healthy connection for %s when available=%s",
  async (status, available, message) => {
    const user = userEvent.setup();
    vi.mocked(api).mockResolvedValue({
      events: [],
      connection: { status, available, nickname: "测试老师" },
    });
    render(<CollectionPage collection="events" />);
    await user.click(await screen.findByRole("button", { name: /^腾讯会议/ }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText(message)).toHaveClass("status-amber");
    expect(dialog.queryByText("已连接")).not.toBeInTheDocument();
    expect(dialog.queryByText(/自动同步已开启/)).not.toBeInTheDocument();
  },
);

it("recovers an expired picker through the original account without disconnecting", async () => {
  const user = userEvent.setup();
  let status = "active";
  vi.mocked(api).mockImplementation(async (path) => {
    if (path === endpoint + "/browse") {
      status = "expired";
      throw new APIError("腾讯会议登录已失效", 409, "tencent_login_required");
    }
    if (path === endpoint + "/renew") status = "authorizing";
    if (path === endpoint + "/cancel") status = "expired";
    return {
      events: [event],
      connection: {
        status,
        available: true,
        mode: "all",
        renewing: status === "authorizing",
        auth_url: status === "authorizing" ? auth : undefined,
      },
    };
  });
  render(<CollectionPage collection="events" />);
  await user.click(await screen.findByRole("button", { name: "选择会议" }));
  await user.click(await screen.findByRole("button", { name: "重新授权" }));
  expect(
    await screen.findByRole("link", { name: "前往腾讯会议授权" }),
  ).toHaveAttribute("href", auth);
  await user.click(screen.getByRole("button", { name: "取消授权" }));
  expect(await screen.findByRole("button", { name: "重新授权" })).toBeVisible();
  expect(vi.mocked(api).mock.calls.map(([path]) => path)).not.toContain(
    endpoint + "/disconnect",
  );
});

it("never renders an authorization link on a lookalike domain", async () => {
  const user = userEvent.setup();
  vi.mocked(api).mockResolvedValue({
    events: [],
    connection: {
      status: "authorizing",
      available: true,
      auth_url: auth.replace(".com/", ".com.example/"),
    },
  });
  render(<CollectionPage collection="events" />);
  await user.click(await screen.findByRole("button", { name: "腾讯会议" }));
  expect(
    screen.queryByRole("link", { name: "前往腾讯会议授权" }),
  ).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "取消授权" })).toBeVisible();
});

it("shares all ended meetings only after the teacher selects an existing subgroup", async () => {
  const user = userEvent.setup();
  vi.mocked(api)
    .mockResolvedValueOnce({
      events: [],
      connection: { status: "connected", available: true },
    })
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValue({
      events: [{ ...event, mine: true }],
      connection: {
        status: "active",
        mode: "all",
        available: true,
        visibility: "subgroup",
        shared_group: "医学视觉组",
      },
    });
  render(<CollectionPage collection="events" />);
  await user.click(await screen.findByRole("button", { name: "腾讯会议" }));
  await user.click(screen.getByRole("combobox", { name: "同步哪些组会" }));
  await user.click(screen.getByRole("option", { name: "全部会议" }));
  expect(screen.getByText(/账号可读取的待开始/)).toBeVisible();
  await user.click(
    screen.getByRole("combobox", { name: "日程和 AI 纪要可见范围" }),
  );
  await user.click(screen.getByRole("option", { name: "指定小组" }));
  expect(screen.getByRole("button", { name: "开启自动同步" })).toBeDisabled();
  await user.click(screen.getByRole("combobox", { name: "共享小组" }));
  await user.click(screen.getByRole("option", { name: "医学视觉组" }));
  await user.click(screen.getByRole("button", { name: "开启自动同步" }));
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith(
      endpoint + "/configure",
      {
        mode: "all",
        pattern: "",
        interval_minutes: 720,
        visibility: "subgroup",
        shared_group: "医学视觉组",
      },
      "POST",
      expect.anything(),
    ),
  );
  expect(await screen.findByRole("button", { name: "立即同步" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "立即同步" }));
  expect(api).toHaveBeenCalledWith(
    endpoint + "/sync",
    {},
    "POST",
    expect.anything(),
  );
});

it("shows subgroup minutes on demand as safe text and keeps bookings separate", async () => {
  workspace.user.role = "student";
  const user = userEvent.setup();
  vi.mocked(api)
    .mockResolvedValueOnce({ events: [event] })
    .mockResolvedValue({
      ...event,
      minutes: ["# 主要结论\n**继续**研究\n<img src='x'>", "下周讨论"],
    });
  render(<CollectionPage collection="events" />);
  expect(await screen.findByText(event.title)).toBeVisible();
  expect(screen.getByText("手工预约")).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "腾讯会议" }),
  ).not.toBeInTheDocument();
  expect(api).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("combobox", { name: "日程来源" }));
  await user.click(screen.getByRole("option", { name: "腾讯会议" }));
  await user.click(screen.getByRole("button", { name: "查询" }));
  expect(screen.queryByText("手工预约")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "查看 AI 纪要" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(await dialog.findByText("主要结论")).toBeVisible();
  expect(dialog.getByText("回顾智能纪要")).toBeVisible();
  expect(dialog.getByText("下周讨论")).toBeVisible();
  expect(dialog.queryByRole("img")).not.toBeInTheDocument();
  expect(dialog.queryByText("从日程移除")).not.toBeInTheDocument();
  expect(api).toHaveBeenLastCalledWith(
    endpoint + "/tm_test",
    undefined,
    "GET",
    expect.anything(),
  );
});

it("labels Yuanbao summaries and their sections as notes", async () => {
  const user = userEvent.setup();
  vi.mocked(api)
    .mockResolvedValueOnce({ events: [event] })
    .mockResolvedValue({
      ...event,
      minute_source: "yuanbao",
      minutes: ["## 概览\n本周进展\n## 总结要点\n数据整理", "下次组会"],
    });
  render(<CollectionPage collection="events" />);
  await user.click(await screen.findByRole("button", { name: "查看 AI 纪要" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(await dialog.findByText("元宝笔记")).toBeVisible();
  expect(dialog.getByText("第 2 份笔记")).toBeVisible();
  expect(dialog.getByText("数据整理")).toBeVisible();
  expect(dialog.queryByText(/段录制|回顾智能纪要/)).not.toBeInTheDocument();
});

it("lets the owner remove a meeting without sending a calendar delete", async () => {
  const user = userEvent.setup();
  const own = { ...event, mine: true, minute_status: "restricted" };
  vi.mocked(api)
    .mockResolvedValueOnce({ events: [own] })
    .mockResolvedValueOnce({ ...own, minutes: [] })
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValue({ events: [] });
  render(<CollectionPage collection="events" />);
  await user.click(await screen.findByText(event.title));
  expect(await screen.findByText(/没有这份回顾的查看权限/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "从日程移除" }));
  await user.click(screen.getByRole("button", { name: "移除" }));
  await waitFor(() =>
    expect(screen.queryByText(event.title)).not.toBeInTheDocument(),
  );
  expect(api).toHaveBeenCalledWith(
    endpoint + "/remove",
    { id: event.id },
    "POST",
    expect.anything(),
  );
});

it("opens the meeting picker without adding anything, then submits only the chosen meeting and scope", async () => {
  const user = userEvent.setup();
  const active = {
    events: [],
    connection: {
      status: "active",
      mode: "all",
      visibility: "private",
      available: true,
    },
  };
  const preview = {
    preview: "snapshot",
    more: true,
    items: [
      { ...event, id: "m1", title: "第一次讨论", upcoming: true },
      { ...event, id: "m2", title: "第二次讨论", added: true },
    ],
  };
  vi.mocked(api)
    .mockResolvedValueOnce(active)
    .mockResolvedValueOnce(preview)
    .mockResolvedValueOnce({
      ...preview,
      more: false,
      items: [...preview.items, { ...event, id: "m3", title: "第三次讨论" }],
    })
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValue(active);
  render(<CollectionPage collection="events" />);
  await user.click(await screen.findByRole("button", { name: "选择会议" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(
    await dialog.findByRole("checkbox", { name: /第二次讨论/ }),
  ).toBeDisabled();
  await user.click(dialog.getByRole("checkbox", { name: /第一次讨论/ }));
  await user.click(dialog.getByRole("button", { name: "加载更多会议" }));
  expect(await dialog.findByText("第三次讨论")).toBeVisible();
  expect(dialog.getByRole("checkbox", { name: /第一次讨论/ })).toBeChecked();
  await user.type(dialog.getByRole("searchbox"), "第三");
  expect(dialog.queryByText("第一次讨论")).toBeNull();
  await user.click(dialog.getByRole("combobox", { name: "所选会议可见范围" }));
  await user.click(screen.getByRole("option", { name: "医学视觉组" }));
  expect(api).toHaveBeenCalledTimes(3);
  await user.click(dialog.getByRole("button", { name: "添加到日程（1）" }));
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith(
      endpoint + "/pick",
      {
        preview: "snapshot",
        ids: ["m1"],
        selected_only: true,
        visibility: "subgroup",
        shared_group: "医学视觉组",
      },
      "POST",
      expect.anything(),
    ),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("configures the refresh interval independently of the import rule", async () => {
  const user = userEvent.setup();
  const active = {
    events: [],
    connection: {
      status: "active",
      mode: "selected",
      interval_minutes: 60,
      visibility: "private",
      available: true,
    },
  };
  vi.mocked(api).mockResolvedValue(active);
  render(<CollectionPage collection="events" />);
  await user.click(await screen.findByRole("button", { name: "腾讯会议" }));
  await user.click(screen.getByRole("button", { name: "同步设置" }));
  await user.click(screen.getByRole("combobox", { name: "自动同步间隔" }));
  await user.click(screen.getByRole("option", { name: "每 30 分钟" }));
  await user.click(screen.getByRole("button", { name: "保存并同步" }));
  expect(api).toHaveBeenCalledWith(
    endpoint + "/configure",
    expect.objectContaining({ mode: "selected", interval_minutes: 30 }),
    "POST",
    expect.anything(),
  );
});

it("lets authorized members enter upcoming meetings and keeps approval and minute actions out", async () => {
  workspace.user.role = "student";
  const scheduled = {
    ...event,
    date: "2099-12-10",
    status: "已确认",
    minute_status: "",
    meeting_code: "123456789",
    join_url: "https://meeting.tencent.com/dm/example",
  };
  vi.mocked(api)
    .mockResolvedValueOnce({ events: [scheduled] })
    .mockResolvedValue(scheduled);
  const user = userEvent.setup();
  render(<CollectionPage collection="events" />);
  expect(await screen.findByRole("link", { name: "进入会议" })).toHaveAttribute(
    "href",
    scheduled.join_url,
  );
  await user.click(screen.getByText(event.title));
  const dialog = within(screen.getByRole("dialog"));
  expect(await dialog.findByText(scheduled.meeting_code)).toBeVisible();
  expect(dialog.getByRole("link", { name: "进入会议" })).toHaveAttribute(
    "href",
    scheduled.join_url,
  );
  expect(dialog.queryByText(/编辑|取消日程|AI 纪要|补充纪要/)).toBeNull();
});
