import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  Plus,
  Download,
  RefreshCw,
  Wallet,
  CircleDollarSign,
  Clock3,
  Undo2,
} from "lucide-react";
import { toast } from "sonner";
import { useWorkspace } from "@/lib/workspace";
import { useQueryFilters } from "@/lib/use-query-filters";
import { hasExtraRole } from "@/lib/permissions";
import {
  api,
  captureWorkspace,
  dateTime,
  download,
  money,
  today,
  unique,
} from "@/lib/api";
import { refreshAfterWrite } from "@/lib/refresh-after-write";
import type { Entity } from "@/lib/types";
import {
  Button,
  Choice,
  Confirm,
  DataTable,
  Empty,
  FilterForm,
  FormFields,
  Heading,
  Modal,
  Panel,
  RowMenu,
  SaveFooter,
  Stat,
  Status,
  type FieldSpec,
} from "@/components/shared";
const fields: FieldSpec[] = [
  { key: "title", label: "报销内容", required: true, full: true },
  { key: "category", label: "费用类别" },
  { key: "applicants", label: "报销人员" },
  { key: "handler", label: "经办人", required: true },
  { key: "payee", label: "报销到账人员" },
  { key: "project", label: "项目 / 经费来源" },
  { key: "initiated_at", label: "发起日期", type: "date", required: true },
  { key: "submitted_at", label: "提交日期", type: "date" },
  { key: "deadline", label: "材料办理截止日期", type: "date" },
  { key: "amount", label: "申请金额（元）", type: "number", min: 0.01 },
  {
    key: "received_amount",
    label: "实际到账金额（元）",
    type: "number",
    min: 0.01,
  },
  { key: "received_at", label: "实际到账日期", type: "date" },
  { key: "voucher", label: "报销单号" },
  { key: "materials", label: "材料情况", type: "textarea", full: true },
  { key: "note", label: "备注 / 退回原因", type: "textarea", full: true },
];
export function Finance() {
  const { user, target, search } = useWorkspace();
  const permitted = hasExtraRole(user, "finance");
  const { draft, applied, setDraft, submit, reset } = useQueryFilters({
    status: "",
    category: "",
    handler: "",
    payee: "",
    from: "",
    to: "",
  });
  const [items, setItems] = useState<Entity[]>([]),
    [statuses, setStatuses] = useState<string[]>([]),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [editor, setEditor] = useState<Entity | null>(),
    [detail, setDetail] = useState<Entity>(),
    [remove, setRemove] = useState<Entity>();
  const loadSequence = useRef(0);
  const load = useCallback(async () => {
    if (!permitted) return;
    const scope = captureWorkspace();
    const sequence = ++loadSequence.current;
    const latest = () => scope.isCurrent() && sequence === loadSequence.current;
    setLoading(true);
    try {
      const data = await api<{ items: Entity[]; statuses: string[] }>(
        "/finance",
        undefined,
        "GET",
        scope,
      );
      if (!latest()) return;
      setItems(data.items);
      setStatuses(data.statuses);
      setError("");
    } catch (e) {
      if (!latest()) return;
      setError((e as Error).message);
      throw e;
    } finally {
      if (latest()) setLoading(false);
    }
  }, [user!.id, permitted]);
  useEffect(() => {
    setItems([]);
    void load().catch(() => {});
    return () => {
      loadSequence.current++;
    };
  }, [load]);
  useEffect(() => {
    if (target) {
      const found = items.find((i) => i.id === (target.record_id || target.id));
      if (found) setDetail(found);
    }
  }, [target, items]);
  if (!permitted)
    return (
      <Empty
        title="需要财务管理身份"
        description="只有添加财务身份的账号可以访问报销台账。"
      />
    );
  const matchesFilters = (i: Entity) =>
    (!applied.status || i.status === applied.status) &&
    (!applied.category || i.category === applied.category) &&
    (!applied.handler || i.handler === applied.handler) &&
    (!applied.payee || i.payee === applied.payee) &&
    (!applied.from || i.initiated_at >= applied.from) &&
    (!applied.to || i.initiated_at <= applied.to) &&
    (!search || JSON.stringify(i).toLowerCase().includes(search.toLowerCase()));
  const shown = items.filter(matchesFilters),
    sum = shown.reduce(
      (s, i) => ({
        applied: s.applied + (i.status === "已取消" ? 0 : i.amount_cents || 0),
        received:
          s.received + (i.status === "已到账" ? i.received_cents || 0 : 0),
        pending:
          s.pending +
          (["已提交", "审核中", "待到账"].includes(i.status)
            ? i.amount_cents || 0
            : 0),
        returned: s.returned + (i.status === "退回补充" ? 1 : 0),
      }),
      { applied: 0, received: 0, pending: 0, returned: 0 },
    );
  async function exportCSV() {
    const scope = captureWorkspace();
    try {
      const data = await api<{ items: Entity[] }>(
        "/finance",
        undefined,
        "GET",
        scope,
      );
      if (!scope.isCurrent()) return;
      const rows = data.items.filter(matchesFilters);
      const keys = [
        "title",
        "applicants",
        "handler",
        "payee",
        "category",
        "project",
        "status",
        "initiated_at",
        "submitted_at",
        "amount_cents",
        "received_cents",
        "received_at",
        "voucher",
      ];
      const esc = (value: unknown) => {
        const str = String(value ?? "");
        return (
          '"' +
          (/^[\s]*[=+@-]/.test(str) ? "'" : "") +
          str.replaceAll('"', '""') +
          '"'
        );
      };
      download(
        "MedAI财务台账.csv",
        "\ufeff" +
          [
            [
              "报销内容",
              "报销人员",
              "经办人",
              "到账人员",
              "类别",
              "经费来源",
              "状态",
              "发起日期",
              "提交日期",
              "申请金额（元）",
              "到账金额（元）",
              "到账日期",
              "单号",
            ],
            ...rows.map((i: Entity) =>
              keys.map((k) =>
                k.endsWith("_cents") ? (i[k] == null ? "" : i[k] / 100) : i[k],
              ),
            ),
          ]
            .map((row) => row.map(esc).join(","))
            .join("\r\n"),
        "text/csv;charset=utf-8",
      );
    } catch (e) {
      toast.error((e as Error).message);
    }
  }
  return (
    <>
      <Heading
        title="财务管理"
        description="从材料准备到款项到账，清楚跟进每一笔报销。"
        actions={
          <>
            <Button variant="outline" onClick={exportCSV}>
              <Download />
              导出
            </Button>
            <Button onClick={() => setEditor(null)}>
              <Plus />
              新增报销
            </Button>
          </>
        }
      />
      <div className="stat-grid">
        <Stat
          label="申请总额"
          value={money(sum.applied)}
          note="当前筛选范围，不含已取消"
          icon={<Wallet />}
        />
        <Stat
          label="已到账金额"
          value={money(sum.received)}
          note="按实际到账金额统计"
          icon={<CircleDollarSign />}
        />
        <Stat
          label="待到账金额"
          value={money(sum.pending)}
          note="已提交、审核中及待到账"
          icon={<Clock3 />}
        />
        <Stat
          label="退回待补充"
          value={sum.returned + " 笔"}
          note="补齐材料后再次提交"
          icon={<Undo2 />}
        />
      </div>
      <div className="toolbar">
        <FilterForm onSubmit={submit} onReset={reset}>
          <Choice
            label="办理状态"
            placeholder="全部状态"
            value={draft.status}
            onChange={(status) => setDraft({ status })}
            options={statuses}
          />
          <Choice
            label="费用类别"
            placeholder="全部类别"
            value={draft.category}
            onChange={(category) => setDraft({ category })}
            options={unique(items.map((i) => i.category))}
          />
          <Choice
            label="经办人"
            placeholder="全部经办人"
            value={draft.handler}
            onChange={(handler) => setDraft({ handler })}
            options={unique(items.map((i) => i.handler))}
          />
          <Choice
            label="到账人员"
            placeholder="全部到账人员"
            value={draft.payee}
            onChange={(payee) => setDraft({ payee })}
            options={unique(items.map((i) => i.payee))}
          />
          <input
            aria-label="发起日期从"
            className="h-9 rounded-md border bg-background px-3 text-xs"
            type="date"
            value={draft.from}
            onChange={(e) => setDraft({ from: e.target.value })}
          />
          <input
            aria-label="发起日期至"
            className="h-9 rounded-md border bg-background px-3 text-xs"
            type="date"
            value={draft.to}
            onChange={(e) => setDraft({ to: e.target.value })}
          />
        </FilterForm>
        <Button
          variant="ghost"
          size="icon"
          aria-label="刷新财务台账"
          onClick={() => void load().catch(() => {})}
        >
          <RefreshCw className={loading ? "animate-spin" : ""} />
        </Button>
      </div>
      {error && (
        <p role="alert" className="form-error mb-4">
          {error}
        </p>
      )}
      <DataTable
        items={shown}
        onRow={setDetail}
        columns={[
          {
            key: "title",
            label: "报销内容",
            render: (i) => (
              <div>
                <strong className="record-title">{i.title}</strong>
                <small className="record-subtitle">
                  {i.category || "未分类"} · {i.project || "未指定经费来源"}
                </small>
              </div>
            ),
          },
          {
            key: "applicants",
            label: "人员 / 经办人",
            render: (i) => (
              <div>
                {i.applicants || "—"}
                <small className="record-subtitle">经办：{i.handler}</small>
              </div>
            ),
          },
          { key: "payee", label: "到账人员" },
          { key: "initiated_at", label: "发起日期", sortable: true },
          {
            key: "amount_cents",
            label: "申请 / 到账",
            render: (i) => (
              <div className="tabular-nums">
                {money(i.amount_cents)}
                <small className="record-subtitle">
                  到账：{i.status === "已到账" ? money(i.received_cents) : "—"}
                </small>
              </div>
            ),
          },
          {
            key: "status",
            label: "状态",
            render: (i) => <Status value={i.status} />,
          },
          {
            key: "action",
            label: "",
            render: (i) => (
              <div onClick={(e) => e.stopPropagation()}>
                <RowMenu
                  actions={[
                    { label: "编辑报销", onClick: () => setEditor(i) },
                    {
                      label: "删除报销",
                      danger: true,
                      onClick: () => setRemove(i),
                    },
                  ]}
                />
              </div>
            ),
          },
        ]}
        empty={
          <Empty
            title={loading ? "正在加载台账…" : "没有符合条件的报销"}
            description="登记第一笔报销，再逐步补充提交和到账信息。"
          />
        }
      />
      {editor !== undefined && (
        <FinanceEditor
          item={editor || undefined}
          statuses={statuses}
          onClose={() => setEditor(undefined)}
          onSaved={load}
        />
      )}
      <Modal
        open={!!detail}
        onOpenChange={(v) => !v && setDetail(undefined)}
        title={detail?.title || "报销详情"}
        description="报销资料与办理过程记录。"
        wide
      >
        {detail && (
          <>
            <dl className="detail-grid">
              {[...fields, { key: "status", label: "办理状态" }].map((f) => (
                <div key={f.key}>
                  <dt>{f.label}</dt>
                  <dd>
                    {f.key === "amount"
                      ? money(detail.amount_cents)
                      : f.key === "received_amount"
                        ? money(detail.received_cents)
                        : String(detail[f.key] || "—")}
                  </dd>
                </div>
              ))}
            </dl>
            <h3 className="mt-6 text-sm font-semibold">办理记录</h3>
            <div className="timeline">
              {[...(detail.history || [])].reverse().map((h: Entity, i) => (
                <article key={i}>
                  <h4>{h.action}</h4>
                  <small>
                    {h.by} · {dateTime(h.at)}
                  </small>
                  {Object.entries(h.changes || {}).map(
                    ([key, v]: [string, any]) => (
                      <p key={key}>
                        {key}：{String(v.before ?? "—")} →{" "}
                        {String(v.after ?? "—")}
                      </p>
                    ),
                  )}
                </article>
              ))}
            </div>
          </>
        )}
      </Modal>
      <Confirm
        open={!!remove}
        onOpenChange={(v) => !v && setRemove(undefined)}
        title="删除这笔报销？"
        description="删除后无法在页面恢复。"
        onConfirm={async () => {
          await api(
            "/finance/" + remove!.id,
            { version: remove!.version },
            "DELETE",
          );
          toast.success("报销已删除");
          void refreshAfterWrite(load);
        }}
      />
    </>
  );
}
function FinanceEditor({
  item,
  statuses,
  onClose,
  onSaved,
}: {
  item?: Entity;
  statuses: string[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const { user } = useWorkspace();
  const [value, setValue] = useState<Entity>({
      id: "",
      status: "材料准备",
      handler: user!.name,
      initiated_at: today(),
      ...item,
      amount: item?.amount_cents == null ? "" : item.amount_cents / 100,
      received_amount:
        item?.received_cents == null ? "" : item.received_cents / 100,
    }),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  return (
    <Modal
      open
      onOpenChange={(v) => !v && onClose()}
      title={item ? "编辑报销" : "新增报销"}
      description="状态与金额按实际办理情况填写，历史修改会自动保留。"
      wide
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError("");
          try {
            await api(
              "/finance" + (item ? "/" + item.id : ""),
              value,
              item ? "PUT" : "POST",
            );
            toast.success("报销已保存");
            onClose();
            void refreshAfterWrite(onSaved);
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <FormFields
          fields={[
            ...fields.slice(0, 12),
            {
              key: "status",
              label: "办理状态",
              type: "select",
              options: statuses,
              required: true,
            },
            ...fields.slice(12),
          ]}
          value={value}
          setValue={setValue}
        />
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <SaveFooter busy={busy} cancel={onClose} />
      </form>
    </Modal>
  );
}
