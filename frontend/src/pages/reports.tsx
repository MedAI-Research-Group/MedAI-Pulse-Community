import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type Ref,
} from "react";
import {
  Plus,
  ArrowLeft,
  CheckCheck,
  ClipboardList,
  CalendarClock,
  ChevronDown,
  History,
  Undo2,
  ZoomIn,
  Info,
  Loader2,
  Trash2,
  Download,
  MessageSquare,
  Send,
  ArrowRight,
  Image as ImageIcon,
} from "lucide-react";
import { toast } from "sonner";
import { useWorkspace } from "@/lib/workspace";
import { WeeklyCompute, withCompute } from "./weekly-compute";
import { useOverlayClose } from "@/lib/use-overlay-close";
import { useQueryFilters } from "@/lib/use-query-filters";
import { canManageGroup } from "@/lib/permissions";
import { hasUnreadReply, teacherReportAction } from "@/lib/report-actions";
import { taskHistories, type TaskWeek } from "@/lib/report-task-history";
import {
  api,
  captureWorkspace,
  upload,
  unique,
  dateTime,
  download,
} from "@/lib/api";
import { refreshAfterWrite } from "@/lib/refresh-after-write";
import {
  appendPickedFiles,
  droppedFiles,
  transferredFiles,
} from "@/lib/picked-files";
import {
  readReportDraft,
  useReportDraft,
  type EditableTask,
  type ReportFields,
} from "@/lib/report-draft";
import { uniqueKey } from "@/lib/utils";
import type {
  Attachment,
  Entity,
  Report,
  ReportScheduleConfig,
  ReportScheduleOverrideTarget,
  ReportTask,
  ReportingWindow,
} from "@/lib/types";
import {
  attachmentImage,
  Button,
  Choice,
  Confirm,
  DataTable,
  Empty,
  Field,
  FileLinks,
  FilePicker,
  FilterForm,
  Heading,
  ImageLightbox,
  Input,
  Label,
  Modal,
  Panel,
  SaveFooter,
  Status,
  Textarea,
} from "@/components/shared";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

function revisionRequested(report: Report) {
  return (
    report.revision_requested ??
    report.revision_required ??
    report.feedback_status === "needs_revision"
  );
}

function matchesReportFilter(report: Report, kind: string) {
  if (kind === "未读回复") return hasUnreadReply(report);
  if (kind === "需修改") return revisionRequested(report);
  return !kind || kind === "all" || report.status === kind;
}

function reportMemberKey(report: Report) {
  const id = report.owner_id ?? report._member_user_id;
  return id == null ? "name:" + report.member : "user:" + id;
}

function formatWeekRange(weekStart?: string, weekEnd?: string) {
  if (!weekStart) return "";
  if (weekEnd) return `${weekStart} 至 ${weekEnd}`;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(weekStart);
  if (!match) return weekStart;
  const year = Number(match[1]),
    month = Number(match[2]),
    day = Number(match[3]);
  const start = new Date(Date.UTC(year, month - 1, day));
  if (
    Number.isNaN(start.getTime()) ||
    start.toISOString().slice(0, 10) !== weekStart
  ) {
    return weekStart;
  }
  const end = new Date(Date.UTC(year, month - 1, day + 6));
  return `${weekStart} 至 ${end.toISOString().slice(0, 10)}`;
}

function reportYear(report: Report) {
  return report.report_year || Number(report.created_at?.slice(0, 4)) || 0;
}

function reportWeekOptions(reports: Report[], year: string) {
  const latestYear = new Map<number, number>();
  for (const report of reports) {
    const y = reportYear(report);
    const week = Number(report.week);
    if (!week || (year && String(y) !== year)) continue;
    latestYear.set(week, Math.max(y, latestYear.get(week) ?? 0));
  }
  return [...latestYear]
    .sort(([weekA, yearA], [weekB, yearB]) => yearB - yearA || weekB - weekA)
    .map(([week]) => ({ value: String(week), label: "第 " + week + " 周" }));
}

function compareReportPeriods(a: Report, b: Report) {
  if (a.week_start && b.week_start) {
    const order = a.week_start.localeCompare(b.week_start);
    if (order !== 0) return order;
  }
  const aYear = reportYear(a);
  const bYear = reportYear(b);
  if (aYear && bYear && a.week && b.week) {
    const order = aYear - bYear || a.week - b.week;
    if (order !== 0) return order;
  }
  const aTime = Date.parse(a.submitted_at || a.created_at || "");
  const bTime = Date.parse(b.submitted_at || b.created_at || "");
  return Number.isNaN(aTime) || Number.isNaN(bTime) ? 0 : aTime - bTime;
}

function findPreviousReport(
  report: Report,
  reports: Report[],
): Report | undefined {
  const member = reportMemberKey(report);
  const candidates = reports.filter(
    (r) => r.id !== report.id && reportMemberKey(r) === member,
  );
  if (report.source_report_id) {
    const source = candidates.find((r) => r.id === report.source_report_id);
    if (source) return source;
  }
  return candidates
    .filter((r) => compareReportPeriods(r, report) < 0)
    .sort((a, b) => compareReportPeriods(b, a))[0];
}

function revisionDeadline(report: Report) {
  return report.revision_due_at ?? report.deadline ?? "";
}

function revisionDeadlineLabel(due: string) {
  if (!due) return "未设截止日期";
  if (due.length === 10) return due + "（北京时间，当日有效）";
  const absolute = /(?:Z|[+-]\d{2}:?\d{2})$/.test(due)
    ? due
    : due.replace(" ", "T") + "+08:00";
  return dateTime(absolute) + "（北京时间）";
}

const DEFAULT_RULE_LABEL = "每周日 10:00 至周一 15:00";
const DEFAULT_REPORT_SCHEDULE: ReportScheduleConfig = {
  paused: false,
  pause_note: "",
  open_day: 6,
  open_time: "10:00",
  close_day: 7,
  close_time: "15:00",
  override: null,
};
const weekdays = Array.from({ length: 14 }, (_, day) => ({
  value: String(day),
  label: (day < 7 ? "周" : "下周") + "一二三四五六日"[day % 7],
}));
const overrideTargetStatus = {
  closed: "已截止，可延时补交",
  open: "提交已开放",
  upcoming: "待开放",
};
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const BEIJING_OFFSET = "+08:00";

type ReportScheduleTab = "extend" | "schedule";

function beijingInput(instant: number) {
  return new Date(instant + 8 * HOUR_MS)
    .toISOString()
    .slice(0, 23)
    .replace(/(:00)?\.000$/, "");
}

function fallbackOverrideTarget(
  value: ReportingWindow,
): ReportScheduleOverrideTarget {
  const config = value.config ?? DEFAULT_REPORT_SCHEDULE;
  const recurring = (day: number, time: string) =>
    Date.parse(`${value.week_start}T${time}${BEIJING_OFFSET}`) + day * DAY_MS;
  const defaultOpen = recurring(config.open_day, config.open_time);
  const defaultClose = recurring(config.close_day, config.close_time);
  const now = Date.parse(value.server_now);
  const opens = Date.parse(value.opens_at);
  const closes = Date.parse(value.closes_at);
  const maxClose = Math.min(defaultOpen, opens) + 7 * DAY_MS - 60_000;
  return {
    ...value,
    default_opens_at: beijingInput(defaultOpen) + BEIJING_OFFSET,
    default_closes_at: beijingInput(defaultClose) + BEIJING_OFFSET,
    max_closes_at: beijingInput(maxClose).slice(0, 16) + BEIJING_OFFSET,
    status: now < opens ? "upcoming" : now > closes ? "closed" : "open",
    override_active: value.override_active ?? false,
    recommended: true,
  };
}

function temporaryInputs(
  target: ReportScheduleOverrideTarget,
  override: ReportScheduleConfig["override"] | undefined,
) {
  const bounds = override?.week_start === target.week_start ? override : target;
  return {
    opens_at: beijingInput(Date.parse(bounds.opens_at)),
    closes_at: beijingInput(Date.parse(bounds.closes_at)),
  };
}

function extensionPresets(
  serverNow: string,
  target: ReportScheduleOverrideTarget,
) {
  const now = Date.parse(serverNow);
  const base = Math.max(now, Date.parse(target.closes_at));
  const today = beijingInput(base).slice(0, 10);
  const tomorrow = beijingInput(base + DAY_MS).slice(0, 10);
  const limit = Date.parse(target.max_closes_at);
  return [
    ...[2, 6, 24].map((hours) => ({
      label: `+${hours} 小时`,
      value: beijingInput(base + hours * HOUR_MS).slice(0, 16),
    })),
    { label: "延至今晚 23:59", value: `${today}T23:59` },
    { label: "延至明日 15:00", value: `${tomorrow}T15:00` },
  ].map((preset) => {
    const instant = Date.parse(preset.value + BEIJING_OFFSET);
    return { ...preset, disabled: instant <= now || instant > limit };
  });
}

export function WindowLabel({
  value,
  action,
}: {
  value?: ReportingWindow;
  action?: ReactNode;
}) {
  if (!value) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-lg border bg-muted/30 px-4 py-3 text-xs">
      <strong className="flex items-center gap-2 font-medium">
        <CalendarClock size={15} />第 {value.week} 周{" "}
        <span className="text-muted-foreground">· {value.report_year}</span>
      </strong>
      {value.week_start && (
        <span className="text-muted-foreground">
          汇报周期 {formatWeekRange(value.week_start, value.week_end)}
        </span>
      )}
      <span className="text-muted-foreground">
        提交时间 {dateTime(value.opens_at)} — {dateTime(value.closes_at)}
        （北京时间）
      </span>
      {value.is_custom && value.rule_label && (
        <span className="text-muted-foreground">{value.rule_label}</span>
      )}
      {value.override_active && <Status value="本期临时调整" />}
      <div className="ml-auto flex flex-wrap items-center gap-2">
        <Status
          value={
            value.paused
              ? "提交已暂停"
              : value.is_open
                ? "提交已开放"
                : "待开放"
          }
        />
        {action}
      </div>
      {value.paused && value.pause_note && (
        <p className="basis-full break-words text-muted-foreground">
          {value.pause_note}
        </p>
      )}
    </div>
  );
}

function ReportScheduleDialog({
  value,
  onClose,
  refresh,
  initialTab = "schedule",
}: {
  value: ReportingWindow;
  onClose: () => void;
  refresh: () => Promise<void>;
  initialTab?: ReportScheduleTab;
}) {
  const [scope] = useState(captureWorkspace);
  const [config, setConfig] = useState(() => {
    const { override, ...recurring } = value.config ?? {
      ...DEFAULT_REPORT_SCHEDULE,
      paused: value.paused ?? false,
      pause_note: value.pause_note ?? "",
    };
    return recurring;
  });
  const [targets] = useState(() =>
    value.override_targets?.length
      ? value.override_targets
      : [fallbackOverrideTarget(value)],
  );
  const [selectedTarget, setSelectedTarget] = useState(
    () => targets.find((target) => target.recommended) ?? targets[0],
  );
  const currentOverride = value.config?.override;
  const [temporary, setTemporary] = useState(() =>
    temporaryInputs(selectedTarget, currentOverride),
  );
  const [resumePaused, setResumePaused] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const paused = value.paused || value.config?.paused;
  const canCancel =
    selectedTarget.override_active ||
    currentOverride?.week_start === selectedTarget.week_start;

  async function save(
    payload: Partial<ReportScheduleConfig> | { reset: true },
  ) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      scope.requireCurrent();
      await api("/report-schedule", payload, "PUT", scope);
      if (!scope.isCurrent()) return;
      toast.success("周报提交设置已保存");
      onClose();
      void refreshAfterWrite(refresh);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function selectTarget(weekStart: string) {
    const target = targets.find((item) => item.week_start === weekStart);
    if (!target) return;
    setSelectedTarget(target);
    setTemporary(temporaryInputs(target, currentOverride));
    setError("");
  }

  function submitExtension(event: FormEvent) {
    event.preventDefault();
    void save({
      override: {
        week_start: selectedTarget.week_start,
        opens_at: temporary.opens_at + BEIJING_OFFSET,
        closes_at: temporary.closes_at + BEIJING_OFFSET,
      },
      ...(paused && resumePaused ? { paused: false } : {}),
    });
  }

  const formError = error && (
    <p className="form-error" role="alert">
      {error}
    </p>
  );
  return (
    <Modal
      open
      onOpenChange={(open) => !open && !busy && onClose()}
      title={initialTab === "extend" ? "延时提交" : "调整提交时间"}
      description="所有时间均为北京时间。"
    >
      <Tabs defaultValue={initialTab} onValueChange={() => setError("")}>
        <TabsList aria-label="周报提交设置">
          <TabsTrigger value="extend" disabled={busy}>
            临时延时
          </TabsTrigger>
          <TabsTrigger value="schedule" disabled={busy}>
            每周与暂停
          </TabsTrigger>
        </TabsList>
        <TabsContent value="extend" className="pt-3">
          <form onSubmit={submitExtension}>
            <fieldset disabled={busy} className="min-w-0 space-y-5">
              <div className="space-y-2">
                <Label htmlFor="report-schedule-target">汇报周期</Label>
                <Choice
                  id="report-schedule-target"
                  label="汇报周期"
                  className="whitespace-normal text-left data-[size=default]:h-auto [&>[data-slot=select-value]]:line-clamp-none"
                  value={selectedTarget.week_start}
                  options={targets.map((target) => ({
                    value: target.week_start,
                    label: `第 ${target.week} 周（${formatWeekRange(target.week_start, target.week_end)} · ${overrideTargetStatus[target.status]}）`,
                  }))}
                  allowEmpty={false}
                  onChange={selectTarget}
                />
              </div>
              {paused && (
                <div className="space-y-2 rounded-md border bg-muted/30 p-3">
                  <p className="text-xs text-muted-foreground">
                    当前已暂停周报提交，恢复后学生才能补交。
                  </p>
                  <Label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={resumePaused}
                      onChange={(e) => setResumePaused(e.target.checked)}
                    />
                    保存时同时恢复周报提交
                  </Label>
                </div>
              )}
              <fieldset className="min-w-0">
                <legend className="mb-2 text-sm font-medium">快捷延时</legend>
                <div className="flex flex-wrap gap-2">
                  {extensionPresets(value.server_now, selectedTarget).map(
                    (preset) => (
                      <Button
                        key={preset.label}
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={preset.disabled}
                        onClick={() =>
                          setTemporary({
                            ...temporary,
                            closes_at: preset.value,
                          })
                        }
                      >
                        {preset.label}
                      </Button>
                    ),
                  )}
                </div>
              </fieldset>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="min-w-0 space-y-2">
                  <Label htmlFor="report-schedule-temporary-open">
                    临时开放时间
                  </Label>
                  <Input
                    id="report-schedule-temporary-open"
                    type="datetime-local"
                    step="any"
                    required
                    value={temporary.opens_at}
                    onChange={(e) =>
                      setTemporary({ ...temporary, opens_at: e.target.value })
                    }
                  />
                </div>
                <div className="min-w-0 space-y-2">
                  <Label htmlFor="report-schedule-temporary-close">
                    临时截止时间
                  </Label>
                  <Input
                    id="report-schedule-temporary-close"
                    type="datetime-local"
                    step="any"
                    required
                    value={temporary.closes_at}
                    aria-describedby="report-schedule-close-limit"
                    onChange={(e) =>
                      setTemporary({ ...temporary, closes_at: e.target.value })
                    }
                  />
                </div>
                <p
                  id="report-schedule-close-limit"
                  className="text-xs text-muted-foreground sm:col-span-2"
                >
                  最晚可延至{" "}
                  {selectedTarget.max_closes_at.slice(0, 16).replace("T", " ")}
                  （下一期开放前）
                </p>
              </div>
              {temporary.closes_at && (
                <p
                  className="rounded-md bg-muted/60 p-3 text-xs"
                  aria-live="polite"
                >
                  第 {selectedTarget.week} 周（
                  {formatWeekRange(
                    selectedTarget.week_start,
                    selectedTarget.week_end,
                  )}
                  ）{" · 提交开放至 "}
                  {temporary.closes_at.replace("T", " ")}（北京时间）
                </p>
              )}
            </fieldset>
            {formError}
            <div className="form-footer flex flex-wrap justify-end">
              {canCancel && (
                <Button
                  type="button"
                  variant="outline"
                  className="mr-auto"
                  disabled={busy}
                  onClick={() => void save({ override: null })}
                >
                  取消本次延时
                </Button>
              )}
              <Button type="submit" disabled={busy}>
                {busy && <Loader2 className="animate-spin" />}
                {busy ? "正在保存…" : "确认延时"}
              </Button>
            </div>
          </form>
        </TabsContent>
        <TabsContent value="schedule" className="pt-3">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save(config);
            }}
          >
            <fieldset disabled={busy} className="min-w-0 space-y-5">
              <div className="flex items-center justify-between gap-3">
                <Label htmlFor="report-schedule-pause">暂停周报提交</Label>
                <Switch
                  id="report-schedule-pause"
                  checked={config.paused}
                  onCheckedChange={(paused) => setConfig({ ...config, paused })}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="report-schedule-pause-note">
                  暂停原因（选填）
                </Label>
                <Input
                  id="report-schedule-pause-note"
                  value={config.pause_note}
                  maxLength={200}
                  onChange={(e) =>
                    setConfig({ ...config, pause_note: e.target.value })
                  }
                />
              </div>
              <fieldset className="grid gap-3 border-t pt-3 sm:grid-cols-2">
                <legend className="pr-2 text-sm font-medium">
                  每周提交安排
                </legend>
                <div className="space-y-2">
                  <Label htmlFor="report-schedule-open-day">每周开放日</Label>
                  <Choice
                    id="report-schedule-open-day"
                    label="每周开放日"
                    value={String(config.open_day)}
                    options={weekdays.slice(0, 8)}
                    allowEmpty={false}
                    onChange={(day) =>
                      setConfig({ ...config, open_day: Number(day) })
                    }
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="report-schedule-open-time">开放时间</Label>
                  <Input
                    id="report-schedule-open-time"
                    type="time"
                    required
                    value={config.open_time}
                    onChange={(e) =>
                      setConfig({ ...config, open_time: e.target.value })
                    }
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="report-schedule-close-day">每周截止日</Label>
                  <Choice
                    id="report-schedule-close-day"
                    label="每周截止日"
                    value={String(config.close_day)}
                    options={weekdays}
                    allowEmpty={false}
                    onChange={(day) =>
                      setConfig({ ...config, close_day: Number(day) })
                    }
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="report-schedule-close-time">截止时间</Label>
                  <Input
                    id="report-schedule-close-time"
                    type="time"
                    required
                    value={config.close_time}
                    onChange={(e) =>
                      setConfig({ ...config, close_time: e.target.value })
                    }
                  />
                </div>
              </fieldset>
              <p
                className="rounded-md bg-muted/60 p-3 text-xs"
                aria-live="polite"
              >
                每周安排 {weekdays[config.open_day].label} {config.open_time} 至{" "}
                {weekdays[config.close_day].label} {config.close_time}
                （北京时间）{config.paused && " · 提交已暂停"}
              </p>
            </fieldset>
            {formError}
            <div className="form-footer flex flex-wrap justify-between">
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => void save({ reset: true })}
              >
                恢复默认
              </Button>
              <Button type="submit" disabled={busy}>
                {busy && <Loader2 className="animate-spin" />}
                {busy ? "正在保存…" : "保存设置"}
              </Button>
            </div>
          </form>
        </TabsContent>
      </Tabs>
    </Modal>
  );
}

export function Reports() {
  const { state, user, refresh, search, go, target, workbench } =
    useWorkspace();
  const { draft, applied, setDraft, submit, reset } = useQueryFilters({
    group: "",
    member: "",
    year: "",
    week: "",
  });
  const [kind, setKind] = useState(""),
    [detail, setDetail] = useState<Report>(),
    [remove, setRemove] = useState<Report>(),
    [scheduleTab, setScheduleTab] = useState<ReportScheduleTab>();
  useEffect(() => {
    if (target) setDetail(target as Report);
  }, [target]);
  const reports = state!.reports;
  const schedule = state!.report_schedule;
  const teacher = user!.role === "teacher";
  const reviewDeadlines = new Map<string, string>();
  if (teacher) {
    for (const item of workbench?.items ?? []) {
      if (item.report_action && item.deadline)
        reviewDeadlines.set(item.record_id, item.deadline);
    }
  }
  const canAdjustSchedule = canManageGroup(user);
  const accounts = new Map(
    (state!.accounts ?? []).map((account) => ["user:" + account.id, account]),
  );
  const namesByMember = new Map<string, string>();
  for (const report of reports) {
    const key = reportMemberKey(report);
    namesByMember.set(key, accounts.get(key)?.name || report.member);
  }
  const nameCounts = new Map<string, number>();
  for (const name of namesByMember.values())
    nameCounts.set(name, (nameCounts.get(name) || 0) + 1);
  const memberOptions = Array.from(namesByMember, ([value, name]) => {
    const account = accounts.get(value);
    const suffix = account?.username
      ? "@" + account.username
      : value.startsWith("user:")
        ? "账号 " + value.slice(5)
        : "历史记录";
    return {
      value,
      label: (nameCounts.get(name) || 0) > 1 ? `${name}（${suffix}）` : name,
    };
  }).sort((a, b) => a.label.localeCompare(b.label, "zh-CN"));
  const memberLabels = new Map(
    memberOptions.map(({ value, label }) => [value, label]),
  );
  const shown = reports
    .filter(
      (r) =>
        matchesReportFilter(r, kind) &&
        (!applied.member || reportMemberKey(r) === applied.member) &&
        (!applied.group || (r._member_group || "未分组") === applied.group) &&
        (!applied.week || String(r.week) === applied.week) &&
        (!applied.year || String(reportYear(r)) === applied.year) &&
        (!search ||
          JSON.stringify(r).toLowerCase().includes(search.toLowerCase())),
    )
    .sort(
      (a, b) =>
        reportYear(b) - reportYear(a) ||
        (b.week_start || "").localeCompare(a.week_start || "") ||
        b.week - a.week,
    );
  return (
    <>
      <Heading
        title={teacher ? "周报与导师批阅" : "我的周报"}
        description={
          teacher
            ? "了解每位成员的进展，让反馈落实为下一步行动。"
            : "记录每周研究进展，承接任务与导师反馈。"
        }
        actions={
          <>
            <Button
              variant="outline"
              onClick={() =>
                download("MedAI周报.json", JSON.stringify(shown, null, 2))
              }
            >
              <Download />
              导出
            </Button>
            <Button onClick={() => go("report-editor")}>
              <Plus />
              填写本周周报
            </Button>
          </>
        }
      />
      <div className="mb-5">
        <WindowLabel
          value={schedule}
          action={
            canAdjustSchedule && (
              <>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => setScheduleTab("extend")}
                >
                  延时提交
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setScheduleTab("schedule")}
                >
                  调整提交时间
                </Button>
              </>
            )
          }
        />
      </div>
      {canAdjustSchedule && scheduleTab && schedule && (
        <ReportScheduleDialog
          value={schedule}
          refresh={refresh}
          initialTab={scheduleTab}
          onClose={() => setScheduleTab(undefined)}
        />
      )}
      <div className="toolbar">
        <Tabs
          value={kind || "all"}
          onValueChange={(v) => setKind(v === "all" ? "" : v)}
        >
          <TabsList>
            {[
              "all",
              "待批阅",
              "已批阅",
              "需修改",
              ...(teacher ? ["未读回复"] : []),
            ].map((value) => (
              <TabsTrigger value={value} key={value}>
                {value === "all" ? "全部" : value}
                <span className="ml-1.5 text-[10px] text-muted-foreground">
                  {reports.filter((r) => matchesReportFilter(r, value)).length}
                </span>
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <FilterForm onSubmit={submit} onReset={reset}>
          {teacher && (
            <>
              <Choice
                label="所属小组"
                placeholder="全部小组"
                value={draft.group}
                onChange={(group) => setDraft({ group })}
                options={unique([
                  ...(state!.member_group_options ?? []),
                  ...reports.map((r) => r._member_group || "未分组"),
                ])}
              />
              <Choice
                label="汇报成员"
                placeholder="全部成员"
                value={draft.member}
                onChange={(member) => setDraft({ member })}
                options={memberOptions}
              />
            </>
          )}
          <Choice
            label="年份"
            placeholder="全部年份"
            value={draft.year}
            onChange={(year) => {
              const validWeek =
                !year ||
                reports.some(
                  (r) =>
                    String(reportYear(r)) === year &&
                    String(r.week) === draft.week,
                );
              setDraft({ year, week: validWeek ? draft.week : "" });
            }}
            options={unique(reports.map(reportYear))}
          />
          <Choice
            label="周次"
            placeholder="全部周次"
            value={draft.week}
            onChange={(week) => setDraft({ week })}
            options={reportWeekOptions(reports, draft.year)}
          />
        </FilterForm>
      </div>
      <DataTable
        items={shown}
        onRow={setDetail}
        columns={[
          {
            key: "member",
            label: "汇报成员",
            sortable: true,
            render: (r) => (
              <div className="flex items-center gap-3">
                <span className="user-avatar">{r.member.slice(0, 1)}</span>
                <div>
                  <strong className="record-title">
                    {memberLabels.get(reportMemberKey(r))}
                  </strong>
                  <small className="record-subtitle">
                    {r._member_group || "未分组"}
                  </small>
                </div>
              </div>
            ),
          },
          {
            key: "week_start",
            label: "汇报周期",
            sortable: true,
            render: (r) => (
              <div>
                <span>
                  {r.report_year || r.created_at?.slice(0, 4)} 年第 {r.week} 周
                </span>
                <small className="record-subtitle">
                  {r.week_start
                    ? formatWeekRange(r.week_start, r.week_end)
                    : "历史周报"}
                </small>
              </div>
            ),
          },
          {
            key: "summary",
            label: "本周进展",
            render: (r) => (
              <div className="record-title max-w-sm font-normal line-clamp-2">
                {r.summary ||
                  r.task_progress?.map((t) => t.title).join("；") ||
                  "查看任务完成情况"}
              </div>
            ),
          },
          {
            key: "status",
            label: "批阅状态",
            render: (r) => (
              <div className="flex flex-wrap gap-2">
                <Status value={r.status} />
                {revisionRequested(r) && <Status value="需修改" />}
                {teacher && hasUnreadReply(r) && (
                  <span className="status status-blue">
                    <i />
                    有新回复
                  </span>
                )}
                {r.status === "待批阅" && reviewDeadlines.has(r.id) && (
                  <small className="basis-full text-xs text-muted-foreground">
                    批阅截止：{dateTime(reviewDeadlines.get(r.id))}
                  </small>
                )}
              </div>
            ),
          },
          {
            key: "created_at",
            label: "提交时间",
            render: (r) => (
              <span className="text-xs text-muted-foreground">
                {dateTime(r.submitted_at || r.created_at)}
              </span>
            ),
          },
          {
            key: "action",
            label: "",
            render: (r) => (
              <Button
                size="sm"
                variant="ghost"
                onClick={(e) => {
                  e.stopPropagation();
                  setDetail(r);
                }}
              >
                {teacher ? teacherReportAction(r) : "查看"}
                <ArrowRight size={14} />
              </Button>
            ),
          },
        ]}
        empty={
          kind === "未读回复" ? (
            <Empty title="暂无未读回复" />
          ) : (
            <Empty
              title="还没有周报"
              description="本周进展将从上次计划自动带入。"
              action={
                <Button onClick={() => go("report-editor")}>
                  <Plus />
                  填写本周周报
                </Button>
              }
            />
          )
        }
      />
      {detail && (
        <ReportDetail
          key={detail.id}
          report={state!.reports.find((r) => r.id === detail.id) || detail}
          reviewDeadline={reviewDeadlines.get(detail.id)}
          initialTab={
            teacher &&
            (detail.report_action === "reply" || hasUnreadReply(detail))
              ? "reply"
              : /^report_(revision|feedback):/.test(detail.key || "")
                ? "feedback"
                : "progress"
          }
          onClose={() => setDetail(undefined)}
          onDelete={() => {
            setDetail(undefined);
            setRemove(detail);
          }}
        />
      )}
      <Confirm
        open={!!remove}
        onOpenChange={(v) => !v && setRemove(undefined)}
        title="删除这份周报？"
        description="周报内容和过程记录将被删除，操作无法在页面恢复。"
        onConfirm={async () => {
          await api("/records/reports/" + remove!.id, {}, "DELETE");
          toast.success("周报已删除");
          void refreshAfterWrite(refresh);
        }}
      />
    </>
  );
}

function TaskImages({
  files,
  captions = false,
}: {
  files: Attachment[];
  captions?: boolean;
}) {
  const [index, setIndex] = useState<number | null>(null);
  const images = files.map(attachmentImage);
  return (
    <div className="mt-3 flex flex-wrap gap-2">
      {images.map((image, i) => (
        <button
          type="button"
          key={image.id}
          className="flex min-w-0 max-w-full cursor-zoom-in items-center gap-3 rounded-md text-left"
          aria-label={"预览 " + image.filename}
          onClick={() => setIndex(i)}
        >
          <img
            src={image.src}
            alt={image.filename}
            className="h-20 w-28 shrink-0 rounded-md border object-contain"
          />
          {captions && (
            <span className="min-w-0 text-xs">
              <span className="block max-w-44 truncate" title={image.filename}>
                {image.filename}
              </span>
              <span className="mt-1 flex items-center gap-1 text-muted-foreground">
                <ZoomIn size={13} />
                查看原图
              </span>
            </span>
          )}
        </button>
      ))}
      <ImageLightbox
        images={images}
        index={index}
        onIndexChange={setIndex}
        onOpenChange={(open) => !open && setIndex(null)}
      />
    </div>
  );
}

function TaskSource({
  source,
  period,
}: {
  source?: string;
  period: "上周" | "上期";
}) {
  switch (source) {
    case "未完成结转":
      return <span className="status status-amber">{period}未完成</span>;
    case "上期下周计划":
      return (
        <span
          className="status status-blue"
          title={`来自${period}周报的「下周计划」`}
        >
          {period}制定的计划
        </span>
      );
    case "本周新增":
      return <span className="status status-purple">本周新增</span>;
    default:
      return null;
  }
}

function taskStatus(task: ReportTask) {
  return (
    task.status ||
    (task.progress === 100
      ? "已完成"
      : task.progress === 0
        ? "未开始"
        : "进行中")
  );
}

function TaskTimeline({ weeks }: { weeks: TaskWeek[] }) {
  const [selectedId, setSelectedId] = useState<string>();
  const list = useRef<HTMLOListElement>(null);
  const currentButton = useRef<HTMLButtonElement>(null);
  const current = weeks[weeks.length - 1];
  const selected = weeks.find((w) => w.report.id === selectedId) ?? current;
  const showYear = weeks[0].report.report_year !== current.report.report_year;
  const { task, report } = selected;
  const detailId = useId();

  // Keep the latest week visible in long histories without scrolling the report drawer.
  useEffect(() => {
    if (selected.report.id === current.report.id && list.current) {
      list.current.scrollTop = list.current.scrollHeight;
    }
  }, [selected.report.id, current.report.id]);

  return (
    <>
      <ol
        ref={list}
        aria-label="任务历程"
        className={`grid max-h-64 gap-1 overflow-y-auto rounded-lg bg-blue-50/70 p-1 text-xs dark:bg-blue-950/30 sm:p-1.5 ${weeks.length === 2 ? "grid-cols-2" : "grid-cols-3"}`}
      >
        {weeks.map((week, index) => {
          const { report, task, weeksAgo } = week;
          const active = week === selected;
          const gap = index ? weeks[index - 1].weeksAgo - weeksAgo - 1 : 0;
          const end = new Date(Date.parse(report.week_start) + 6 * DAY_MS)
            .toISOString()
            .slice(0, 10);
          const short = (date: string) => date.slice(5).replace("-", "/");
          return (
            <li key={report.id} className="min-w-0">
              <button
                ref={week === current ? currentButton : undefined}
                type="button"
                aria-pressed={active}
                aria-controls={detailId}
                onClick={() => setSelectedId(report.id)}
                className={`relative flex h-full w-full flex-col items-start gap-1 rounded-md border px-1 py-2 text-left text-[11px] focus-visible:ring-2 focus-visible:ring-blue-500 sm:px-3 sm:text-xs ${active ? "border-blue-400 bg-card shadow-sm" : "border-transparent hover:bg-blue-100/60 dark:hover:bg-blue-900/40"}`}
              >
                <span
                  className="mb-0.5 flex w-full items-center gap-1"
                  aria-hidden="true"
                >
                  <span
                    className={`size-2.5 rounded-full border-2 ${active ? "border-blue-600 bg-blue-600 ring-3 ring-blue-500/15" : "border-blue-400"}`}
                  />
                  {week !== current && index % 3 !== 2 && (
                    <span className="-mr-2 h-px flex-1 bg-blue-400/40 sm:-mr-6" />
                  )}
                </span>
                <span
                  className={`font-semibold ${active ? "text-blue-600 dark:text-blue-300" : ""}`}
                >
                  {showYear && (
                    <span className="block">{report.report_year} 年</span>
                  )}
                  第 {report.week} 周{week === current && " · 本周"}
                </span>
                <span className="text-[10px] text-muted-foreground sm:text-[11px]">
                  {short(report.week_start)} – {short(end)}
                </span>
                <span>
                  {!task
                    ? "列入下周计划"
                    : index === 0
                      ? "首次提出"
                      : taskStatus(task)}
                  {task && Number.isFinite(task.progress) && (
                    <span className="ml-1 inline-block font-semibold">
                      {task.progress}%
                    </span>
                  )}
                </span>
                {gap > 0 && (
                  <span className="text-[11px] text-muted-foreground">
                    中间 {gap} 周无记录
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ol>
      <div id={detailId} aria-live="polite" className="mt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="text-[13px] font-semibold">
              {showYear && report.report_year + " 年"}第 {report.week} 周 ·{" "}
              {task ? "任务进展" : "下周计划"}
            </h4>
            {task && (
              <Status
                value={
                  taskStatus(task) +
                  (Number.isFinite(task.progress)
                    ? " " + task.progress + "%"
                    : "")
                }
              />
            )}
          </div>
          {selected !== current && (
            <button
              type="button"
              className="inline-flex min-h-6 items-center gap-1 text-xs text-blue-600 hover:underline dark:text-blue-300"
              onClick={() => {
                setSelectedId(undefined);
                currentButton.current?.focus({ preventScroll: true });
              }}
            >
              <Undo2 size={14} />
              回到本周
            </button>
          )}
        </div>
        <p className="mt-2 break-words">
          {task
            ? task.note || "未补充详细进展"
            : selected.planTitle || "未填写计划内容"}
        </p>
        {task?.images?.length ? (
          <TaskImages key={report.id} files={task.images} captions />
        ) : null}
      </div>
    </>
  );
}

function TaskSnapshot({
  report,
  current = false,
}: {
  report: Report;
  current?: boolean;
}) {
  const { state, user } = useWorkspace();
  const showSource = current && user?.role === "teacher";
  const histories = useMemo(
    () => taskHistories(report, showSource ? state?.reports || [] : []),
    [report, showSource, state?.reports],
  );
  const [expanded, setExpanded] = useState<string[]>(() => {
    const first = report.task_progress?.[0];
    return first && histories.has(first.id) ? [first.id] : [];
  });
  const allOpen = [...histories.keys()].every((id) => expanded.includes(id));
  const prefix = useId();
  const period =
    report.source_week_start &&
    Date.parse(report.week_start) - Date.parse(report.source_week_start) >
      7 * DAY_MS
      ? "上期"
      : "上周";
  return (
    <>
      {current && (
        <div className="flex items-baseline justify-between gap-2">
          <h3>本周进展</h3>
          {histories.size > 0 && (
            <button
              type="button"
              className="text-xs text-muted-foreground hover:text-blue-600"
              onClick={() => setExpanded(allOpen ? [] : [...histories.keys()])}
            >
              {allOpen ? "收起全部历程" : "展开全部历程"}
            </button>
          )}
        </div>
      )}
      {report.task_progress?.length ? (
        <div className="space-y-3">
          {report.task_progress.map((task, i) => {
            const weeks = histories.get(task.id);
            const open = expanded.includes(task.id);
            const panel = prefix + "-" + i;
            return (
              <div key={task.id} className="rounded-lg border p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <strong className="break-words text-[13px] font-medium">
                      {i + 1}. {task.title}
                    </strong>
                    {showSource && (
                      <TaskSource source={task.source} period={period} />
                    )}
                    {weeks && (
                      <button
                        type="button"
                        aria-expanded={open}
                        aria-controls={panel}
                        className="inline-flex min-h-6 items-center gap-1 text-xs font-medium text-blue-600 hover:underline dark:text-blue-300"
                        onClick={() =>
                          setExpanded((ids) =>
                            open
                              ? ids.filter((id) => id !== task.id)
                              : [...ids, task.id],
                          )
                        }
                      >
                        <History size={14} />
                        {weeks[0].weeksAgo} 周前提出
                        <ChevronDown
                          size={13}
                          className={open ? "rotate-180" : ""}
                        />
                      </button>
                    )}
                  </div>
                  <Status value={(weeks ? "本周" : "") + taskStatus(task)} />
                </div>
                {weeks && (
                  <div id={panel} hidden={!open} className="mt-3">
                    {open && <TaskTimeline weeks={weeks} />}
                  </div>
                )}
                {!(weeks && open) && (
                  <>
                    <p className="mt-3 whitespace-pre-wrap text-xs leading-6 text-muted-foreground">
                      {task.note || "未补充详细进展"}
                    </p>
                    {task.progress > 0 && task.progress < 100 && (
                      <div className="mt-2 flex items-center gap-3 text-xs">
                        完成度 {task.progress}%
                        {showSource && (
                          <span
                            aria-hidden="true"
                            className="h-1.5 w-28 overflow-hidden rounded-full bg-muted"
                          >
                            <span
                              className="block h-full rounded-full bg-blue-600"
                              style={{ width: task.progress + "%" }}
                            />
                          </span>
                        )}
                      </div>
                    )}
                    {task.images?.length > 0 && (
                      <TaskImages files={task.images} captions={!!weeks} />
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <p className="whitespace-pre-wrap text-sm leading-7">
          {report.summary || "未填写"}
        </p>
      )}
    </>
  );
}

function continues(task: ReportTask) {
  return (
    task.status === "未开始" ||
    task.status === "进行中" ||
    (task.status == null && task.progress < 100)
  );
}

function continuationKey(title: string) {
  return title.trim().replace(/^(?:继续\s*)+/, "") || title.trim();
}

function ContinuationTitle({ task }: { task: ReportTask }) {
  const title = task.title.trim();
  const progress = task.status === "未开始" ? 0 : task.progress;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <span className="break-words text-sm font-medium">
        {title
          ? title.startsWith("继续")
            ? title
            : "继续" + title
          : "请在本周进展中填写任务名称"}
      </span>
      <span className="status status-amber">
        自动延续 ·{" "}
        {progress > 0 || task.status === "未开始" ? progress + "%" : "待填进度"}
      </span>
    </div>
  );
}

function NextPlans({ report }: { report: Report }) {
  if (
    !report.task_progress?.length &&
    !report.next_tasks?.length &&
    report.next
  )
    return <p className="whitespace-pre-wrap">{report.next}</p>;
  const continuing = report.task_progress?.filter(continues) ?? [];
  const keys = new Set(continuing.map((task) => continuationKey(task.title)));
  const plans = report.next_tasks?.length
    ? report.next_tasks
    : (report.next || "")
        .split("\n")
        .filter(Boolean)
        .map((title, i) => ({ id: String(i), title }));
  const additions = plans.filter(
    (plan) => !keys.has(continuationKey(plan.title)),
  );
  if (!continuing.length && !additions.length) return <p>暂无下周计划</p>;
  return (
    <div className="space-y-3">
      {continuing.length > 0 && (
        <div className="space-y-2">
          <h4 className="text-xs text-muted-foreground">延续任务</h4>
          {continuing.map((task) => (
            <div key={task.id} className="space-y-1">
              <ContinuationTitle task={task} />
              {task.continuation_note && (
                <p className="whitespace-pre-wrap break-words text-sm">
                  {task.continuation_note}
                </p>
              )}
            </div>
          ))}
        </div>
      )}
      {additions.length > 0 && (
        <div>
          <h4 className="mb-2 text-xs text-muted-foreground">新增任务</h4>
          <ol className="space-y-2 text-sm">
            {additions.map((task, index) => (
              <li key={task.id}>
                {index + 1}. {task.title}
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}

function StudentReply({
  report,
  onRead,
  busy,
  headingRef,
  previous = false,
}: {
  report: Report;
  onRead?: (id: string) => void;
  busy: boolean;
  headingRef?: Ref<HTMLHeadingElement>;
  previous?: boolean;
}) {
  if (!report.student_reply)
    return previous && report.comment ? (
      <p className="text-xs text-muted-foreground">学生暂未回复</p>
    ) : null;
  const unread = onRead && hasUnreadReply(report);
  return (
    <section
      className={`overflow-hidden rounded-lg border bg-background ${previous ? "" : "mt-6"}`}
    >
      <header className="flex items-center gap-3 border-b bg-muted/40 px-4 py-3">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
          <h3
            ref={headingRef}
            tabIndex={-1}
            className="scroll-mt-6 text-sm font-semibold"
          >
            {previous ? "上周学生回复" : "学生回复"}
          </h3>
          {report.student_replied_at && (
            <span className="text-xs text-muted-foreground">
              {dateTime(report.student_replied_at)}
            </span>
          )}
        </div>
        {unread && (
          <Button
            type="button"
            size="sm"
            disabled={busy}
            onClick={() => onRead(report.id)}
          >
            <CheckCheck aria-hidden="true" />
            标为已读
          </Button>
        )}
        {onRead && report.teacher_seen_reply === true && (
          <span
            role="status"
            className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
          >
            <CheckCheck size={16} aria-hidden="true" />
            导师已读
          </span>
        )}
      </header>
      <p className="whitespace-pre-wrap break-words p-4 text-sm leading-7">
        {report.student_reply}
      </p>
    </section>
  );
}

function PreviousReportComparison({
  report,
  reply,
}: {
  report: Report;
  reply: ReactNode;
}) {
  return (
    <section
      aria-label="上周周报"
      className="mt-6 rounded-lg border bg-muted/20 p-4 sm:p-5"
    >
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold">上周周报</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {report.report_year || report.created_at?.slice(0, 4)} 年第{" "}
            {report.week} 周
            {report.week_start
              ? ` · ${formatWeekRange(report.week_start, report.week_end)}`
              : ""}
          </p>
        </div>
        <Status value={report.status} />
      </div>
      <div className="space-y-4 text-sm leading-7 [&_h4]:mb-2 [&_h4]:font-semibold">
        <div>
          <h4>上周进展</h4>
          <TaskSnapshot report={report} />
        </div>
        {report.task_progress?.length > 0 && report.summary && (
          <div>
            <h4>补充说明</h4>
            <p className="whitespace-pre-wrap">{report.summary}</p>
          </div>
        )}
        <div>
          <h4>上周的下周计划</h4>
          <NextPlans report={report} />
        </div>
        {report.blocker && (
          <div>
            <h4>上周问题与沟通</h4>
            <p className="whitespace-pre-wrap">{report.blocker}</p>
          </div>
        )}
        {!!report.attachments?.length && (
          <FileLinks files={report.attachments} />
        )}
        {report.comment && (
          <div>
            <h4>上周导师评语</h4>
            <p className="whitespace-pre-wrap">{report.comment}</p>
          </div>
        )}
        {reply}
      </div>
    </section>
  );
}

function ReportDetail({
  report,
  reviewDeadline,
  initialTab,
  onClose: afterClose,
  onDelete,
}: {
  report: Report;
  reviewDeadline?: string;
  initialTab: "progress" | "feedback" | "reply";
  onClose: () => void;
  onDelete: () => void;
}) {
  const closing = useOverlayClose(afterClose);
  const onClose = closing.close;
  const replyHeading = useRef<HTMLHeadingElement>(null);
  const [showPrevious, setShowPrevious] = useState(false);
  const { state, user, refresh, go } = useWorkspace(),
    teacher = user!.role === "teacher";
  const previousReport = teacher
    ? findPreviousReport(report, state?.reports || [])
    : undefined;
  const previousHasPlans = Boolean(
    previousReport?.next_tasks?.length ||
    previousReport?.next ||
    previousReport?.task_progress?.some(continues),
  );
  const due = revisionDeadline(report);
  const initialDeadline = (report.deadline || due).slice(0, 10);
  const [comment, setComment] = useState(report.comment || ""),
    [deadline, setDeadline] = useState(initialDeadline),
    [revision, setRevision] = useState(revisionRequested(report)),
    [reply, setReply] = useState(report.student_reply || ""),
    [busy, setBusy] = useState(false);
  async function action(path: string, body: unknown, method?: string) {
    setBusy(true);
    try {
      await api(path, body, method);
      toast.success("已保存");
      await refreshAfterWrite(refresh);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function markReplyRead(id: string) {
    return action("/reports/" + id + "/reply-read", {});
  }
  const previousReply = previousReport && (
    <StudentReply
      previous
      report={previousReport}
      busy={busy}
      onRead={markReplyRead}
    />
  );
  return (
    <Sheet open={closing.open} onOpenChange={closing.onOpenChange}>
      <SheetContent
        onOpenAutoFocus={(event) => {
          if (initialTab !== "reply" || !replyHeading.current) return;
          event.preventDefault();
          replyHeading.current.focus({ preventScroll: true });
          replyHeading.current.scrollIntoView({ block: "center" });
        }}
        onAnimationEnd={closing.onAnimationEnd}
        className="flex w-full flex-col gap-0 overflow-y-auto sm:max-w-[740px]"
      >
        <SheetHeader className="border-b p-6">
          <div className="mb-2 flex gap-2">
            <Status value={report.status} />
            {revisionRequested(report) && <Status value="需修改" />}
          </div>
          <SheetTitle>
            {report.member} · 第 {report.week} 周
          </SheetTitle>
          <SheetDescription>
            {report.week_start
              ? `${formatWeekRange(report.week_start, report.week_end)} · `
              : ""}
            {report.report_year || report.created_at?.slice(0, 4)} 年 · 提交于{" "}
            {dateTime(report.submitted_at || report.created_at)}
            {reviewDeadline && report.status === "待批阅" && (
              <span className="mt-1 block">
                批阅截止：{dateTime(reviewDeadline)}（下期周报提交截止时间）
              </span>
            )}
          </SheetDescription>
        </SheetHeader>
        <div className="p-6">
          <Tabs defaultValue={initialTab === "reply" ? "feedback" : initialTab}>
            <TabsList className="mb-6">
              <TabsTrigger value="progress">进展与计划</TabsTrigger>
              <TabsTrigger value="feedback">导师反馈</TabsTrigger>
              <TabsTrigger value="history">批阅记录</TabsTrigger>
            </TabsList>
            <TabsContent value="progress">
              <section className="report-detail-section">
                <TaskSnapshot report={report} current />
              </section>
              {report.task_progress?.length > 0 && report.summary && (
                <section className="report-detail-section">
                  <h3>补充说明</h3>
                  <p>{report.summary}</p>
                </section>
              )}
              <section className="report-detail-section">
                <h3>下周计划</h3>
                <NextPlans report={report} />
              </section>
              <section className="report-detail-section">
                <h3>问题与沟通</h3>
                <p>{report.blocker || "无"}</p>
              </section>
              <FileLinks files={report.attachments} />
            </TabsContent>
            <TabsContent value="feedback">
              {teacher ? (
                <form
                  className="space-y-5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    action(
                      "/records/reports/" + report.id,
                      {
                        comment,
                        revision_due_at:
                          deadline === initialDeadline ? due : deadline,
                        revision_requested: revision && !!comment.trim(),
                      },
                      "PUT",
                    );
                  }}
                >
                  <div className="flex items-center justify-between rounded-lg bg-muted/50 p-3 text-xs">
                    <Status value={comment.trim() ? "已批阅" : "待批阅"} />
                    <span className="text-muted-foreground">
                      {report.feedback_published_at
                        ? dateTime(report.feedback_published_at)
                        : "保存评语时自动记录时间"}
                    </span>
                  </div>
                  {previousReport && (
                    <aside
                      aria-label="上周周报参考"
                      className="space-y-2 rounded-lg border bg-muted/20 p-3 text-sm"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="font-semibold">
                          上周周报参考 · 第 {previousReport.week} 周
                        </h3>
                        <Button
                          variant="link"
                          size="sm"
                          type="button"
                          className="px-0 text-xs"
                          onClick={() => setShowPrevious(true)}
                        >
                          查看上周完整周报 <ArrowRight />
                        </Button>
                      </div>
                      {previousHasPlans && (
                        <div>
                          <h4 className="text-xs text-muted-foreground">
                            上周的下周计划
                          </h4>
                          <NextPlans report={previousReport} />
                        </div>
                      )}
                      {previousReport.comment && (
                        <div>
                          <h4 className="text-xs text-muted-foreground">
                            上周导师评语
                          </h4>
                          <p className="whitespace-pre-wrap">
                            {previousReport.comment}
                          </p>
                        </div>
                      )}
                      {previousReply}
                    </aside>
                  )}
                  <Field
                    field={{
                      key: "comment",
                      label: "导师评语",
                      type: "textarea",
                    }}
                    value={comment}
                    onChange={setComment}
                  />
                  <Field
                    field={{
                      key: "deadline",
                      label: "修改截止日期（选填）",
                      type: "date",
                    }}
                    value={deadline}
                    onChange={setDeadline}
                  />
                  <label className="flex items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={revision}
                      disabled={!comment.trim()}
                      onChange={(e) => setRevision(e.target.checked)}
                    />
                    要求学生修改后重新提交
                  </label>
                  <p className="text-xs leading-6 text-muted-foreground">
                    填写评语后自动标记为已批阅，批阅时间由系统保存。
                  </p>
                  <Button disabled={busy}>
                    {busy && <Loader2 className="animate-spin" />}保存评语
                  </Button>
                </form>
              ) : (
                <>
                  <div className="rounded-lg border bg-muted/20 p-5">
                    <h3 className="mb-3 text-sm font-semibold">导师评语</h3>
                    <p className="whitespace-pre-wrap text-sm leading-7">
                      {report.comment || "导师尚未填写评语"}
                    </p>
                    {report.feedback_published_at && (
                      <p className="mt-4 text-xs text-muted-foreground">
                        批阅于 {dateTime(report.feedback_published_at)}
                      </p>
                    )}
                    {due && (
                      <p className="mt-2 text-xs">
                        修改截止：{revisionDeadlineLabel(due)}
                      </p>
                    )}
                  </div>
                  {report.comment && (
                    <div className="mt-6 space-y-3">
                      <Field
                        field={{
                          key: "reply",
                          label: "回复导师",
                          type: "textarea",
                        }}
                        value={reply}
                        onChange={setReply}
                      />
                      <Button
                        disabled={busy || !reply.trim()}
                        onClick={() =>
                          action("/reports/" + report.id + "/reply", { reply })
                        }
                      >
                        <Send />
                        发送回复
                      </Button>
                      {!report.feedback_seen_at && (
                        <Button
                          variant="ghost"
                          onClick={() =>
                            action(
                              "/reports/" + report.id + "/feedback-read",
                              {},
                            )
                          }
                        >
                          标记评语已读
                        </Button>
                      )}
                    </div>
                  )}
                </>
              )}
              <StudentReply
                report={report}
                busy={busy}
                headingRef={replyHeading}
                onRead={teacher ? markReplyRead : undefined}
              />
            </TabsContent>
            <TabsContent value="history">
              <div className="timeline">
                {[...(report.feedback_history || [])]
                  .reverse()
                  .map((h: Entity, i) => (
                    <article key={i}>
                      <h4>
                        {(
                          {
                            reviewed: "导师批阅",
                            cleared: "清空评语",
                            resubmitted: "学生重新提交",
                          } as Record<string, string>
                        )[h.action] || "批阅记录"}
                      </h4>
                      <p>{h.comment || "评语已清空，等待批阅"}</p>
                      <small>
                        {h.by} · {dateTime(h.at)}
                      </small>
                    </article>
                  ))}
              </div>
              {!report.feedback_history?.length && (
                <Empty title="暂无批阅记录" />
              )}
            </TabsContent>
          </Tabs>
        </div>
        {previousReport && showPrevious && (
          <Modal
            open
            onOpenChange={setShowPrevious}
            wide
            title={`${previousReport.member} · 第 ${previousReport.week} 周周报`}
            description={null}
          >
            <PreviousReportComparison
              report={previousReport}
              reply={previousReply}
            />
          </Modal>
        )}
        <div className="mt-auto flex flex-wrap items-center justify-between gap-3 border-t p-5">
          <Button
            variant="ghost"
            className="text-destructive"
            disabled={!teacher && !report._can_edit}
            onClick={onDelete}
          >
            <Trash2 />
            删除周报
          </Button>
          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose}>
              关闭
            </Button>
            {!teacher && report._can_edit && (
              <Button
                onClick={() => {
                  onClose();
                  go("report-editor", report);
                }}
              >
                {revisionRequested(report) ? "编辑并提交修改" : "编辑周报"}
              </Button>
            )}
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}

function needsTaskImage(task: EditableTask, existing?: Report) {
  return (
    task.status === "已完成" &&
    !task.images.length &&
    !task.files.length &&
    !existing?.task_progress?.some(
      (previous) =>
        previous.id === task.id &&
        previous.progress === 100 &&
        !previous.status,
    )
  );
}

export function ReportEditor() {
  const { user, target, go, refresh } = useWorkspace();
  const existing = target as Report | undefined;
  const revising =
    !!existing && user?.role === "student" && revisionRequested(existing);
  const structured = !existing || !!existing.week_start;
  const local = useReportDraft();
  const { tasks, plans, summary, blocker, attachments, files } = local.fields;
  const setTasks = (tasks: EditableTask[]) => local.change({ tasks });
  const setPlans = (plans: Entity[]) => local.change({ plans });
  const [draft, setDraft] = useState<Entity>(),
    [busy, setBusy] = useState(false),
    [revisionSaved, setRevisionSaved] = useState(false),
    [checkImages, setCheckImages] = useState(false),
    [error, setError] = useState(""),
    [clock, setClock] = useState(0);
  useEffect(() => {
    let live = true;
    const scope = captureWorkspace();
    api("/reports/draft")
      .then(async (result) => {
        if (!live || !scope.isCurrent()) return;
        if (!existing && result.existing_id) {
          setDraft({ ...result, duplicate: true });
          return;
        }
        const source = existing || result;
        const stored = await readReportDraft(
          scope.workspaceId,
          user!.id,
          source,
          existing?.id,
        );
        if (!live || !scope.isCurrent()) return;
        const taskRows = source.task_progress?.length
          ? source.task_progress
          : [{ id: "", title: "", progress: 0 }];
        setDraft({
          ...source,
          submission_window: result.submission_window,
          monthly_due: result.monthly_due,
        });
        const initial: ReportFields = {
          summary: existing?.summary || "",
          blocker: existing?.blocker || "",
          attachments: existing?.attachments || [],
          files: [],
          tasks: (structured ? taskRows : []).map((task: ReportTask) => {
            const carried = !existing && task.source === "未完成结转";
            const progress =
              (carried ? task.previous_progress : task.progress) ?? 0;
            return {
              ...task,
              key: uniqueKey(),
              progress,
              status:
                existing || carried
                  ? task.status ||
                    (progress === 100
                      ? "已完成"
                      : progress
                        ? "进行中"
                        : "未开始")
                  : "",
              note: existing ? task.note || "" : "",
              images: existing ? task.images || [] : [],
              files: [],
            };
          }),
          plans: (source.next_tasks?.length
            ? source.next_tasks
            : existing?.next
              ? existing.next
                  .split("\n")
                  .filter(Boolean)
                  .map((title) => ({ title }))
              : [{ title: "" }]
          ).map((p: Entity) => ({ ...p, key: uniqueKey() })),
        };
        local.initialize(stored, initial);
        setClock(performance.now());
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, [existing?.id, structured, user?.id]);
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const timer = setInterval(
      () => setElapsed(clock ? performance.now() - clock : 0),
      1000,
    );
    return () => clearInterval(timer);
  }, [clock]);
  const window = draft?.submission_window as ReportingWindow | undefined;
  const instant = window ? Date.parse(window.server_now) + elapsed : 0;
  const weeklyOpen =
    !!window &&
    !window.paused &&
    instant >= Date.parse(window.opens_at) &&
    instant <= Date.parse(window.closes_at) &&
    (!existing ||
      (existing.week_start === window.week_start &&
        existing.week_numbering === window.numbering));
  const due: string[] = draft?.monthly_due || [];
  const canSubmit =
    !due.length &&
    (revising
      ? !!existing?._can_edit
      : weeklyOpen && existing?._can_edit !== false);
  function submissionState() {
    if (due.length) return ["待补月度确认", "请先补齐成果月度确认。"];
    if (revising)
      return [
        !canSubmit ? "修改已截止" : revisionSaved ? "重试提交修改" : "提交修改",
        revisionSaved
          ? "修改已保存，可以重新提交。"
          : "提交后，导师将重新批阅。",
      ];
    if (canSubmit) return ["提交周报", "提交后，未完成任务会自动结转。"];
    if (window?.paused)
      return [
        "提交已暂停",
        window.pause_note
          ? "提交已暂停。 " + window.pause_note
          : "提交已暂停，请联系管理员恢复。",
      ];
    return [
      "未到提交时间",
      (window?.rule_label || DEFAULT_RULE_LABEL) + "（北京时间）开放提交。",
    ];
  }
  const [submitLabel, submitHint] = submissionState();
  function update(key: string, value: Partial<EditableTask>) {
    setTasks(
      tasks.map((task) => (task.key === key ? { ...task, ...value } : task)),
    );
  }
  function addTaskImages(task: EditableTask, added: File[]) {
    if (busy || revisionSaved) return;
    const next = appendPickedFiles(task.files, added, task.images.length, true);
    if (next) update(task.key, { files: next });
  }
  const missingImageIndex = tasks.findIndex((task) =>
    needsTaskImage(task, existing),
  );
  const continuing = tasks.filter(continues);
  const continuingTitles = new Set(
    continuing.map((task) => continuationKey(task.title)).filter(Boolean),
  );
  const duplicatePlan = (plan: Entity) =>
    continuingTitles.has(continuationKey(plan.title));
  const firstDuplicate = plans.findIndex(duplicatePlan);
  async function confirmMonth(monthly: string) {
    const scope = captureWorkspace();
    const saved = await local.flush();
    if (!scope.isCurrent()) return;
    if (!saved) {
      setError("草稿无法保存，请先保留填写内容。");
      return;
    }
    go("outputs", {
      id: "monthly-" + monthly,
      monthly,
      fromReport: true,
      report: existing,
    });
  }
  async function backToReports() {
    const scope = captureWorkspace();
    const saved = await local.flush();
    if (
      scope.isCurrent() &&
      (saved ||
        globalThis.confirm(
          "本次填写未能保存，返回将丢失未保存的内容。仍要返回吗？",
        ))
    )
      go("reports");
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!draft || !canSubmit || busy) return;
    setError("");
    setCheckImages(true);
    if (firstDuplicate >= 0) {
      const input = e.currentTarget.querySelectorAll<HTMLInputElement>(
        ".report-plan-table input",
      )[firstDuplicate];
      input?.focus();
      input?.scrollIntoView({ block: "center" });
      return;
    }
    if (missingImageIndex >= 0) {
      const form = e.currentTarget;
      const cell =
        form.querySelectorAll<HTMLElement>(".task-image-cell")[
          missingImageIndex
        ];
      cell?.focus();
      cell?.scrollIntoView({ block: "center" });
      return;
    }
    const scope = captureWorkspace();
    let saved = revisionSaved;
    setBusy(true);
    try {
      if (!saved) {
        const snapshot = existing
          ? summary
          : withCompute(summary, local.fields.compute);
        if (local.fields.compute && Array.from(snapshot).length > 6000)
          throw new Error(
            "补充说明和算力摘要合计最多 6000 字，请精简内容或排除部分记录。",
          );
        if (structured && !tasks.length)
          throw new Error("请至少添加一项本周进展");
        const progress = [];
        for (const task of tasks) {
          if (!task.title.trim()) throw new Error("请填写每项任务名称");
          if (!task.status) throw new Error("请为每项任务选择状态");
          if (
            task.status === "进行中" &&
            (!Number.isInteger(task.progress) ||
              task.progress < 1 ||
              task.progress > 99)
          )
            throw new Error("进行中任务的完成度需为 1–99 的整数");
          const images = [
            ...task.images,
            ...(await upload(task.files, {}, scope)),
          ];
          progress.push({
            id: task.id || "",
            title: task.title,
            note: task.note,
            ...(continues(task) && {
              continuation_note: task.continuation_note?.trim() || "",
            }),
            status: task.status,
            progress:
              task.status === "已完成"
                ? 100
                : task.status === "未开始"
                  ? 0
                  : task.progress,
            images,
          });
        }
        const nextTasks = plans
          .filter((p) => p.title.trim())
          .map((p) => ({ id: p.id || "", title: p.title.trim() }));
        const body = {
          week_start: draft.week_start,
          member_user_id: user!.id,
          source_version: draft.source_version,
          summary: snapshot,
          blocker,
          ...(structured
            ? { task_progress: progress, next_tasks: nextTasks }
            : { next: nextTasks.map((task) => task.title).join("\n") }),
          attachments: [...attachments, ...(await upload(files, {}, scope))],
        };
        scope.requireCurrent();
        await api(
          "/records/reports" + (existing ? "/" + existing.id : ""),
          body,
          existing ? "PUT" : "POST",
          scope,
        );
        await local.submitted().catch(() => {
          toast.warning("周报已保存，但未能清除本浏览器的草稿。");
        });
        if (revising) {
          setRevisionSaved(true);
          saved = true;
        }
      }
      if (revising) {
        scope.requireCurrent();
        await api("/reports/" + existing.id + "/resubmit", {}, "POST", scope);
      }
      if (!scope.isCurrent()) return;
      toast.success(
        revising
          ? "修改已提交，等待导师重新批阅"
          : existing
            ? "周报已更新"
            : "周报已提交",
      );
      go("reports");
      void refreshAfterWrite(refresh);
    } catch (e) {
      setError(
        (saved ? "修改已保存。重新提交失败：" : "") + (e as Error).message,
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="mb-4 -ml-3"
        disabled={busy}
        onClick={backToReports}
      >
        <ArrowLeft size={14} />
        返回周报
      </Button>
      <Heading
        title={
          revising ? "修改周报" : existing ? "编辑本周周报" : "填写本周周报"
        }
        description="逐项记录推进情况，为下一周明确方向。"
      />
      {!draft ? (
        error ? (
          <Panel>
            <p role="alert" className="text-destructive">
              {error}
            </p>
          </Panel>
        ) : (
          <div className="flex items-center gap-3 py-20 text-muted-foreground">
            <Loader2 className="animate-spin" />
            正在读取上期任务…
          </div>
        )
      ) : draft.duplicate ? (
        <Panel>
          <Empty
            title="本周已有周报"
            description="每个账号每周只需提交一份周报，可以前往列表查看或编辑。"
            action={<Button onClick={() => go("reports")}>查看本周周报</Button>}
          />
        </Panel>
      ) : (
        <form onSubmit={save} className="report-editor-form">
          {due.length > 0 && (
            <div
              className="mb-4 rounded-lg border border-amber-500/40 bg-amber-500/5 p-4 text-sm"
              role="alert"
            >
              <strong>请先补交成果月度确认</strong>
              <p className="mt-1">
                可继续填写并保存周报草稿，补齐后按原周报时间提交。
              </p>
              <div className="flex flex-wrap gap-2 mt-3">
                {due.map((month) => (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    key={month}
                    disabled={busy}
                    onClick={() => void confirmMonth(month)}
                  >
                    补确认 {month}
                  </Button>
                ))}
              </div>
            </div>
          )}
          <fieldset
            className="report-layout min-w-0"
            disabled={busy || revisionSaved}
          >
            <div className="report-editor-main">
              <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-card px-4 py-3 text-xs">
                <span className="user-avatar">{user!.name.slice(0, 1)}</span>
                <strong className="font-medium">{user!.name}</strong>
                <span className="text-muted-foreground">
                  {draft.report_year} 年第 {draft.week} 周
                </span>
                <span className="ml-auto text-muted-foreground">
                  {formatWeekRange(draft.week_start, draft.week_end)}
                </span>
              </div>
              <Panel
                hidden={!structured}
                className="report-form-section report-required-section"
                title="本周进展（请逐项填写）"
                description="例如：任务名称为阅读论文，则在详细进展中填写论文年份、会议期刊名/级别、论文名称等信息；任务是做实验时，则在详细进展中填写稍详细实验内容，并将结果放置截图中。其他任务以此类推。"
                action={
                  <span className="text-xs text-muted-foreground">
                    {tasks.filter((t) => t.status === "已完成").length} /{" "}
                    {tasks.length} 项完成
                  </span>
                }
              >
                <div className="editor-table report-task-table">
                  <table>
                    <thead>
                      <tr>
                        <th aria-label="序号" />
                        <th>任务名称</th>
                        <th>详细进展</th>
                        <th>任务状态</th>
                        <th>成果图片</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {tasks.map((task, index) => (
                        <tr
                          key={task.key}
                          onPaste={(event) => {
                            const added = transferredFiles(event.clipboardData);
                            if (!added.length) return;
                            event.preventDefault();
                            addTaskImages(task, added);
                          }}
                        >
                          <td>
                            <span className="text-xs text-muted-foreground">
                              {index + 1}
                            </span>
                          </td>
                          <td data-label="任务名称">
                            <div className="flex min-w-0 items-center gap-1">
                              <Input
                                aria-label={`任务 ${index + 1} 名称`}
                                title={task.title}
                                value={task.title}
                                readOnly={!!task.id}
                                required
                                maxLength={500}
                                onChange={(e) =>
                                  update(task.key, { title: e.target.value })
                                }
                                placeholder="请输入内容"
                              />
                              {task.id && (
                                <Popover>
                                  <PopoverTrigger asChild>
                                    <button
                                      type="button"
                                      className="flex size-7 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                                      aria-label={`任务 ${index + 1} 来源与上期完成度`}
                                    >
                                      <Info size={14} />
                                    </button>
                                  </PopoverTrigger>
                                  <PopoverContent
                                    side="top"
                                    className="w-auto px-3 py-2 text-xs"
                                  >
                                    {task.source || "结转任务"} · 上期{" "}
                                    {task.previous_progress || 0}%
                                  </PopoverContent>
                                </Popover>
                              )}
                            </div>
                          </td>
                          <td data-label="详细进展">
                            <Textarea
                              aria-label={`任务 ${index + 1} 详细进展`}
                              value={task.note}
                              rows={1}
                              maxLength={2000}
                              onChange={(e) =>
                                update(task.key, { note: e.target.value })
                              }
                              placeholder="请输入内容"
                            />
                          </td>
                          <td data-label="任务状态">
                            <Choice
                              label={`任务 ${index + 1} 状态`}
                              value={task.status}
                              onChange={(status) =>
                                update(task.key, { status })
                              }
                              options={["未开始", "进行中", "已完成"]}
                              placeholder="请选择"
                            />
                            {task.status === "进行中" && (
                              <div className="mt-3 flex items-center gap-1 text-[10px] text-muted-foreground">
                                <Input
                                  aria-label={`任务 ${index + 1} 完成度`}
                                  className="h-8 w-16"
                                  type="number"
                                  min={1}
                                  max={99}
                                  step={1}
                                  required
                                  value={task.progress || ""}
                                  onChange={(e) =>
                                    update(task.key, {
                                      progress: Number(e.target.value),
                                    })
                                  }
                                />
                                %
                              </div>
                            )}
                          </td>
                          <td
                            data-label="成果图片"
                            className="task-image-cell"
                            tabIndex={busy || revisionSaved ? -1 : 0}
                            aria-label={`任务 ${index + 1} 成果图片`}
                            onDragOver={(event) => event.preventDefault()}
                            onDrop={(event) => {
                              if (event.defaultPrevented) return;
                              event.preventDefault();
                              addTaskImages(
                                task,
                                droppedFiles(event.dataTransfer, true),
                              );
                            }}
                          >
                            <FilePicker
                              compact
                              images
                              saved={task.images}
                              onSaved={(images) => update(task.key, { images })}
                              files={task.files}
                              onFiles={(files) => update(task.key, { files })}
                            />
                            <span className="block cursor-text py-1 text-center text-[11px] text-muted-foreground">
                              Ctrl+V 粘贴图片
                            </span>
                            {needsTaskImage(task, existing) ? (
                              <p className="flex items-center justify-center gap-1 pb-1 text-[11px] text-orange-600">
                                <ImageIcon size={10} />
                                至少一张图片
                              </p>
                            ) : task.images.length + task.files.length > 0 ? (
                              <p
                                role="status"
                                className="pb-1 text-center text-[11px] text-muted-foreground"
                              >
                                已添加 {task.images.length + task.files.length}{" "}
                                张
                              </p>
                            ) : null}
                          </td>
                          <td>
                            {!task.id && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="size-6 text-muted-foreground"
                                aria-label="删除任务行"
                                onClick={() =>
                                  setTasks(
                                    tasks.filter((t) => t.key !== task.key),
                                  )
                                }
                              >
                                <Trash2 size={13} />
                              </Button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-4"
                  onClick={() =>
                    setTasks([
                      ...tasks,
                      {
                        id: "",
                        key: uniqueKey(),
                        title: "",
                        note: "",
                        status: "",
                        progress: 0,
                        previous_progress: 0,
                        images: [],
                        files: [],
                      },
                    ])
                  }
                >
                  <Plus size={14} />
                  添加一行
                </Button>
              </Panel>
              <Panel
                className="report-form-section"
                title="下周计划"
                description={
                  structured
                    ? "未开始和进行中的任务自动延续。需要补充具体安排时，直接写在对应任务下方。"
                    : undefined
                }
              >
                {continuing.length > 0 && (
                  <div className="mb-5 space-y-3">
                    <h3 className="text-sm font-medium">延续任务</h3>
                    {continuing.map((task, index) => (
                      <div
                        key={task.key}
                        className="space-y-2 rounded-lg border bg-muted/30 p-3"
                      >
                        <ContinuationTitle task={task} />
                        <Textarea
                          rows={1}
                          className="min-h-9 bg-background text-sm"
                          aria-label={`延续任务 ${index + 1} 下周具体安排`}
                          placeholder="下周具体安排（选填）"
                          maxLength={2000}
                          value={task.continuation_note || ""}
                          onChange={(e) =>
                            update(task.key, {
                              continuation_note: e.target.value,
                            })
                          }
                        />
                      </div>
                    ))}
                  </div>
                )}
                {structured && (
                  <h3 className="mb-2 text-sm font-medium">新增任务（选填）</h3>
                )}
                <div className="editor-table report-plan-table">
                  <table>
                    <thead>
                      <tr>
                        <th aria-label="序号" />
                        <th>下周任务名称</th>
                        <th aria-label="操作" />
                      </tr>
                    </thead>
                    <tbody>
                      {plans.map((plan, index) => (
                        <tr key={plan.key}>
                          <td>
                            <span className="text-xs text-muted-foreground">
                              {index + 1}
                            </span>
                          </td>
                          <td>
                            <Input
                              aria-label={`下周任务 ${index + 1}`}
                              aria-invalid={duplicatePlan(plan)}
                              value={plan.title}
                              maxLength={500}
                              placeholder={
                                structured ? "填写下周新增任务" : "请输入内容"
                              }
                              onChange={(e) =>
                                setPlans(
                                  plans.map((p) =>
                                    p.key === plan.key
                                      ? { ...p, title: e.target.value }
                                      : p,
                                  ),
                                )
                              }
                            />
                            {duplicatePlan(plan) && (
                              <p
                                role="alert"
                                className="px-2 pb-2 text-xs text-destructive"
                              >
                                该任务已自动延续，无需重复添加。请删除此行或修改名称。
                              </p>
                            )}
                          </td>
                          <td>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              aria-label="删除下周任务"
                              onClick={() =>
                                setPlans(
                                  plans.filter((p) => p.key !== plan.key),
                                )
                              }
                            >
                              <Trash2 size={14} />
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-4"
                  onClick={() =>
                    setPlans([
                      ...plans,
                      { id: "", key: uniqueKey(), title: "" },
                    ])
                  }
                >
                  <Plus size={14} />
                  添加一行
                </Button>
              </Panel>
              <Panel className="report-form-section" title="问题与补充">
                <div className="space-y-5">
                  <Field
                    field={{
                      key: "blocker",
                      label: "存在问题与沟通事项",
                      type: "textarea",
                      placeholder: "请输入内容",
                    }}
                    value={blocker}
                    onChange={(blocker) => local.change({ blocker })}
                  />
                  <Field
                    field={{
                      key: "summary",
                      label: structured ? "其他补充说明（选填）" : "本周进展",
                      type: "textarea",
                      placeholder: "请输入内容",
                    }}
                    value={summary}
                    onChange={(summary) => local.change({ summary })}
                  />
                  {!existing &&
                    (draft.compute_weekly || local.fields.compute) && (
                      <WeeklyCompute
                        key={draft.week_start}
                        week={draft.week_start}
                        summary={summary}
                        lines={local.fields.compute}
                        change={(compute) => local.change({ compute })}
                        busy={busy}
                      />
                    )}
                  <div className="field">
                    <label>其他附件（选填）</label>
                    <FilePicker
                      saved={attachments}
                      onSaved={(attachments) => local.change({ attachments })}
                      files={files}
                      onFiles={(files) => local.change({ files })}
                    />
                  </div>
                </div>
              </Panel>
            </div>
            <aside className="report-guide">
              <div className="report-note">
                <div className="mb-2 flex items-center gap-2">
                  <CalendarClock size={16} />
                  <h3>{revising ? "修改截止" : "本周提交时间"}</h3>
                </div>
                {revising && (
                  <p>{revisionDeadlineLabel(revisionDeadline(existing))}</p>
                )}
                {window?.paused ? (
                  <div className={revising ? "mt-3" : undefined}>
                    <Status value="提交已暂停" />
                    {window.pause_note && <p>{window.pause_note}</p>}
                  </div>
                ) : (
                  !revising && (
                    <>
                      <Status value={weeklyOpen ? "提交已开放" : "待开放"} />
                      <p>
                        {window && dateTime(window.opens_at)}
                        <br />至 {window && dateTime(window.closes_at)}
                        <br />
                        北京时间
                      </p>
                    </>
                  )
                )}
              </div>
              {structured && (
                <div className="report-note">
                  <h3>填写提示</h3>
                  <p>
                    ① 更新每项任务的进展和状态。
                    <br />② 已完成任务需要成果图片。可拖入图片，或在对应行按
                    Ctrl+V（Mac 用 ⌘V）粘贴截图。
                    <br />③ 未完成任务自动延续，只需另填新增任务。
                  </p>
                  {draft.source_week_start && (
                    <p className="border-t pt-3">
                      任务承接自{" "}
                      {formatWeekRange(
                        draft.source_week_start,
                        draft.source_week_end,
                      )}{" "}
                      所在周。
                    </p>
                  )}
                </div>
              )}
            </aside>
          </fieldset>
          {checkImages && missingImageIndex >= 0 && (
            <p className="form-error" role="alert">
              第 {missingImageIndex + 1} 行「{tasks[missingImageIndex].title}
              」已完成，请添加至少一张成果图片。
            </p>
          )}
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <div className="report-savebar mt-6">
            <small>
              {local.message && (
                <span
                  className="block font-medium text-foreground"
                  role="status"
                >
                  {local.message}
                </span>
              )}
              {submitHint}
            </small>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={backToReports}
              >
                返回
              </Button>
              <Button type="submit" disabled={busy || !canSubmit}>
                {busy ? (
                  <Loader2 className="animate-spin" />
                ) : (
                  <CheckCheck size={16} />
                )}{" "}
                {busy ? "正在提交…" : submitLabel}
              </Button>
            </div>
          </div>
        </form>
      )}
    </>
  );
}
