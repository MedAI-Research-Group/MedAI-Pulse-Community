import { useEffect, useRef, useState } from "react";
import { del, get, set } from "idb-keyval";
import type { Attachment, Entity, ReportTask } from "./types";

export type EditableTask = ReportTask & { key: string; files: File[] };
export type ComputeLine = {
  nextAfter?: string;
  loadedPages?: number;
  key: string;
  text: string;
  included: boolean;
  edited?: boolean;
};
export type ReportFields = {
  compute?: ComputeLine[];
  tasks: EditableTask[];
  plans: Entity[];
  summary: string;
  blocker: string;
  attachments: Attachment[];
  files: File[];
};

type StoredDraft = { version: string; fields: ReportFields };
const saveFailed = "草稿未能保存到本浏览器，请先备份填写内容再离开。";

export async function readReportDraft(
  workspace: string,
  userId: string,
  source: Entity,
  reportId?: string,
) {
  const key = JSON.stringify([
    "weekly-report-v1",
    workspace,
    userId,
    source.week_start,
    reportId,
  ]);
  // Compare only the server fields the editor can change. Feedback and the
  // current submission window must always come from the latest response.
  const version = JSON.stringify([
    source.source_version,
    source.task_progress,
    source.next_tasks,
    source.next,
    source.summary,
    source.blocker,
    source.attachments,
  ]);
  let saved: StoredDraft | undefined;
  try {
    saved = await get<StoredDraft>(key);
  } catch {
    return {
      key,
      version,
      message: "无法读取本地草稿，请检查浏览器存储设置。",
    };
  }
  if (saved && saved.version !== version)
    return {
      key,
      version,
      message: "周报内容或上期任务已更新，未自动套用旧草稿。",
    };
  return {
    key,
    version,
    fields: saved?.fields,
    message: saved ? "已恢复本浏览器的草稿" : "草稿将自动保存在本浏览器",
  };
}

type DraftInfo = Awaited<ReturnType<typeof readReportDraft>>;

export function useReportDraft() {
  const [message, setMessage] = useState("");
  const [fields, setFields] = useState<ReportFields>({
    tasks: [],
    plans: [],
    attachments: [],
    files: [],
    summary: "",
    blocker: "",
  });
  const active = useRef<DraftInfo | null>(null);
  const pending = useRef<(() => Promise<boolean>) | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const lastWrite = useRef(Promise.resolve(true));
  const sequence = useRef(0);

  function flush() {
    window.clearTimeout(timer.current);
    if (pending.current) {
      lastWrite.current = pending.current();
      pending.current = null;
    }
    return lastWrite.current;
  }

  useEffect(() => {
    const hide = () => {
      if (document.hidden) flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", hide);
      flush();
    };
  }, []);

  function initialize(info: DraftInfo, initial: ReportFields) {
    flush();
    lastWrite.current = Promise.resolve(true);
    sequence.current++;
    active.current = info;
    setFields(info.fields ?? initial);
    setMessage(info.message);
  }

  function change(patch: Partial<ReportFields>) {
    const info = active.current;
    if (!info) return;
    const next = { ...fields, ...patch };
    setFields(next);
    setMessage("正在保存草稿…");
    const current = ++sequence.current;
    pending.current = async () => {
      try {
        await set(info.key, { version: info.version, fields: next });
        if (sequence.current === current) setMessage("草稿已保存在本浏览器");
        return true;
      } catch {
        if (sequence.current === current) setMessage(saveFailed);
        return false;
      }
    };
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(flush, 350);
  }

  async function submitted() {
    const info = active.current;
    if (!info) return;
    sequence.current++;
    window.clearTimeout(timer.current);
    pending.current = null;
    active.current = null;
    setMessage("");
    await del(info.key);
  }

  return { fields, message, initialize, change, flush, submitted };
}
