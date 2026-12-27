import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { it, expect, vi, beforeEach } from "vitest";
import { api } from "@/lib/api";
import { FeedbackDialog, FeedbackManagement } from "./platform-feedback";

vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  api: vi.fn(),
}));
beforeEach(() => {
  vi.mocked(api).mockReset();
});
const item = {
  id: 13,
  kind: "Bug 反馈",
  modules: ["周报", "科研成果"],
  content: "无法同步",
  images: 1,
  status: "处理中",
  name: "测试用户",
  username: "student",
  version: 1,
  updates: [{ version: 1, reply: "确认收到", status: "处理中" }],
};
const list = { items: [item], total: 1, pages: 1 };

it("defaults to all modules and posts a cross-module bug with a pasted screenshot", async () => {
  const user = userEvent.setup();
  vi.mocked(api).mockResolvedValueOnce({ id: 13 }).mockResolvedValue(list);
  render(
    <FeedbackDialog
      initialHistory={false}
      close={vi.fn()}
      refreshUnread={vi.fn()}
    />,
  );
  expect(screen.getByRole("button", { name: "整个平台" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await user.click(screen.getByRole("button", { name: /Bug 反馈/ }));
  await user.click(screen.getByRole("button", { name: "周报" }));
  await user.click(screen.getByRole("button", { name: "科研成果" }));
  expect(screen.getByRole("button", { name: "整个平台" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  const input = screen.getByRole("textbox", { name: "你遇到了什么问题？" });
  await user.type(input, "无法同步");
  fireEvent.paste(input, {
    clipboardData: {
      files: [new File(["abc"], "test.png", { type: "image/png" })],
    },
  });
  expect(screen.getByRole("img", { name: "test.png" })).toBeVisible();
  expect(api).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "提交反馈" }));
  await waitFor(() => expect(input).not.toBeInTheDocument());
  expect(await screen.findByText("无法同步")).toBeVisible();
  expect(api).toHaveBeenCalledWith(
    "/feedback",
    {
      kind: item.kind,
      modules: item.modules,
      content: item.content,
      images: ["YWJj"],
    },
    "POST",
    expect.anything(),
  );
});

it("keeps drafts when navigating history and retrying failed submissions", async () => {
  const user = userEvent.setup();
  vi.mocked(api)
    .mockResolvedValueOnce(list)
    .mockRejectedValueOnce(new Error("稍后重试"));
  render(
    <FeedbackDialog
      initialHistory={false}
      close={vi.fn()}
      refreshUnread={vi.fn()}
    />,
  );
  await user.type(screen.getByRole("textbox"), "搜索功能");
  await user.click(screen.getByRole("button", { name: "我的反馈" }));
  await user.click(screen.getByRole("button", { name: "写反馈" }));
  await user.click(screen.getByRole("button", { name: "提交反馈" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("稍后重试");
  expect(screen.getByRole("textbox")).toHaveValue("搜索功能");
  expect(api).toHaveBeenLastCalledWith(
    "/feedback",
    expect.objectContaining({ modules: [], kind: "功能建议" }),
    "POST",
    expect.anything(),
  );
});
it("only acknowledges the displayed version on expansion", async () => {
  const user = userEvent.setup(),
    refresh = vi.fn();
  vi.mocked(api)
    .mockResolvedValueOnce({ ...list, items: [{ ...item, unread: 1 }] })
    .mockResolvedValue({ ok: true });
  render(
    <FeedbackDialog initialHistory close={vi.fn()} refreshUnread={refresh} />,
  );
  expect(await screen.findByText("有更新")).toBeVisible();
  expect(screen.queryByRole("img")).toBeNull();
  await user.click(screen.getByText("无法同步"));
  expect(screen.getByText("确认收到")).toBeVisible();
  expect(screen.getByRole("img")).toHaveAttribute(
    "src",
    "/api/feedback/13/images/0",
  );
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(api).toHaveBeenLastCalledWith(
    "/feedback/13/read",
    { version: 1 },
    "POST",
    expect.anything(),
  );
  expect(screen.queryByText("有更新")).toBeNull();
});
it("filters the platform queue and saves a versioned reply with status", async () => {
  const user = userEvent.setup();
  vi.mocked(api).mockResolvedValue(list);
  render(<FeedbackManagement />);
  await screen.findByText("无法同步");
  await user.type(screen.getByLabelText("搜索反馈"), "student");
  await user.click(screen.getByRole("button", { name: "查询" }));
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith(
      "/platform/feedback?page=1&q=student",
      undefined,
      "GET",
      expect.anything(),
    ),
  );
  await user.click(await screen.findByText("无法同步"));
  expect(screen.getByRole("img")).toHaveAttribute(
    "src",
    "/api/platform/feedback/13/images/0",
  );
  await user.click(screen.getByRole("combobox", { name: "处理状态" }));
  await user.click(screen.getByRole("option", { name: "已解决" }));
  await user.type(screen.getByLabelText("回复提交人"), "已修复");
  await user.click(screen.getByRole("button", { name: "保存处理结果" }));
  expect(api).toHaveBeenCalledWith(
    "/platform/feedback/13",
    { version: 1, status: "已解决", reply: "已修复" },
    "POST",
    expect.anything(),
  );
});
