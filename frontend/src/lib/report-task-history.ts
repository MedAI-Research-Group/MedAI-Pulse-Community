import type { Report, ReportTask } from "./types";

const weekMs = 7 * 86400000;

function startOfWeek(value: string) {
  const time = Date.parse(value);
  const day = new Date(time);
  return day.getUTCDay() === 1 && day.toISOString().slice(0, 10) === value
    ? time
    : NaN;
}

export type TaskWeek = {
  report: Report;
  weeksAgo: number;
  // A task may first appear in next week's plan, before it has a progress value.
  task?: ReportTask;
  planTitle?: string;
};

export function taskHistories(current: Report, reports: Report[]) {
  const histories = new Map<string, TaskWeek[]>();
  const owner = current.owner_id ?? current._member_user_id;
  const start = startOfWeek(current.week_start);
  if (owner == null || !Number.isFinite(start)) return histories;

  const carried = (current.task_progress || []).filter(
    (task) => task.id && task.source !== "本周新增" && task.origin_report_id,
  );
  if (!carried.length) return histories;
  const ids = new Set(carried.map((task) => task.id));
  const earlier = reports
    .filter(
      (r) =>
        (r.owner_id ?? r._member_user_id) === owner &&
        r.id !== current.id &&
        startOfWeek(r.week_start) < start,
    )
    .sort((a, b) => a.week_start.localeCompare(b.week_start));

  for (const report of earlier) {
    const weeksAgo = (start - startOfWeek(report.week_start)) / weekMs;
    const progress = new Map(report.task_progress?.map((t) => [t.id, t]));
    const planned = new Map(report.next_tasks?.map((t) => [t.id, t.title]));
    for (const id of ids) {
      const task = progress.get(id);
      if (!task && !planned.has(id)) continue;
      if (!histories.has(id)) histories.set(id, []);
      histories
        .get(id)!
        .push({ report, weeksAgo, task, planTitle: planned.get(id) });
    }
  }
  for (const task of carried) {
    const weeks = histories.get(task.id);
    // Missing or conflicting origins must not turn into a guessed age.
    if (!weeks || weeks[0].report.id !== task.origin_report_id) {
      histories.delete(task.id);
      continue;
    }
    weeks.push({ report: current, weeksAgo: 0, task });
  }
  return histories;
}
