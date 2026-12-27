import { describe, it, expect, vi } from "vitest";
import {
  advanceSessionEpoch,
  api,
  apiDownload,
  setCsrf,
  setWorkspaceId,
  uploadFile,
} from "./api";
describe("Python API client", () => {
  it("preserves session cookies and attaches CSRF only to writes", async () => {
    setWorkspaceId("");
    const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
    } as Response);
    setCsrf("test-csrf");
    await api("/state");
    expect(fetcher).toHaveBeenLastCalledWith(
      "/api/state",
      expect.objectContaining({
        method: "GET",
        credentials: "same-origin",
        headers: {},
      }),
    );
    await api("/records/reports/r1", { comment: "导师意见" }, "PUT");
    expect(fetcher).toHaveBeenLastCalledWith(
      "/api/records/reports/r1",
      expect.objectContaining({
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": "test-csrf",
        },
        body: JSON.stringify({ comment: "导师意见" }),
      }),
    );
  });
  it("pins each request and attachment link to the selected workspace", async () => {
    setWorkspaceId(17);
    const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        reports: [
          {
            task_progress: [{ images: [{ url: "/api/attachments/proof" }] }],
          },
        ],
      }),
    } as Response);
    const result = await api("/state");
    expect(fetcher).toHaveBeenLastCalledWith(
      "/api/state",
      expect.objectContaining({ headers: { "X-Workspace-ID": "17" } }),
    );
    expect(result.reports[0].task_progress[0].images[0].url).toBe(
      "/api/attachments/proof?workspace_id=17",
    );
    setWorkspaceId("");
  });
  it("surfaces permission errors and clears authentication on session expiry", async () => {
    const listener = vi.fn();
    window.addEventListener("medai:unauthorized", listener);
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({ error: "请重新登录" }),
    } as Response);
    await expect(api("/finance")).rejects.toMatchObject({
      message: "请重新登录",
      status: 401,
    });
    expect(listener).toHaveBeenCalledOnce();
    window.removeEventListener("medai:unauthorized", listener);
  });

  it("uses an explicit workspace for an upload and the following write", async () => {
    setWorkspaceId(2);
    const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(
      async (path) =>
        ({
          ok: true,
          status: 200,
          json: async () =>
            path === "/api/attachments"
              ? { attachment: { id: "file", url: "/api/attachments/file" } }
              : { id: "record" },
        }) as Response,
    );
    const options = { workspaceId: 1 };
    const file = await uploadFile(new File(["abc"], "proof.txt"), {}, options);
    expect(file.url).toBe("/api/attachments/file?workspace_id=1");
    await api("/records/outputs", { attachments: [file] }, "POST", options);
    expect(
      fetcher.mock.calls.map(
        ([, request]) =>
          (request?.headers as Record<string, string>)["X-Workspace-ID"],
      ),
    ).toEqual(["1", "1"]);
    setWorkspaceId("");
  });

  it("refreshes a rejected CSRF token and waits for the user to retry the write", async () => {
    setCsrf("stale");
    setWorkspaceId(7);
    const fetcher = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (path, request) => {
        const token = (request?.headers as Record<string, string>)[
          "X-CSRF-Token"
        ];
        const result =
          path === "/api/me"
            ? { user: { id: 1 }, csrf: "current" }
            : token === "current"
              ? { ok: true }
              : { error: "安全校验失败", code: "csrf_invalid" };
        const ok = !("error" in result);
        return {
          ok,
          status: ok ? 200 : 403,
          json: async () => result,
        } as Response;
      });
    await expect(api("/records/literature", {})).rejects.toMatchObject({
      code: "csrf_invalid",
      status: 403,
      message: expect.stringContaining("请重试"),
    });
    expect(fetcher.mock.calls.map(([path]) => path)).toEqual([
      "/api/records/literature",
      "/api/me",
    ]);
    expect(fetcher.mock.calls[1][1]?.headers).toEqual({});
    await api("/records/literature", {});
    expect(fetcher.mock.lastCall?.[1]?.headers).toMatchObject({
      "X-CSRF-Token": "current",
      "X-Workspace-ID": "7",
    });
    setWorkspaceId("");
  });

  it("uses download filenames, scoped headers and a temporary Blob URL", async () => {
    vi.useFakeTimers();
    try {
      const names: string[] = [];
      vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
        function (this: HTMLAnchorElement) {
          expect(this).toBeInTheDocument();
          names.push(this.download);
        },
      );
      const fetcher = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(
          new Response("zip", {
            headers: {
              "Content-Disposition":
                "attachment; filename=\"backup.zip\"; filename*=UTF-8''%E5%A4%87%E4%BB%BD.zip",
            },
          }),
        )
        .mockResolvedValueOnce(
          new Response("csv", {
            headers: {
              "Content-Disposition":
                "attachment; filename=\"audit; 2026.csv\"; filename*=UTF-8''%broken",
            },
          }),
        )
        .mockResolvedValueOnce(new Response("json"));
      setCsrf("download-csrf");
      await apiDownload(
        "/platform/backups/download",
        { id: "manual/backup" },
        "POST",
        "fallback.zip",
        { workspaceId: 7 },
      );
      await apiDownload("/platform/audit-logs/export");
      await apiDownload(
        "/platform/audit-logs/export",
        undefined,
        "GET",
        "fallback.json",
      );
      expect(names).toEqual(["备份.zip", "audit; 2026.csv", "fallback.json"]);
      expect(fetcher.mock.calls[0][1]).toMatchObject({
        credentials: "same-origin",
        method: "POST",
        headers: {
          "X-Workspace-ID": "7",
          "X-CSRF-Token": "download-csrf",
          "Content-Type": "application/json",
        },
      });
      expect(document.querySelector("a[download]")).toBeNull();
      await vi.advanceTimersByTimeAsync(1000);
      expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:test-preview");
    } finally {
      vi.useRealTimers();
    }
  });

  it("recovers CSRF for downloads without resubmitting the request", async () => {
    setCsrf("expired-csrf");
    const fetcher = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        Response.json(
          { error: "安全校验失败", code: "csrf_invalid" },
          { status: 403 },
        ),
      )
      .mockResolvedValueOnce(
        Response.json({ user: { id: 1 }, csrf: "fresh-csrf" }),
      )
      .mockResolvedValueOnce(
        Response.json({ error: "当前密码不正确" }, { status: 403 }),
      );
    const path = "/platform/backups/download";
    await expect(apiDownload(path, {})).rejects.toMatchObject({
      status: 403,
      code: "csrf_invalid",
    });
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      "/api" + path,
      "/api/me",
    ]);
    await expect(apiDownload(path, {})).rejects.toMatchObject({
      status: 403,
      message: "当前密码不正确",
    });
    expect(fetcher.mock.lastCall?.[1]?.headers).toMatchObject({
      "X-CSRF-Token": "fresh-csrf",
    });
  });

  it("discards a download when the session changes while reading the attachment", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      blob: async () => {
        advanceSessionEpoch();
        return new Blob(["zip"]);
      },
    } as Response);
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click");
    await expect(apiDownload("/platform/backups/download", {})).rejects.toThrow(
      "登录状态已变更",
    );
    expect(click).not.toHaveBeenCalled();
  });
});
