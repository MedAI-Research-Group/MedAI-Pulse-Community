import type { Attachment, Session } from "./types";

let csrf = "";
let workspaceId = "";
let workspaceRevision = 0;
let sessionEpoch = 0;
let csrfRefresh: { epoch: number; promise: Promise<boolean> } | undefined;

export function getSessionEpoch() {
  return sessionEpoch;
}
export function advanceSessionEpoch() {
  return ++sessionEpoch;
}
export function setWorkspaceId(value: string | number) {
  const next = String(value);
  if (next !== workspaceId) workspaceRevision++;
  workspaceId = next;
}
export function getWorkspaceId() {
  return workspaceId;
}
export function captureWorkspace() {
  const epoch = sessionEpoch;
  const revision = workspaceRevision;
  const isCurrent = () =>
    epoch === sessionEpoch && revision === workspaceRevision;
  return {
    workspaceId,
    isCurrent,
    requireCurrent() {
      if (epoch !== sessionEpoch)
        throw new Error("登录状态已变更，请重新打开表单。");
      if (revision !== workspaceRevision)
        throw new Error("工作空间已切换，请在原工作空间重试。");
    },
  };
}
export function attachmentUrl(file: Pick<Attachment, "id"> & { url?: string }) {
  const pinned = /[?&]workspace_id=(\d+)(?:&|$)/.exec(file.url || "")?.[1];
  const workspace = pinned || workspaceId;
  return (
    "/api/attachments/" +
    encodeURIComponent(file.id) +
    (workspace ? "?workspace_id=" + encodeURIComponent(workspace) : "")
  );
}
function scopedAttachmentLinks(value: any, workspace: string): any {
  if (!workspace || !value || typeof value !== "object") return value;
  if (Array.isArray(value))
    return value.map((item) => scopedAttachmentLinks(item, workspace));
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      key === "url" &&
      typeof item === "string" &&
      item.startsWith("/api/attachments/")
        ? item.split("?")[0] + "?workspace_id=" + encodeURIComponent(workspace)
        : scopedAttachmentLinks(item, workspace),
    ]),
  );
}
export function setCsrf(value: string) {
  csrf = value;
}
export class APIError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
  ) {
    super(message);
  }
}
interface RequestOptions {
  workspaceId?: string | number;
}

function refreshCsrf(epoch: number) {
  if (csrfRefresh?.epoch === epoch) return csrfRefresh.promise;
  const promise = api<Session>("/me", undefined, "GET", { workspaceId: "" })
    .then((session) => {
      if (epoch !== sessionEpoch) return false;
      if (!session.user) {
        window.dispatchEvent(new Event("medai:unauthorized"));
        return false;
      }
      setCsrf(session.csrf || "");
      window.dispatchEvent(
        new CustomEvent("medai:session-refreshed", { detail: session }),
      );
      return true;
    })
    .catch(() => false)
    .finally(() => {
      if (csrfRefresh?.epoch === epoch) csrfRefresh = undefined;
    });
  csrfRefresh = { epoch, promise };
  return promise;
}

async function request(
  path: string,
  body?: unknown,
  method?: string,
  options: RequestOptions = {},
) {
  const verb = method?.toUpperCase() || (body === undefined ? "GET" : "POST");
  const requestWorkspace = String(options.workspaceId ?? workspaceId);
  const requestEpoch = sessionEpoch;
  const requestCsrf = csrf;
  let response: Response;
  try {
    response = await fetch("/api" + path, {
      method: verb,
      credentials: "same-origin",
      headers: {
        ...(requestWorkspace ? { "X-Workspace-ID": requestWorkspace } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(verb === "GET" ? {} : { "X-CSRF-Token": requestCsrf }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new APIError("无法连接平台服务，请检查网络后重试。", 0);
  }
  if (!response.ok) {
    const result = await response.json().catch(() => undefined);
    const code = result?.code;
    let message = result?.error || "操作失败，请重试";
    if (requestEpoch === sessionEpoch) {
      if (response.status === 401 && path !== "/login") {
        window.dispatchEvent(new Event("medai:unauthorized"));
      } else if (
        response.status === 403 &&
        code === "force_password_required"
      ) {
        window.dispatchEvent(new Event("medai:force-password"));
      } else if (
        response.status === 403 &&
        code === "csrf_invalid" &&
        path !== "/me"
      ) {
        const restored =
          csrf !== requestCsrf || (await refreshCsrf(requestEpoch));
        message = restored
          ? "安全校验失败，登录状态已刷新，请重试。"
          : "安全校验失败，请刷新页面后重试。";
      }
    }
    throw new APIError(message, response.status, code);
  }
  return { response, requestWorkspace, requestEpoch };
}

export async function api<T = any>(
  path: string,
  body?: unknown,
  method?: string,
  options?: RequestOptions,
): Promise<T> {
  const { response, requestWorkspace } = await request(
    path,
    body,
    method,
    options,
  );
  const result = await response.json().catch(() => undefined);
  if (result === undefined)
    throw new APIError("服务器返回了无法读取的内容", response.status);
  return scopedAttachmentLinks(result, requestWorkspace);
}

function attachmentFilename(disposition: string) {
  const encoded = /(?:^|;)\s*filename\*\s*=\s*UTF-8'[^']*'([^;]+)/i.exec(
    disposition,
  )?.[1];
  if (encoded) {
    try {
      return decodeURIComponent(encoded.trim());
    } catch {
      // Use the plain filename when the encoded parameter is malformed.
    }
  }
  const plain =
    /(?:^|;)\s*filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;"]+))/i.exec(
      disposition,
    );
  return plain?.[1]?.replace(/\\(.)/g, "$1") ?? plain?.[2]?.trim();
}

export async function apiDownload(
  path: string,
  body?: unknown,
  method?: string,
  fallbackFilename = "download",
  options?: RequestOptions,
): Promise<void> {
  const { response, requestEpoch } = await request(path, body, method, options);
  const blob = await response.blob().catch(() => {
    throw new APIError("服务器返回了无法读取的下载内容", response.status);
  });
  if (requestEpoch !== sessionEpoch)
    throw new APIError("登录状态已变更，请重新发起下载。", 0);
  const name = attachmentFilename(
    response.headers.get("Content-Disposition") || "",
  );
  downloadBlob(name || fallbackFilename, blob);
}

interface UploadOptions extends RequestOptions {
  requireCurrent?: () => void;
}
export function fileBase64(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(new Error(`无法读取文件 ${file.name}`));
    reader.readAsDataURL(file);
  });
}
export async function uploadFile(
  file: File,
  scope: Record<string, string> = {},
  options: UploadOptions = {},
): Promise<Attachment> {
  const requestWorkspace = options.workspaceId ?? workspaceId;
  options.requireCurrent?.();
  if (file.size > 25 * 1024 * 1024) throw new Error(`${file.name} 超过 25 MB`);
  const data = await fileBase64(file);
  options.requireCurrent?.();
  const result = await api<{ attachment: Attachment }>(
    "/attachments",
    {
      filename: file.name,
      mime_type: file.type,
      data,
      ...scope,
    },
    "POST",
    { workspaceId: requestWorkspace },
  );
  return result.attachment;
}
export async function upload(
  files: File[],
  scope: Record<string, string> = {},
  options: UploadOptions = captureWorkspace(),
): Promise<Attachment[]> {
  const request = {
    ...options,
    workspaceId: options.workspaceId ?? workspaceId,
  };
  const uploaded: Attachment[] = [];
  for (const file of files) {
    uploaded.push(await uploadFile(file, scope, request));
  }
  return uploaded;
}
export const dateTime = (value?: string) =>
  value
    ? new Date(value).toLocaleString("zh-CN", {
        timeZone: "Asia/Shanghai",
        hour12: false,
      })
    : "—";
export const today = () =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(
    new Date(),
  );
export const money = (cents?: number | null) =>
  cents == null
    ? "待确认"
    : new Intl.NumberFormat("zh-CN", {
        style: "currency",
        currency: "CNY",
      }).format(cents / 100);
export const unique = (values: unknown[]) =>
  [...new Set(values.filter(Boolean).map(String))].sort((a, b) =>
    a.localeCompare(b, "zh-CN"),
  );
export function download(
  name: string,
  content: string,
  type = "application/json",
) {
  downloadBlob(name, new Blob([content], { type }));
}

function downloadBlob(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  try {
    a.click();
  } finally {
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
