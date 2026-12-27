import { useState } from "react";
import type { Report, ReportingWindow } from "@/lib/types";
import {
  Users,
  ClipboardCheck,
  FolderKanban,
  GraduationCap,
  ArrowUpRight,
  Plus,
  ArrowRight,
  CalendarDays,
  Bell,
  Clock3,
  CheckCheck,
} from "lucide-react";
import {
  BarChart,
  Bar,
  CartesianGrid,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import { useWorkspace } from "@/lib/workspace";
import { hasUnreadReply, needsTeacherAction } from "@/lib/report-actions";
import { dateTime } from "@/lib/api";
import {
  Button,
  Choice,
  Empty,
  Heading,
  Modal,
  Panel,
  Stat,
  Status,
} from "@/components/shared";

type ReportingPeriod = Pick<
  ReportingWindow,
  "week_start" | "report_year" | "week" | "closes_at"
>;
type ReportingStudent = {
  id: number;
  name: string;
  group: string;
  since: string | null;
};

function submissionCounts(
  period: ReportingPeriod,
  roster: ReportingStudent[],
  reports: Report[],
  group = "",
) {
  const submitted = new Set(
    reports
      .filter((r) => r.week_start === period.week_start)
      .map((r) => r._member_user_id ?? r.owner_id),
  );
  const expected = roster.filter(
    (student) =>
      (!group || (student.group || "未分组") === group) &&
      (submitted.has(student.id) ||
        !student.since ||
        Date.parse(student.since) <= Date.parse(period.closes_at)),
  );
  const missing = expected.filter((student) => !submitted.has(student.id));
  return {
    missing,
    expected: expected.length,
    submitted: expected.length - missing.length,
  };
}

function MissingReports({
  periods,
  roster,
  reports,
}: {
  periods: ReportingPeriod[];
  roster: ReportingStudent[];
  reports: Report[];
}) {
  const [open, setOpen] = useState(false);
  const [week, setWeek] = useState("");
  const [group, setGroup] = useState("");
  const current = periods[0];
  if (!current)
    return (
      <Stat
        label="本周未提交周报"
        value="—"
        note="尚未开放提交"
        icon={<ClipboardCheck />}
      />
    );
  const total = submissionCounts(current, roster, reports);
  const period = periods.find((item) => item.week_start === week) || current;
  const result = submissionCounts(period, roster, reports, group);
  const groups = [...new Set(roster.map((s) => s.group || "未分组"))].sort(
    (a, b) => a.localeCompare(b, "zh-CN"),
  );
  return (
    <>
      <button
        type="button"
        className="stat-card missing-reports text-left"
        aria-haspopup="dialog"
        onClick={() => {
          setWeek(current.week_start);
          setGroup("");
          setOpen(true);
        }}
      >
        <div>
          <span>本周未提交周报</span>
          <ArrowUpRight />
        </div>
        <strong>
          {total.missing.length}{" "}
          <span className="text-xs font-normal text-muted-foreground">人</span>
        </strong>
        <small>
          第 {current.week} 周 · 应交 {total.expected} · 已交 {total.submitted}
        </small>
      </button>
      <Modal
        open={open}
        onOpenChange={setOpen}
        title="未提交周报名单"
        description="按当前在岗且已启用的学生账号统计。已提交后被要求修改的学生计为已交。"
      >
        <div className="grid gap-2 sm:grid-cols-[3fr_2fr]">
          <Choice
            label="周报周次"
            allowEmpty={false}
            value={period.week_start}
            onChange={setWeek}
            options={periods.map((p) => ({
              value: p.week_start,
              label: `${p.report_year} 年第 ${p.week} 周 · ${p.week_start} 起`,
            }))}
          />
          <Choice
            label="所属小组"
            placeholder="全部小组"
            value={group}
            onChange={setGroup}
            options={groups}
          />
        </div>
        <div className="flex flex-wrap gap-4 text-sm" role="status">
          <span>应交 {result.expected} 人</span>
          <span>已交 {result.submitted} 人</span>
          <strong className="font-medium">
            未交 {result.missing.length} 人
          </strong>
        </div>
        {result.missing.length ? (
          <div className="max-h-[45vh] overflow-auto rounded-lg border">
            <table className="w-full text-left text-sm">
              <thead className="sticky top-0 bg-muted text-xs text-muted-foreground">
                <tr>
                  <th className="p-3">姓名</th>
                  <th>所属小组</th>
                  <th className="pr-3 text-right">状态</th>
                </tr>
              </thead>
              <tbody>
                {result.missing.map((student) => (
                  <tr className="border-t" key={student.id}>
                    <td className="p-3">{student.name}</td>
                    <td>{student.group || "未分组"}</td>
                    <td className="pr-3 text-right">
                      <span className="status status-amber">未提交</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="rounded-lg bg-muted p-5 text-center text-sm">
            {result.expected ? "本期周报已全部提交" : "本期没有应交学生"}
          </p>
        )}
      </Modal>
    </>
  );
}

export function Dashboard() {
  const { state, user, workbench, go } = useWorkspace();
  if (!state || !user) return null;
  const stats = state.dashboard_stats || {},
    reports = state.reports || [],
    teacher = user.role === "teacher",
    reviewed = reports.filter((r) => r.status === "已批阅").length,
    counts = workbench.counts || {},
    projects = state.projects.filter((p) => p.status === "进行中"),
    schedule = state.report_schedule;
  const undatedOutputs = state.outputs.filter(
    (o) => !String(o.year ?? "").trim(),
  ).length;
  const events = state.events
    .filter(
      (e) =>
        !["已完成", "已取消", "待确认", "已过期", "已预约"].includes(
          e.status,
        ) &&
        e.date >=
          new Intl.DateTimeFormat("sv-SE", {
            timeZone: "Asia/Shanghai",
          }).format(new Date()),
    )
    .sort((a, b) => String(a.date).localeCompare(String(b.date)))
    .slice(0, 3);
  const items = (workbench.items || []).filter((i: any) => i.mine).slice(0, 4);
  return (
    <>
      <div className="heading-kicker">
        <CalendarDays size={13} />
        {new Intl.DateTimeFormat("zh-CN", {
          timeZone: "Asia/Shanghai",
          year: "numeric",
          month: "long",
          day: "numeric",
          weekday: "long",
        }).format(new Date())}
      </div>
      <Heading
        title={teacher ? "研究工作总览" : `${user.name}的研究工作台`}
        description={
          teacher
            ? "聚焦当前进展，及时处理需要你关注的事项。"
            : "每一项计划、每一次进展，都在这里有迹可循。"
        }
        actions={
          <Button onClick={() => go(teacher ? "workbench" : "report-editor")}>
            <Plus />
            {teacher ? "处理我的待办" : "填写本周周报"}
          </Button>
        }
      />
      <div className="mb-6 flex items-center gap-1 rounded-md bg-muted/70 p-1 w-fit">
        <Button
          variant="secondary"
          size="sm"
          className="bg-background shadow-sm"
        >
          工作概览
        </Button>
        <Button variant="ghost" size="sm" onClick={() => go("workbench")}>
          我的待办{" "}
          <span className="ml-1 text-muted-foreground">{counts.mine || 0}</span>
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() =>
            go(
              "outputs",
              teacher ? undefined : { outputResponsible: user.name },
            )
          }
        >
          科研成果{" "}
          {!teacher && (
            <span className="ml-1 text-muted-foreground">
              {
                state.outputs.filter(
                  (output) => output.responsible === user.name,
                ).length
              }
            </span>
          )}
        </Button>
      </div>
      <div className={teacher ? "stat-grid teacher-stats" : "stat-grid"}>
        <Stat
          label={teacher ? "课题组成员" : "已提交周报"}
          value={teacher ? state.members.length : reports.length}
          note={
            teacher
              ? `${state.members.filter((m) => m.status === "在岗").length} 位成员在岗`
              : `${reviewed} 份已获得导师反馈`
          }
          icon={teacher ? <Users /> : <ClipboardCheck />}
        />
        <Stat
          label={teacher ? "待处理周报" : "需要修改"}
          value={
            teacher
              ? reports.filter(needsTeacherAction).length
              : reports.filter((r) => r.revision_requested).length
          }
          note={
            teacher
              ? `待批阅 ${reports.filter((r) => r.status === "待批阅").length} · 未读回复 ${reports.filter(hasUnreadReply).length}`
              : "及时跟进导师的反馈意见"
          }
          icon={<ClipboardCheck />}
        />
        {teacher && (
          <MissingReports
            periods={stats.report_periods ?? []}
            roster={stats.report_roster ?? []}
            reports={reports}
          />
        )}
        <Stat
          label="进行中项目"
          value={stats.projects?.["进行中"] || 0}
          note={`已完成 ${stats.projects?.["已完成"] || 0} · 已暂停 ${stats.projects?.["已暂停"] || 0}`}
          icon={<FolderKanban />}
        />
        <Stat
          label="研究成果"
          value={state.outputs.length}
          note={`${stats.outputs_this_year || 0} 项 ${stats.year} 年度成果${undatedOutputs > 0 ? ` · ${undatedOutputs} 项未填年份` : ""}`}
          icon={<GraduationCap />}
        />
      </div>
      <div className="dashboard-action-bar">
        <div className="flex items-center gap-3">
          <span className="flex size-9 items-center justify-center rounded-lg border bg-background">
            <Bell size={17} />
          </span>
          <div>
            <strong>
              {counts.overdue
                ? `${counts.overdue} 项逾期待办需要关注`
                : teacher
                  ? "让研究协作持续向前"
                  : "本周汇报安排"}
            </strong>
            <p>
              {teacher ? (
                `${counts.mine || 0} 项待处理 · ${counts.soon || 0} 项近期截止`
              ) : schedule.paused ? (
                <>
                  <Status value="提交已暂停" />
                  {schedule.pause_note && (
                    <span className="ml-2 break-words">
                      {schedule.pause_note}
                    </span>
                  )}
                </>
              ) : (
                `第 ${schedule.week} 周 · ${dateTime(schedule.opens_at)} 至 ${dateTime(schedule.closes_at)}`
              )}
            </p>
          </div>
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => go(teacher ? "workbench" : "reports")}
        >
          查看详情
          <ArrowRight size={14} />
        </Button>
      </div>
      <div className="dashboard-grid">
        <Panel
          title="周报提交趋势"
          description="最近 8 个自然周 · 以实际提交时间统计"
          action={
            <span className="text-xs text-muted-foreground">
              已批阅 {reviewed} / {reports.length}
            </span>
          }
        >
          <div className="dashboard-chart">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={stats.weeks || []}
                margin={{ top: 12, right: 12, bottom: 0, left: -22 }}
              >
                <CartesianGrid
                  vertical={false}
                  stroke="var(--border)"
                  strokeDasharray="3 3"
                />
                <XAxis
                  dataKey="label"
                  axisLine={false}
                  tickLine={false}
                  tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
                  dy={9}
                />
                <YAxis
                  allowDecimals={false}
                  axisLine={false}
                  tickLine={false}
                  tick={{ fontSize: 10, fill: "var(--muted-foreground)" }}
                />
                <Tooltip
                  cursor={{ fill: "var(--accent)" }}
                  contentStyle={{
                    background: "var(--popover)",
                    borderColor: "var(--border)",
                    borderRadius: 8,
                    fontSize: 12,
                  }}
                  formatter={(n) => [`${n} 份`, "提交周报"]}
                />
                <Bar
                  dataKey="count"
                  fill="var(--primary)"
                  radius={[4, 4, 0, 0]}
                  maxBarSize={34}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Panel>
        <Panel
          title={teacher ? "最新周报" : "最近导师反馈"}
          description={
            teacher
              ? "从最新进展中发现需要支持的地方。"
              : "查看老师的建议，明确下一步行动。"
          }
          action={
            <Button variant="ghost" size="sm" onClick={() => go("reports")}>
              全部
              <ArrowUpRight size={14} />
            </Button>
          }
        >
          <div className="mini-list">
            {reports.slice(0, 4).map((r) => (
              <button key={r.id} onClick={() => go("reports", r)}>
                <span className="initial">{r.member.slice(0, 1)}</span>
                <div className="list-content">
                  <strong>
                    {r.member}
                    <span className="ml-2 font-normal text-muted-foreground">
                      第 {r.week} 周
                    </span>
                  </strong>
                  <small className="line-clamp-1">
                    {teacher
                      ? r.summary ||
                        r.task_progress?.map((t) => t.title).join("；") ||
                        "查看任务进展"
                      : r.comment || "导师尚未填写评语"}
                  </small>
                </div>
                <Status value={r.status} />
              </button>
            ))}
          </div>
          {!reports.length && (
            <Empty
              title="还没有周报"
              description="成员提交周报后，会在这里显示最新进展。"
            />
          )}
        </Panel>
        <Panel
          title="重点项目"
          description="跟进进行中的研究与下一里程碑。"
          action={
            <Button variant="ghost" size="sm" onClick={() => go("projects")}>
              查看全部
              <ArrowUpRight size={14} />
            </Button>
          }
        >
          <div className="mini-list">
            {projects.slice(0, 4).map((p) => (
              <button key={p.id} onClick={() => go("projects", p)}>
                <div className="list-content">
                  <strong>{p.name}</strong>
                  <small>
                    {p.owner || "未指定负责人"} ·{" "}
                    {p.milestone || "待明确下一里程碑"}
                  </small>
                  <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-primary transition-all"
                      style={{ width: Math.min(100, p.progress || 0) + "%" }}
                    />
                  </div>
                </div>
                <span className="text-xs font-semibold tabular-nums">
                  {p.progress || 0}%
                </span>
              </button>
            ))}
          </div>
          {!projects.length && <Empty title="暂无进行中的项目" />}
        </Panel>
        <Panel
          title="接下来要处理"
          description="优先关注与你相关的截止和协作事项。"
          action={
            <Button variant="ghost" size="sm" onClick={() => go("workbench")}>
              我的待办
              <ArrowUpRight size={14} />
            </Button>
          }
        >
          <div className="mini-list">
            {items.map((i: any) => (
              <button
                key={i.key}
                onClick={() =>
                  go(i.source === "events" ? "events" : "workbench", i)
                }
              >
                <span className="initial">
                  <Clock3 size={15} />
                </span>
                <div className="list-content">
                  <strong>{i.title}</strong>
                  <small>
                    {i.category} ·{" "}
                    {i.deadline
                      ? i.deadline.length > 10
                        ? dateTime(i.deadline)
                        : i.deadline
                      : "未设置截止日期"}
                  </small>
                </div>
                {i.overdue && <Status value="已逾期" />}
              </button>
            ))}
          </div>
          {!items.length && (
            <Empty
              title="暂时没有待处理事项"
              description="可以安心推进手头的研究，也可以新建个人计划。"
            />
          )}
          {events.length > 0 && (
            <div className="mt-5 border-t pt-4">
              <h3 className="text-xs font-medium">近期日程</h3>
              {events.map((e) => (
                <button
                  key={e.id}
                  className="mt-3 flex w-full items-center justify-between text-left text-xs"
                  onClick={() => go("events", e)}
                >
                  <span>{e.title}</span>
                  <span className="text-muted-foreground">
                    {e.date} {e.time}
                  </span>
                </button>
              ))}
            </div>
          )}
        </Panel>
      </div>
    </>
  );
}
