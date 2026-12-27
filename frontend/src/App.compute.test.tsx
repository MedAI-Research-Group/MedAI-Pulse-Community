import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "./App";
import { TooltipProvider } from "./components/ui/tooltip";
import { setCsrf } from "./lib/api";

const { account, integration, toastError } = vi.hoisted(() => ({
  account: {
    id: 1,
    name: "成员",
    group_id: 1,
    role: "student",
    roles: ["student"],
    active: 1,
  },
  integration: { enabled: true, access_level: "readonly", label: "算力平台" },
  toastError: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: { error: toastError } }));
vi.mock("./pages/dashboard", () => ({
  Dashboard: () => <h1>研究工作总览</h1>,
}));
vi.mock("./lib/workspace", () => ({
  useWorkspace: () => ({
    user: account,
    state: {
      research_group: { id: 1, name: "MedAI课题组" },
      compute_platform: integration,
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
  account.roles = ["student"];
  integration.enabled = true;
  integration.access_level = "readonly";
  toastError.mockClear();
  setCsrf("compute-csrf");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function showWorkspace() {
  render(
    <TooltipProvider delayDuration={0}>
      <App />
    </TooltipProvider>,
  );
  return within(screen.getByRole("navigation", { name: "主导航" }));
}

it.each(["admin", "member", "readonly"])(
  "shows the sidebar and command palette entry for %s",
  async (level) => {
    if (level === "admin") account.roles.push("admin");
    integration.access_level = level;
    const nav = showWorkspace();
    expect(nav.getByRole("button", { name: "算力平台" })).toBeEnabled();
    const sections = ["研究协作", "计算平台", "管理设置"].filter(
      (name) => level === "admin" || name !== "管理设置",
    );
    expect(
      nav
        .getAllByText(new RegExp(sections.join("|")))
        .map((heading) => heading.textContent),
    ).toEqual(sections);
    await userEvent.setup().keyboard("{Meta>}k{/Meta}");
    const palette = within(await screen.findByRole("dialog"));
    expect(palette.getByRole("option", { name: "算力平台" })).toBeVisible();
  },
);

it("hides both compute entries when integration is disabled", async () => {
  integration.enabled = false;
  const nav = showWorkspace();
  expect(nav.queryByText("计算平台")).not.toBeInTheDocument();
  expect(
    nav.queryByRole("button", { name: "算力平台" }),
  ).not.toBeInTheDocument();
  await userEvent.setup().keyboard("{Meta>}k{/Meta}");
  expect(
    within(await screen.findByRole("dialog")).queryByRole("option", {
      name: "算力平台",
    }),
  ).not.toBeInTheDocument();
});

function holdLaunch() {
  const popup = {
    opener: window,
    close: vi.fn(),
    location: { replace: vi.fn() },
  };
  const open = vi
    .spyOn(window, "open")
    .mockReturnValue(popup as unknown as Window);
  let finish!: (response: Response) => void;
  const fetch = vi.fn(() => {
    expect(open).toHaveBeenCalledWith("about:blank", "_blank");
    expect(popup.opener).toBeNull();
    return new Promise<Response>((resolve) => {
      finish = resolve;
    });
  });
  vi.stubGlobal("fetch", fetch);
  return {
    popup,
    fetch,
    respond: (data: object, status = 200) =>
      finish(Response.json(data, { status })),
  };
}

it("shows the collapsed hint, opens a safe tab synchronously and shows progress", async () => {
  localStorage.setItem("medai-sidebar-collapsed", "true");
  const launch = holdLaunch();
  const nav = showWorkspace();
  const button = nav.getByRole("button", { name: "算力平台" });
  const user = userEvent.setup();
  await user.hover(button);
  expect(
    await screen.findByRole("tooltip", { name: "算力平台" }),
  ).toBeVisible();
  await user.click(button);
  expect(button).toHaveAttribute("aria-busy", "true");
  expect(launch.fetch).toHaveBeenCalledWith(
    "/api/compute-platform/launch",
    expect.objectContaining({
      method: "POST",
      headers: expect.objectContaining({ "X-CSRF-Token": "compute-csrf" }),
    }),
  );
  const url = "https://compute.example.test/#/sso?code=example";
  launch.respond({ launch_url: url });
  await waitFor(() =>
    expect(launch.popup.location.replace).toHaveBeenCalledWith(url),
  );
  expect(button).toBeEnabled();
});

it("launches from the palette and closes the placeholder with an error toast on failure", async () => {
  const launch = holdLaunch();
  const nav = showWorkspace();
  const user = userEvent.setup();
  await user.keyboard("{Meta>}k{/Meta}");
  await user.click(
    within(await screen.findByRole("dialog")).getByRole("option", {
      name: "算力平台",
    }),
  );
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  launch.respond({ error: "算力平台暂不可用" }, 503);
  await waitFor(() =>
    expect(toastError).toHaveBeenCalledWith("算力平台暂不可用"),
  );
  expect(launch.popup.close).toHaveBeenCalled();
  expect(nav.getByRole("button", { name: "算力平台" })).toBeEnabled();
});

it("closes the mobile drawer as soon as compute is selected", async () => {
  const media = window.matchMedia("(max-width: 800px)");
  vi.spyOn(window, "matchMedia").mockReturnValue({ ...media, matches: true });
  const launch = holdLaunch();
  const nav = showWorkspace();
  const toggle = screen.getByRole("button", { name: "切换侧栏" });
  const user = userEvent.setup();
  await user.click(toggle);
  await user.click(nav.getByRole("button", { name: "算力平台" }));
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(toggle).toHaveFocus();
  const url = "https://compute.example.test/#/sso?code=mobile";
  launch.respond({ launch_url: url });
  await waitFor(() =>
    expect(launch.popup.location.replace).toHaveBeenCalledWith(url),
  );
});

it("opens the mentor dashboard in the current workspace", async () => {
  account.role = "teacher";
  try {
    const launch = holdLaunch();
    const nav = showWorkspace();
    await userEvent
      .setup()
      .click(nav.getByRole("button", { name: "导师用量大屏" }));
    expect(launch.fetch).toHaveBeenCalledWith(
      "/api/compute-platform/usage",
      expect.objectContaining({
        headers: expect.objectContaining({ "X-Workspace-ID": "1" }),
      }),
    );
    const url =
      "https://compute.example.test/#/sso?code=example&usageWorkspace=1";
    launch.respond({ launch_url: url });
    await waitFor(() =>
      expect(launch.popup.location.replace).toHaveBeenCalledWith(url),
    );
  } finally {
    account.role = "student";
  }
});
