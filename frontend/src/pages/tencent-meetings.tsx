import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  ChevronDown,
  CircleAlert,
  CircleCheck,
  Loader2,
  RefreshCw,
  Unlink,
  Video,
} from "lucide-react";
import { toast } from "sonner";
import {
  Button,
  Choice,
  Confirm,
  Input,
  Label,
  Modal,
} from "@/components/shared";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { api, APIError, captureWorkspace } from "@/lib/api";
import { useWorkspace } from "@/lib/workspace";
import type { Entity } from "@/lib/types";

interface Connection {
  available: boolean;
  status: "disconnected" | "authorizing" | "connected" | "active" | "expired";
  auth_url?: string;
  renewing?: boolean;
  nickname?: string;
  mode?: string;
  pattern?: string;
  visibility?: string;
  shared_group?: string;
  last_sync?: number;
  next_run?: number;
  interval_minutes?: number;
  syncing?: boolean;
  more?: boolean;
  imported?: number;
  with_minutes?: number;
  error?: string;
}
interface Calendar {
  events: Entity[];
  connection?: Connection;
}
type Change = (action: string, body?: object) => Promise<void>;
const endpoint = "/tencent-meetings";
export const hints: Record<string, string> = {
  partial: "目前只读到了部分纪要，稍后会自动检查。",
  restricted:
    "连接的腾讯会议账号没有这份回顾的查看权限，也暂未找到可读取的元宝笔记。",
  pending: "纪要正在处理或排队同步，稍后会自动检查。",
  missing: "这场会议暂时没有可读取的回顾智能纪要或元宝笔记。",
  unavailable:
    "暂未读到纪要，系统会稍后重试。你也可以在腾讯会议中查看「回顾」或「元宝笔记」。",
};

export function meetingGroupLabel(value?: string) {
  if (value === "all") return "全体组会";
  return value?.startsWith("sub:") ? value.slice(4) : "待分类";
}

function displayTime(seconds?: number) {
  if (!seconds) return "尚未同步";
  return new Date(seconds * 1000).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function safeLink(raw?: string) {
  if (!raw) return "";
  try {
    const url = new URL(raw);
    if (
      url.origin === "https://meeting.tencent.com" &&
      !url.username &&
      !url.password &&
      url.pathname === "/marketplace/tencentmeeting-cli-auth.html" &&
      url.searchParams.get("code")
    ) {
      return url.href;
    }
  } catch {
    /* Never render an unrecognised authorization URL. */
  }
  return "";
}

const intervalOptions = [15, 30, 60, 120, 360, 720, 1440];
function intervalLabel(minutes = 720) {
  return minutes < 60 ? `每 ${minutes} 分钟` : `每 ${minutes / 60} 小时`;
}

interface Preview {
  preview: string;
  items: Entity[];
  more: boolean;
  warning?: string;
  since?: string;
}

function MeetingPicker({
  onExpired,
  connection,
  change,
  close,
}: {
  connection: Connection;
  change: Change;
  close: () => void;
  onExpired: () => void;
}) {
  const [preview, setPreview] = useState<Preview>();
  const [chosen, setChosen] = useState<string[]>([]);
  const [only, setOnly] = useState(true);
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState("全部");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const { state } = useWorkspace();
  const groups = [
    ...new Set(
      (state?.members || [])
        .map((m) => String(m.group || "").trim())
        .filter(Boolean),
    ),
  ];
  const [audience, setAudience] = useState(
    connection.visibility === "group"
      ? "group"
      : connection.visibility === "subgroup"
        ? "sub:" + connection.shared_group
        : "private",
  );
  async function read(more = false, older = false) {
    if (pending.current) return;
    pending.current = true;
    setLoading(true);
    setError("");
    const scope = captureWorkspace();
    try {
      const list = await api<Preview>(
        endpoint + "/browse",
        more ? { preview: preview?.preview, older } : {},
        "POST",
        scope,
      );
      if (!scope.isCurrent()) return;
      setPreview(list);
      setChosen((ids) =>
        ids.filter((id) => list.items.some((i) => i.id === id && !i.added)),
      );
    } catch (err) {
      if (!scope.isCurrent()) return;
      if (err instanceof APIError && err.code === "tencent_login_required") {
        onExpired();
      } else setError((err as Error).message);
    } finally {
      pending.current = false;
      setLoading(false);
    }
  }
  useEffect(() => {
    void read();
  }, []);
  const items = (preview?.items || [])
    .filter(
      (i) =>
        (tab === "全部" || (tab === "未结束") === i.upcoming) &&
        [i.title, i.date, i.time]
          .join(" ")
          .toLowerCase()
          .includes(query.trim().toLowerCase()),
    )
    .sort(
      (a, b) =>
        Number(b.upcoming) - Number(a.upcoming) ||
        (a.upcoming ? 1 : -1) *
          (a.date + a.time).localeCompare(b.date + b.time),
    );
  async function add() {
    if (!chosen.length || pending.current) return;
    pending.current = true;
    setSaving(true);
    setError("");
    try {
      await change("pick", {
        preview: preview?.preview,
        ids: chosen,
        selected_only: only,
        visibility: audience.startsWith("sub:") ? "subgroup" : audience,
        shared_group: audience.startsWith("sub:") ? audience.slice(4) : "",
      });
      toast.success(`已添加 ${chosen.length} 场会议，入会链接和纪要将自动更新`);
      close();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }
  return (
    <Modal
      open
      wide
      onOpenChange={(v) => {
        if (!v && !saving) close();
      }}
      title="选择腾讯会议"
      description="默认显示未结束和近 30 天已结束的会议，可继续加载更早的记录。"
    >
      <div className="space-y-3 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <Input
            type="search"
            aria-label="搜索会议"
            className="min-w-36 flex-1"
            placeholder="搜索会议名称或日期"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <Choice
            label="会议状态"
            value={tab}
            options={["全部", "未结束", "已结束"]}
            onChange={setTab}
            className="w-28"
            allowEmpty={false}
          />
          <Button
            variant="outline"
            disabled={loading || saving}
            onClick={() => void read()}
          >
            <RefreshCw />
            刷新列表
          </Button>
        </div>
        <div className="max-h-[40dvh] overflow-y-auto rounded-lg border divide-y">
          {items.map((i) => (
            <label
              key={i.id}
              className="flex cursor-pointer items-center gap-3 px-3 py-3 hover:bg-muted/60"
            >
              <input
                type="checkbox"
                className="size-4 shrink-0 accent-blue-600"
                checked={i.added || chosen.includes(i.id)}
                disabled={i.added || saving || loading}
                onChange={(e) =>
                  setChosen(
                    e.target.checked
                      ? [...chosen, i.id]
                      : chosen.filter((k) => k !== i.id),
                  )
                }
              />
              <span className="min-w-0 flex-1">
                <strong className="block wrap-anywhere font-medium">
                  {i.title}
                </strong>
                <span className="mt-1 block text-xs text-muted-foreground">
                  {i.date}　{i.time} · {i.upcoming ? "未结束" : "已结束"} ·{" "}
                  {meetingGroupLabel(i.meeting_group)}
                </span>
              </span>
              {i.added && <span className="status status-gray">已添加</span>}
            </label>
          ))}
          {loading ? (
            <p
              className="flex items-center justify-center gap-2 p-6 text-muted-foreground"
              role="status"
            >
              <Loader2 className="size-4 animate-spin" />
              正在读取腾讯会议…
            </p>
          ) : (
            !items.length &&
            !error && (
              <p className="p-6 text-center text-muted-foreground">
                {query || tab !== "全部"
                  ? "没有匹配的会议"
                  : "腾讯会议暂未返回可添加的会议"}
              </p>
            )
          )}
          {preview && !loading && (
            <Button
              className="w-full"
              variant="ghost"
              disabled={saving}
              onClick={() => void read(true, !preview.more)}
            >
              {preview.more
                ? "加载更多会议"
                : `查看更早 30 天${preview.since ? "（" + preview.since + " 之前）" : ""}`}
            </Button>
          )}
        </div>
        {preview?.warning && (
          <p role="status" className="text-amber-600">
            {preview.warning}
          </p>
        )}
        <div className="space-y-2 rounded-lg bg-muted/60 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <Label htmlFor="pick-sharing">所选会议可见范围</Label>
            <Choice
              id="pick-sharing"
              className="w-44"
              label="所选会议可见范围"
              allowEmpty={false}
              disabled={saving}
              value={audience}
              onChange={setAudience}
              options={[
                { label: "仅自己", value: "private" },
                { label: "全课题组", value: "group" },
                ...groups.map((g) => ({ label: g, value: "sub:" + g })),
              ]}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {audience === "private"
              ? "仅你能查看本次添加的会议。"
              : "所选范围的成员可使用入会链接并阅读会后纪要。"}
          </p>
          {connection.mode !== "selected" && (
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                className="mt-1"
                checked={only}
                disabled={saving}
                onChange={(e) => setOnly(e.target.checked)}
              />
              今后仅手动添加新会议
            </label>
          )}
          <p className="text-xs text-muted-foreground">
            {only
              ? "已添加的会议会继续自动更新，其他会议不会自动加入。"
              : "保留现有自动添加规则，符合规则的会议仍会加入日程。"}
          </p>
        </div>
        {error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" disabled={saving} onClick={close}>
            取消
          </Button>
          <Button
            disabled={
              loading || saving || !chosen.length || chosen.length > 100
            }
            onClick={() => void add()}
          >
            {saving
              ? "正在添加…"
              : chosen.length > 100
                ? "每次最多 100 场"
                : `添加到日程（${chosen.length}）`}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function Settings({
  openPicker,
  connection,
  change,
  busy,
}: {
  connection: Connection;
  change: Change;
  busy: boolean;
  openPicker: () => void;
}) {
  const { state } = useWorkspace();
  const [interval, setIntervalMinutes] = useState(
    String(connection.interval_minutes || 720),
  );
  const [mode, setMode] = useState(connection.mode || "keyword");
  const [pattern, setPattern] = useState(
    connection.mode ? connection.pattern || "" : "组会",
  );
  const [visibility, setVisibility] = useState(
    connection.visibility || "private",
  );
  const [group, setGroup] = useState(connection.shared_group || "");
  const groups = [
    ...new Set(
      (state?.members || [])
        .map((m) => String(m.group || "").trim())
        .filter(Boolean),
    ),
  ];
  const [editing, setEditing] = useState(connection.status === "connected");
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  const enabled = connection.status === "active";
  const expired = connection.status === "expired";
  const locked = busy || connection.syncing;
  const audience =
    connection.visibility === "subgroup"
      ? connection.shared_group
      : connection.visibility === "group"
        ? "全课题组"
        : "仅自己";
  async function submit(action: string, body?: object) {
    setError("");
    try {
      await change(action, body);
      setEditing(false);
    } catch (err) {
      setError((err as Error).message);
    }
  }
  return (
    <div className="space-y-5">
      <div className="rounded-lg border bg-muted/40 p-4 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            {expired || !connection.available ? (
              <span role="status" className="status status-amber">
                <CircleAlert className="size-3.5" aria-hidden="true" />
                {expired ? "授权已失效" : "服务不可用"}
              </span>
            ) : (
              <span role="status" className="status status-green">
                <CircleCheck className="size-3.5" aria-hidden="true" />
                已连接
              </span>
            )}
            <strong className="min-w-0 [overflow-wrap:anywhere]">
              {connection.nickname || "腾讯会议账号"}
            </strong>
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="outline" size="sm" disabled={busy}>
                账号管理
                <ChevronDown aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                variant="destructive"
                onSelect={() => setConfirm(true)}
              >
                <Unlink aria-hidden="true" />
                断开连接
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        {enabled && (
          <div className="mt-3 space-y-1 text-xs leading-5 text-muted-foreground">
            <p>
              {connection.mode === "all"
                ? "全部会议"
                : connection.mode === "selected"
                  ? "仅手动添加"
                  : connection.mode === "code"
                    ? "会议号 " + connection.pattern
                    : "标题包含「" + connection.pattern + "」"}{" "}
              · {audience}可见
            </p>
            <p aria-live="polite">
              {connection.syncing
                ? "正在同步组会和 AI 纪要…"
                : "上次同步 " +
                  displayTime(connection.last_sync) +
                  " · 下次 " +
                  displayTime(connection.next_run)}
            </p>
            {connection.more && <p>仍有较早的会议待导入，下次同步会继续。</p>}
            {!!connection.last_sync && !connection.syncing && (
              <p>
                {connection.imported
                  ? `该账号已导入 ${connection.imported} 场组会，其中 ${connection.with_minutes} 场有纪要。`
                  : "尚未导入会议，可以点击「选择会议」手动添加。"}
              </p>
            )}
          </div>
        )}
      </div>
      {expired ? (
        <div className="space-y-3 text-sm">
          <p className="text-muted-foreground">
            请用原腾讯会议账号重新授权。已导入的会议和纪要会保留，授权成功后按原来的范围和间隔继续同步。
          </p>
          <div className="flex justify-end">
            <Button
              disabled={busy || !connection.available}
              onClick={() => void submit("renew")}
            >
              重新授权
            </Button>
          </div>
        </div>
      ) : editing ? (
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit("configure", {
              mode,
              pattern: ["selected", "all"].includes(mode) ? "" : pattern,
              interval_minutes: Number(interval),
              visibility,
              shared_group: visibility === "subgroup" ? group : "",
            });
          }}
        >
          <div className="field">
            <Label htmlFor="meeting-rule">同步哪些组会</Label>
            <Choice
              id="meeting-rule"
              label="同步哪些组会"
              value={mode}
              allowEmpty={false}
              options={[
                { value: "keyword", label: "按标题关键词" },
                { value: "code", label: "按固定会议号" },
                { value: "all", label: "全部会议" },
                { value: "selected", label: "仅手动添加" },
              ]}
              onChange={(next) => {
                setMode(next);
                setPattern(next === "keyword" ? "组会" : "");
              }}
            />
          </div>
          {mode === "selected" ? (
            <p className="rounded-md bg-muted p-3 text-sm">
              保存设置后，点击「选择会议」勾选需要添加的会议。已添加的会议仍会自动更新。
            </p>
          ) : mode === "all" ? (
            <p className="rounded-md bg-muted p-3 text-sm">
              将导入这个账号可读取的待开始、进行中和近 30
              天已结束的会议。请确认账号只用于本组组会。
            </p>
          ) : (
            <div className="field">
              <Label htmlFor="meeting-match">
                {mode === "code" ? "腾讯会议号" : "标题关键词"}
              </Label>
              <Input
                id="meeting-match"
                required
                maxLength={80}
                value={pattern}
                onChange={(e) => setPattern(e.target.value)}
                placeholder={
                  mode === "code" ? "例如 123 456 789" : "例如 医学视觉组会"
                }
              />
            </div>
          )}
          <div className="field">
            <Label htmlFor="meeting-interval">自动同步间隔</Label>
            <Choice
              id="meeting-interval"
              label="自动同步间隔"
              value={interval}
              allowEmpty={false}
              onChange={setIntervalMinutes}
              options={intervalOptions.map((n) => ({
                label: intervalLabel(n),
                value: String(n),
              }))}
            />
            <p className="text-xs text-muted-foreground">
              间隔越短，消耗的腾讯会议每日调用额度越多。
            </p>
          </div>
          <div className="field">
            <Label htmlFor="meeting-audience">日程和 AI 纪要可见范围</Label>
            <Choice
              id="meeting-audience"
              label="日程和 AI 纪要可见范围"
              value={visibility}
              allowEmpty={false}
              options={[
                { value: "private", label: "仅自己" },
                { value: "subgroup", label: "指定小组" },
                { value: "group", label: "全课题组" },
              ]}
              onChange={setVisibility}
            />
          </div>
          {visibility === "subgroup" && (
            <div className="field">
              <Label htmlFor="meeting-group">共享小组</Label>
              <Choice
                id="meeting-group"
                label="共享小组"
                value={group}
                options={groups}
                placeholder={
                  groups.length
                    ? "选择组会所属的小组"
                    : "请先在成员管理中分配小组"
                }
                onChange={setGroup}
              />
            </div>
          )}
          <p className="text-xs leading-5 text-muted-foreground">
            保存后立即检查，之后{intervalLabel(Number(interval))}检查一次。
            {enabled &&
              "更改范围后，原记录先收回为仅自己可见，再按新规则共享。"}
            {visibility !== "private" && "所选成员可以使用入会链接并阅读纪要。"}
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            {enabled && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setIntervalMinutes(
                    String(connection.interval_minutes || 720),
                  );
                  setMode(connection.mode || "keyword");
                  setPattern(connection.pattern || "");
                  setVisibility(connection.visibility || "private");
                  setGroup(connection.shared_group || "");
                  setError("");
                  setEditing(false);
                }}
              >
                取消
              </Button>
            )}
            <Button
              type="submit"
              disabled={
                locked ||
                (!["all", "selected"].includes(mode) && !pattern.trim()) ||
                (visibility === "subgroup" && !groups.includes(group))
              }
            >
              {enabled ? "保存并同步" : "开启自动同步"}
            </Button>
          </div>
        </form>
      ) : (
        enabled && (
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              variant="outline"
              disabled={locked || !connection.available}
              onClick={openPicker}
            >
              选择会议
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                setMode(connection.mode || "keyword");
                setPattern(connection.pattern || "");
                setIntervalMinutes(String(connection.interval_minutes || 720));
                setVisibility(connection.visibility || "private");
                setGroup(connection.shared_group || "");
                setEditing(true);
              }}
              disabled={locked}
            >
              同步设置
            </Button>
            <Button
              disabled={locked || !connection.available}
              onClick={() => void submit("sync")}
            >
              <RefreshCw className={locked ? "animate-spin" : ""} />
              {connection.syncing ? "同步中…" : "立即同步"}
            </Button>
          </div>
        )
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <Confirm
        open={confirm}
        onOpenChange={setConfirm}
        title="断开腾讯会议连接？"
        description="停止自动同步并清除服务器上的授权。已导入的组会和纪要仅自己可见，腾讯会议原始记录保持不变。"
        confirmLabel="断开连接"
        onConfirm={() => change("disconnect")}
      />
    </div>
  );
}

function ConnectionDialog({
  openPicker,
  connection,
  close,
  change,
  busy,
}: {
  connection: Connection;
  close: () => void;
  change: Change;
  busy: boolean;
  openPicker: () => void;
}) {
  const [error, setError] = useState("");
  const link = safeLink(connection.auth_url);
  const pending = connection.status === "authorizing";
  const connected = !pending && connection.status !== "disconnected";
  return (
    <Modal
      open
      onOpenChange={(v) => !v && close()}
      title="腾讯会议同步"
      description={
        connection.status === "active" && connection.available
          ? `自动同步已开启，${intervalLabel(connection.interval_minutes)}检查一次。会前同步入会链接，会后优先导入「回顾」智能纪要，其次读取元宝笔记。`
          : "将组会导入日程，自动同步入会链接和会后纪要。"
      }
    >
      {!connection.available && (
        <p role="alert" className="form-error">
          服务器暂未启用腾讯会议连接。
        </p>
      )}
      {(error || connection.error) && (
        <p role="alert" className="form-error">
          {error || connection.error}
        </p>
      )}
      {connected ? (
        <Settings
          connection={connection}
          change={change}
          busy={busy}
          openPicker={openPicker}
        />
      ) : (
        <div className="space-y-4 text-sm leading-6">
          {pending ? (
            <>
              <p role="status">
                {link
                  ? connection.renewing
                    ? "请在 5 分钟内使用原腾讯会议账号完成授权，系统会自动恢复同步。"
                    : "请在 5 分钟内到腾讯会议完成授权，再返回这里选择同步范围。"
                  : "等待腾讯会议授权…"}
              </p>
              <div className="flex flex-wrap justify-end gap-2">
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    void change("cancel").catch((e) => setError(e.message))
                  }
                >
                  取消授权
                </Button>
                {link && (
                  <Button asChild>
                    <a href={link} target="_blank" rel="noopener noreferrer">
                      前往腾讯会议授权
                      <ArrowUpRight />
                    </a>
                  </Button>
                )}
              </div>
            </>
          ) : (
            <>
              <p>
                用平时开组会的个人账号在腾讯会议官方页面授权。服务器会保留加密凭据，供后台同步使用。授权后还需选择组会和可见范围。
              </p>
              <p className="text-muted-foreground">
                腾讯授权页可能列出管理会议等权限。平台只查询会议记录和已有纪要，不下载音视频。同步会使用腾讯会议的每日调用额度。
              </p>
              <div className="flex justify-end">
                <Button
                  disabled={busy || !connection.available}
                  onClick={() => {
                    setError("");
                    void change("connect").catch((e) => setError(e.message));
                  }}
                >
                  <Video />
                  连接腾讯会议
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </Modal>
  );
}

// Use text nodes even when Tencent returns Markdown. Remote links, HTML and
// image URLs in meeting notes must not execute or trigger network requests.
export function MinuteText({ text }: { text: string }) {
  return (
    <div className="space-y-2 break-words text-sm leading-7 [overflow-wrap:anywhere]">
      {text.split(/\r?\n/).map((line, index) => {
        const heading = /^#{1,6}\s+/.test(line);
        const content = line
          .replace(/^#{1,6}\s+/, "")
          .replace(/^[-*]\s+/, "• ");
        return (
          <p
            key={index}
            className={heading ? "pt-2 font-semibold" : "whitespace-pre-wrap"}
          >
            {content
              .split(/(\*\*[^*]+\*\*)/g)
              .map((part, i) =>
                i % 2 ? <strong key={i}>{part.slice(2, -2)}</strong> : part,
              )}
          </p>
        );
      })}
    </div>
  );
}

export function useTencentMeetings(enabled: boolean) {
  const { user } = useWorkspace();
  const [calendar, setCalendar] = useState<Calendar>();
  const [settings, setSettings] = useState(false);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const sequence = useRef(0);
  const reload = useCallback(async () => {
    const scope = captureWorkspace();
    const request = ++sequence.current;
    try {
      const data = await api<Calendar>(endpoint, undefined, "GET", scope);
      if (scope.isCurrent() && request === sequence.current) {
        setCalendar(data);
        setError("");
      }
    } catch (err) {
      if (scope.isCurrent() && request === sequence.current) {
        setError((err as Error).message);
      }
    }
  }, []);
  useEffect(() => {
    setSettings(false);
    setPicking(false);
    setCalendar(undefined);
    setError("");
    setBusy(false);
    if (!enabled) return;
    void reload();
    const timer = window.setInterval(() => {
      if (!document.hidden) void reload();
    }, 60000);
    window.addEventListener("focus", reload);
    return () => {
      sequence.current++;
      window.clearInterval(timer);
      window.removeEventListener("focus", reload);
    };
  }, [enabled, reload, user?.id, user?.group_id]);
  const connection = calendar?.connection;
  const waiting = connection?.status === "authorizing" || connection?.syncing;
  useEffect(() => {
    if (picking && connection?.status !== "active") {
      setPicking(false);
      if (connection?.status === "expired") setSettings(true);
    }
  }, [picking, connection?.status]);
  useEffect(() => {
    if (!enabled || !waiting || error) return;
    const timer = window.setTimeout(reload, 2200);
    return () => window.clearTimeout(timer);
  }, [enabled, waiting, reload, calendar, error]);
  const change: Change = async (action, body = {}) => {
    const scope = captureWorkspace();
    setBusy(true);
    try {
      await api(endpoint + "/" + action, body, "POST", scope);
      if (!scope.isCurrent()) return;
      await reload();
      if (scope.isCurrent() && action === "configure")
        toast.success("已开启自动同步");
    } finally {
      if (scope.isCurrent()) setBusy(false);
    }
  };
  const items = enabled ? calendar?.events || [] : [];
  return {
    items,
    reload,
    change,
    loaded: !!calendar,
    button: enabled && user?.role === "teacher" && connection && (
      <>
        {connection.status === "active" && (
          <Button
            variant="outline"
            disabled={waiting || busy || !connection.available}
            onClick={() => setPicking(true)}
          >
            选择会议
          </Button>
        )}
        <Button variant="outline" onClick={() => setSettings(true)}>
          {waiting ? <Loader2 className="animate-spin" /> : <Video />}
          {connection.syncing ? "同步中…" : "腾讯会议"}
          {(connection.error || connection.status === "expired") && (
            <span className="text-destructive">
              {connection.status === "expired" ? "需重新授权" : "需处理"}
            </span>
          )}
        </Button>
      </>
    ),
    panels: enabled && (
      <>
        {error && (
          <p role="alert" className="form-error mb-4">
            腾讯会议加载失败，{error}
            <Button variant="link" size="sm" onClick={() => void reload()}>
              重试
            </Button>
          </p>
        )}
        {settings && connection && (
          <ConnectionDialog
            connection={connection}
            change={change}
            busy={busy}
            openPicker={() => setPicking(true)}
            close={() => setSettings(false)}
          />
        )}
        {picking && connection?.status === "active" && (
          <MeetingPicker
            connection={connection}
            change={change}
            onExpired={() => void reload()}
            close={() => setPicking(false)}
          />
        )}
      </>
    ),
  };
}
