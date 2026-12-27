import { useEffect, useRef, useState } from "react";
import { api, APIError, captureWorkspace, dateTime, download } from "@/lib/api";
import { Button } from "@/components/ui/button";

const maxLinks = 200;
const labels = {
  success: "成功",
  failed: "失败",
  cancelled: "已取消",
  interrupted: "中断",
};
type Summary = {
  run: string;
  experimentId: string;
  status: keyof typeof labels;
  finishedAt: string;
  cursor: number;
};
type Link = { id: string } & Partial<Summary>;

function label(row: Partial<Summary>) {
  return row.run && row.status && row.finishedAt && row.experimentId
    ? "实验 " +
        row.experimentId.slice(0, 10) +
        " · 批次 " +
        row.run.slice(0, 8) +
        " · " +
        labels[row.status] +
        " · " +
        dateTime(row.finishedAt)
    : "实验不可用或未获授权";
}

export function OutputExperiments({
  output,
  editable,
}: {
  output: string;
  editable: boolean;
}) {
  const [links, setLinks] = useState<Link[]>([]);
  const [choices, setChoices] = useState<Summary[]>();
  const [before, setBefore] = useState<number>();
  const [selected, setSelected] = useState<string[]>([]);
  const [detail, setDetail] = useState<Summary>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const remaining = Math.max(0, maxLinks - links.length - selected.length);
  const serial = useRef(0);
  const path = "/outputs/" + output + "/experiments";
  function closeChoices() {
    setChoices(undefined);
    setSelected([]);
  }
  async function request(action: string, fields: Record<string, unknown> = {}) {
    const current = ++serial.current;
    const workspace = captureWorkspace();
    const valid = () => current === serial.current && workspace.isCurrent();
    setBusy(true);
    setError("");
    setDetail(undefined);
    try {
      let data = await api(path, { action, ...fields });
      if (!valid()) return;
      if (action === "link" || action === "unlink") {
        data = await api(path, { action: "list" });
        if (!valid()) return;
      }
      if (action === "choices") {
        setChoices((prev) =>
          fields.before ? [...(prev || []), ...data.items] : data.items,
        );
        setBefore(data.items.length === 50 ? data.items[49].cursor : undefined);
      } else if (action === "open") setDetail(data);
      else if (action === "download")
        download(
          "experiment-" + data.run + ".json",
          JSON.stringify(data, null, 2),
        );
      else {
        if (data.unavailable) {
          setError("算力服务暂不可用，关联记录已保留，请稍后刷新。");
          if (action !== "list") closeChoices();
        } else closeChoices();
        setLinks(data.items);
      }
    } catch (e) {
      if (!valid()) return;
      if (e instanceof APIError && (e.status === 401 || e.status === 403)) {
        closeChoices();
        setLinks([]);
      }
      setError(e instanceof Error ? e.message : "实验暂不可用");
    } finally {
      if (valid()) setBusy(false);
    }
  }
  useEffect(() => {
    closeChoices();
    setLinks([]);
    void request("list");
    return () => {
      serial.current++;
    };
  }, [output]);

  return (
    <section className="space-y-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => request("list")}
        >
          刷新关联
        </Button>
        {editable && !choices && (
          <Button size="sm" disabled={busy} onClick={() => request("choices")}>
            选择实验
          </Button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">正在核验实验权限…</p>}
      {!busy && !error && !links.length && <p>暂无可查看的关联实验。</p>}
      {links.map((row) => (
        <div
          key={row.id}
          className="flex flex-wrap items-center gap-2 border-b py-2"
        >
          <span>{label(row)}</span>
          {row.run && (
            <>
              <Button
                size="sm"
                variant="link"
                disabled={busy}
                onClick={() => request("open", { id: row.id })}
              >
                查看实验
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => request("download", { id: row.id })}
              >
                下载摘要
              </Button>
            </>
          )}
          {editable && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => request("unlink", { id: row.id })}
            >
              解除关联
            </Button>
          )}
        </div>
      ))}
      {detail && (
        <div className="break-all rounded border p-3">
          <p>{label(detail)}</p>
          <p>实验编号 {detail.experimentId}</p>
          <p>批次编号 {detail.run}</p>
        </div>
      )}
      {choices && (
        <fieldset disabled={busy} className="space-y-3 rounded border p-3">
          <legend>确认关联成果所有者的实验批次</legend>
          <p>
            每项成果最多关联 {maxLinks} 个批次，已关联 {links.length} 个，已选{" "}
            {selected.length} 个，还可选 {remaining} 个。
            {!remaining && "请取消勾选或解除已有关联后再选。"}
          </p>
          {!choices.length && <p>暂无可关联的已结束批次。</p>}
          {choices.map((row) => (
            <label key={row.run} className="flex items-center gap-2">
              <input
                type="checkbox"
                disabled={
                  links.some((l) => l.run === row.run) ||
                  (!remaining && !selected.includes(row.run))
                }
                checked={
                  selected.includes(row.run) ||
                  links.some((l) => l.run === row.run)
                }
                onChange={(e) =>
                  setSelected(
                    e.target.checked
                      ? [...selected, row.run]
                      : selected.filter((r) => r !== row.run),
                  )
                }
              />
              {label(row)}
            </label>
          ))}
          <div className="flex flex-wrap gap-2">
            {before && (
              <Button
                variant="outline"
                onClick={() => request("choices", { before })}
              >
                更早批次
              </Button>
            )}
            <Button
              disabled={!selected.length}
              onClick={() => request("link", { runs: selected })}
            >
              确认关联（{selected.length}）
            </Button>
            <Button variant="outline" onClick={closeChoices}>
              取消
            </Button>
          </div>
        </fieldset>
      )}
    </section>
  );
}
