import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { api, captureWorkspace, dateTime } from "@/lib/api";
import { useWorkspace } from "@/lib/workspace";
import { refreshAfterWrite } from "@/lib/refresh-after-write";
import type { Entity } from "@/lib/types";
import {
  Button,
  Confirm,
  Field,
  Input,
  Label,
  Modal,
  SaveFooter,
} from "@/components/shared";

const day = 86400000;
function beijing(millis: number) {
  return Number.isFinite(millis)
    ? new Date(millis + 8 * 3600000).toISOString().slice(0, 19)
    : "";
}

export function SubmissionDetails({
  link,
}: {
  link?: { official?: string; website?: string };
}) {
  if (!link) return null;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs leading-6">
      <span>会议截止 · {dateTime(link.official)}（北京时间）</span>
      {link.website && /^https?:\/\//i.test(link.website) && (
        <a
          className="text-blue-600 underline-offset-4 hover:underline"
          href={link.website}
          target="_blank"
          rel="noreferrer"
        >
          会议官网 ↗
        </a>
      )}
    </div>
  );
}

type SubmissionProps = {
  watch: Entity;
  tasks: Entity[];
  now: number;
  onClose: () => void;
};

export function SubmissionDialog({
  watch,
  tasks,
  now,
  onClose,
}: SubmissionProps) {
  const { state, refresh } = useWorkspace();
  const event = watch.event;
  const official = Date.parse(event.deadline);
  const open = official > now;
  const [due, setDue] = useState(() =>
    beijing(official - (official - now > 7 * day ? 7 * day : 0)),
  );
  const [selected, setSelected] = useState<number[]>([]);
  const [note, setNote] = useState("");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [cancel, setCancel] = useState<Entity>();
  const accounts = state?.accounts || [];
  const pending = new Set(
    tasks.filter((t) => !t.completed).map((t) => Number(t.owner_id)),
  );
  const students = accounts.filter(
    (a) => a.role === "student" && a.active && !pending.has(Number(a.id)),
  );
  const options = students.filter((a) =>
    (a.name + " " + a.username)
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  const dueTime = Date.parse(due + "+08:00");
  const valid = now < dueTime && dueTime <= official;
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid || !selected.length || busy) return;
    const scope = captureWorkspace();
    setBusy(true);
    setError("");
    try {
      await api(
        "/conferences/assign",
        {
          watch_id: watch.id,
          expected_event_id: watch.event_id || "",
          expected_deadline: event.deadline,
          expected_title: event.title,
          assignee_ids: selected,
          due: due + "+08:00",
          note,
        },
        "POST",
        scope,
      );
      if (!scope.isCurrent()) return;
      toast.success(`已为 ${selected.length} 名学生创建投稿待办`);
      onClose();
      void refreshAfterWrite(refresh);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Modal
        open
        onOpenChange={(v) => !v && !busy && onClose()}
        title={open ? "指派投稿" : "投稿进度"}
        description={[event.title, event.year, event.label, event.round_label]
          .filter(Boolean)
          .join(" · ")}
      >
        <div className="rounded-lg bg-muted/60 px-3 py-2">
          <SubmissionDetails
            link={{ official: event.deadline, website: event.website }}
          />
        </div>
        {tasks.length > 0 && (
          <section className="mt-4 space-y-2">
            <h3 className="text-sm font-semibold">
              我指派的投稿 · 已完成 {tasks.filter((t) => t.completed).length}/
              {tasks.length}
            </h3>
            <div className="max-h-44 divide-y overflow-y-auto">
              {tasks.map((t) => {
                const account = accounts.find(
                  (a) => String(a.id) === String(t.owner_id),
                );
                const late = Date.parse(t.submission.due) < now;
                return (
                  <div
                    key={t.id}
                    className="flex flex-wrap items-center gap-2 py-2 text-sm"
                  >
                    <div className="min-w-0 flex-1 break-words">
                      <strong>{account?.name || t.owner}</strong>
                      {account && (
                        <span className="ml-1 text-xs text-muted-foreground">
                          {account.username}
                        </span>
                      )}
                      <p className="text-xs text-muted-foreground">
                        内部截稿 {dateTime(t.submission.due)}
                      </p>
                      {t.note && <p className="text-xs">{t.note}</p>}
                    </div>
                    <span
                      className={
                        t.completed
                          ? "text-emerald-700"
                          : late
                            ? "text-destructive"
                            : "text-muted-foreground"
                      }
                    >
                      {t.completed ? "已完成" : late ? "已逾期" : "待完成"}
                    </span>
                    {!t.completed && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setCancel(t)}
                      >
                        撤回
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}
        {open && (
          <form className="mt-4 space-y-4" onSubmit={submit}>
            <fieldset className="min-w-0 space-y-2">
              <legend className="text-sm font-medium">
                选择学生 · 已选 {selected.length} 人
              </legend>
              {students.length > 6 && (
                <Input
                  aria-label="搜索学生"
                  placeholder="搜索姓名或账号"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              )}
              <div className="max-h-44 divide-y overflow-auto rounded-lg border">
                {options.map((a) => {
                  const id = Number(a.id);
                  return (
                    <label
                      key={id}
                      className="flex cursor-pointer items-center gap-3 px-3 py-2.5 text-sm hover:bg-muted/50"
                    >
                      <input
                        type="checkbox"
                        className="size-4 shrink-0 accent-primary"
                        checked={selected.includes(id)}
                        onChange={(e) =>
                          setSelected(
                            e.target.checked
                              ? [...selected, id]
                              : selected.filter((uid) => uid !== id),
                          )
                        }
                      />
                      <span className="break-all">
                        {a.name}{" "}
                        <span className="text-xs text-muted-foreground">
                          {a.username}
                        </span>
                      </span>
                    </label>
                  );
                })}
                {!options.length && (
                  <p className="p-3 text-sm text-muted-foreground">
                    {students.length
                      ? "没有匹配的学生"
                      : "暂无可指派的学生，已有待办的学生无需重复指派。"}
                  </p>
                )}
              </div>
              <p className="text-xs leading-5 text-muted-foreground">
                仅所选学生收到待办。会议可见范围保持不变，会议备注不会随待办发送。
              </p>
            </fieldset>
            <div className="space-y-2">
              <Label htmlFor="submission-due">内部截稿时间（北京时间）</Label>
              <Input
                id="submission-due"
                type="datetime-local"
                required
                step="1"
                max={beijing(official)}
                value={due}
                onChange={(e) => setDue(e.target.value)}
              />
              <div className="flex flex-wrap gap-2">
                {[7, 3, 1, 0].map((d) => (
                  <Button
                    key={d}
                    type="button"
                    size="sm"
                    variant={
                      dueTime === official - d * day ? "secondary" : "outline"
                    }
                    disabled={official - d * day <= now}
                    onClick={() => setDue(beijing(official - d * day))}
                  >
                    {d ? `提前 ${d} 天` : "与会议同时截止"}
                  </Button>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">
                会议截止时间调整后，未完成的待办将保持相同的提前量。
              </p>
              {!valid && (
                <p role="alert" className="form-error">
                  请选择当前时间之后、会议截止时间以内的时间。
                </p>
              )}
            </div>
            <Field
              field={{
                key: "note",
                label: "投稿要求（选填）",
                type: "textarea",
              }}
              value={note}
              onChange={setNote}
            />
            {error && (
              <p role="alert" className="form-error">
                {error}
              </p>
            )}
            <SaveFooter
              busy={busy}
              disabled={!valid || !selected.length}
              cancel={onClose}
              label="确认指派"
            />
          </form>
        )}
      </Modal>
      <Confirm
        open={!!cancel}
        onOpenChange={(v) => !v && setCancel(undefined)}
        title="撤回这项投稿待办？"
        description={`将从 ${cancel?.owner || ""} 的待办中移除这项任务，其他学生不受影响。`}
        confirmLabel="撤回待办"
        onConfirm={async () => {
          await api("/records/todos/" + cancel!.id, {}, "DELETE");
          setCancel(undefined);
          toast.success("投稿待办已撤回");
          await refreshAfterWrite(refresh);
        }}
      />
    </>
  );
}
