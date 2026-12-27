import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  Plus,
  RefreshCw,
  ExternalLink,
  CalendarClock,
  Clock3,
  Globe,
  Timer,
} from "lucide-react";
import { SubmissionDialog } from "./conference-tasks";
import { toast } from "sonner";
import { useWorkspace } from "@/lib/workspace";
import { canManageGroup } from "@/lib/permissions";
import { api, captureWorkspace, today, dateTime } from "@/lib/api";
import { refreshAfterWrite } from "@/lib/refresh-after-write";
import type { Entity, User } from "@/lib/types";
import {
  Button,
  Choice,
  Confirm,
  Empty,
  Field,
  Heading,
  Modal,
  Panel,
  RowMenu,
  SaveFooter,
  Stat,
  Status,
} from "@/components/shared";
import {
  Command,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandItem,
} from "@/components/ui/command";
const areas: Record<string, string> = {
  AI: "人工智能",
  CG: "计算机图形学与多媒体",
  DB: "数据库、数据挖掘与信息检索",
  DS: "计算机体系结构与高性能计算",
  NW: "计算机网络",
  SC: "网络与信息安全",
  SE: "软件工程、系统软件与程序设计语言",
  CT: "计算机科学理论",
  HI: "人机交互与普适计算",
  MX: "交叉、综合与新兴领域",
};
const areaName = (code: string) =>
  code === "other" ? "其他方向" : areas[code] || code || "其他方向";
const ccfRank = (rank?: string) =>
  ["A", "B", "C"].includes(rank || "") ? "CCF " + rank : "未评级";
const batchSize = 40;

function deadlineOrder(a: number, b: number, now: number) {
  const group = (date: number) =>
    !Number.isFinite(date) ? 1 : date > now ? 0 : 2;
  return group(a) - group(b) || (a <= now ? b - a : a - b) || 0;
}

// The date used to order each edition must be the node selected when it is clicked.
function nextSubmission(edition: Entity, now: number) {
  const events: Entity[] = edition.events || [];
  const papers = events.filter((node) => node.phase === "deadline");
  const candidates = papers.length
    ? papers
    : events.filter((node) => node.phase === "abstract_deadline");
  return candidates.sort((a, b) =>
    deadlineOrder(Date.parse(a.deadline), Date.parse(b.deadline), now),
  )[0];
}

function resolve(item: Entity, catalog: Entity) {
  if (item.mode !== "auto") return item.snapshot || {};
  for (const edition of catalog.editions || []) {
    const { events, ...metadata } = edition;
    const event = events?.find((e: Entity) => e.id === item.event_id);
    if (event) return { ...metadata, ...event, edition_key: edition.id };
  }
  return item.snapshot || {};
}

function visibilityLabel(item: Entity, accounts: User[] = []) {
  if (item.visibility === "subgroup") return item.shared_group || "指定小组";
  if (item.visibility === "personal") {
    const recipient = accounts.find(
      (account) => String(account.id) === String(item.recipient_user_id),
    );
    return recipient ? `个人 · ${recipient.name}` : "个人关注";
  }
  return "全课题组";
}

function Countdown({ deadline, now }: { deadline?: string; now: number }) {
  const n = deadline ? Math.ceil((Date.parse(deadline) - now) / 1000) : NaN;
  if (!Number.isFinite(n))
    return (
      <div className="rounded-md bg-muted/50 p-6 text-center text-sm text-muted-foreground">
        日期待公布
      </div>
    );
  if (n <= 0)
    return (
      <div className="rounded-md bg-muted/50 p-6 text-center text-sm text-muted-foreground">
        本轮投稿已截止
      </div>
    );
  const parts = [
    Math.floor(n / 86400),
    Math.floor((n % 86400) / 3600),
    Math.floor((n % 3600) / 60),
    n % 60,
  ];
  return (
    <div className="countdown">
      {parts.map((value, i) => (
        <div key={i}>
          <strong>{String(value).padStart(2, "0")}</strong>
          <small>{["天", "时", "分", "秒"][i]}</small>
        </div>
      ))}
    </div>
  );
}
export function Conferences() {
  const { state, user, refresh, search, setSearch, target } = useWorkspace();
  const [assign, setAssign] = useState<Entity>();
  const byWatch = new Map<string, Entity[]>();
  if (canManageGroup(user)) {
    for (const task of state?.todos || []) {
      const id = task.submission?.watch_id;
      if (!id || String(task.assigned_by_id) !== String(user?.id)) continue;
      if (!byWatch.has(id)) byWatch.set(id, []);
      byWatch.get(id)!.push(task);
    }
  }
  const [catalog, setCatalog] = useState<Entity>({
      id: "catalog",
      editions: [],
    }),
    [loading, setLoading] = useState(true),
    [showExpired, setShowExpired] = useState(false),
    [editor, setEditor] = useState<Entity | null>(),
    [remove, setRemove] = useState<Entity>(),
    [now, setNow] = useState(Date.now()),
    [offset, setOffset] = useState(0);
  const catalogSequence = useRef(0);
  const handledTarget = useRef<Entity | undefined>(undefined);
  const targetCard = useRef<HTMLElement>(null);
  async function load(force = false) {
    const scope = captureWorkspace();
    const sequence = ++catalogSequence.current;
    const current = () =>
      scope.isCurrent() && sequence === catalogSequence.current;
    setLoading(true);
    try {
      const next = await api(
        force ? "/conferences/refresh" : "/conferences/catalog",
        force ? {} : undefined,
        force ? "POST" : "GET",
        scope,
      );
      if (!current()) return;
      setCatalog(next);
      if (next.tasks_changed) void refreshAfterWrite(refresh);
      const serverNow = Date.parse(next.server_now);
      const localNow = Date.now();
      setOffset(Number.isFinite(serverNow) ? serverNow - localNow : 0);
      setNow(Number.isFinite(serverNow) ? serverNow : localNow);
    } catch (e) {
      if (current()) toast.error((e as Error).message);
    } finally {
      if (current()) setLoading(false);
    }
  }
  useEffect(() => {
    load();
    const timer = setInterval(() => load(), 15 * 60 * 1000);
    return () => {
      clearInterval(timer);
      catalogSequence.current++;
    };
  }, []);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now() + offset), 1000);
    return () => clearInterval(timer);
  }, [offset]);
  const all: (Entity & { event: Entity })[] = state!.conference_watches.map(
      (i) => ({ ...i, event: resolve(i, catalog) }),
    ),
    expiredCount = all.filter(
      (i) => Date.parse(i.event.deadline) <= now,
    ).length,
    shown = all
      .filter(
        (i) =>
          (showExpired
            ? Date.parse(i.event.deadline) <= now
            : !Number.isFinite(Date.parse(i.event.deadline)) ||
              Date.parse(i.event.deadline) > now) &&
          (!search ||
            JSON.stringify(i).toLowerCase().includes(search.toLowerCase())),
      )
      .sort((a, b) =>
        deadlineOrder(
          Date.parse(a.event.deadline),
          Date.parse(b.event.deadline),
          now,
        ),
      );
  const requested =
    target && all.find((watch) => watch.id === (target.record_id || target.id));
  const requestedExpired =
    !!requested && Date.parse(requested.event.deadline) <= now;
  const targetVisible =
    !!requested && shown.some((watch) => watch.id === requested.id);
  useEffect(() => {
    if (!target || !requested || loading || handledTarget.current === target)
      return;
    setShowExpired(requestedExpired);
    if (search) setSearch("");
  }, [target, requested?.id, requestedExpired, loading, search, setSearch]);
  useEffect(() => {
    if (
      !target ||
      loading ||
      !targetVisible ||
      !targetCard.current ||
      handledTarget.current === target
    )
      return;
    handledTarget.current = target;
    targetCard.current.scrollIntoView({ block: "nearest" });
    targetCard.current.focus({ preventScroll: true });
  }, [target, targetVisible, loading]);
  return (
    <>
      <Heading
        title="会议倒计时"
        description="关注投稿截止，把准备时间留给研究本身。"
        actions={
          <>
            <Button
              variant="outline"
              disabled={loading}
              onClick={() => load(true)}
            >
              <RefreshCw className={loading ? "animate-spin" : ""} />
              同步会议库
            </Button>
            <Button onClick={() => setEditor(null)}>
              <Plus />
              关注会议
            </Button>
          </>
        }
      />
      <div className="stat-grid">
        <Stat
          label="已关注节点"
          value={all.length}
          note="每个会议可关注多个投稿轮次"
          icon={<CalendarClock />}
        />
        <Stat
          label="尚未截止"
          value={all.filter((i) => Date.parse(i.event.deadline) > now).length}
          icon={<Timer />}
        />
        <Stat
          label="7 天内截止"
          value={
            all.filter(
              (i) =>
                Date.parse(i.event.deadline) > now &&
                Date.parse(i.event.deadline) - now <= 604800000,
            ).length
          }
          icon={<Clock3 />}
        />
        <Stat
          label="公开数据来源"
          value={<span className="text-xl">CCFDDL</span>}
          note={
            catalog.fetched_at
              ? "最近同步 " + dateTime(catalog.fetched_at)
              : loading
                ? "正在同步公开数据"
                : "可手动设置会议日期"
          }
          icon={<Globe />}
        />
      </div>
      <div className="toolbar">
        <p className="text-xs text-muted-foreground">
          社区维护的截止时间请以会议官网为准。
          {catalog.stale ? "当前显示缓存或已保存日期。" : ""}
        </p>
        <label className="flex items-center gap-2 text-xs">
          <input
            type="checkbox"
            checked={showExpired}
            onChange={(e) => setShowExpired(e.target.checked)}
          />
          显示已截止
        </label>
      </div>
      <div
        className="mb-5 flex flex-wrap items-center gap-3 text-xs text-muted-foreground"
        role="status"
      >
        <span>
          {showExpired ? "已截止" : "未截止 / 日期待公布"} · 当前显示{" "}
          {shown.length} / {all.length} 个已关注节点
        </span>
        {!showExpired && expiredCount > 0 && (
          <button
            type="button"
            className="underline underline-offset-4"
            onClick={() => setShowExpired(true)}
          >
            另有 {expiredCount} 个已截止节点，点击查看
          </button>
        )}
        {search && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setSearch("");
            }}
          >
            清除搜索
          </Button>
        )}
      </div>
      {catalog.error && (
        <p className="mb-5 rounded-lg border p-3 text-xs text-muted-foreground">
          {catalog.error}
        </p>
      )}
      <div className="resource-grid">
        {shown.map((i) => (
          <article
            key={i.id}
            className={
              "resource-card" +
              (i.id === requested?.id ? " ring-2 ring-ring" : "")
            }
            ref={i.id === requested?.id ? targetCard : undefined}
            tabIndex={-1}
            aria-labelledby={"conference-title-" + i.id}
          >
            <div className="flex justify-between">
              <span className="text-[11px] text-muted-foreground">
                {i.mode === "auto" ? "自动同步" : "手动设置"}
                {i.event.rank && i.event.rank !== "N"
                  ? " · CCF " + i.event.rank
                  : ""}
                {" · " + visibilityLabel(i, state!.accounts)}
              </span>
              {i._can_edit && (
                <RowMenu
                  actions={[
                    { label: "设置会议", onClick: () => setEditor(i) },
                    {
                      label: "取消关注",
                      danger: true,
                      onClick: () => setRemove(i),
                    },
                  ]}
                />
              )}
            </div>
            <div>
              <h3 className="text-xl" id={"conference-title-" + i.id}>
                {i.event.title}{" "}
                <span className="font-normal text-muted-foreground">
                  {i.event.year}
                </span>
              </h3>
              <div className="mt-2">
                <Status
                  value={
                    !Number.isFinite(Date.parse(i.event.deadline))
                      ? "日期待公布"
                      : Date.parse(i.event.deadline) <= now
                        ? "已截止"
                        : "尚未截止"
                  }
                />
              </div>
              <p>
                {i.event.label} · {i.event.round_label || ""}
              </p>
            </div>
            <Countdown deadline={i.event.deadline} now={now} />
            <dl className="space-y-3 text-xs">
              <div>
                <dt className="text-muted-foreground">北京时间</dt>
                <dd className="mt-1">
                  {i.event.deadline ? dateTime(i.event.deadline) : "待公布"}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">原始截止时间</dt>
                <dd className="mt-1">
                  {i.event.original_time || "待公布"} {i.event.timezone}
                </dd>
              </div>
              {i.event.conference_dates && (
                <div>
                  <dt className="text-muted-foreground">会议日期与地点</dt>
                  <dd className="mt-1">
                    {i.event.conference_dates} · {i.event.place}
                  </dd>
                </div>
              )}
            </dl>
            {i.note && <p>{i.note}</p>}
            {byWatch.has(i.id) && (
              <button
                className="flex items-center justify-between gap-2 rounded-lg bg-muted/60 px-3 py-2 text-xs hover:bg-muted"
                onClick={() => setAssign(i)}
              >
                <span>投稿进度</span>
                <span className="font-medium text-primary">
                  已完成 {byWatch.get(i.id)!.filter((t) => t.completed).length}/
                  {byWatch.get(i.id)!.length} · 查看
                </span>
              </button>
            )}
            <footer className="flex-wrap gap-2">
              {i.event.website ? (
                <a
                  href={i.event.website}
                  target="_blank"
                  rel="noreferrer"
                  className="flex items-center gap-1 text-blue-600"
                >
                  会议官网
                  <ExternalLink size={12} />
                </a>
              ) : (
                <span>官网待补充</span>
              )}
              <span className="min-w-0 break-all">{i.submitted_by}</span>
              {canManageGroup(user) &&
                i._can_edit &&
                Date.parse(i.event.deadline) > now && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setAssign(i)}
                  >
                    <Plus size={14} /> 指派投稿
                  </Button>
                )}
            </footer>
          </article>
        ))}
      </div>
      {!shown.length && (
        <Panel>
          <Empty
            title={
              all.length ? "当前筛选没有匹配的会议" : "还没有关注的会议节点"
            }
            description={
              all.length
                ? showExpired
                  ? "没有匹配的已截止会议，可取消勾选“显示已截止”查看未截止会议。"
                  : "没有匹配的未截止会议，可勾选“显示已截止”查看历史节点。"
                : "从公开会议库选择会议，或手动设置投稿截止时间。"
            }
            action={
              <Button onClick={() => setEditor(null)}>
                <Plus />
                关注会议
              </Button>
            }
          />
        </Panel>
      )}
      {assign && (
        <SubmissionDialog
          watch={assign}
          tasks={byWatch.get(assign.id) || []}
          now={now}
          onClose={() => setAssign(undefined)}
        />
      )}
      {editor !== undefined && (
        <ConferenceEditor
          key={editor?.id || "new"}
          item={editor || undefined}
          catalog={catalog}
          now={now}
          loading={loading}
          onClose={() => setEditor(undefined)}
        />
      )}
      <Confirm
        open={!!remove}
        onOpenChange={(v) => !v && setRemove(undefined)}
        title="取消关注这个会议节点？"
        description="该节点及其提醒将移除。已指派的投稿待办会保留，截止时间将不再同步。"
        onConfirm={async () => {
          await api("/records/conference_watches/" + remove!.id, {}, "DELETE");
          toast.success("已取消关注");
          void refreshAfterWrite(refresh);
        }}
      />
    </>
  );
}
export function ConferenceEditor({
  item,
  catalog,
  now = Date.now(),
  loading = false,
  onClose,
}: {
  item?: Entity;
  catalog: Entity;
  now?: number;
  loading?: boolean;
  onClose: () => void;
}) {
  const { state, user, refresh } = useWorkspace();
  const groupManager = canManageGroup(user);
  const searchInput = useRef<HTMLInputElement>(null);
  const event = item ? resolve(item, catalog) : {};
  const [value, setValue] = useState<Entity>({
      id: "",
      mode: item?.mode || "auto",
      event_id: item?.event_id || "",
      title: event.title || "",
      year: event.year || Number(today().slice(0, 4)),
      label: event.label || "全文投稿截止",
      original_time: (event.original_time || "").replace(" ", "T").slice(0, 19),
      timezone: event.timezone || "UTC+8",
      website: event.website || "",
      note: item?.note || "",
      visibility: groupManager ? (item?.visibility ?? "group") : "personal",
      shared_group: item?.shared_group ?? "",
      recipient_user_id: String(item?.recipient_user_id ?? user?.id ?? ""),
    }),
    [keyword, setKeyword] = useState<string>(
      event.title ? `${event.title} ${event.year}` : "",
    ),
    [suggestionsOpen, setSuggestionsOpen] = useState(!item),
    [category, setCategory] = useState(""),
    [rank, setRank] = useState(""),
    [limit, setLimit] = useState(batchSize),
    [edition, setEdition] = useState(event.edition_key || ""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const memberGroups = [
    ...new Set([
      ...(state?.member_group_options ?? []),
      ...(item?.shared_group ? [item.shared_group] : []),
    ]),
  ];
  const recipients =
    groupManager && user
      ? [
          { value: String(user.id), label: "自己" },
          ...(state?.accounts ?? [])
            .filter(
              (account) =>
                account.active && String(account.id) !== String(user.id),
            )
            .map((account) => ({
              value: String(account.id),
              label: `${account.name}（${account.username}）`,
            })),
        ]
      : [];
  const missingAudience =
    groupManager &&
    ((value.visibility === "subgroup" &&
      !memberGroups.includes(value.shared_group)) ||
      (value.visibility === "personal" &&
        !recipients.some(
          (account) => account.value === value.recipient_user_id,
        )));
  const availableEditions = (catalog.editions || []) as Entity[];
  const startYear = Number(today().slice(0, 4)) - 1;
  const recent = availableEditions.filter((e) => e.year >= startYear);
  const categories = [
    ...new Set<string>(recent.map((e) => e.category || "other")),
  ];
  const words = keyword.trim().toLowerCase().split(/\s+/);
  const editions = recent
    .filter(
      (e) =>
        (!category || (e.category || "other") === category) &&
        (!rank || ccfRank(e.rank) === rank) &&
        words.every((word) =>
          [e.title, e.description, e.year]
            .join(" ")
            .toLowerCase()
            .includes(word),
        ),
    )
    .map((current) => {
      const node = nextSubmission(current, now);
      const prefix = current.title.toLowerCase().startsWith(words[0]);
      return { current, node, time: Date.parse(node?.deadline), prefix };
    })
    .sort(
      (a, b) =>
        Number(b.prefix) - Number(a.prefix) ||
        deadlineOrder(a.time, b.time, now) ||
        b.current.year - a.current.year ||
        a.current.title.localeCompare(b.current.title),
    );
  function filterCatalog(set: (next: string) => void, next: string) {
    set(next);
    if (edition || value.event_id) setKeyword("");
    setEdition("");
    setValue({ ...value, event_id: "" });
    setLimit(batchSize);
    setSuggestionsOpen(true);
    setError("");
  }
  const selected =
      availableEditions.find((e) => e.id === edition) ??
      availableEditions.find((e) =>
        e.events?.some((node: Entity) => node.id === value.event_id),
      ),
    events: Entity[] = selected?.events || [],
    chosen = events.find((e: Entity) => e.id === value.event_id);
  const savedNode =
    item?.mode === "auto" && item.event_id === value.event_id
      ? item.snapshot
      : undefined;
  const preview = chosen
    ? { ...selected, ...chosen, edition_key: selected!.id }
    : savedNode;
  const nodes =
    savedNode && !chosen
      ? [...events, { ...savedNode, id: value.event_id }]
      : events;
  async function save(e: FormEvent) {
    e.preventDefault();
    if (value.mode === "auto" && !preview) {
      setError("请从候选列表选择会议及投稿节点");
      return;
    }
    if (missingAudience) {
      setError("请指定可见的小组或个人");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await api(
        "/records/conference_watches" + (item ? "/" + item.id : ""),
        {
          ...value,
          recipient_user_id:
            groupManager && value.visibility === "personal"
              ? Number(value.recipient_user_id)
              : undefined,
        },
        item ? "PUT" : "POST",
      );
      toast.success("会议节点已保存");
      onClose();
      void refreshAfterWrite(refresh);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      open
      onOpenChange={(v) => {
        if (!v) {
          if (suggestionsOpen && document.activeElement === searchInput.current)
            setSuggestionsOpen(false);
          else onClose();
        }
      }}
      title={item ? "设置会议节点" : "关注会议"}
      description="默认跟踪最近一轮全文投稿截止时间，可切换至其他投稿节点。"
      wide
    >
      <form
        onSubmit={save}
        className="[&_.field]:grid-cols-1 [&_button[role=combobox]>span]:truncate"
      >
        <div className="form-grid mb-5">
          {groupManager ? (
            <>
              <Field
                field={{
                  key: "visibility",
                  label: "可见范围",
                  type: "select",
                  required: true,
                  options: [
                    { value: "group", label: "全课题组" },
                    { value: "subgroup", label: "指定小组" },
                    { value: "personal", label: "指定个人" },
                  ],
                }}
                value={value.visibility}
                onChange={(visibility) =>
                  setValue({ ...value, visibility: visibility || "group" })
                }
              />
              {value.visibility === "subgroup" && (
                <Field
                  field={{
                    key: "shared_group",
                    label: "选择小组",
                    type: "select",
                    options: memberGroups,
                    required: true,
                  }}
                  value={value.shared_group}
                  onChange={(shared_group) =>
                    setValue({ ...value, shared_group })
                  }
                />
              )}
              {value.visibility === "personal" && (
                <Field
                  field={{
                    key: "recipient_user_id",
                    label: "选择个人",
                    type: "select",
                    options: recipients,
                    required: true,
                  }}
                  value={value.recipient_user_id}
                  onChange={(recipient_user_id) =>
                    setValue({ ...value, recipient_user_id })
                  }
                />
              )}
            </>
          ) : (
            <p className="self-center text-xs text-muted-foreground">
              可见范围 · 仅自己
            </p>
          )}
          <div className="field">
            <label>日期获取方式</label>
            <Choice
              label="日期获取方式"
              value={value.mode}
              allowEmpty={false}
              onChange={(mode) => {
                setValue({ ...value, mode });
                setSuggestionsOpen(mode === "auto" && !value.event_id);
              }}
              options={[
                { value: "auto", label: "从公开会议库获取" },
                { value: "manual", label: "手动设置" },
              ]}
            />
          </div>
        </div>
        {value.mode === "auto" ? (
          <div className="space-y-4">
            <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(7rem,0.55fr)] gap-3">
              <div className="field">
                <label htmlFor="conference-category">会议类别</label>
                <Choice
                  id="conference-category"
                  label="会议类别"
                  value={category}
                  placeholder="全部类别"
                  onChange={(next) => filterCatalog(setCategory, next)}
                  options={categories.map((code) => ({
                    value: code,
                    label: areaName(code),
                  }))}
                />
              </div>
              <div className="field">
                <label htmlFor="conference-rank">CCF 等级</label>
                <Choice
                  id="conference-rank"
                  label="CCF 等级"
                  value={rank}
                  placeholder="全部等级"
                  onChange={(next) => filterCatalog(setRank, next)}
                  options={["CCF A", "CCF B", "CCF C", "未评级"]}
                />
              </div>
            </div>
            <div className="field">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <label>搜索会议与年份</label>
                {suggestionsOpen && (
                  <small>
                    {editions.length} 场 · 最近投稿截止优先（北京时间）
                  </small>
                )}
              </div>
              <Command
                key={category + ":" + rank}
                label="搜索会议与年份"
                shouldFilter={false}
                className="h-auto overflow-visible border"
                onBlur={(e) => {
                  if (
                    value.event_id &&
                    !e.currentTarget.contains(e.relatedTarget)
                  )
                    setSuggestionsOpen(false);
                }}
              >
                <CommandInput
                  asChild
                  aria-label="搜索会议与年份"
                  value={keyword}
                  onFocus={() => setSuggestionsOpen(true)}
                  onValueChange={(next) => {
                    setKeyword(next);
                    setLimit(batchSize);
                    setEdition("");
                    setValue({ ...value, event_id: "" });
                    setSuggestionsOpen(true);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Escape" && suggestionsOpen) {
                      e.preventDefault();
                      e.stopPropagation();
                      setSuggestionsOpen(false);
                    }
                    if (e.key === "ArrowDown" || e.key === "ArrowUp")
                      setSuggestionsOpen(true);
                    if (e.key === "Enter" && !suggestionsOpen)
                      e.preventDefault();
                  }}
                  placeholder="输入会议简称、全称或年份，如 MICCAI 2027"
                  autoComplete="off"
                  className="text-base md:text-sm"
                >
                  <input ref={searchInput} aria-expanded={suggestionsOpen} />
                </CommandInput>
                <CommandList
                  key={keyword}
                  label="会议候选"
                  onScroll={(e) => {
                    const list = e.currentTarget;
                    if (
                      limit < editions.length &&
                      list.scrollHeight - list.scrollTop - list.clientHeight <
                        120
                    )
                      setLimit((size) => size + batchSize);
                  }}
                  className={suggestionsOpen ? "max-h-52 border-t" : "hidden"}
                >
                  <CommandEmpty>
                    {catalog.editions?.length
                      ? "未找到匹配会议，请调整类别、等级或关键词。"
                      : loading
                        ? "正在加载会议库…"
                        : "会议库尚无可用数据，请同步会议库或切换为手动设置。"}
                  </CommandEmpty>
                  {editions.slice(0, limit).map(({ current, node, time }) => (
                    <CommandItem
                      key={current.id}
                      value={current.id}
                      onMouseDown={(e) => e.preventDefault()}
                      className="cursor-pointer flex-col items-start gap-0.5 px-3 py-2"
                      onSelect={() => {
                        setEdition(current.id);
                        setKeyword(`${current.title} ${current.year}`);
                        setValue({
                          ...value,
                          event_id: node?.id || current.events[0]?.id || "",
                        });
                        setSuggestionsOpen(false);
                      }}
                    >
                      <div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
                        <strong className="font-medium">
                          {current.title} {current.year}
                        </strong>
                        <span
                          className={
                            time > now
                              ? "text-xs font-medium text-primary"
                              : "text-xs text-muted-foreground"
                          }
                        >
                          {Number.isFinite(time)
                            ? (time <= now
                                ? "已截止 · "
                                : node?.phase === "abstract_deadline"
                                  ? "摘要截止 · "
                                  : "全文截止 · ") + dateTime(node?.deadline)
                            : "日期待公布"}
                        </span>
                      </div>
                      <span className="block w-full truncate text-xs text-muted-foreground">
                        {[
                          areaName(current.category),
                          ccfRank(current.rank),
                          node?.round_label,
                          current.description,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </CommandItem>
                  ))}
                </CommandList>
              </Command>
              {suggestionsOpen && (
                <small>
                  日期待公布的会议排在未截止会议之后，已截止的排在最后。
                </small>
              )}
            </div>
            <div className="field">
              <label>投稿轮次 / 截止节点</label>
              <Choice
                label="投稿轮次"
                disabled={!selected}
                allowEmpty={false}
                value={value.event_id}
                onChange={(event_id) => setValue({ ...value, event_id })}
                options={nodes.map((e: Entity) => ({
                  value: e.id,
                  label: [e.label, e.round_label, e.original_time]
                    .filter(Boolean)
                    .join(" · "),
                }))}
              />
            </div>
            {preview && (
              <div className="rounded-lg border bg-muted/40 p-4 text-xs leading-6">
                <strong>
                  {preview.title} {preview.year}
                </strong>
                <p>
                  北京时间：
                  {preview.deadline
                    ? dateTime(preview.deadline)
                    : "投稿截止时间待公布"}
                </p>
                <p className="text-muted-foreground">
                  会议日期：{preview.conference_dates || "待公布"}
                </p>
              </div>
            )}
            {!loading && !catalog.editions?.length && !preview && (
              <p className="text-xs text-muted-foreground">
                公开会议库暂不可用，可以切换为手动设置。
              </p>
            )}
          </div>
        ) : (
          <div className="form-grid">
            {[
              { key: "title", label: "会议名称", required: true },
              {
                key: "year",
                label: "会议年份",
                type: "number",
                required: true,
              },
              { key: "label", label: "截止类型", required: true },
              {
                key: "original_time",
                label: "截止日期与时刻",
                type: "datetime-local",
                step: 1,
                required: true,
              },
              {
                key: "website",
                label: "会议官网链接",
                type: "url",
                full: true,
              },
            ].map((f) => (
              <Field
                key={f.key}
                field={f}
                value={value[f.key]}
                onChange={(next) => setValue({ ...value, [f.key]: next })}
              />
            ))}
            <div className="field">
              <label>截止时间所属时区</label>
              <Choice
                label="时区"
                value={value.timezone}
                onChange={(timezone) => setValue({ ...value, timezone })}
                options={["UTC+8", "AoE", "UTC", "UTC-8", "UTC-7", "PT"]}
              />
            </div>
          </div>
        )}
        <div className="mt-5">
          <Field
            field={{ key: "note", label: "备注", type: "textarea" }}
            value={value.note}
            onChange={(note) => setValue({ ...value, note })}
          />
        </div>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <SaveFooter
          busy={busy}
          disabled={missingAudience || (value.mode === "auto" && !preview)}
          cancel={onClose}
          label="保存会议"
        />
      </form>
    </Modal>
  );
}
