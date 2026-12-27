import { useEffect, useState } from "react";
import {
  ArrowLeft,
  CheckCircle2,
  FilePlus2,
  FolderOpen,
  Info,
  Bell,
  TriangleAlert,
  ChevronRight,
  Clock3,
  CircleDashed,
} from "lucide-react";
import { toast } from "sonner";
import { api, captureWorkspace } from "@/lib/api";
import { useWorkspace } from "@/lib/workspace";
import { refreshAfterWrite } from "@/lib/refresh-after-write";
import {
  Button,
  Heading,
  Panel,
  Choice,
  Modal,
  Input,
  SaveFooter,
} from "@/components/shared";

type Work = {
  id?: string;
  type: string;
  title: string;
  stage: string;
  info: string;
  next_action?: string;
};
const filters = ["全部", "未确认", "部分更新", "已确认", "需关注"] as const;
type Filter = (typeof filters)[number];
const modes = ["有新进展", "暂无变化", "暂停推进"] as const;
type Mode = (typeof modes)[number];
type Student = {
  id: number;
  name: string;
  group: string;
  status: "已确认" | "已确认无新增" | "部分更新" | "未确认";
  overdue: boolean;
  submitted: string;
  late: boolean;
  reminded: string;
  works: Work[];
  added: Work[];
  drafts: Work[];
  answer?: "yes" | "no";
  history: { month: string; status: string }[];
  streak: number;
  level: "" | "yellow" | "red";
  since: string;
  until: string;
};
type Page = {
  month: string;
  months: string[];
  current: string;
  open: boolean;
  deadline: string;
  opens: string;
  rows: Student[];
  sent?: number;
};
type Write = (body: Record<string, unknown>) => Promise<boolean>;

export function MonthlyOutputs({
  initial,
  close,
}: {
  initial?: string;
  close: () => void;
}) {
  const { user, refresh, go, target } = useWorkspace();
  const [month, setMonth] = useState(initial || ""),
    [data, setData] = useState<Page>(),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const teacher = user?.role === "teacher";
  useEffect(() => {
    const scope = captureWorkspace();
    let active = true;
    setData(undefined);
    setError("");
    api<Page>(
      "/monthly-outputs" + (month ? "?month=" + encodeURIComponent(month) : ""),
      undefined,
      "GET",
      scope,
    )
      .then((p) => {
        if (active && scope.isCurrent()) setData(p);
      })
      .catch((e) => {
        if (active && scope.isCurrent()) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [month]);
  const write: Write = async (body) => {
    if (!data || busy) return false;
    const scope = captureWorkspace();
    setBusy(true);
    try {
      const updated = await api<Page>(
        "/monthly-outputs",
        { ...body, month: data.month },
        "POST",
        scope,
      );
      if (!scope.isCurrent()) return false;
      setData(updated);
      if (updated.sent !== undefined)
        toast.success("已催办 " + updated.sent + " 人");
      if (body.action === "submit" || body.action === "progress")
        void refreshAfterWrite(refresh);
      return true;
    } catch (e) {
      if (scope.isCurrent()) toast.error((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="flex flex-wrap gap-2 mb-3">
        <Button variant="ghost" size="sm" disabled={busy} onClick={close}>
          <ArrowLeft />
          返回科研成果
        </Button>
        {target?.fromReport && (
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => go("report-editor", target.report)}
          >
            返回周报草稿
          </Button>
        )}
      </div>
      <Heading
        title="成果月度确认"
        description={
          data
            ? data.month === data.current
              ? data.opens +
                " 开放，" +
                data.deadline +
                " 截止。每位学生都需要确认是否有新增成果。"
              : data.month +
                " · " +
                (teacher
                  ? "历史记录"
                  : data.rows[0]?.submitted
                    ? "已提交"
                    : "已逾期，请补确认")
            : "每月 25 日至月末确认"
        }
        actions={
          data && (
            <Choice
              label="确认月份"
              value={data.month}
              onChange={setMonth}
              options={data.months}
              disabled={busy}
              allowEmpty={false}
            />
          )
        }
      />
      {error ? (
        <p role="alert">{error}</p>
      ) : !data ? (
        <p role="status">正在加载…</p>
      ) : !data.open ? (
        <Panel>
          <p className="p-5">
            本月确认尚未开放。月初以来的成果记录也会计入本月。
          </p>
        </Panel>
      ) : teacher ? (
        <TeacherView key={data.month} page={data} write={write} busy={busy} />
      ) : data.rows[0] ? (
        <StudentView
          key={data.month}
          person={data.rows[0]}
          write={write}
          busy={busy}
        />
      ) : null}
    </>
  );
}

function WorkList({ items }: { items: Work[] }) {
  return (
    <div className="divide-y min-w-0">
      {items.map((w, i) => (
        <div className="py-3 wrap-anywhere" key={w.id || i}>
          <strong>{w.title}</strong>
          <p className="text-xs text-muted-foreground">
            {w.type} · {w.stage}
          </p>
          {w.info && <p className="mt-1 whitespace-pre-wrap">{w.info}</p>}
          {w.next_action && (
            <p className="text-sm text-muted-foreground">
              下一步 · {w.next_action}
            </p>
          )}
        </div>
      ))}
    </div>
  );
}

const updatedCount = (person: Student) =>
  person.works.filter((work) => work.info).length;

type Controls = { write: Write; busy: boolean };
function StudentView({
  person: p,
  write,
  busy,
}: Controls & { person: Student }) {
  const [editor, setEditor] = useState<Work | null>();
  const done = updatedCount(p),
    ready =
      done === p.works.length &&
      (p.answer === "no" || (p.answer === "yes" && p.drafts.length > 0));
  if (p.submitted)
    return (
      <Panel
        title="本月已确认"
        description={
          p.submitted.slice(0, 10) + (p.late ? " · 已补交" : " · 已提交")
        }
      >
        <div>
          <h3>已有成果核对 {p.works.length} 项</h3>
          <WorkList items={p.works} />
          <h3 className="mt-3">本月新增 {p.added.length} 项</h3>
          <WorkList items={p.added} />
        </div>
      </Panel>
    );
  return (
    <div className="space-y-4">
      <Panel
        title="1　核对已有成果"
        action={
          <span className="text-sm text-muted-foreground">
            {p.works.length
              ? done + " / " + p.works.length + " 项已更新"
              : "无需更新"}
          </span>
        }
      >
        <div>
          {p.works.length ? (
            p.works.map((w) => (
              <div
                className="flex flex-wrap gap-3 items-center justify-between border-b last:border-b-0"
                key={w.id}
              >
                <WorkList items={[w]} />
                {w.info ? (
                  <span className="text-xs text-emerald-600">本月已更新</span>
                ) : (
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => setEditor(w)}
                  >
                    更新进展
                  </Button>
                )}
              </div>
            ))
          ) : (
            <div className="rounded-lg bg-muted/60 p-4">
              <strong className="flex items-center gap-2">
                <FolderOpen size={16} />
                当前没有进行中的成果
              </strong>
              <p className="mt-1 text-sm text-muted-foreground">
                请继续确认本月是否开始了新项目。正在选题的论文也可以登记。
              </p>
            </div>
          )}
        </div>
      </Panel>
      <Panel title="2　本月有尚未登记的科研成果吗？">
        <div className="space-y-4">
          {p.added.length > 0 && (
            <div>
              <h3>本月已建档 {p.added.length} 项，无需重复登记</h3>
              <WorkList items={p.added} />
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            {(["yes", "no"] as const).map((answer) => (
              <button
                key={answer}
                disabled={busy}
                className="flex items-center gap-3 rounded-lg border p-4 text-left hover:bg-muted aria-pressed:bg-primary/5 aria-pressed:border-primary"
                aria-pressed={p.answer === answer}
                onClick={() => {
                  if (answer === "yes") setEditor(null);
                  else if (p.drafts.length)
                    toast.error("请先移除尚未提交的新增草稿");
                  else void write({ action: "save", answer, drafts: [] });
                }}
              >
                {answer === "yes" ? (
                  <FilePlus2 size={18} />
                ) : (
                  <CheckCircle2 size={18} />
                )}
                <span>
                  <b>{answer === "yes" ? "有新增成果" : "暂无新增成果"}</b>
                  <small className="block text-muted-foreground">
                    {answer === "yes"
                      ? "登记论文、专利、软著等"
                      : "确认本月没有遗漏"}
                  </small>
                </span>
              </button>
            ))}
          </div>
          {p.drafts.map((w, i) => (
            <div
              className="flex items-center justify-between gap-2 border-t"
              key={i}
            >
              <WorkList items={[w]} />
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() =>
                  void write({
                    action: "save",
                    answer: "yes",
                    drafts: p.drafts.filter((_, j) => j !== i),
                  })
                }
              >
                移除
              </Button>
            </div>
          ))}
          {p.answer === "yes" && (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => setEditor(null)}
            >
              {p.drafts.length ? "继续添加" : "登记新成果"}
            </Button>
          )}
          {editor !== undefined && (
            <EntryForm
              work={editor}
              busy={busy}
              close={() => setEditor(undefined)}
              save={(draft) =>
                editor
                  ? write({ action: "progress", ...draft })
                  : write({
                      action: "save",
                      answer: "yes",
                      drafts: [...p.drafts, draft],
                    })
              }
            />
          )}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
            <p className="text-sm text-muted-foreground">
              {ready
                ? "核对完毕，提交后老师可以查看。"
                : done < p.works.length
                  ? "请先更新所有进行中的成果。"
                  : p.answer === "yes"
                    ? "请至少登记一项新成果。"
                    : "请选择本月新增情况。"}
            </p>
            <Button
              disabled={!ready || busy}
              onClick={() =>
                void write({
                  action: "submit",
                  answer: p.answer,
                  drafts: p.drafts,
                })
              }
            >
              提交本月确认
            </Button>
          </div>
        </div>
      </Panel>
      <p className="flex items-start gap-2 text-xs text-muted-foreground">
        <Info size={15} className="shrink-0" />
        逾期未确认时仍可填写和保存周报草稿。补齐后可在周报开放时间内提交。
      </p>
    </div>
  );
}

function EntryForm({
  work,
  busy,
  close,
  save,
}: {
  work: Work | null;
  busy: boolean;
  close: () => void;
  save: (value: Work & { mode?: Mode; resume?: string }) => Promise<boolean>;
}) {
  const { state } = useWorkspace();
  const stages = (type: string): string[] =>
    (state!.output_workflows[type] || state!.output_other_workflow).stages;
  const [type, setType] = useState(work?.type || "论文"),
    [stage, setStage] = useState(work?.stage || stages(type)[0]);
  const [mode, setMode] = useState<Mode>("有新进展");
  const updating = mode === "有新进展";
  const selectClass = "h-10 rounded-md border bg-background px-3 text-sm";
  return (
    <Modal
      open
      title={work ? "更新进展" : "登记新成果"}
      description={work?.title || "可填写暂定题目，提交月度确认时正式建档。"}
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <form
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          const values = new FormData(e.currentTarget);
          const field = (key: string) => String(values.get(key) || "").trim();
          if (
            await save({
              ...(work && { mode, id: work.id, resume: field("resume") }),
              type,
              stage,
              title: field("title"),
              info: field("info"),
              next_action: field("next_action"),
            })
          )
            close();
        }}
      >
        {work && (
          <div className="flex flex-wrap gap-1">
            {modes.map((m) => (
              <Button
                key={m}
                type="button"
                size="sm"
                variant={mode === m ? "default" : "outline"}
                aria-pressed={mode === m}
                onClick={() => setMode(m)}
              >
                {m}
              </Button>
            ))}
          </div>
        )}
        {updating && (
          <div className="form-grid">
            {!work && (
              <label className="field">
                成果类型
                <select
                  aria-label="成果类型"
                  className={selectClass}
                  value={type}
                  onChange={(e) => {
                    setType(e.target.value);
                    setStage(stages(e.target.value)[0]);
                  }}
                >
                  {[
                    ...Object.keys(state!.output_workflows),
                    "数据集",
                    "报告",
                    "奖项",
                  ].map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </select>
              </label>
            )}
            <label className="field">
              当前阶段
              <select
                aria-label="当前阶段"
                className={selectClass}
                value={stage}
                onChange={(e) => setStage(e.target.value)}
              >
                {stages(type).map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
          </div>
        )}
        {!work && (
          <label className="field">
            成果名称
            <Input name="title" required maxLength={300} />
          </label>
        )}
        <label className="field">
          {updating
            ? "本月进展"
            : mode === "暂停推进"
              ? "暂停原因"
              : "暂无变化的原因"}
          <textarea
            className="rounded-md border p-3 text-sm"
            name="info"
            required
            rows={4}
            maxLength={1000}
          />
        </label>
        {updating && (
          <label className="field">
            下一步计划
            <Input name="next_action" required={!!work} maxLength={1000} />
          </label>
        )}
        {mode === "暂停推进" && (
          <label className="field">
            预计恢复时间
            <Input type="date" name="resume" required />
          </label>
        )}
        <SaveFooter
          busy={busy}
          cancel={close}
          label={work ? "保存进展" : "添加到本月清单"}
        />
      </form>
    </Modal>
  );
}

function FollowUp({ person: p }: { person: Student }) {
  if (!p.level) return null;
  const red = p.level === "red";
  return (
    <span
      className={
        "flex flex-wrap items-center gap-1 mt-1 text-xs " +
        (red
          ? "text-red-700 dark:text-red-400"
          : "text-yellow-700 dark:text-yellow-400")
      }
    >
      <TriangleAlert size={14} />
      <span>
        {red ? "红色提醒" : "黄色提醒"} · 连续 {p.streak} 个月
      </span>
      {!p.submitted && <span>截至 {p.until}</span>}
    </span>
  );
}

function ConfirmationStatus({ person: p }: { person: Student }) {
  const color = p.submitted
    ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
    : p.overdue
      ? "bg-destructive/10 text-destructive"
      : p.status === "部分更新"
        ? "bg-blue-500/10 text-blue-700 dark:text-blue-400"
        : "bg-amber-500/10 text-amber-700 dark:text-amber-400";
  return (
    <div>
      <span
        className={
          "inline-flex rounded-md px-2 py-1 text-xs font-medium " + color
        }
      >
        {p.status}
        {p.late ? " · 补交" : p.overdue ? " · 逾期" : ""}
      </span>
      <FollowUp person={p} />
    </div>
  );
}

function StudentDetail({ person: p }: { person: Student }) {
  return (
    <div className="divide-y text-sm">
      <div className="pb-3">
        <ConfirmationStatus person={p} />
        {p.level && (
          <p className="mt-2">
            {p.since} 至 {p.until}{" "}
            既无进行中成果也无新增成果，建议了解研究安排。
          </p>
        )}
      </div>
      <div className="py-3">
        <h3 className="font-semibold">已有成果 · {p.works.length} 项</h3>
        {p.works.length ? (
          <WorkList items={p.works} />
        ) : (
          <p className="mt-2 text-muted-foreground">
            本月没有需要核对的进行中成果。
          </p>
        )}
      </div>
      <div className="py-3">
        <h3 className="font-semibold">本月新增</h3>
        <WorkList items={p.added} />
        {!p.submitted ? (
          <p className="mt-2 text-muted-foreground">尚未提交确认</p>
        ) : (
          !p.added.length && <p className="mt-2">已确认无新增</p>
        )}
      </div>
      <div className="py-3">
        <h3 className="font-semibold">近三个月</h3>
        {p.history.map((h) => (
          <div key={h.month} className="flex justify-between mt-2">
            <span>{h.month}</span>
            {h.status}
          </div>
        ))}
      </div>
    </div>
  );
}

function TeacherView({ page, busy, write }: Controls & { page: Page }) {
  const [tab, setTab] = useState<Filter>("全部"),
    [detail, setDetail] = useState<Student>();
  const [query, setQuery] = useState(""),
    [group, setGroup] = useState(""),
    [recipients, setRecipients] = useState<Student[]>([]);
  const current = page.month === page.current;
  const groups = [...new Set(page.rows.map((p) => p.group || "未分组"))];
  const members = page.rows.filter(
    (p) =>
      (!group || (p.group || "未分组") === group) &&
      p.name.includes(query.trim()),
  );
  const matches = (p: Student, key: Filter) =>
    key === "全部" ||
    (key === "需关注"
      ? !!p.level
      : key === "已确认"
        ? !!p.submitted
        : p.status === key);
  const count = (key: Filter) => members.filter((p) => matches(p, key)).length;
  const ok = count("已确认"),
    total = members.length,
    rate = total ? Math.round((ok * 100) / total) : 0;
  const shown = members.filter((p) => matches(p, tab));
  const pending = shown.filter((p) => !p.submitted && !p.reminded);
  const stats = [
    {
      label: "已确认",
      icon: <CheckCircle2 size={16} className="text-emerald-600" />,
      note:
        "有新增的 " +
        members.filter((p) => p.submitted && p.added.length).length +
        " 人",
    },
    {
      label: "部分更新",
      icon: (
        <Clock3
          size={16}
          className={current ? "text-blue-600" : "text-destructive"}
        />
      ),
      note: "待完成确认",
    },
    {
      label: "未确认",
      icon: (
        <CircleDashed
          size={16}
          className={current ? "text-amber-600" : "text-destructive"}
        />
      ),
      note: "尚未填写",
    },
  ] as const;
  return (
    <div className="space-y-4 text-sm">
      <Panel className="grid grid-cols-2 gap-3 p-4 md:grid-cols-4">
        <div className="flex flex-wrap items-center gap-2">
          <div
            className="rounded-full p-1.5"
            style={{
              background:
                "conic-gradient(var(--primary) " + rate + "%, var(--muted) 0)",
            }}
          >
            <div className="grid place-items-center size-14 rounded-full bg-card font-semibold text-base">
              {total ? rate + "%" : "—"}
            </div>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">确认率</p>
            <strong>
              {ok} / {total} 人
            </strong>
          </div>
        </div>
        {stats.map((s) => (
          <button
            key={s.label}
            className="rounded-lg p-2 text-left hover:bg-muted aria-pressed:bg-muted"
            aria-pressed={tab === s.label}
            onClick={() => setTab(s.label)}
          >
            <span className="flex items-center gap-1.5 text-muted-foreground">
              {s.icon}
              {s.label}
            </span>
            <strong className="block text-2xl my-1">
              {count(s.label)}{" "}
              <small className="text-xs font-normal text-muted-foreground">
                人
              </small>
            </strong>
            <span className="text-xs text-muted-foreground">{s.note}</span>
          </button>
        ))}
      </Panel>
      <div className="flex flex-wrap gap-x-3 border-b">
        {filters.map((key) => (
          <button
            className="border-b-2 border-transparent py-2 font-medium text-muted-foreground aria-pressed:text-primary aria-pressed:border-primary"
            key={key}
            onClick={() => setTab(key)}
            aria-pressed={tab === key}
          >
            {key} <span className="text-xs">{count(key)}</span>
          </button>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <Input
          className="min-w-0 w-full sm:w-52"
          placeholder="搜索学生姓名"
          aria-label="搜索学生姓名"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Choice
          label="筛选小组"
          className="sm:w-40"
          placeholder="全部小组"
          options={groups}
          value={group}
          onChange={setGroup}
        />
        {current && (
          <Button
            className="sm:ml-auto"
            disabled={!pending.length || busy}
            onClick={() => setRecipients(pending)}
          >
            <Bell />
            一键催办（{pending.length}）
          </Button>
        )}
      </div>
      <Panel className="divide-y overflow-hidden !p-0">
        <div className="hidden xl:grid grid-cols-[1.5fr_1fr_1fr_1.45fr_auto] gap-3 bg-muted/60 py-3 px-4 text-xs text-muted-foreground">
          <span>成员 / 小组</span>
          <span>已有成果核对</span>
          <span>本月新增</span>
          <span>确认状态</span>
          <span className="w-16 text-center">操作</span>
        </div>
        {!shown.length && (
          <p className="p-8 text-center text-muted-foreground">
            {total ? "没有匹配的成员" : "本月暂无应确认的学生"}
          </p>
        )}
        {shown.map((p) => (
          <div
            key={p.id}
            className="grid grid-cols-2 items-center gap-3 p-4 wrap-anywhere xl:grid-cols-[1.5fr_1fr_1fr_1.45fr_auto]"
          >
            <div className="flex gap-2 items-center">
              <span className="user-avatar shrink-0">{p.name.slice(0, 1)}</span>
              <div>
                <strong>{p.name}</strong>
                <p className="text-xs text-muted-foreground">
                  {p.group || "未分组"}
                </p>
              </div>
            </div>
            <div>
              <span className="block text-xs text-muted-foreground xl:hidden">
                已有成果
              </span>
              {p.works.length
                ? updatedCount(p) + " / " + p.works.length + " 项"
                : "无待更新项"}
            </div>
            <div>
              <span className="block text-xs text-muted-foreground xl:hidden">
                本月新增
              </span>
              {p.added.length || p.submitted
                ? p.added.length + " 项"
                : "待确认"}
            </div>
            <div className="col-start-2 row-start-1 xl:col-auto xl:row-auto">
              <ConfirmationStatus person={p} />
            </div>
            <Button
              variant="ghost"
              size="sm"
              className="col-span-2 xl:col-auto text-primary xl:w-16"
              aria-label={p.name + "详情"}
              onClick={() => setDetail(p)}
            >
              详情
              <ChevronRight />
            </Button>
          </div>
        ))}
      </Panel>
      <p className="text-xs text-muted-foreground">
        连续 3 至 4 个月既无进行中成果也无新增成果标黄，连续 5
        个月及以上标红。仅供老师跟进。
      </p>
      {detail && (
        <Modal
          open
          onOpenChange={(open) => {
            if (!open) setDetail(undefined);
          }}
          title={detail.name}
          description={page.month + " · " + (detail.group || "未分组")}
        >
          <StudentDetail person={detail} />
          {current &&
            !detail.submitted &&
            (detail.reminded ? (
              <p>已催办</p>
            ) : (
              <Button
                disabled={busy}
                onClick={() => {
                  setRecipients([detail]);
                  setDetail(undefined);
                }}
              >
                催办
              </Button>
            ))}
        </Modal>
      )}
      {recipients.length > 0 && (
        <Modal
          open
          title={"确认催办 " + recipients.length + " 位学生"}
          description="仅向仍未确认且尚未催办的学生发送站内提醒。"
          onOpenChange={(open) => {
            if (!open && !busy) setRecipients([]);
          }}
        >
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (
                await write({
                  action: "remind",
                  ids: recipients.map((p) => p.id),
                })
              )
                setRecipients([]);
            }}
          >
            <ul className="space-y-2 mb-4">
              {recipients.map((p) => (
                <li
                  key={p.id}
                  className="flex justify-between gap-2 wrap-anywhere"
                >
                  <b>{p.name}</b>
                  <span>{p.group || "未分组"}</span>
                </li>
              ))}
            </ul>
            <SaveFooter
              busy={busy}
              cancel={() => setRecipients([])}
              label="确认催办"
            />
          </form>
        </Modal>
      )}
    </div>
  );
}
