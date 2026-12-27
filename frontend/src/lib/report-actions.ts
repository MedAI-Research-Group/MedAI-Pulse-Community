import type { Report } from "./types";

export function hasUnreadReply(report: Report) {
  return !!report.student_reply && report.teacher_seen_reply === false;
}

export function needsTeacherAction(report: Report) {
  return report.status === "待批阅" || hasUnreadReply(report);
}

export const reportActionLabels = {
  reply: "查看回复",
  resubmission: "重新批阅",
  review: "去批阅",
};

export function teacherReportAction(report: Report) {
  if (hasUnreadReply(report)) return reportActionLabels.reply;
  if (report.status === "待批阅")
    return report.resubmitted_at
      ? reportActionLabels.resubmission
      : reportActionLabels.review;
  return "查看详情";
}
