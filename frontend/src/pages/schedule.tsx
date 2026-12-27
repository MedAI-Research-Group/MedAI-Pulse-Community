import { cn } from "@/lib/utils";
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  CalendarClock,
  CalendarPlus,
  Check,
  FilePenLine,
  FileText,
  ListPlus,
  Plus,
  Repeat2,
  Search,
  UserRound,
  Video,
  Download,
  CalendarDays,
} from "lucide-react";
import { toast } from "sonner";
import {
  Button,
  Choice,
  Empty,
  FileLinks,
  FilePicker,
  Heading,
  Input,
  Label,
  Modal,
  RowMenu,
  Textarea,
} from "@/components/shared";
import { api, captureWorkspace, download, today, upload } from "@/lib/api";
import { canManageGroup } from "@/lib/permissions";
import { refreshAfterWrite } from "@/lib/refresh-after-write";
import { useWorkspace } from "@/lib/workspace";
import type { Entity, Attachment } from "@/lib/types";
import {
  useTencentMeetings,
  hints,
  MinuteText,
  meetingGroupLabel,
} from "./tencent-meetings";

const groups = ["全部", "待确认", "即将开始", "已完成", "已取消"];
const slot = "开放预约",
  appointment = "appointment";
const types = ["组会", "项目讨论", "一对一", slot, "学术报告"];
const kinds = (i: Entity) =>
  i.type === appointment ? "预约申请" : i.type || "日程";
const synced = (i: Entity) => i._source === "tencent";
const notes = (i: Entity) =>
  i._has_note || ["ready", "partial"].includes(i.minute_status);
const finished = (i: Entity) =>
  ["已取消", "已完成", "已过期"].includes(i.status);
const category = (i: Entity) =>
  i.status === "待确认"
    ? 1
    : i.status === "已完成"
      ? 3
      : ["已取消", "已过期"].includes(i.status)
        ? 4
        : 2;
const stamp = (i: Entity) => (i.date || "") + "T" + (i.time || "");
const compare = (a: Entity, b: Entity) =>
  category(a) - category(b) ||
  (category(a) < 3 ? 1 : -1) * stamp(a).localeCompare(stamp(b));
function timeRange(i: Entity) {
  if (!i.time) return "时间待定";
  const [hour, min] = i.time.split(":").map(Number),
    end = hour * 60 + min + Number(i.duration || 30);
  return (
    i.time +
    "–" +
    (end >= 1440 ? "次日 " : "") +
    String(Math.floor(end / 60) % 24).padStart(2, "0") +
    ":" +
    String(end % 60).padStart(2, "0")
  );
}
function nextDate(day: string) {
  const d = new Date((day || today()) + "T12:00:00Z");
  if (!Number.isFinite(d.valueOf())) return today();
  const diff = (Date.parse(today() + "T12:00:00Z") - d.valueOf()) / 86400000;
  d.setUTCDate(d.getUTCDate() + Math.max(1, Math.floor(diff / 7) + 1) * 7);
  return d.toISOString().slice(0, 10);
}
function meetingEnd(i: Entity) {
  if (synced(i) && i.end_timestamp) return Number(i.end_timestamp) * 1000;
  return Date.parse(stamp(i) + ":00+08:00") + Number(i.duration || 30) * 60000;
}
function meetingLink(i: Entity) {
  if (
    i.status !== "已确认" ||
    !i.date ||
    !i.time ||
    !(meetingEnd(i) > Date.now())
  )
    return;
  try {
    const url = new URL(synced(i) ? i.join_url : i.location);
    if (url.protocol === "https:" && !url.username && !url.password)
      return url.href;
  } catch {
    return;
  }
}
type Mode =
  | "detail"
  | "create"
  | "edit"
  | "repeat"
  | "book"
  | "approve"
  | "reject"
  | "cancel"
  | "delete"
  | "remove"
  | "finish"
  | "note"
  | "assign"
  | "classify"
  | "share"
  | "rename"
  | "download";
const titles: Record<Mode, string> = {
  detail: "查看详情",
  create: "新建日程",
  edit: "编辑日程",
  repeat: "再次召开",
  book: "立即预约",
  approve: "同意预约",
  reject: "拒绝预约",
  cancel: "取消日程",
  delete: "删除日程",
  remove: "从日程移除",
  finish: "标记已完成",
  note: "补充纪要",
  assign: "创建待办",
  classify: "调整组会分类",
  share: "设置可见范围",
  rename: "修改会议名称",
  download: "下载纪要",
};
type Open = (i: Entity, action?: Mode) => void;
function manage(i: Entity, manager: boolean) {
  return synced(i) ? i.mine : manager;
}
function actions(i: Entity, manager: boolean) {
  const opts: { mode: Mode; label: string; danger: boolean }[] = [];
  const add = (mode: Mode, label = titles[mode], danger = false) =>
    opts.push({ mode, label, danger });
  add("detail");
  const admin = manage(i, manager);
  if (i.status === "已完成") {
    if (admin) {
      add("assign");
      add("repeat");
      add("note");
    }
    if (notes(i)) add("download");
  } else if (!synced(i) && finished(i)) {
    if (admin || i._mine) add("repeat", "重新预约");
  } else if (!synced(i) && !i._occupied && (admin || i._can_edit)) {
    add(
      "edit",
      i.type === slot
        ? "调整时段"
        : i.status === "待确认"
          ? admin
            ? "调整时间"
            : "修改申请"
          : "编辑 / 改期",
    );
    if (admin && i.status === "已确认" && meetingEnd(i) <= Date.now())
      add("finish");
    add(
      "cancel",
      i.type === slot
        ? "关闭时段"
        : admin
          ? "取消日程"
          : i.status === "待确认"
            ? "撤回申请"
            : "取消预约",
      true,
    );
  }
  if (
    admin &&
    !synced(i) &&
    !i._occupied &&
    (i.type !== appointment || finished(i))
  )
    add("delete", titles.delete, true);
  if (admin && synced(i)) {
    add("rename");
    add("classify");
    add("share");
    add("remove", titles.remove, true);
  }
  return opts;
}
function Primary({
  item: i,
  manager,
  open,
}: {
  item: Entity;
  manager: boolean;
  open: Open;
}) {
  const link = meetingLink(i);
  const button = (
    mode: Mode,
    label: string,
    Icon = FileText,
    highlight = false,
  ) => (
    <Button
      type="button"
      size="sm"
      variant={highlight ? "secondary" : "outline"}
      className={highlight ? "schedule-highlight" : ""}
      onClick={() => open(i, mode)}
    >
      <Icon />
      {label}
    </Button>
  );
  if (i.status === "待确认" && manager)
    return (
      <div className="flex gap-1">
        <Button
          type="button"
          className="bg-blue-600 text-white hover:bg-blue-700"
          size="sm"
          onClick={() => open(i, "approve")}
        >
          <Check />
          同意
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="text-destructive"
          onClick={() => open(i, "reject")}
        >
          拒绝
        </Button>
      </div>
    );
  if (i.status === "待确认" && i._mine)
    return button("edit", "修改申请", FilePenLine);
  if (i.status === "可预约")
    return manager
      ? button("detail", "管理时段", CalendarClock)
      : button("book", "立即预约", CalendarPlus, true);
  if (i.status === "已取消" && (manager || i._mine))
    return button("repeat", "重新预约", Repeat2);
  if (link)
    return (
      <Button
        size="sm"
        variant="secondary"
        className="schedule-highlight"
        asChild
      >
        <a href={link} target="_blank" rel="noopener noreferrer">
          <Video />
          进入会议
        </a>
      </Button>
    );
  if (i.status === "已完成") {
    if (notes(i))
      return button(
        "detail",
        i.minute_status === "partial"
          ? "查看部分纪要"
          : i._has_note
            ? "查看纪要"
            : "查看 AI 纪要",
        FileText,
        true,
      );
    if (manage(i, manager)) return button("note", "补充纪要", FilePenLine);
  }
  return button("detail", "查看详情");
}

export function useSchedule() {
  const meetings = useTencentMeetings(true);
  const { state, user, refresh } = useWorkspace();
  const [view, setView] = useState<{ item: Entity; mode: Mode }>();
  const manager = canManageGroup(user);
  const imported = meetings.items.map(
    (i) => ({ ...i, _source: "tencent" }) as Entity,
  );
  const items = [...(state?.events || []), ...imported];
  const open: Open = (item, mode = "detail") => setView({ item, mode });
  const visible =
    view &&
    (view.mode === "create" ||
      items.some(
        (i) => i.id === view.item.id && synced(i) === synced(view.item),
      ));
  useEffect(() => {
    if (view && !visible) setView(undefined);
  }, [!!view, visible]);
  async function reload() {
    await meetings.reload();
    if (refresh) await refreshAfterWrite(refresh);
  }
  return {
    items,
    imported,
    manager,
    open,
    loaded: meetings.loaded,
    button: meetings.button,
    panels: (
      <>
        {meetings.panels}
        {view && visible && (
          <ScheduleDialog
            key={view.item.id}
            item={view.item}
            initial={view.mode}
            manager={manager}
            reload={reload}
            close={() => setView(undefined)}
          />
        )}
      </>
    ),
  };
}
function groupOptions(names: string[]) {
  return [
    { value: "all", label: "全体组会" },
    ...names.map((name) => ({ value: "sub:" + name, label: name })),
    { value: "unknown", label: "待分类" },
  ];
}

export function SchedulePage() {
  const { search, target, state } = useWorkspace();
  const { items, manager, open, button, panels, loaded } = useSchedule();
  const [tab, setTab] = useState(0),
    [keyword, setKeyword] = useState(""),
    [source, setSource] = useState(""),
    [filter, setFilter] = useState({ keyword: "", source: "" });
  const [meetingGroup, setMeetingGroup] = useState("");
  const names = [
    ...new Set<string>(
      [
        ...(state?.member_group_options || []),
        ...(state?.members || []).map((m) => String(m.group || "").trim()),
        ...items
          .filter(synced)
          .map((i) =>
            i.meeting_group?.startsWith("sub:") ? i.meeting_group.slice(4) : "",
          ),
      ].filter(Boolean),
    ),
  ];
  const handled = useRef<Entity | undefined>(undefined);
  useEffect(() => {
    if (!target || handled.current === target) return;
    const match = items.find(
      (i) =>
        i.id === (target.record_id || target.id) &&
        (!target._source || target._source === (i._source || "manual")),
    );
    if (match) {
      handled.current = target;
      open(match);
    } else if (loaded) {
      handled.current = target;
      toast.error("该日程已移除或不可查看");
    }
  }, [target, items, loaded]);
  const filtered = items.filter(
    (i) =>
      (manager || i.type !== slot || i.status === "可预约") &&
      (!meetingGroup ||
        (synced(i) && (i.meeting_group || "unknown") === meetingGroup)) &&
      (!filter.source ||
        (synced(i) ? "tencent" : "manual") === filter.source) &&
      [search, filter.keyword].every(
        (q) =>
          !q ||
          [i.title, i.participants, i.audience, i.location, i.date, kinds(i)]
            .join(" ")
            .toLowerCase()
            .includes(q.trim().toLowerCase()),
      ),
  );
  const shown = filtered
    .filter((i) => !tab || category(i) === tab)
    .sort(compare);
  return (
    <>
      <Heading
        title="日程预约"
        description={
          manager
            ? "处理预约，安排组会，跟进会后任务。"
            : "预约导师，查看组会纪要和相关待办。"
        }
        actions={
          <>
            {button}
            <Button
              variant="outline"
              onClick={() =>
                download("日程.json", JSON.stringify(shown, null, 2))
              }
            >
              <Download />
              导出
            </Button>
            <Button
              className="bg-blue-600 text-white hover:bg-blue-700"
              onClick={() => open({ id: "" }, "create")}
            >
              <Plus />
              {manager ? "新建日程" : "申请预约"}
            </Button>
          </>
        }
      />
      {panels}
      <div className="schedule-tools">
        <div className="schedule-tabs" role="group" aria-label="日程状态">
          {groups.map((g, j) => (
            <button
              type="button"
              key={g}
              aria-pressed={tab === j}
              onClick={() => setTab(j)}
            >
              {g}
              <span>
                {filtered.filter((i) => !j || category(i) === j).length}
              </span>
            </button>
          ))}
        </div>
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setTab(0);
            setFilter({ keyword, source });
            if (source === "manual") setMeetingGroup("");
          }}
        >
          <Input
            type="search"
            className="w-44 min-w-32 flex-1"
            placeholder="搜索日程、参与人"
            aria-label="搜索日程、参与人"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
          />
          <Choice
            label="日程来源"
            className="w-32"
            value={source}
            onChange={setSource}
            placeholder="全部来源"
            allowEmpty
            options={[
              { value: "tencent", label: "腾讯会议" },
              { value: "manual", label: "手动创建" },
            ]}
          />
          <Choice
            label="腾讯组会分类"
            className="w-36"
            value={meetingGroup}
            onChange={(value) => {
              setMeetingGroup(value);
              setTab(0);
              if (
                value &&
                (source === "manual" || filter.source === "manual")
              ) {
                setSource("");
                setFilter((previous) => ({ ...previous, source: "" }));
              }
            }}
            placeholder="全部组会分类"
            allowEmpty
            options={groupOptions(names)}
          />
          <Button type="submit" variant="outline">
            <Search />
            查询
          </Button>
          {(filter.keyword || filter.source || meetingGroup || tab !== 0) && (
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setSource("");
                setMeetingGroup("");
                setKeyword("");
                setFilter({ source: "", keyword: "" });
                setTab(0);
              }}
            >
              重置
            </Button>
          )}
        </form>
      </div>
      <section className="schedule-list" aria-label="日程列表">
        <div className="schedule-row schedule-head" aria-hidden="true">
          <span>日程主题</span>
          <span>日期与时间</span>
          <span>参与人员 / 可见范围</span>
          <span>状态</span>
          <span>操作</span>
        </div>
        {shown.map((i) => {
          const Icon =
            synced(i) || meetingLink(i)
              ? Video
              : i.type === appointment
                ? UserRound
                : i.type === slot
                  ? CalendarClock
                  : CalendarDays;
          const sub = synced(i)
            ? "腾讯会议 · " +
              (i.status === "已确认"
                ? meetingLink(i)
                  ? "在线会议"
                  : "暂无入会链接"
                : i.minute_source === "yuanbao"
                  ? "元宝笔记"
                  : i.minute_status === "ready"
                    ? "回顾智能纪要"
                    : i._has_note
                      ? "补充纪要"
                      : (
                          {
                            restricted: "回顾无权限",
                            pending: "等待纪要",
                            partial: "部分纪要",
                          } as Record<string, string>
                        )[i.minute_status] || "暂无纪要")
            : kinds(i) + " · " + (i.duration || 30) + " 分钟";
          const opts = actions(i, manager);
          return (
            <article
              key={(synced(i) ? "tm" : "event") + i.id}
              className="schedule-row"
            >
              <button
                type="button"
                className="schedule-subject"
                onClick={() => open(i)}
              >
                <span
                  className={
                    "schedule-tile " +
                    (i.status === "待确认"
                      ? "gold"
                      : i.type === slot
                        ? "teal"
                        : "")
                  }
                >
                  <Icon size={19} />
                </span>
                <span className="min-w-0">
                  <strong>{i.title}</strong>
                  <small>
                    {synced(i) && (
                      <span className="mr-2 inline-block rounded bg-muted px-1.5 py-0.5 font-medium text-foreground">
                        {meetingGroupLabel(i.meeting_group)}
                      </span>
                    )}
                    {sub}
                  </small>
                </span>
              </button>
              <span className="schedule-time">
                <strong>
                  {i.date === today() ? "今天" : i.date || "日期待定"}
                </strong>
                <small>{timeRange(i)}</small>
              </span>
              <span className="schedule-people">
                {synced(i) ? i.audience + "可见" : i.participants || "—"}
              </span>
              <div className="schedule-status">
                <span
                  className={
                    "status status-" +
                    (i.status === "待确认"
                      ? "amber"
                      : i.status === "已完成" || i.status === "可预约"
                        ? "green"
                        : finished(i)
                          ? "gray"
                          : "blue")
                  }
                >
                  <i />
                  {i.status || "未设置"}
                </span>
                {i.outcome && <small>{i.outcome}</small>}
              </div>
              <div className="schedule-actions">
                <Primary item={i} manager={manager} open={open} />
                <RowMenu
                  actions={opts.map((o) => ({
                    ...o,
                    onClick: () => open(i, o.mode),
                  }))}
                />
              </div>
            </article>
          );
        })}
        {!shown.length && (
          <Empty
            title="暂无匹配日程"
            description="请切换状态或调整查询条件。"
          />
        )}
      </section>
      <p className="mt-3 text-xs text-muted-foreground">
        共 {shown.length} 条日程
      </p>
    </>
  );
}

type Save = (body: Record<string, unknown>) => Promise<void>;
type EditorProps = {
  setSending: (busy: boolean) => void;
  sending: boolean;
  item: Entity;
  mode: Mode;
  manager: boolean;
  save: Save;
};
const footerClass = "flex flex-wrap justify-end gap-2 border-t pt-4";
function EventEditor({
  item,
  mode,
  manager,
  save,
  sending,
  setSending,
}: EditorProps) {
  const { state } = useWorkspace();
  const copy = mode === "repeat",
    booking = mode === "book",
    editing = mode === "edit",
    isSlot = item.type === slot;
  const [kind, setKind] = useState(
    booking || !manager
      ? appointment
      : copy && item.type === appointment
        ? "一对一"
        : item.type || "组会",
  );
  const [date, setDate] = useState(
    copy ? nextDate(item.date) : item.date || today(),
  );
  const [time, setTime] = useState(item.time || "10:00");
  const [duration, setDuration] = useState(String(item.duration || 30));
  const [location, setLocation] = useState(item.location || "");
  const [people, setPeople] = useState(item.participants || "");
  const [ids, setIds] = useState<number[]>(
    copy && item.type === appointment && item.owner_id
      ? [item.owner_id]
      : item.participant_ids || [],
  );
  const [files, setFiles] = useState<File[]>([]),
    [attached, setAttached] = useState<Attachment[]>(
      editing ? item.attachments || [] : [],
    );
  const [slotId, setSlotId] = useState<string>(
    booking ? item.id : editing ? item.slot_id || "" : "",
  );
  const openings =
    state?.events.filter(
      (e) =>
        e.type === slot &&
        ((editing && e.id === item.slot_id) || e.status === "可预约"),
    ) || [];
  const selected = booking
    ? item
    : slotId
      ? openings.find((i) => i.id === slotId)
      : undefined;
  const students = (state?.accounts || []).filter(
    (u) => u.role === "student" && u.active,
  );
  const uploading = useRef(false);
  const uploadCache = useRef(new Map<File, Attachment>());
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const request = captureWorkspace();
    if (uploading.current) return;
    uploading.current = true;
    setSending(true);
    const added: Attachment[] = [];
    try {
      for (const file of files) {
        let ref = uploadCache.current.get(file);
        if (!ref) {
          const [uploaded] = await upload(
            [file],
            { visibility: "event" },
            request,
          );
          request.requireCurrent();
          uploadCache.current.set(file, uploaded);
          ref = uploaded;
        }
        added.push(ref);
      }
      await save({
        action: editing ? "edit" : "create",
        title: f.get("title"),
        type: kind,
        date: selected?.date || date,
        time: selected?.time || time,
        duration: Number(selected?.duration || duration),
        location: selected?.location ?? location,
        participants: people,
        participant_ids: ids,
        slot_id: slotId || null,
        slot_version: selected?._version,
        note: f.get("note"),
        attachments: [...attached, ...added].map((a) => a.id),
      });
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      uploading.current = false;
      setSending(false);
    }
  }
  return (
    <form onSubmit={submit} className="schedule-form">
      {copy && (
        <p className="rounded-lg bg-muted p-3 text-sm">
          沿用「{item.title}」的安排。请核对参与人和链接，仅创建平台日程。
        </p>
      )}
      <Label>
        日程主题
        <Input
          name="title"
          required
          maxLength={200}
          defaultValue={booking ? "" : item.title || ""}
        />
      </Label>
      {manager && kind !== appointment && (
        <Choice
          allowEmpty={false}
          label="日程类型"
          value={kind}
          disabled={editing && isSlot}
          onChange={setKind}
          options={types.filter((t) => !editing || isSlot || t !== slot)}
        />
      )}
      {kind === appointment && (booking || openings.length > 0) && (
        <Choice
          allowEmpty={false}
          label="预约时段"
          value={slotId || "own"}
          disabled={booking}
          onChange={(v) => setSlotId(v === "own" ? "" : v)}
          options={[
            { label: "自选时间", value: "own" },
            ...openings.map((s) => ({
              value: s.id,
              label: s.date + " " + timeRange(s) + " · " + s.title,
            })),
          ]}
        />
      )}
      <div className="grid grid-cols-2 gap-3">
        <Label>
          日期
          <Input
            type="date"
            min={
              editing && manager && kind !== appointment ? undefined : today()
            }
            required
            disabled={!!slotId}
            value={selected?.date || date}
            onChange={(e) => setDate(e.target.value)}
          />
        </Label>
        <Label>
          开始时间
          <Input
            type="time"
            required
            disabled={!!slotId}
            value={selected?.time || time}
            onChange={(e) => setTime(e.target.value)}
          />
        </Label>
      </div>
      <Label>
        时长（分钟）
        <Input
          type="number"
          min={1}
          max={1440}
          required
          disabled={!!slotId}
          value={selected?.duration || duration}
          onChange={(e) => setDuration(e.target.value)}
        />
      </Label>
      {manager && kind !== appointment && kind !== slot && (
        <>
          <Label>
            参与人员
            <Input
              placeholder="填写说明，或从下方选择账号"
              value={
                ids.length
                  ? students
                      .filter((s) => ids.includes(Number(s.id)))
                      .map((s) => s.name)
                      .join("、")
                  : people
              }
              disabled={!!ids.length}
              onChange={(e) => setPeople(e.target.value)}
            />
          </Label>
          <p className="text-xs text-muted-foreground">
            {["组会", "学术报告"].includes(kind)
              ? "该类型默认全课题组可见。"
              : "请勾选参与账号授予查看权限，仅填写姓名不会授权。"}
          </p>
          <div className="flex max-h-36 flex-wrap gap-2 overflow-y-auto">
            {students.map((s) => {
              const id = Number(s.id);
              return (
                <button
                  key={s.id}
                  type="button"
                  className={cn(
                    "rounded-md border px-2 py-1 text-xs",
                    ids.includes(id) && "schedule-highlight border-blue-400",
                  )}
                  aria-pressed={ids.includes(id)}
                  onClick={() =>
                    setIds(
                      ids.includes(id)
                        ? ids.filter((x) => x !== id)
                        : [...ids, id],
                    )
                  }
                >
                  {s.name} · {s.username}
                </button>
              );
            })}
          </div>
        </>
      )}
      <Label>
        地点 / 会议链接
        <Input
          disabled={!!slotId}
          placeholder="会议室或完整的 https:// 入会链接"
          value={selected?.location ?? location}
          onChange={(e) => setLocation(e.target.value)}
        />
      </Label>
      <Label>
        讨论主题与备注
        <Textarea
          name="note"
          rows={3}
          maxLength={10000}
          defaultValue={
            editing || (copy && item.status === "已取消") ? item.note : ""
          }
        />
      </Label>
      <FilePicker
        files={files}
        onFiles={setFiles}
        saved={attached}
        onSaved={setAttached}
      />
      {!manager && item.status === "已确认" && (
        <p className="text-sm text-muted-foreground">
          修改时间后需要老师重新确认。
        </p>
      )}
      <div className={footerClass}>
        <Button type="submit" disabled={sending}>
          {sending
            ? "正在保存…"
            : manager
              ? editing
                ? "保存安排"
                : "创建日程"
              : editing
                ? "保存申请"
                : "提交预约"}
        </Button>
      </div>
    </form>
  );
}

function Tasks({ item, save }: { item: Entity; save: Save }) {
  const { state } = useWorkspace();
  const students = (state?.accounts || [])
    .filter((s) => s.active && s.role === "student")
    .map((s) => ({
      value: String(s.id),
      label: s.name + "（" + s.username + "）",
    }));
  const blank = () => ({ title: "", assignee_id: "", date: nextDate(today()) });
  const [tasks, setTasks] = useState([blank()]);
  function change(index: number, field: string, value: string) {
    setTasks(tasks.map((t, n) => (index === n ? { ...t, [field]: value } : t)));
  }
  const points: string[] = [...(item.minutes || []), item.supplement || ""]
    .flatMap((text: string) => text.split(/\r?\n/))
    .map((s: string) => s.trim().replace(/^[-*•\s]+/, ""))
    .filter((s: string) => s && !s.startsWith("#"));
  return (
    <form
      className="schedule-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save({
          action: "assign",
          tasks: tasks.map((t) => ({
            ...t,
            assignee_id: Number(t.assignee_id),
          })),
        });
      }}
    >
      <h3 className="font-semibold">{item.title}</h3>
      <p className="text-xs text-muted-foreground">
        学生会在「我的待办」收到分配的内容。分配任务不会自动共享会议纪要。
      </p>
      {!!points.length && (
        <details className="rounded-lg bg-muted p-3 text-sm">
          <summary className="cursor-pointer">
            查看纪要 · 点击要点带入任务
          </summary>
          <div className="mt-2 max-h-52 space-y-2 overflow-auto">
            {points.map((p, index) => (
              <button
                type="button"
                key={index}
                className="block w-full rounded-md border bg-background p-2 text-left wrap-anywhere hover:border-blue-500"
                onClick={() => {
                  const n = tasks.findIndex((t) => !t.title.trim());
                  if (n >= 0) change(n, "title", p.slice(0, 500));
                  else if (tasks.length < 50)
                    setTasks([
                      ...tasks,
                      { ...blank(), title: p.slice(0, 500) },
                    ]);
                }}
              >
                {p}
              </button>
            ))}
          </div>
        </details>
      )}
      {tasks.map((t, index) => (
        <div key={index} className="space-y-3 rounded-lg border p-3">
          <div className="flex items-center justify-between">
            <strong>待办 {index + 1}</strong>
            {tasks.length > 1 && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setTasks(tasks.filter((_, n) => n !== index))}
              >
                移除
              </Button>
            )}
          </div>
          <Label>
            任务内容
            <Textarea
              required
              rows={2}
              maxLength={500}
              value={t.title}
              onChange={(e) => change(index, "title", e.target.value)}
            />
          </Label>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="min-w-0 space-y-2">
              <Label>负责人</Label>
              <Choice
                label="负责人"
                placeholder="请选择学生"
                value={t.assignee_id}
                options={students}
                onChange={(v) => change(index, "assignee_id", v)}
              />
            </div>
            <Label>
              截止日期
              <Input
                type="date"
                required
                value={t.date}
                onChange={(e) => change(index, "date", e.target.value)}
              />
            </Label>
          </div>
        </div>
      ))}
      <div className="flex flex-wrap justify-between gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={tasks.length >= 50}
          onClick={() => setTasks([...tasks, blank()])}
        >
          <Plus />
          再加一项
        </Button>
        <Button type="submit">分配待办</Button>
      </div>
    </form>
  );
}
function sourceLabel(i: Entity) {
  return i.minute_source === "yuanbao" ? "元宝笔记" : "回顾智能纪要";
}
function Detail({
  item: i,
  manager,
  choose,
}: {
  item: Entity;
  manager: boolean;
  choose: (mode: Mode) => void;
}) {
  const admin = manage(i, manager);
  const options = actions(i, manager).filter((o) => o.mode !== "detail");
  const link = meetingLink(i);
  return (
    <div className="space-y-4 text-sm">
      <div className="space-y-1 rounded-lg bg-muted/60 p-3">
        <p>
          {kinds(i)} · {i.status} · {i.duration || 30} 分钟
        </p>
        {i.participants && <p>参与人员　{i.participants}</p>}
        {synced(i) && <p>组会分类　{meetingGroupLabel(i.meeting_group)}</p>}
        {i.audience && <p>可见范围　{i.audience}</p>}
        <p className="wrap-anywhere">地点　{i.location || "暂未填写"}</p>
        {i.meeting_code && (
          <p>
            会议号　
            <span className="select-all font-medium tabular-nums">
              {i.meeting_code}
            </span>
          </p>
        )}
        {i.status === "已确认" && !link && (
          <p className="text-xs text-muted-foreground">
            {synced(i) && i.meeting_code
              ? "腾讯会议未返回入会链接，可在客户端输入上方会议号。"
              : "暂无可用的入会链接，请核对地点或联系组织人。"}
          </p>
        )}
        {i.note && (
          <p className="whitespace-pre-wrap wrap-anywhere">{i.note}</p>
        )}
        {i.outcome && (
          <p>
            {i.outcome} {i.reason}
          </p>
        )}
        {i._occupied && <p>已有学生申请此时段，请从预约申请中处理。</p>}
        <FileLinks files={i.attachments} />
      </div>
      {synced(i) && i.status !== "已确认" && (
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <h3 className="text-base font-semibold">AI 纪要</h3>
            {!!i.minutes?.length && (
              <span className="rounded-md bg-muted px-2 py-1 text-xs">
                {sourceLabel(i)}
              </span>
            )}
          </div>
          {hints[i.minute_status] && (
            <p className="text-muted-foreground">{hints[i.minute_status]}</p>
          )}
          {i.minutes?.map((text: string, n: number) => (
            <div key={n} className="rounded-lg bg-muted/50 p-3">
              {i.minutes.length > 1 && (
                <h4>
                  第 {n + 1}{" "}
                  {i.minute_source === "yuanbao" ? "份笔记" : "段录制"}
                </h4>
              )}
              <MinuteText text={text} />
            </div>
          ))}
        </section>
      )}
      {i.supplement && (
        <section className="space-y-2">
          <h3 className="font-semibold">手动补充纪要</h3>
          <p className="whitespace-pre-wrap wrap-anywhere">{i.supplement}</p>
        </section>
      )}
      {!!i.related?.length && (
        <section>
          <h3 className="mb-2 font-semibold">关联待办 · {i.related.length}</h3>
          {i.related.map((t: Entity) => (
            <div className="border-t py-2" key={t.id}>
              <p className="wrap-anywhere">{t.title}</p>
              <small>
                {t.owner} · {t.date} 截止 · {t.completed ? "已完成" : "待完成"}
              </small>
            </div>
          ))}
        </section>
      )}
      <div className="flex flex-wrap gap-2 border-t pt-3">
        {admin && i.status === "待确认" && (
          <>
            <Button onClick={() => choose("approve")}>同意预约</Button>
            <Button variant="outline" onClick={() => choose("reject")}>
              拒绝
            </Button>
          </>
        )}
        {link && (
          <Button asChild>
            <a href={link} target="_blank" rel="noopener noreferrer">
              <Video />
              进入会议
            </a>
          </Button>
        )}
        {!admin && i.status === "可预约" && (
          <Button onClick={() => choose("book")}>立即预约</Button>
        )}
        {options.map((o) => (
          <Button
            key={o.mode}
            variant={
              o.mode === "assign" ? "default" : o.danger ? "ghost" : "outline"
            }
            size="sm"
            className={o.danger ? "text-destructive" : ""}
            onClick={() => choose(o.mode)}
          >
            {o.mode === "assign" && <ListPlus />}
            {o.mode === "repeat" && <Repeat2 />}
            {o.label}
          </Button>
        ))}
      </div>
    </div>
  );
}

function ScheduleDialog({
  item,
  initial,
  manager,
  reload,
  close,
}: {
  item: Entity;
  initial: Mode;
  manager: boolean;
  reload: () => Promise<void>;
  close: () => void;
}) {
  const { state } = useWorkspace();
  const [mode, setMode] = useState(initial);
  const [detail, setDetail] = useState<Entity>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [audience, setAudience] = useState(item.audience || "仅自己");
  const [classification, setClassification] = useState("auto");
  const [content, setContent] = useState("");
  const [uploading, setUploading] = useState(false);
  const [requestId] = useState(() =>
    Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-"),
  );
  const tm = synced(item);
  const path =
    (tm ? "/tencent-meetings/" : "/schedule/manual/") +
    encodeURIComponent(item.id);
  const i = detail || item;
  const started = useRef(false);
  const fetchNeeded = initial !== "create";
  useEffect(() => {
    if (!fetchNeeded) return;
    let active = true;
    const scope = captureWorkspace();
    setError("");
    api<Entity>(path, undefined, "GET", scope).then(
      (data) => {
        if (!active || !scope.isCurrent()) return;
        const current = { ...data, _source: tm ? "tencent" : "manual" };
        if (initial === "book" && data.status !== "可预约") {
          setError("该时段已被预约或已关闭，请重新选择");
          return;
        }
        setDetail(current);
        setAudience(data.audience || "仅自己");
        setClassification(data.group_override || "auto");
        setContent(
          mode === "rename"
            ? data.title
            : mode === "note"
              ? data.supplement || ""
              : "",
        );
        if (initial === "download") {
          writeDownload(current);
          close();
        }
      },
      (err) => {
        if (active && scope.isCurrent()) setError(err.message);
      },
    );
    return () => {
      active = false;
    };
  }, [path, revision]);
  function writeDownload(current: Entity) {
    const text = [
      current.title,
      current.date + " " + timeRange(current),
      ...(current.minutes?.length
        ? [sourceLabel(current), ...current.minutes]
        : []),
      ...(current.supplement ? ["手动补充纪要", current.supplement] : []),
    ].join("\n\n");
    if (!current.minutes?.length && !current.supplement) {
      toast.error("暂无可下载的纪要");
      return;
    }
    download(
      current.title.replace(/[\\/:*?"<>|]/g, "_") + "-纪要.txt",
      text,
      "text/plain;charset=utf-8",
    );
  }
  function choose(next: Mode) {
    if (next === "download") {
      const request = captureWorkspace();
      setBusy(true);
      api<Entity>(path, undefined, "GET", request)
        .then(
          (data) => {
            if (request.isCurrent()) writeDownload(data);
          },
          (e) => setError(e.message),
        )
        .finally(() => setBusy(false));
      return;
    }
    setMode(next);
    setContent(
      next === "rename" ? i.title : next === "note" ? i.supplement || "" : "",
    );
    setError("");
  }
  const save: Save = async (body) => {
    if (started.current) return;
    started.current = true;
    const request = captureWorkspace();
    setBusy(true);
    setError("");
    try {
      const ref =
        body.action === "create" ? {} : { id: i.id, version: i._version };
      if (
        tm &&
        ["classify", "rename", "share", "note", "remove"].includes(mode)
      ) {
        const { action, ...payload } = body;
        await api(
          "/tencent-meetings/" + mode,
          { ...ref, ...payload },
          "POST",
          request,
        );
      } else {
        await api(
          "/schedule",
          {
            ...ref,
            source: tm && body.action !== "create" ? "tencent" : "manual",
            request_id: requestId,
            ...body,
          },
          "POST",
          request,
        );
      }
      if (!request.isCurrent()) return;
      toast.success(
        mode === "assign"
          ? "已分配到学生的「我的待办」"
          : mode === "remove"
            ? "已从日程移除"
            : "日程已更新",
      );
      close();
      void reload();
    } catch (err) {
      if (request.isCurrent()) setError((err as Error).message);
    } finally {
      setBusy(false);
      started.current = false;
    }
  };
  const title =
    mode === "detail"
      ? i.title
      : mode === "repeat" && i.status === "已取消"
        ? "重新预约"
        : mode === "create" && !manager
          ? "申请预约"
          : mode === "cancel" && !manager
            ? i.status === "待确认"
              ? "撤回申请"
              : "取消预约"
            : titles[mode];
  const editor = ["edit", "book", "create", "repeat"].includes(mode);
  const groups = [
    ...new Set([
      ...(state?.member_group_options || []),
      ...(state?.members || [])
        .map((u) => String(u.group || "").trim())
        .filter(Boolean),
    ]),
  ];
  const prompt: Partial<Record<Mode, string>> = {
    remove:
      "本平台会删除这场组会和纪要，之后同步会跳过该场次。腾讯会议原始记录和已分配待办保留。",
    delete: "删除后无法恢复，已分配待办保留。",
    approve: "同意后会通知申请人，并同步到双方日历。",
    finish: "完成后可补充会议纪要和创建待办。",
    note: "手动内容单独保存，保留 AI 纪要原文。",
    rename: "只修改平台显示名称。",
    classify:
      "自动分类按腾讯会议原标题匹配。手动调整后，以你的选择为准，不会改变会议和纪要的可见范围。",
    share:
      "所选成员可以使用本场的入会链接、查看和下载会后纪要。其他场次不受影响。",
  };
  return (
    <Modal
      open
      title={title}
      wide={mode === "detail" || mode === "assign"}
      description={
        item.id
          ? [mode !== "detail" ? i.title : "", i.date, timeRange(i)]
              .filter(Boolean)
              .join(" · ")
          : null
      }
      onOpenChange={(v) => {
        if (!v && !busy && !uploading) close();
      }}
    >
      {fetchNeeded && !detail ? (
        !error && <p role="status">正在读取日程…</p>
      ) : (
        <fieldset disabled={busy || uploading} className="min-w-0 shrink-0">
          {mode === "detail" ? (
            <Detail item={i} manager={manager} choose={choose} />
          ) : editor ? (
            <EventEditor
              sending={uploading}
              setSending={setUploading}
              item={i}
              manager={manager}
              mode={mode}
              save={save}
            />
          ) : mode === "assign" ? (
            <Tasks item={i} save={save} />
          ) : (
            mode !== "download" && (
              <form
                className="schedule-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  const scope =
                    audience === "仅自己"
                      ? "private"
                      : audience === "全课题组"
                        ? "group"
                        : "subgroup";
                  const payload =
                    mode === "classify"
                      ? {
                          group_override:
                            classification === "auto" ? "" : classification,
                        }
                      : mode === "share"
                        ? {
                            visibility: scope,
                            shared_group: scope === "subgroup" ? audience : "",
                          }
                        : mode === "note" || mode === "rename"
                          ? { content }
                          : mode === "cancel" || mode === "reject"
                            ? { reason: content }
                            : {};
                  void save({ action: mode, ...payload });
                }}
              >
                {prompt[mode] && (
                  <p className="text-sm text-muted-foreground">
                    {prompt[mode]}
                  </p>
                )}
                {["approve", "reject", "cancel"].includes(mode) && (
                  <div className="space-y-2 rounded-lg bg-muted p-3 text-sm">
                    <p>
                      {i.participants} · {i.location || "地点待定"}
                    </p>
                    <p className="whitespace-pre-wrap wrap-anywhere">
                      {i.note}
                    </p>
                    <FileLinks files={i.attachments} />
                  </div>
                )}
                {mode === "classify" && (
                  <Choice
                    label="组会分类"
                    allowEmpty={false}
                    value={classification}
                    onChange={setClassification}
                    options={[
                      { value: "auto", label: "按标题自动匹配" },
                      ...groupOptions(groups),
                    ]}
                  />
                )}
                {mode === "share" && (
                  <Choice
                    allowEmpty={false}
                    label="本场可见范围"
                    value={audience}
                    onChange={setAudience}
                    options={["仅自己", "全课题组", ...groups]}
                  />
                )}
                {mode === "rename" && (
                  <Label>
                    平台显示名称
                    <Input
                      required
                      maxLength={300}
                      value={content}
                      onChange={(e) => setContent(e.target.value)}
                    />
                  </Label>
                )}
                {mode === "note" && (
                  <Label>
                    手动补充纪要
                    <Textarea
                      required
                      rows={7}
                      maxLength={30000}
                      value={content}
                      onChange={(e) => setContent(e.target.value)}
                    />
                  </Label>
                )}
                {["reject", "cancel"].includes(mode) && (
                  <Label>
                    原因（选填）
                    <Textarea
                      rows={3}
                      maxLength={500}
                      value={content}
                      onChange={(e) => setContent(e.target.value)}
                    />
                  </Label>
                )}
                <div className={footerClass}>
                  <Button type="button" variant="outline" onClick={close}>
                    返回
                  </Button>
                  <Button
                    type="submit"
                    variant={
                      ["remove", "delete", "cancel", "reject"].includes(mode)
                        ? "destructive"
                        : "default"
                    }
                  >
                    {mode === "remove"
                      ? "移除"
                      : mode === "delete"
                        ? "删除"
                        : ["classify", "note", "share", "rename"].includes(mode)
                          ? "保存"
                          : "确认" + title}
                  </Button>
                </div>
              </form>
            )
          )}
        </fieldset>
      )}
      {error && (
        <div role="alert" className="form-error">
          {error}
          <Button
            size="sm"
            variant="link"
            onClick={() => {
              if (fetchNeeded) {
                setDetail(undefined);
                setRevision((v) => v + 1);
              }
              void reload();
            }}
          >
            刷新
          </Button>
        </div>
      )}
    </Modal>
  );
}
