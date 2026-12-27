import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, captureWorkspace } from "@/lib/api";
import type { ComputeLine } from "@/lib/report-draft";
import { Button } from "@/components/ui/button";

type Summary = {
  next_after?: string;
  card_hours: number;
  runs: { id: string; status: string }[];
};

export function withCompute(summary: string, lines: ComputeLine[] = []) {
  const preview = lines
    .filter((line) => line.included)
    .map((line) => line.text.trim())
    .filter(Boolean)
    .join("\n");
  return [summary, preview].filter(Boolean).join("\n\n");
}

function merge(
  data: Summary,
  summary: string,
  loadedPages: number,
  lines: ComputeLine[] = [],
  after?: string,
) {
  const previous = new Map(lines.map((line) => [line.key, line]));
  const rows = new Map<string, string>();
  if (data.card_hours || data.runs.length || (after && previous.has("usage")))
    rows.set("usage", `本周用量 · ${data.card_hours.toFixed(2)} 卡时`);
  // Appending keeps earlier pages. Refresh replaces the entire loaded range,
  // retaining hand-written text even when its source run has been deleted.
  if (after)
    for (const line of lines)
      if (line.key !== "usage") rows.set(line.key, line.text);
  for (const run of data.runs)
    rows.set(run.id, `训练 #${run.id} · ${run.status}`);
  for (const line of lines)
    if (line.edited && !rows.has(line.key)) rows.set(line.key, line.text);
  const merged: ComputeLine[] = Array.from(rows, ([key, text]) => {
    const old = previous.get(key);
    const row = old?.edited
      ? old
      : { key, text, included: old?.included ?? true };
    return key === "usage"
      ? { ...row, nextAfter: data.next_after, loadedPages }
      : row;
  });
  // Keep reviewed choices. Fit new lines into the existing report limit.
  let size = Array.from(withCompute(summary, merged)).length;
  for (let i = merged.length - 1; size > 6000 && i >= 0; i--) {
    const row = merged[i];
    if (!previous.has(row.key)) {
      row.included = false;
      size -= Array.from(row.text).length + 1;
    }
  }
  return merged;
}

type Props = {
  week: string;
  summary: string;
  lines?: ComputeLine[];
  change: (lines: ComputeLine[]) => void;
  busy: boolean;
};

export function WeeklyCompute(props: Props) {
  const { week, lines, change, busy } = props;
  const latest = useRef(props);
  useLayoutEffect(() => {
    latest.current = props;
  });
  const [request, setRequest] = useState<{ after?: string }>();
  const next = lines?.find((line) => line.key === "usage")?.nextAfter;
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    // Restored drafts keep the reviewed selection until an explicit refresh.
    if (!request && latest.current.lines) return;
    const scope = captureWorkspace();
    let live = true;
    setLoading(true);
    setFailed(false);
    async function load() {
      const saved = latest.current.lines ?? [];
      const usage = saved.find((line) => line.key === "usage");
      // Drafts saved before page counts were recorded used 500 runs per page.
      const previousPages =
        usage?.loadedPages ?? Math.max(1, Math.ceil((saved.length - 1) / 500));
      const limit = request?.after ? 1 : previousPages;
      let after = request?.after;
      const runs: Summary["runs"] = [];
      for (let page = 1; page <= limit; page++) {
        const data = await api<Summary>(
          "/reports/compute-weekly?week_start=" +
            encodeURIComponent(week) +
            (after ? "&after=" + after : ""),
          undefined,
          "GET",
          scope,
        );
        const current = latest.current;
        if (!live || !scope.isCurrent() || current.busy) return;
        runs.push(...data.runs);
        after = data.next_after;
        if (!after || page === limit) {
          // Commit once so a failed later page leaves the whole draft retryable.
          const loadedPages = request?.after ? previousPages + 1 : page;
          current.change(
            merge(
              { ...data, runs },
              current.summary,
              loadedPages,
              current.lines,
              request?.after,
            ),
          );
          return;
        }
      }
    }
    load()
      .catch(() => {
        if (live) setFailed(true);
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [week, request]);
  function update(key: string, patch: Partial<ComputeLine>) {
    change(
      (lines ?? []).map((row) =>
        row.key === key ? { ...row, ...patch } : row,
      ),
    );
  }
  return (
    <fieldset className="col-span-full min-w-0 space-y-2" disabled={busy}>
      <legend>本周算力与训练（选填）</legend>
      <Button
        type="button"
        variant="outline"
        disabled={loading}
        onClick={() => setRequest({})}
      >
        刷新算力摘要
      </Button>
      {next && (
        <div>
          <p>还有训练记录未加载。提交仅包含已加载且勾选的内容。</p>
          <Button
            type="button"
            variant="outline"
            disabled={loading}
            onClick={() => setRequest({ after: next })}
          >
            加载更多训练
          </Button>
        </div>
      )}
      {loading && <p role="status">正在获取算力摘要，可继续填写或提交。</p>}
      {failed && (
        <p role="status">算力摘要暂不可用，已保留草稿，可手动填写并提交。</p>
      )}
      {!failed && !loading && lines?.length === 0 && (
        <p>本周暂无用量或训练记录。</p>
      )}
      {!!lines?.length && (
        <>
          <p>勾选的内容会附在补充说明后。可直接修改，请勿填写敏感信息。</p>
          <p>
            补充说明与摘要合计{" "}
            {Array.from(withCompute(props.summary, lines)).length} / 6000
            字。超出余量的新增记录默认不勾选。
          </p>
          <Button
            type="button"
            variant="outline"
            onClick={() =>
              change(lines.map((row) => ({ ...row, included: false })))
            }
          >
            全部排除
          </Button>
          {lines.map((row) => {
            const label = row.key === "usage" ? "本周用量" : "训练 #" + row.key;
            return (
              <div key={row.key} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  aria-label={"包含" + label}
                  checked={row.included}
                  onChange={(e) =>
                    update(row.key, { included: e.target.checked })
                  }
                />
                <input
                  className="min-w-0 flex-1 rounded border p-2"
                  aria-label={label}
                  value={row.text}
                  onChange={(e) =>
                    update(row.key, { text: e.target.value, edited: true })
                  }
                />
              </div>
            );
          })}
          <p className="whitespace-pre-wrap break-words">
            提交预览{"\n"}
            {withCompute("", lines) || "未选择算力摘要"}
          </p>
        </>
      )}
    </fieldset>
  );
}
