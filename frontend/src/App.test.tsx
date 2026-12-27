import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { TooltipProvider } from "./components/ui/tooltip";

vi.mock("./pages/dashboard", () => ({
  Dashboard: () => <h1>研究工作总览</h1>,
}));
vi.mock("./lib/workspace", () => ({
  useWorkspace: () => ({
    user: { id: 1, name: "教师", group_id: 1, role: "teacher", roles: [] },
    state: {
      research_group: { id: 1, name: "MedAI课题组", workspace_label: "研究生" },
      members: [],
      reports: [],
      outputs: [],
      projects: [],
      workspaces: [],
      unread_announcements: [],
    },
    workbench: { items: [], counts: {} },
    page: "dashboard",
    loading: false,
    theme: "light",
    search: "",
    go: vi.fn(),
    refresh: vi.fn(),
    logout: vi.fn(),
    setTheme: vi.fn(),
    setSearch: vi.fn(),
  }),
}));

beforeEach(() => {
  localStorage.clear();
});
describe("collapsed sidebar", () => {
  it("shows only the current hint and clears it on leave, selection and expansion", async () => {
    const user = userEvent.setup();
    render(
      <TooltipProvider delayDuration={0}>
        <App />
      </TooltipProvider>,
    );
    const navigation = within(
      screen.getByRole("navigation", { name: "主导航" }),
    );
    const toggle = screen.getByRole("button", { name: "切换侧栏" });
    await user.click(toggle);
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    for (const name of ["总览", "我的待办", "会议倒计时", "研究项目", "成员"]) {
      await user.hover(navigation.getByRole("button", { name }));
      await waitFor(() =>
        expect(screen.getAllByRole("tooltip")).toHaveLength(1),
      );
      expect(screen.getByRole("tooltip")).toHaveTextContent(name);
    }
    await user.unhover(navigation.getByRole("button", { name: "成员" }));
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    await user.hover(navigation.getByRole("button", { name: "总览" }));
    await screen.findByRole("tooltip", { name: "总览" });
    await user.click(navigation.getByRole("button", { name: "总览" }));
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    await user.hover(navigation.getByRole("button", { name: "成员" }));
    await screen.findByRole("tooltip", { name: "成员" });
    await user.click(toggle);
    await user.unhover(toggle);
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    await user.hover(navigation.getByRole("button", { name: "成员" }));
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });

  it("takes the closed mobile navigation out of the focus order and returns focus on dismissal", async () => {
    const desktopMedia = window.matchMedia("(max-width: 800px)");
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...desktopMedia,
      media: query,
      matches: query === "(max-width: 800px)",
    }));
    const user = userEvent.setup();
    const view = render(
      <TooltipProvider>
        <App />
      </TooltipProvider>,
    );
    const sidebar = view.container.querySelector("aside");
    const toggle = screen.getByRole("button", { name: "切换侧栏" });
    expect(sidebar).toHaveAttribute("inert");
    await user.click(toggle);
    expect(sidebar).not.toHaveAttribute("inert");
    expect(screen.getByRole("button", { name: "总览" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(sidebar).toHaveAttribute("inert");
    expect(toggle).toHaveFocus();
  });
});
