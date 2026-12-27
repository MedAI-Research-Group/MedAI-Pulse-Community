import { useEffect, useRef, useState } from "react";
import {
  Plus,
  Check,
  ArrowUpRight,
  Bell,
  Clock3,
  TriangleAlert,
  ClipboardList,
  ChevronLeft,
  ChevronRight,
  CalendarDays,
  Trash2,
  Video,
} from "lucide-react";
import { toast } from "sonner";
import { useWorkspace } from "@/lib/workspace";
import { useQueryFilters } from "@/lib/use-query-filters";
import { canManageGroup } from "@/lib/permissions";
import { reportActionLabels } from "@/lib/report-actions";
import { api, dateTime, today, unique } from "@/lib/api";
import { refreshAfterWrite } from "@/lib/refresh-after-write";
import type { Entity, Page } from "@/lib/types";
import {
  Button,
  Choice,
  Confirm,
  Empty,
  Field,
  FilterForm,
  Heading,
  Modal,
  Panel,
  SaveFooter,
  Stat,
  Status,
} from "@/components/shared";
import { SubmissionDetails } from "./conference-tasks";
import { RecordEditor } from "./collections";
import { useSchedule } from "./schedule";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
export function Workbench() {
  const { state, user, workbench, refresh, go, search, setSearch, target } =
    useWorkspace();
  const teacher = user?.role === "teacher";
  const groupManager = canManageGroup(user);
  const { draft, applied, setDraft, submit, reset, applyNow } =
    useQueryFilters<{
      category: string;
      deadline: string;
      unread: boolean;
    }>({
      category: "",
      deadline: "",
      unread: false,
    });
  const [scope, setScope] = useState("mine"),
    [todo, setTodo] = useState(false),
    [postpone, setPostpone] = useState<Entity>(),
    [date, setDate] = useState(""),
    [reason, setReason] = useState(""),
    [busy, setBusy] = useState(false);
  const targetHeading = useRef<HTMLHeadingElement>(null);
  const focusedTarget = useRef<Entity | undefined>(undefined);
  const activeScope = groupManager ? scope : "mine";
  const items = ((workbench.items || []) as Entity[]).filter(
      (i) =>
        teacher ||
        i.source !== "reports" ||
        (i.mine && !i.key?.startsWith("report_review:")),
    ),
    counts = workbench.counts || {},
    shown = items.filter(
      (i) =>
        (activeScope === "team" || i.mine) &&
        (!applied.category || i.category === applied.category) &&
        (!applied.deadline ||
          (applied.deadline === "overdue" && i.overdue) ||
          (applied.deadline === "soon" &&
            !i.overdue &&
            i.days_left != null &&
            i.days_left >= 0 &&
            i.days_left <= 7) ||
          (applied.deadline === "undated" && !i.deadline)) &&
        (!applied.unread || (i.notice && !i.notice.read)) &&
        (!search ||
          JSON.stringify(i).toLowerCase().includes(search.toLowerCase())),
    );
  const requested =
    target &&
    items.find((item) =>
      target.key
        ? item.key === target.key
        : item.record_id === (target.record_id || target.id),
    );
  const targetVisible =
    !!requested && shown.some((item) => item.key === requested.key);
  useEffect(() => {
    if (!target || !requested || focusedTarget.current === target) return;
    if (!requested.mine && groupManager) setScope("team");
    if (!targetVisible) {
      reset();
      if (search) setSearch("");
    }
  }, [
    target,
    requested?.key,
    groupManager,
    targetVisible,
    search,
    setSearch,
    reset,
  ]);
  useEffect(() => {
    if (
      !target ||
      !targetVisible ||
      !targetHeading.current ||
      focusedTarget.current === target
    )
      return;
    focusedTarget.current = target;
    targetHeading.current.scrollIntoView({ block: "nearest" });
    targetHeading.current.focus({ preventScroll: true });
  }, [target, targetVisible]);

  async function action(item: Entity, kind: string) {
    try {
      await api("/workbench/action", {
        key: item.key,
        action: kind,
        notice_id: item.notice?.id,
      });
      toast.success(kind === "read" ? "已标记提醒已读" : "任务已完成");
      void refreshAfterWrite(refresh);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }
  const sources = new Map(
    state?.todos?.filter((t) => t._meeting).map((t) => [t.id, t._meeting]),
  );
  function open(i: Entity) {
    const page =
      (
        {
          conference_watches: "conferences",
          todos: "planner",
          resource_projects: "literature",
        } as Record<string, Page>
      )[i.source] || (i.source as Page);
    go(page, {
      ...i,
      ...(state?.[i.source] || []).find((r: Entity) => r.id === i.record_id),
      id: i.record_id,
      key: i.key,
    });
  }
  return (
    <>
      <Heading
        title="我的待办"
        description="汇总需要你推进的行动，优先关注即将到期的事项。"
        actions={
          <Button onClick={() => setTodo(true)}>
            <Plus />
            {groupManager ? "新建待办" : "个人计划"}
          </Button>
        }
      />
      <div className="stat-grid">
        <Stat
          label="我的待处理"
          value={counts.mine || 0}
          note="随原始记录自动更新"
          icon={<ClipboardList />}
        />
        <Stat
          label="已逾期"
          value={counts.overdue || 0}
          note="优先跟进并记录原因"
          icon={<TriangleAlert />}
        />
        <Stat
          label="7 天内截止"
          value={counts.soon || 0}
          note="包含今天到期的事项"
          icon={<Clock3 />}
        />
        <Stat
          label="未读提醒"
          value={counts.unread || 0}
          note={teacher ? "包含学生新回复和截止提醒" : "截止日期变化后重新提醒"}
          icon={<Bell />}
        />
      </div>
      <div className="toolbar">
        <Tabs value={activeScope} onValueChange={setScope}>
          <TabsList>
            <TabsTrigger value="mine">我的待办</TabsTrigger>
            {groupManager && <TabsTrigger value="team">全组跟进</TabsTrigger>}
          </TabsList>
        </Tabs>
        <FilterForm onSubmit={submit} onReset={reset}>
          <Choice
            label="事项类型"
            value={draft.category}
            onChange={(category) => setDraft({ category })}
            placeholder="全部类型"
            options={unique(items.map((i) => i.category))}
          />
          <Choice
            label="截止情况"
            value={draft.deadline}
            onChange={(deadline) => setDraft({ deadline })}
            placeholder="全部截止情况"
            options={[
              { value: "overdue", label: "已逾期" },
              { value: "soon", label: "7 天内截止" },
              { value: "undated", label: "未设置日期" },
            ]}
          />
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={draft.unread}
              onChange={(e) => setDraft({ unread: e.target.checked })}
            />
            只看未读
          </label>
        </FilterForm>
      </div>
      <div className="space-y-3">
        {shown.map((i) => (
          <Panel
            key={i.key}
            className={
              requested?.key === i.key ? "ring-2 ring-ring" : undefined
            }
          >
            <div className="flex flex-wrap items-start justify-between gap-5">
              <div className="min-w-0 flex-1">
                <div className="mb-3 flex items-center gap-2">
                  <span className="text-[11px] text-muted-foreground">
                    {i.category}
                  </span>
                  {i.completed ? (
                    <Status value="已完成" />
                  ) : i.overdue ? (
                    <Status value="已逾期" />
                  ) : i.days_left != null && i.days_left <= 7 ? (
                    <Status
                      value={
                        i.days_left === 0
                          ? "今天截止"
                          : i.days_left + " 天后截止"
                      }
                    />
                  ) : null}
                  {i.notice && !i.notice.read && (
                    <span className="size-1.5 rounded-full bg-blue-600" />
                  )}
                </div>
                <h2
                  className="text-sm font-semibold"
                  ref={requested?.key === i.key ? targetHeading : undefined}
                  tabIndex={-1}
                >
                  {i.title}
                </h2>
                <SubmissionDetails link={i.submission} />
                {i.context && (
                  <p className="mt-2 whitespace-pre-wrap break-words text-xs leading-6 text-muted-foreground">
                    {i.context}
                  </p>
                )}
                <p className="mt-4 flex flex-wrap gap-x-6 gap-y-2 text-xs text-muted-foreground">
                  {teacher && i.source === "reports" ? (
                    <>
                      <span>处理人：{i.assignee}</span>
                      <span>学生小组：{i.group}</span>
                    </>
                  ) : (
                    <span>
                      {i.assignee} · {i.group}
                    </span>
                  )}
                  {i.submission ? (
                    <span>内部截稿：{dateTime(i.deadline)}</span>
                  ) : i.report_action && i.deadline ? (
                    <span>
                      批阅截止：
                      <time dateTime={i.deadline}>
                        {i.deadline.length > 10
                          ? dateTime(i.deadline)
                          : i.deadline}
                      </time>
                    </span>
                  ) : (
                    <span>截止：{i.deadline || "未设置"}</span>
                  )}
                </p>
                {i.history?.length > 0 && (
                  <details className="mt-4 text-xs">
                    <summary className="text-muted-foreground">
                      延期记录 · {i.history.length}
                    </summary>
                    <div className="timeline">
                      {[...i.history].reverse().map((h: Entity, n: number) => (
                        <article key={n}>
                          <h4>
                            {h.before || "未设置"} → {h.after}
                          </h4>
                          <p>{h.reason}</p>
                          <small>
                            {h.by} · {dateTime(h.at)}
                          </small>
                        </article>
                      ))}
                    </div>
                  </details>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => open(i)}>
                  {reportActionLabels[
                    i.report_action as keyof typeof reportActionLabels
                  ] ?? "前往处理"}
                  <ArrowUpRight size={14} />
                </Button>
                {i.source === "todos" && sources.has(i.record_id) && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      const link = sources.get(i.record_id);
                      go("events", { id: link.id, _source: link.source });
                    }}
                  >
                    查看会议
                  </Button>
                )}
                {i.can_complete && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => action(i, "complete")}
                  >
                    <Check size={14} />
                    完成
                  </Button>
                )}
                {i.can_postpone && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setPostpone(i);
                      setDate("");
                      setReason("");
                    }}
                  >
                    {i.deadline ? "记录延期" : "设置截止"}
                  </Button>
                )}
                {i.notice?.id && !i.notice.read && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => action(i, "read")}
                  >
                    已读
                  </Button>
                )}
              </div>
            </div>
          </Panel>
        ))}
        {!shown.length && (
          <Panel>
            <Empty
              title={workbench.error || "当前没有待处理事项"}
              description={
                groupManager
                  ? "新建待办时可以选择负责的学生。"
                  : "已处理事项会自动移出，也可以新增个人计划。"
              }
              action={
                !groupManager && (
                  <Button variant="outline" onClick={() => setTodo(true)}>
                    <Plus />
                    添加个人计划
                  </Button>
                )
              }
            />
          </Panel>
        )}
      </div>
      {todo && (
        <RecordEditor
          collection="todos"
          onClose={() => setTodo(false)}
          onSaved={(record) => {
            if (record.assignee_id) {
              setScope("team");
              applyNow({ category: "指派待办", deadline: "", unread: false });
            }
          }}
        />
      )}
      <Modal
        open={!!postpone}
        onOpenChange={(v) => !v && setPostpone(undefined)}
        title={postpone?.deadline ? "记录延期" : "设置截止日期"}
        description={postpone?.title}
      >
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            try {
              await api("/workbench/action", {
                key: postpone!.key,
                action: "postpone",
                expected_deadline: postpone!.deadline,
                deadline: date,
                reason,
              });
              setPostpone(undefined);
              toast.success("截止日期与原因已保存");
              void refreshAfterWrite(refresh);
            } catch (e) {
              toast.error((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <p className="mb-5 text-xs text-muted-foreground">
            原截止日期：{postpone?.deadline || "未设置"}。变更记录会永久保留。
          </p>
          <div className="space-y-5">
            <Field
              field={{
                key: "deadline",
                label: "新的截止日期",
                type: "date",
                required: true,
              }}
              value={date}
              onChange={setDate}
            />
            <Field
              field={{
                key: "reason",
                label: "变更原因",
                type: "textarea",
                required: true,
              }}
              value={reason}
              onChange={setReason}
            />
          </div>
          <SaveFooter busy={busy} cancel={() => setPostpone(undefined)} />
        </form>
      </Modal>
    </>
  );
}

function CalendarDay({
  date,
  entries,
  meetingItems,
  openMeeting,
  addPlan,
}: {
  date: string;
  entries: Entity[];
  meetingItems: Entity[];
  openMeeting: (meeting: Entity) => void;
  addPlan: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const all = [...meetingItems, ...entries];
  return (
    <div className={"calendar-day " + (date === today() ? "current" : "")}>
      <button
        className="calendar-date"
        aria-label={`在 ${date} 新增计划`}
        onClick={addPlan}
      >
        <strong>{Number(date.slice(-2))}</strong>
      </button>
      {(expanded ? all : all.slice(0, 3)).map((entry) => {
        if (!meetingItems.includes(entry) && !entry._calendarEvent)
          return <small key={entry.id}>{entry.title}</small>;
        const label = `${entry._calendarEvent ? "日程" : "腾讯会议"} ${entry.time || ""} ${entry.title}`;
        return (
          <button
            key={entry.id}
            className="calendar-meeting"
            title={label}
            aria-label={label}
            onClick={() => openMeeting(entry)}
          >
            <span className="flex items-center gap-1 font-medium tabular-nums">
              <Video size={13} aria-hidden="true" />
              <span>{entry.time}</span>
            </span>
            <span className="block truncate">{entry.title}</span>
          </button>
        );
      })}
      {all.length > 3 && (
        <button
          className="relative mt-1 text-xs text-muted-foreground hover:underline"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "收起" : `另有 ${all.length - 3} 项`}
        </button>
      )}
    </div>
  );
}

export function Planner() {
  const { state, refresh, search, target } = useWorkspace();
  const meetings = useSchedule();
  const [month, setMonth] = useState(() => new Date(today() + "T12:00:00")),
    [editor, setEditor] = useState<Entity | null>(),
    [remove, setRemove] = useState<Entity>();
  useEffect(() => {
    if (target) {
      const found = state!.todos.find(
        (i) => i.id === (target.record_id || target.id),
      );
      if (found) {
        setEditor(found);
        if (found.date) setMonth(new Date(found.date + "T12:00:00"));
      }
    }
  }, [target]);
  const year = month.getFullYear(),
    m = month.getMonth(),
    first = new Date(year, m, 1),
    days = new Date(year, m + 1, 0).getDate(),
    offset = (first.getDay() + 6) % 7;
  const monthKey = `${year}-${String(m + 1).padStart(2, "0")}`;
  const monthMeetings = meetings.imported
    .filter(
      (item) =>
        item.date.startsWith(monthKey + "-") &&
        (!search ||
          [item.title, item.date, item.time, item.location, item.type]
            .join(" ")
            .toLowerCase()
            .includes(search.toLowerCase())),
    )
    .sort((a, b) => a.time.localeCompare(b.time));
  const todos = state!.todos.filter(
    (i) =>
      i._mine !== false &&
      (!search ||
        (i.title + i.note).toLowerCase().includes(search.toLowerCase())),
  );
  return (
    <>
      <Heading
        title="日历与个人计划"
        description="为研究安排节奏，把下一步落实到具体日期。"
        actions={
          <Button onClick={() => setEditor(null)}>
            <Plus />
            新增计划
          </Button>
        }
      />
      {meetings.panels}
      <div className="dashboard-grid">
        <Panel
          title={`${year} 年 ${m + 1} 月`}
          description={
            monthMeetings.length
              ? `腾讯会议 · ${monthMeetings.length} 场`
              : undefined
          }
          action={
            <div className="flex gap-1">
              <Button
                variant="ghost"
                size="icon"
                aria-label="上个月"
                onClick={() => setMonth(new Date(year, m - 1, 1))}
              >
                <ChevronLeft />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setMonth(new Date(today() + "T12:00:00"))}
              >
                今天
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label="下个月"
                onClick={() => setMonth(new Date(year, m + 1, 1))}
              >
                <ChevronRight />
              </Button>
            </div>
          }
        >
          <div className="calendar-week">
            {["一", "二", "三", "四", "五", "六", "日"].map((d) => (
              <span key={d}>{d}</span>
            ))}
          </div>
          <div className="calendar-grid">
            {Array.from(
              { length: Math.ceil((offset + days) / 7) * 7 },
              (_, i) => {
                const day = i - offset + 1;
                if (day < 1 || day > days)
                  return <div className="calendar-day bg-muted/30" key={i} />;
                const date = `${monthKey}-${String(day).padStart(2, "0")}`;
                return (
                  <CalendarDay
                    key={date}
                    date={date}
                    entries={[
                      ...todos.filter((t) => t.date === date),
                      ...state!.events
                        .filter(
                          (e) =>
                            e.date === date &&
                            (!e.status ||
                              ["已确认", "已完成", "可预约"].includes(
                                e.status,
                              )),
                        )
                        .map((e) => ({ ...e, _calendarEvent: true })),
                    ]}
                    meetingItems={monthMeetings.filter(
                      (item) => item.date === date,
                    )}
                    openMeeting={meetings.open}
                    addPlan={() => setEditor({ id: "", date })}
                  />
                );
              },
            )}
          </div>
        </Panel>
        <Panel title="个人待办清单" description="完成一项，向目标再进一步。">
          <div className="mini-list">
            {[...todos]
              .sort((a, b) => Number(a.completed) - Number(b.completed))
              .map((t) => (
                <article key={t.id}>
                  <input
                    type="checkbox"
                    checked={!!t.completed}
                    aria-label={"完成 " + t.title}
                    onChange={async (e) => {
                      try {
                        await api(
                          "/records/todos/" + t.id,
                          { completed: e.target.checked },
                          "PUT",
                        );
                        void refreshAfterWrite(refresh);
                      } catch (e) {
                        toast.error((e as Error).message);
                      }
                    }}
                  />
                  <button
                    className="list-content text-left"
                    onClick={() => setEditor(t)}
                  >
                    <strong
                      className={
                        t.completed ? "line-through text-muted-foreground" : ""
                      }
                    >
                      {t.title}
                    </strong>
                    <small>
                      {t.submission ? dateTime(t.submission.due) : t.date}
                    </small>
                  </button>
                  {t._meeting && (
                    <Button
                      variant="link"
                      size="sm"
                      onClick={() => {
                        const target = meetings.items.find(
                          (i) =>
                            i.id === t._meeting.id &&
                            (i._source || "manual") === t._meeting.source,
                        );
                        if (target) meetings.open(target);
                        else toast.error("会议已移除或无权查看");
                      }}
                    >
                      查看会议
                    </Button>
                  )}
                  {t._can_edit && (
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="text-destructive"
                      aria-label={"删除 " + t.title}
                      onClick={() => setRemove(t)}
                    >
                      <Trash2 size={15} />
                    </Button>
                  )}
                </article>
              ))}
          </div>
          {!todos.length && (
            <Empty
              title="还没有个人计划"
              description="点击日历中的日期，快速创建一项待办。"
            />
          )}
        </Panel>
      </div>
      <Confirm
        open={!!remove}
        onOpenChange={(v) => !v && setRemove(undefined)}
        title="删除个人计划？"
        description="这项个人计划将被删除。"
        onConfirm={async () => {
          await api("/records/todos/" + remove!.id, {}, "DELETE");
          toast.success("计划已删除");
          void refreshAfterWrite(refresh);
        }}
      />
      {editor !== undefined && (
        <RecordEditor
          collection="todos"
          item={editor || undefined}
          onClose={() => setEditor(undefined)}
        />
      )}
    </>
  );
}
