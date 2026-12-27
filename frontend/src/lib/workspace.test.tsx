import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceProvider, useWorkspace } from "./workspace";
import { setWorkspaceId } from "./api";

const teacher = {
  id: "1",
  name: "教师",
  role: "teacher",
  group_id: 1,
  roles: [],
};
function state(id: number) {
  return {
    user: { ...teacher, group_id: id },
    research_group: { id, name: id === 1 ? "研究生" : "本科生" },
  };
}
function response(data: unknown, status = 200) {
  return { ok: status < 400, status, json: async () => data } as Response;
}
function Probe() {
  const {
    state,
    user,
    workbench,
    loading,
    refresh,
    switchWorkspace,
    login,
    logout,
  } = useWorkspace();
  return (
    <>
      <output data-testid="space">{state?.research_group.name || ""}</output>
      <output data-testid="loading">{String(loading)}</output>
      <output data-testid="forced">{String(!!user?.force_password)}</output>
      <output data-testid="work">{workbench.items[0]?.title || ""}</output>
      <button onClick={() => refresh().catch(() => {})}>刷新</button>
      <button onClick={() => login("next", "password")}>重新登录</button>
      <button onClick={() => logout().catch(() => {})}>退出</button>
      <button onClick={() => switchWorkspace(2).catch(() => {})}>
        切换本科生
      </button>
    </>
  );
}
beforeEach(() => {
  setWorkspaceId("");
  sessionStorage.clear();
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
});

describe("independent workspace navigation", () => {
  it("clears the workspace and workbench as soon as logout starts", async () => {
    let finishLogout: (result: Response) => void = () => {};
    const logout = new Promise<Response>((resolve) => {
      finishLogout = resolve;
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      if (url === "/api/me") return response({ user: teacher, csrf: "csrf" });
      if (url === "/api/workbench")
        return response({ items: [{ title: "待退出会话的待办" }] });
      if (url === "/api/logout") return logout;
      return response(state(1));
    });
    render(
      <WorkspaceProvider>
        <Probe />
      </WorkspaceProvider>,
    );
    await screen.findByText("待退出会话的待办");
    await userEvent.click(screen.getByRole("button", { name: "退出" }));
    expect(screen.getByTestId("space")).toBeEmptyDOMElement();
    expect(screen.getByTestId("work")).toBeEmptyDOMElement();
    await act(async () => finishLogout(response({ ok: true })));
    expect(screen.getByTestId("loading")).toHaveTextContent("false");
  });
  it("skips protected requests when the restored account needs a password change", async () => {
    const fetcher = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (url) =>
        url === "/api/me"
          ? response({ user: { ...teacher, force_password: 1 }, csrf: "csrf" })
          : response(
              { error: "修改密码", code: "force_password_required" },
              403,
            ),
      );
    render(
      <WorkspaceProvider>
        <Probe />
      </WorkspaceProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("loading")).toHaveTextContent("false"),
    );
    expect(screen.getByTestId("forced")).toHaveTextContent("true");
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(["/api/me"]);
  });

  it("enters the password gate after a coded 403 and stops issuing protected requests", async () => {
    let force = false;
    const fetcher = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (url) => {
        if (url === "/api/me") return response({ user: teacher, csrf: "csrf" });
        if (url === "/api/workbench")
          return response({ items: [{ title: "登录后的待办" }] });
        return force
          ? response(
              { code: "force_password_required", error: "请先改密" },
              403,
            )
          : response(state(1));
      });
    render(
      <WorkspaceProvider>
        <Probe />
      </WorkspaceProvider>,
    );
    await screen.findByText("登录后的待办");
    force = true;
    await userEvent.click(screen.getByRole("button", { name: "刷新" }));
    await waitFor(() =>
      expect(screen.getByTestId("forced")).toHaveTextContent("true"),
    );
    expect(screen.getByTestId("work")).toBeEmptyDOMElement();
    expect(screen.getByTestId("space")).toBeEmptyDOMElement();
    const requests = fetcher.mock.calls.length;
    await userEvent.click(screen.getByRole("button", { name: "刷新" }));
    expect(fetcher).toHaveBeenCalledTimes(requests);
  });

  it("keeps newer same-workspace snapshots when overlapping refreshes finish out of order", async () => {
    let pendingState = false;
    let nextState = state(1);
    let finishOld: (result: Response) => void = () => {};
    const oldResponse = new Promise<Response>((resolve) => {
      finishOld = resolve;
    });
    const fetcher = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (url) => {
        if (url === "/api/me") return response({ user: teacher, csrf: "csrf" });
        if (url === "/api/workbench")
          return response({ items: [{ title: "已加载待办" }] });
        return pendingState ? oldResponse : response(nextState);
      });
    render(
      <WorkspaceProvider>
        <Probe />
      </WorkspaceProvider>,
    );
    await screen.findByText("已加载待办");
    pendingState = true;
    await userEvent.click(screen.getByRole("button", { name: "刷新" }));
    pendingState = false;
    nextState = {
      ...state(1),
      research_group: { id: 1, name: "更新后的工作空间" },
    };
    await userEvent.click(screen.getByRole("button", { name: "刷新" }));
    await screen.findByText("更新后的工作空间");
    await act(async () => finishOld(response(state(1))));
    expect(screen.getByTestId("space")).toHaveTextContent("更新后的工作空间");
    expect(
      fetcher.mock.calls.filter(([url]) => url === "/api/workbench"),
    ).toHaveLength(2);
  });

  it("ignores a stale 401 from a previous session even after a new login", async () => {
    let stale = false;
    let release: (result: Response) => void = () => {};
    const delayed = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const nextTeacher = { ...teacher, id: "2", group_id: 2 };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      if (url === "/api/me") return response({ user: teacher, csrf: "old" });
      if (url === "/api/login")
        return response({
          user: nextTeacher,
          csrf: "new",
        });
      if (url === "/api/workbench")
        return response({ items: [{ title: stale ? "新会话" : "旧会话" }] });
      if (!stale) return response(state(1));
      if (firstRefresh) {
        firstRefresh = false;
        return delayed;
      }
      return response({ ...state(2), user: nextTeacher });
    });
    let firstRefresh = true;
    render(
      <WorkspaceProvider>
        <Probe />
      </WorkspaceProvider>,
    );
    await screen.findByText("旧会话");
    stale = true;
    await userEvent.click(screen.getByRole("button", { name: "刷新" }));
    await userEvent.click(screen.getByRole("button", { name: "重新登录" }));
    await screen.findByText("新会话");
    await act(async () => release(response({ error: "请先登录" }, 401)));
    expect(screen.getByTestId("space")).toHaveTextContent("本科生");
    expect(screen.getByTestId("work")).toHaveTextContent("新会话");
  });
  it("clears the old view if the session expires during a switch", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, options) => {
      if (url === "/api/me") return response({ user: teacher, csrf: "csrf" });
      if (url === "/api/workbench") return response({ items: [], counts: {} });
      return (options?.headers as Record<string, string>)["X-Workspace-ID"] ===
        "2"
        ? response({ error: "请先登录" }, 401)
        : response(state(1));
    });
    render(
      <WorkspaceProvider>
        <Probe />
      </WorkspaceProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("space")).toHaveTextContent("研究生"),
    );
    await userEvent.click(screen.getByRole("button", { name: "切换本科生" }));
    await waitFor(() =>
      expect(screen.getByTestId("loading")).toHaveTextContent("false"),
    );
    expect(screen.getByTestId("space")).toBeEmptyDOMElement();
  });
  it("rejects stale refresh results from the previous space and restores the selected space on reload", async () => {
    let delayHome = false;
    let resolveHome: (value: Response) => void = () => {};
    const fetcher = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (url, options) => {
        if (url === "/api/me") return response({ user: teacher, csrf: "csrf" });
        if (url === "/api/workbench")
          return response({ items: [], counts: {} });
        const id = Number(
          (options?.headers as Record<string, string>)["X-Workspace-ID"],
        );
        if (id === 1 && delayHome)
          return new Promise<Response>((resolve) => {
            resolveHome = resolve;
          });
        return response(state(id));
      });
    const view = render(
      <WorkspaceProvider>
        <Probe />
      </WorkspaceProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("space")).toHaveTextContent("研究生"),
    );
    delayHome = true;
    await userEvent.click(screen.getByRole("button", { name: "刷新" }));
    await userEvent.click(screen.getByRole("button", { name: "切换本科生" }));
    await waitFor(() =>
      expect(screen.getByTestId("space")).toHaveTextContent("本科生"),
    );
    await act(async () => resolveHome(response(state(1))));
    expect(screen.getByTestId("space")).toHaveTextContent("本科生");
    expect(sessionStorage.getItem("medai-workspace-1")).toBe("2");
    view.unmount();
    setWorkspaceId("");
    render(
      <WorkspaceProvider>
        <Probe />
      </WorkspaceProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("loading")).toHaveTextContent("false"),
    );
    expect(screen.getByTestId("space")).toHaveTextContent("本科生");
    expect(fetcher).toHaveBeenCalledWith(
      "/api/state",
      expect.objectContaining({ headers: { "X-Workspace-ID": "2" } }),
    );
  });
  it("returns to the original space if access to the remembered space has been revoked", async () => {
    sessionStorage.setItem("medai-workspace-1", "2");
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, options) => {
      if (url === "/api/me") return response({ user: teacher, csrf: "csrf" });
      if (url === "/api/workbench") return response({ items: [], counts: {} });
      return (options?.headers as Record<string, string>)["X-Workspace-ID"] ===
        "2"
        ? response({ error: "无权访问" }, 403)
        : response(state(1));
    });
    render(
      <WorkspaceProvider>
        <Probe />
      </WorkspaceProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("loading")).toHaveTextContent("false"),
    );
    expect(screen.getByTestId("space")).toHaveTextContent("研究生");
    expect(sessionStorage.getItem("medai-workspace-1")).toBeNull();
  });
});
