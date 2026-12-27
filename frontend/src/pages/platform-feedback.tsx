import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  ArrowLeft,
  Bug,
  Check,
  ChevronDown,
  Globe2,
  History,
  ImagePlus,
  Lightbulb,
  LockKeyhole,
  MessageSquareText,
  Plus,
  RefreshCw,
  Send,
  X,
} from "lucide-react";
import { toast } from "sonner";
import {
  Button,
  Choice,
  Empty,
  Input,
  Label,
  Textarea,
} from "@/components/shared";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { api, captureWorkspace, dateTime, fileBase64 } from "@/lib/api";
import {
  appendPickedFiles,
  droppedFiles,
  transferredFiles,
} from "@/lib/picked-files";
import { cn } from "@/lib/utils";

const modules = [
  "周报",
  "研究项目",
  "科研成果",
  "我的待办",
  "日历与计划",
  "日程预约",
  "会议倒计时",
  "公告",
  "组内共享资源",
  "成员",
  "算力平台",
  "财务管理",
  "账号与权限",
  "工作空间设置",
  "其他模块",
];
const kinds = ["功能建议", "Bug 反馈"];
const statuses = ["待处理", "处理中", "已解决"];
const all = "整个平台";
const personal = "/feedback",
  management = "/platform/feedback";
type Entry = {
  id: number;
  kind: string;
  modules: string[];
  content: string;
  status: string;
  version: number;
  created_at: string;
  updated_at: string;
  images: number;
  unread?: number;
  name?: string;
  username?: string;
  updates: {
    version: number;
    status: string;
    reply: string;
    created_at: string;
  }[];
};
type Results = { items: Entry[]; pages: number; total: number };
const blue = "bg-blue-600 text-white hover:bg-blue-700";
const accent = "text-[var(--medai-blue)]";
const selectedStyle =
  "border-blue-500 bg-[var(--medai-soft)] text-[var(--medai-blue)]";

function Scope({
  value,
  change,
}: {
  value: string[];
  change: (v: string[]) => void;
}) {
  const toggle = (name: string) =>
    change(
      value.includes(name) ? value.filter((x) => x !== name) : [...value, name],
    );
  return (
    <fieldset>
      <legend className="mb-2 text-sm font-medium">
        反馈范围{" "}
        <span className="ml-1 text-xs font-normal text-muted-foreground">
          可选多个模块
        </span>
      </legend>
      <div className="flex flex-wrap gap-1.5">
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-pressed={!value.length}
          className={cn("text-xs", !value.length && selectedStyle)}
          onClick={() => change([])}
        >
          <Globe2 />
          {all}
        </Button>
        {modules
          .filter((m, i) => i < 3 || value.includes(m))
          .map((m) => (
            <Button
              type="button"
              variant="outline"
              size="sm"
              key={m}
              aria-pressed={value.includes(m)}
              className={cn("text-xs", value.includes(m) && selectedStyle)}
              onClick={() => toggle(m)}
            >
              {value.includes(m) && <Check />}
              {m}
            </Button>
          ))}
        <Popover>
          <PopoverTrigger asChild>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="text-xs"
            >
              更多模块
              <ChevronDown />
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            className="grid max-h-64 w-72 grid-cols-2 gap-1 overflow-y-auto p-2"
          >
            {modules.slice(3).map((m) => (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                key={m}
                aria-pressed={value.includes(m)}
                className={cn(
                  "justify-start text-xs",
                  value.includes(m) && selectedStyle,
                )}
                onClick={() => toggle(m)}
              >
                <Check className={value.includes(m) ? "" : "invisible"} />
                {m}
              </Button>
            ))}
          </PopoverContent>
        </Popover>
      </div>
    </fieldset>
  );
}

function Thumbnail({ file, remove }: { file: File; remove: () => void }) {
  const preview = useRef<HTMLCanvasElement>(null);
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    let active = true;
    setUnavailable(false);
    async function draw() {
      const bitmap = await createImageBitmap(file);
      try {
        const canvas = preview.current;
        if (!active || !canvas) return;
        const scale = Math.min(160 / bitmap.width, 128 / bitmap.height, 1);
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        const context = canvas.getContext("2d");
        if (!context) throw new Error("图片预览不可用");
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      } finally {
        bitmap.close();
      }
    }
    draw().catch(() => {
      if (active) setUnavailable(true);
    });
    return () => { active = false; };
  }, [file]);
  return (
    <div className="relative">
      {unavailable ? (
        <span role="img" aria-label={file.name} className="block h-16 w-20 truncate text-xs">
          {file.name}
        </span>
      ) : (
        <canvas
          ref={preview}
          role="img"
          aria-label={file.name}
          className="h-16 w-20 rounded-md border object-cover"
        />
      )}
      <button
        type="button"
        onClick={remove}
        aria-label={"移除 " + file.name}
        className="absolute -top-1 -right-1 rounded-full bg-foreground p-1 text-background"
      >
        <X size={12} />
      </button>
    </div>
  );
}

export function FeedbackDialog({
  initialHistory,
  close,
  refreshUnread,
}: {
  initialHistory: boolean;
  close: () => void;
  refreshUnread: () => void;
}) {
  const [history, setHistory] = useState(initialHistory);
  const [kind, setKind] = useState(kinds[0]);
  const [scope, setScope] = useState<string[]>([]);
  const [content, setContent] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const bug = kind === kinds[1];
  function add(added: File[]) {
    if (busy || !added.length) return;
    if (added.some((f) => f.size > 10 * 1024 * 1024))
      return setError("每张截图不能超过 10 MB");
    const next = appendPickedFiles(files, added, 0, true);
    if (!next) return;
    if (next.length > 3) return setError("最多添加 3 张截图");
    if (next.some((f) => f.type === "image/gif"))
      return setError("请选择 PNG、JPG 或 WebP 图片");
    setFiles(next);
    setError("");
  }
  async function send(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!content.trim()) return setError("请先填写反馈内容");
    const request = captureWorkspace();
    setBusy(true);
    setError("");
    try {
      const images = await Promise.all(files.map(fileBase64));
      request.requireCurrent();
      await api(
        personal,
        { kind, modules: scope, content: content.trim(), images },
        "POST",
        request,
      );
      if (!request.isCurrent()) return;
      setContent("");
      setScope([]);
      setFiles([]);
      setKind(kinds[0]);
      setHistory(true);
      toast.success("反馈已提交，可在「我的反馈」查看进度");
    } catch (e) {
      if (request.isCurrent()) setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        className="app-dialog gap-5 p-4 sm:max-w-[34rem] sm:p-6"
        showCloseButton={!busy}
        onPaste={(e) => {
          if (history) return;
          const added = transferredFiles(e.clipboardData);
          if (added.length) {
            e.preventDefault();
            add(added);
          }
        }}
        onDragOver={(e) => {
          e.preventDefault();
        }}
        onDrop={(e) => {
          e.preventDefault();
          if (!history) add(droppedFiles(e.dataTransfer, true));
        }}
      >
        <div className="flex items-center justify-between gap-2 pr-6">
          <div className="flex items-center gap-2">
            {history ? (
              <Button
                size="icon"
                variant="ghost"
                className="size-7"
                aria-label="返回写反馈"
                onClick={() => setHistory(false)}
              >
                <ArrowLeft />
              </Button>
            ) : (
              <span
                className={cn(
                  "hidden rounded-lg bg-[var(--medai-soft)] p-1.5 sm:block",
                  accent,
                )}
              >
                <MessageSquareText size={19} />
              </span>
            )}
            <DialogTitle>{history ? "我的反馈" : "平台反馈"}</DialogTitle>
          </div>
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            className={accent}
            onClick={() => setHistory(!history)}
          >
            {history ? (
              <>
                <Plus />
                写反馈
              </>
            ) : (
              <>
                <History />
                我的反馈
              </>
            )}
          </Button>
        </div>
        {history ? (
          <FeedbackList onRead={refreshUnread} />
        ) : (
          <form onSubmit={send}>
            <fieldset className="space-y-4" disabled={busy}>
              <fieldset>
                <legend className="mb-2 text-sm font-medium">反馈类型</legend>
                <div className="grid grid-cols-2 gap-2 sm:gap-3">
                  {kinds.map((name, index) => {
                    const Icon = index ? Bug : Lightbulb;
                    return (
                      <button
                        type="button"
                        key={name}
                        aria-pressed={kind === name}
                        className={cn(
                          "flex items-center gap-1.5 rounded-lg border p-2 text-left hover:border-blue-400 sm:gap-2.5 sm:p-3",
                          kind === name && selectedStyle,
                        )}
                        onClick={() => setKind(name)}
                      >
                        <span
                          className={cn(
                            "rounded-lg sm:p-2",
                            index
                              ? "text-orange-600 sm:bg-orange-500/10"
                              : "text-blue-600 sm:bg-blue-500/10",
                          )}
                        >
                          <Icon className="size-4 sm:size-5" />
                        </span>
                        <span className="text-[13px] font-semibold sm:text-sm">
                          {name}
                          <span className="hidden text-xs font-normal text-muted-foreground sm:block">
                            {index ? "报告错误或异常" : "提出新功能或改进想法"}
                          </span>
                        </span>
                        <span
                          className={cn(
                            "ml-auto grid size-4 shrink-0 place-items-center rounded-full border sm:self-start",
                            kind === name && blue,
                          )}
                        >
                          {kind === name && <Check size={11} strokeWidth={3} />}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </fieldset>
              <Scope value={scope} change={setScope} />
              <div className="space-y-2">
                <Label htmlFor="feedback-description">
                  {bug ? "你遇到了什么问题？" : "你希望平台增加或改进什么？"}
                </Label>
                <div className="relative">
                  <Textarea
                    id="feedback-description"
                    className="min-h-28 pb-7 leading-6"
                    maxLength={1000}
                    value={content}
                    onChange={(e) => {
                      setContent(e.target.value);
                      setError("");
                    }}
                    placeholder={
                      bug
                        ? "请描述你做了什么、实际发生了什么，以及你希望看到的结果。"
                        : "例如，希望能同时搜索周报、项目和科研成果。"
                    }
                  />
                  <span className="absolute right-3 bottom-2 text-xs text-muted-foreground">
                    {content.length} / 1000
                  </span>
                </div>
              </div>
              <div className="space-y-2">
                <div className="text-sm font-medium">
                  添加截图{" "}
                  <span className="ml-1 text-xs font-normal text-muted-foreground">
                    选填
                  </span>
                </div>
                {!!files.length && (
                  <div className="flex flex-wrap gap-3">
                    {files.map((file, index) => (
                      <Thumbnail
                        key={index}
                        file={file}
                        remove={() => {
                          setFiles(files.filter((f) => f !== file));
                          setError("");
                        }}
                      />
                    ))}
                  </div>
                )}
                <input
                  type="file"
                  hidden
                  multiple
                  accept="image/png,image/jpeg,image/webp"
                  aria-label="选择反馈截图"
                  ref={input}
                  onChange={(e) => {
                    add(Array.from(e.target.files || []));
                    e.target.value = "";
                  }}
                />
                {files.length < 3 && (
                  <button
                    type="button"
                    className="flex w-full items-center justify-center gap-2 rounded-lg border border-dashed border-muted-foreground/40 bg-muted/30 p-3 text-left text-xs text-muted-foreground hover:border-blue-500"
                    onClick={() => input.current?.click()}
                  >
                    <ImagePlus size={21} className="shrink-0" />
                    <span>
                      <span className={accent}>点击上传</span>
                      ，或将截图拖到这里、直接粘贴
                      <small className="mt-1 block text-[11px]">
                        最多 3 张，每张不超过 10 MB，请遮挡敏感信息
                      </small>
                    </span>
                  </button>
                )}
              </div>
              {error && (
                <p role="alert" className="form-error">
                  {error}
                </p>
              )}
              <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
                <span className="flex items-center gap-1 text-xs text-muted-foreground">
                  <LockKeyhole size={14} />
                  仅你和平台管理员可见
                </span>
                <div className="ml-auto flex gap-2">
                  <Button type="button" variant="outline" onClick={close}>
                    取消
                  </Button>
                  <Button type="submit" className={blue}>
                    <Send />
                    {busy ? "提交中…" : "提交反馈"}
                  </Button>
                </div>
              </div>
            </fieldset>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
function FeedbackEntry({
  item,
  manage,
  reload,
  onRead,
}: {
  item: Entry;
  manage: boolean;
  reload: () => void;
  onRead?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(!!item.unread);
  const [reply, setReply] = useState("");
  const [status, setStatus] = useState(item.status);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const path = (manage ? management : personal) + "/" + item.id;
  async function toggle() {
    setOpen(!open);
    if (!open && unread && !manage) {
      const scope = captureWorkspace();
      try {
        await api(path + "/read", { version: item.version }, "POST", scope);
        if (scope.isCurrent()) {
          setUnread(false);
          onRead?.();
          setError("");
        }
      } catch (e) {
        setError((e as Error).message);
      }
    }
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const scope = captureWorkspace();
    setBusy(true);
    setError("");
    try {
      await api(
        path,
        { version: item.version, status, reply: reply.trim() },
        "POST",
        scope,
      );
      if (scope.isCurrent()) {
        toast.success("处理结果已保存，提交人可查看更新");
        reload();
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <article className="min-w-0 border-b last:border-0">
      <button
        type="button"
        aria-expanded={open}
        className="w-full space-y-2 py-4 text-left hover:bg-muted/30"
        onClick={toggle}
      >
        <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {unread && (
            <span className={cn("font-semibold", accent)}>有更新</span>
          )}
          <span className="font-medium text-foreground">{item.kind}</span>
          <span>{item.modules.join("、") || all}</span>
          <span className="ml-auto inline-flex shrink-0 items-center gap-2">
            <span
              className={
                "status status-" +
                (item.status === "已解决"
                  ? "green"
                  : item.status === "处理中"
                    ? "blue"
                    : "amber")
              }
            >
              <i />
              {item.status}
            </span>
            <ChevronDown size={15} className={open ? "rotate-180" : ""} />
          </span>
        </span>
        <span
          className={cn(
            "block wrap-anywhere whitespace-pre-wrap text-sm",
            !open && "line-clamp-2",
          )}
        >
          {item.content}
        </span>
        <span className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {manage && (
            <span className="font-medium text-foreground">
              {item.name}（{item.username}）
            </span>
          )}
          <span>{dateTime(item.created_at)} 提交</span>
          {item.images > 0 && <span>{item.images} 张截图</span>}
          {item.version > 0 && <span>{dateTime(item.updated_at)} 更新</span>}
        </span>
      </button>
      {open && (
        <div className="space-y-3 pb-4">
          {item.images > 0 && (
            <div className="flex flex-wrap gap-2">
              {Array.from({ length: item.images }, (_, n) => {
                const url = "/api" + path + "/images/" + n;
                return (
                  <a
                    href={url}
                    key={n}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="查看原图"
                  >
                    <img
                      className="h-20 max-w-32 rounded-lg border object-contain"
                      src={url}
                      alt={"反馈截图 " + (n + 1)}
                    />
                  </a>
                );
              })}
            </div>
          )}
          {item.updates.map((update) => (
            <div className="rounded-lg bg-muted/60 p-3" key={update.version}>
              <p className="flex flex-wrap justify-between gap-1 text-xs text-muted-foreground">
                <span>平台管理员 · {update.status}</span>
                <span>{dateTime(update.created_at)}</span>
              </p>
              {update.reply && (
                <p className="mt-2 wrap-anywhere whitespace-pre-wrap text-sm">
                  {update.reply}
                </p>
              )}
            </div>
          ))}
          {!manage && !item.version && (
            <p className="text-sm text-muted-foreground">
              已收到反馈，等待平台管理员处理。
            </p>
          )}
          {error && (
            <p role="alert" className="form-error">
              {error}
            </p>
          )}
          {manage && (
            <form className="space-y-3 rounded-lg border p-4" onSubmit={save}>
              <div className="flex items-center gap-3">
                <Label htmlFor={"status-" + item.id}>处理状态</Label>
                <Choice
                  id={"status-" + item.id}
                  className="w-36"
                  label="处理状态"
                  options={statuses}
                  value={status}
                  onChange={setStatus}
                  disabled={busy}
                />
              </div>
              <Textarea
                aria-label="回复提交人"
                rows={3}
                maxLength={1000}
                disabled={busy}
                value={reply}
                onChange={(e) => setReply(e.target.value)}
                placeholder="回复提交人，说明进展或解决办法。仅修改状态时可留空。"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground">
                  保存后会通知提交人
                </span>
                <Button
                  type="submit"
                  disabled={busy || (!reply.trim() && status === item.status)}
                >
                  {busy ? "保存中…" : "保存处理结果"}
                </Button>
              </div>
            </form>
          )}
        </div>
      )}
    </article>
  );
}

const emptyFilter = { kind: "", module: "", status: "", q: "" };
function FeedbackList({
  manage = false,
  onRead,
}: {
  manage?: boolean;
  onRead?: () => void;
}) {
  const [filters, setFilters] = useState(emptyFilter);
  const [keyword, setKeyword] = useState("");
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [data, setData] = useState<Results>();
  const [error, setError] = useState("");
  const reload = () => setRevision((r) => r + 1);
  function filter(next: Partial<typeof filters>) {
    setPage(1);
    setFilters((prev) => ({ ...prev, ...next }));
  }
  useEffect(() => {
    const scope = captureWorkspace();
    let current = true;
    const params = new URLSearchParams({ page: String(page) });
    for (const [k, v] of Object.entries(filters)) if (v) params.set(k, v);
    setError("");
    setData(undefined);
    api<Results>(
      (manage ? management : personal) + "?" + params.toString(),
      undefined,
      "GET",
      scope,
    ).then(
      (result) => {
        if (!current || !scope.isCurrent()) return;
        if (page > 1 && page > result.pages) {
          setPage(Math.max(1, result.pages));
          return;
        }
        setData(result);
      },
      (e) => {
        if (current && scope.isCurrent()) setError(e.message);
      },
    );
    return () => {
      current = false;
    };
  }, [manage, page, filters, revision]);
  return (
    <div className="min-w-0 space-y-3">
      {manage && (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            filter({ q: keyword.trim() });
          }}
        >
          <Input
            aria-label="搜索反馈"
            className="min-w-44 flex-1"
            placeholder="反馈内容、姓名或账号"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
          />
          <Choice
            className="w-32"
            label="反馈类型"
            placeholder="全部类型"
            allowEmpty
            value={filters.kind}
            options={kinds}
            onChange={(kind) => filter({ kind })}
          />
          <Choice
            className="w-36"
            label="反馈范围"
            placeholder="全部范围"
            allowEmpty
            value={filters.module}
            options={[all, ...modules]}
            onChange={(module) => filter({ module })}
          />
          <Choice
            className="w-32"
            label="处理状态筛选"
            placeholder="全部状态"
            allowEmpty
            value={filters.status}
            options={statuses}
            onChange={(status) => filter({ status })}
          />
          <Button type="submit">查询</Button>
          <Button
            variant="ghost"
            type="button"
            onClick={() => {
              setKeyword("");
              filter(emptyFilter);
            }}
          >
            重置
          </Button>
        </form>
      )}
      <div className="flex items-center justify-between gap-2 border-b pb-2 text-xs text-muted-foreground">
        <span>
          {data
            ? "共 " + data.total + " 条反馈"
            : error
              ? "加载失败"
              : "正在加载…"}
        </span>
        <Button type="button" variant="ghost" size="sm" onClick={reload}>
          <RefreshCw />
          刷新
        </Button>
      </div>
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      {data &&
        (data.items.length ? (
          <div>
            {data.items.map((item) => (
              <FeedbackEntry
                key={item.id}
                item={item}
                manage={manage}
                reload={reload}
                onRead={onRead}
              />
            ))}
          </div>
        ) : (
          <Empty
            title="暂无反馈"
            description={
              manage
                ? "没有符合当前条件的反馈。"
                : "提交后的反馈和管理员回复会显示在这里。"
            }
          />
        ))}
      {data && data.pages > 1 && (
        <div className="flex items-center justify-end gap-3 text-sm">
          <Button
            variant="outline"
            disabled={page <= 1}
            onClick={() => setPage(page - 1)}
          >
            上一页
          </Button>
          {page} / {data.pages}
          <Button
            variant="outline"
            disabled={page >= data.pages}
            onClick={() => setPage(page + 1)}
          >
            下一页
          </Button>
        </div>
      )}
    </div>
  );
}
export function FeedbackManagement() {
  return (
    <section className="space-y-4 rounded-xl border bg-card p-4 sm:p-6">
      <h2 className="text-lg font-semibold">反馈管理</h2>
      <FeedbackList manage />
    </section>
  );
}
