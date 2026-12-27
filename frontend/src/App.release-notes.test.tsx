import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "./App";
import { TooltipProvider } from "./components/ui/tooltip";

const { state, refresh } = vi.hoisted(() => ({
  state: {
    research_group: { id: 1, name: "课题组" },
    workspaces: [],
    outputs: [],
    projects: [],
    members: [],
    reports: [],
    unread_announcements: [
      {
        id: "group-note",
        title: "组内通知",
        content: "组内会议时间",
        published_at: "2026-12-07T00:00:00Z",
      },
    ],
    release_notes: [
      {
        id: 7,
        title: "查看算力平台",
        content: "- 新增只读入口",
        audience: "student",
        version: "2026.12",
        published_at: "2026-12-07T01:00:00Z",
      },
    ],
    unread_release_notes: [] as {
      id: number;
      title: string;
      content: string;
      audience: string;
      version: string;
      published_at: string;
    }[],
  },
  refresh: vi.fn(async () => {}),
}));

vi.mock("./pages/dashboard", () => ({ Dashboard: () => <h1>工作总览</h1> }));
vi.mock("./lib/workspace", () => ({
  useWorkspace: () => ({
    user: {
      id: 1,
      name: "学生",
      username: "student",
      role: "student",
      roles: [],
      group_id: 1,
    },
    state,
    refresh,
    page: "dashboard",
    search: "",
    theme: "light",
    workbench: { items: [], counts: {} },
  }),
}));

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  state.unread_release_notes = [...state.release_notes];
  refresh.mockClear();
});

afterEach(() => vi.restoreAllMocks());

function showApp() {
  return render(
    <TooltipProvider>
      <App />
    </TooltipProvider>,
  );
}

it("acknowledges the visible updates before showing the group announcement", async () => {
  const user = userEvent.setup();
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(Response.json({ ok: true, read_ids: [7] }));
  showApp();
  const dialog = await screen.findByRole("dialog", { name: "功能更新" });
  expect(dialog).not.toHaveAccessibleDescription();
  const updates = within(dialog);
  expect(updates.getByText("学生端更新")).toBeVisible();
  expect(updates.getByText("新增只读入口")).toBeVisible();
  expect(screen.queryByText("组内通知")).not.toBeInTheDocument();
  await user.click(updates.getByRole("button", { name: "我知道了" }));
  expect(await screen.findByRole("dialog", { name: "组内通知" })).toBeVisible();
  expect(
    screen.queryByRole("dialog", { name: "功能更新" }),
  ).not.toBeInTheDocument();
  expect(fetch).toHaveBeenCalledWith(
    "/api/release-notes/read",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ ids: [7] }),
    }),
  );
  await waitFor(() => expect(refresh).toHaveBeenCalled());
});

it("dismisses for the current session and keeps the update in the profile history", async () => {
  const user = userEvent.setup();
  const fetch = vi.spyOn(globalThis, "fetch");
  const app = showApp();
  await user.click(await screen.findByRole("button", { name: "稍后提醒" }));
  expect(await screen.findByRole("dialog", { name: "组内通知" })).toBeVisible();
  expect(fetch).not.toHaveBeenCalled();
  app.unmount();
  showApp();
  expect(
    screen.queryByRole("dialog", { name: "功能更新" }),
  ).not.toBeInTheDocument();
  await user.click(await screen.findByRole("button", { name: "稍后阅读" }));
  await user.click(screen.getByRole("button", { name: "打开个人菜单" }));
  await user.click(await screen.findByRole("menuitem", { name: "更新日志" }));
  const history = within(
    await screen.findByRole("dialog", { name: "更新日志" }),
  );
  expect(history.getByText("查看算力平台")).toBeVisible();
  expect(
    history.queryByRole("button", { name: "我知道了" }),
  ).not.toBeInTheDocument();
});
