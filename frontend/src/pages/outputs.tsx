import { useEffect, useState, type FormEvent } from "react";
import {
  Plus,
  Download,
  List,
  Columns3,
  ArrowUpRight,
  FileText,
  Award,
  Copyright,
  Clock,
  Check,
  ExternalLink,
  ClipboardList,
  Loader2,
  CalendarDays,
} from "lucide-react";
import { OutputExperiments } from "./output-experiments";
import { toast } from "sonner";
import { useWorkspace } from "@/lib/workspace";
import { useOverlayClose } from "@/lib/use-overlay-close";
import { useQueryFilters } from "@/lib/use-query-filters";
import {
  api,
  captureWorkspace,
  upload,
  unique,
  today,
  dateTime,
  download,
} from "@/lib/api";
import { refreshAfterWrite } from "@/lib/refresh-after-write";
import type { Attachment, Entity } from "@/lib/types";
import {
  Button,
  Choice,
  Confirm,
  DataTable,
  Empty,
  Field,
  FileLinks,
  FilePicker,
  FilterForm,
  FormFields,
  Heading,
  Input,
  Modal,
  Panel,
  RowMenu,
  SaveFooter,
  Stat,
  Status,
  type FieldSpec,
} from "@/components/shared";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Switch } from "@/components/ui/switch";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";

import { MonthlyOutputs } from "./monthly-outputs";

const primaryTypes = ["论文", "专利", "软著"];
const allTypesTab = "__all";

function outputGroup(item: Entity, memberGroups?: Record<string, string>) {
  return String(item.group || "").trim() || memberGroups?.[item.id] || "未分组";
}

export function Outputs({
  initialResponsible = "",
}: {
  initialResponsible?: string;
}) {
  const { state, user, refresh, search, target } = useWorkspace();
  const { draft, applied, setDraft, submit, reset, applyNow } = useQueryFilters(
    {
      type: "",
      group: "",
      responsible: "",
      stage: "",
      year: "",
    },
    { responsible: initialResponsible },
  );
  const [monthly, setMonthly] = useState<boolean>(!!target?.monthly);
  const [view, setView] = useState("list"),
    [showEmptyStages, setShowEmptyStages] = useState(false),
    [detail, setDetail] = useState<Entity>(),
    [editor, setEditor] = useState<Entity | null>(),
    [remove, setRemove] = useState<Entity>();
  useEffect(() => {
    if (target?.monthly) setMonthly(true);
    else if (target) {
      setMonthly(false);
      setDetail(target);
    }
  }, [target]);
  if (monthly)
    return (
      <MonthlyOutputs
        initial={target?.monthly}
        close={() => setMonthly(false)}
      />
    );
  const items = state!.outputs,
    workflows = state!.output_workflows,
    completed: string[] = state!.output_completed_stages || [];
  const detailItem = items.find((item) => item.id === detail?.id);
  const groupFor = (item: Entity) =>
    outputGroup(item, state!.output_member_groups);
  const query = search.toLowerCase();
  const baseFiltered = items.filter(
    (i) =>
      (!applied.group || groupFor(i) === applied.group) &&
      (!applied.responsible || i.responsible === applied.responsible) &&
      (!applied.year || String(i.year) === applied.year) &&
      (!query ||
        groupFor(i).toLowerCase().includes(query) ||
        JSON.stringify(i).toLowerCase().includes(query)),
  );
  const { type, stage } = applied;
  const shown = baseFiltered
    .filter((i) => (!type || i.type === type) && (!stage || i.stage === stage))
    .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
  const extraTypes = unique(
    items
      .map((i) => i.type)
      .filter((kind) => kind && !primaryTypes.includes(kind)),
  );
  const tabTypes = [...primaryTypes, ...extraTypes];
  const stages = unique(
    (draft.type ? items.filter((i) => i.type === draft.type) : items).map(
      (i) => i.stage,
    ),
  );
  const hasFilter = Boolean(query) || Object.values(applied).some(Boolean);
  const paperCount = shown.filter((i) => i.type === "论文").length;
  const patentCount = shown.filter((i) => i.type === "专利").length;
  const softwareCount = shown.filter((i) => i.type === "软著").length;
  const otherCount = shown.length - paperCount - patentCount - softwareCount;
  const completedCount = shown.filter((i) =>
    completed.includes(i.stage),
  ).length;
  const activeCount = shown.length - completedCount;
  const totalNote = hasFilter
    ? `全空间共 ${items.length} 项${otherCount ? ` · 含其他类型 ${otherCount} 项` : ""}`
    : `论文 · 专利 · 软著${otherCount ? ` · 其他 ${otherCount}` : ""}`;
  return (
    <>
      <Heading
        title="成果全过程管理"
        description="从一个想法，到论文、专利与软著的每一次推进。"
        actions={
          <>
            <Button variant="outline" onClick={() => setMonthly(true)}>
              <ClipboardList />
              月度确认
            </Button>
            <Button
              variant="outline"
              onClick={() =>
                download("MedAI科研成果.json", JSON.stringify(shown, null, 2))
              }
            >
              <Download />
              导出
            </Button>
            <Button onClick={() => setEditor(null)}>
              <Plus />
              新建成果
            </Button>
          </>
        }
      />
      <div className="stat-grid">
        <Stat
          label={hasFilter ? "当前筛选成果" : "成果总数"}
          value={shown.length}
          note={totalNote}
          icon={<Award />}
        />
        <Stat
          label="论文"
          value={paperCount}
          note="从选题到发表"
          icon={<FileText />}
        />
        <Stat
          label="专利与软著"
          value={patentCount + softwareCount}
          note={`专利 ${patentCount} · 软著 ${softwareCount}`}
          icon={<Copyright />}
        />
        <Stat
          label="正在推进"
          value={activeCount}
          note={`已完成 / 已结束 ${completedCount} 项`}
          icon={<Clock />}
        />
      </div>
      <div className="toolbar">
        <Tabs
          value={applied.type || allTypesTab}
          onValueChange={(v) =>
            applyNow({ type: v === allTypesTab ? "" : v, stage: "" })
          }
        >
          <TabsList>
            {["", ...tabTypes].map((k) => (
              <TabsTrigger value={k || allTypesTab} key={k || allTypesTab}>
                {k || "全部"}{" "}
                <span className="ml-1.5 text-[10px] text-muted-foreground">
                  {k
                    ? baseFiltered.filter((i) => i.type === k).length
                    : baseFiltered.length}
                </span>
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <div className="flex gap-1 rounded-md bg-muted p-1">
          <Button
            variant={view === "list" ? "secondary" : "ghost"}
            size="sm"
            onClick={() => setView("list")}
          >
            <List size={14} />
            列表
          </Button>
          <Button
            variant={view === "board" ? "secondary" : "ghost"}
            size="sm"
            onClick={() => setView("board")}
          >
            <Columns3 size={14} />
            看板
          </Button>
        </div>
      </div>
      <div className="toolbar">
        <FilterForm onSubmit={submit} onReset={reset}>
          <Choice
            label="成果类型"
            placeholder="全部类型"
            value={draft.type}
            onChange={(value) => setDraft({ type: value, stage: "" })}
            options={tabTypes}
          />
          <Choice
            label="所属小组"
            placeholder="全部小组"
            value={draft.group}
            onChange={(group) => setDraft({ group })}
            options={unique([
              ...(state!.member_group_options ?? []),
              ...items.map(groupFor),
            ])}
          />
          <Choice
            label="负责人"
            placeholder="全部负责人"
            value={draft.responsible}
            onChange={(responsible) => setDraft({ responsible })}
            options={unique([
              initialResponsible,
              ...items.map((i) => i.responsible),
            ])}
          />
          <Choice
            label="当前阶段"
            placeholder="全部阶段"
            value={draft.stage}
            onChange={(value) => setDraft({ stage: value })}
            options={stages}
          />
          <Choice
            label="年份"
            placeholder="全部年份"
            value={draft.year}
            onChange={(year) => setDraft({ year })}
            options={unique(items.map((i) => i.year))}
          />
        </FilterForm>
        <div className="flex items-center gap-4 text-xs text-muted-foreground">
          {view === "board" && (
            <label className="flex cursor-pointer items-center gap-2">
              <Switch
                checked={showEmptyStages}
                onCheckedChange={setShowEmptyStages}
                aria-label="显示空阶段"
              />
              显示空阶段
            </label>
          )}
          <span>
            {hasFilter
              ? `显示 ${shown.length} / ${items.length} 项成果`
              : `${items.length} 项成果`}
          </span>
        </div>
      </div>
      {view === "list" ? (
        <DataTable
          items={shown}
          onRow={setDetail}
          columns={[
            {
              key: "title",
              label: "成果名称",
              sortable: true,
              render: (i) => (
                <div>
                  <span className="mb-1 inline-block text-[10px] text-muted-foreground">
                    {i.type}
                  </span>
                  <button className="record-title block">{i.title}</button>
                  {i.venue && (
                    <small className="record-subtitle venue">{i.venue}</small>
                  )}
                </div>
              ),
            },
            {
              key: "responsible",
              label: "小组 / 负责人",
              render: (i) => (
                <div>
                  {i.responsible || "未指定"}
                  <small className="record-subtitle">{groupFor(i)}</small>
                </div>
              ),
            },
            {
              key: "stage",
              label: "当前阶段",
              render: (i) => <Status value={i.stage} />,
            },
            {
              key: "next_action",
              label: "下一步",
              render: (i) => (
                <span className="block max-w-[220px] whitespace-normal text-xs leading-6 text-muted-foreground">
                  {i.next_action || "待安排"}
                </span>
              ),
            },
            {
              key: "deadline",
              label: "截止日期",
              sortable: true,
              render: (i) => (
                <span
                  className={
                    i.deadline &&
                    i.deadline < today() &&
                    !completed.includes(i.stage)
                      ? "text-red-600"
                      : ""
                  }
                >
                  {i.deadline || "—"}
                </span>
              ),
            },
            {
              key: "updated_at",
              label: "最近更新",
              render: (i) => (
                <span className="text-xs text-muted-foreground">
                  {i.updated_at?.slice(0, 10) || "—"}
                </span>
              ),
            },
            {
              key: "action",
              label: "",
              render: (i) => (
                <div onClick={(e) => e.stopPropagation()}>
                  <RowMenu
                    actions={[
                      { label: "查看详情", onClick: () => setDetail(i) },
                      ...(i._can_edit
                        ? [
                            { label: "编辑资料", onClick: () => setEditor(i) },
                            {
                              label: "删除成果",
                              danger: true,
                              onClick: () => setRemove(i),
                            },
                          ]
                        : []),
                    ]}
                  />
                </div>
              ),
            },
          ]}
          empty={
            <Empty
              title="还没有符合条件的成果"
              description="可以调整筛选，或建立第一份成果档案。"
              action={
                <Button onClick={() => setEditor(null)}>
                  <Plus />
                  新建成果
                </Button>
              }
            />
          }
        />
      ) : (
        <div className="space-y-6">
          {!shown.length && (
            <Empty
              title="还没有符合条件的成果"
              description="可以调整筛选，或建立第一份成果档案。"
            />
          )}
          {(type ? [type] : unique(shown.map((i) => i.type))).map((kind) => (
            <section key={kind}>
              {!type && <h2 className="mb-3 text-sm font-semibold">{kind}</h2>}
              <div className="board">
                {(workflows[kind] || state!.output_other_workflow).stages
                  .filter((s: string) => !stage || s === stage)
                  .map((s: string) => {
                    const cards = shown.filter(
                      (i) => i.type === kind && i.stage === s,
                    );
                    if (!cards.length && !showEmptyStages) return null;
                    return (
                      <section
                        className="board-lane"
                        key={s}
                        aria-label={`${kind} · ${s}`}
                      >
                        <header>
                          <Status value={s} />
                          <span className="text-muted-foreground">
                            {cards.length} 项成果
                          </span>
                        </header>
                        <div className="board-cards">
                          {cards.map((i) => (
                            <button
                              className="board-card"
                              key={i.id}
                              onClick={() => setDetail(i)}
                            >
                              <small className="text-[10px] text-muted-foreground">
                                {i.type}
                              </small>
                              <h3>{i.title}</h3>
                              {i.venue && (
                                <p className="venue mb-2">{i.venue}</p>
                              )}
                              <p>{i.next_action || "暂无下一步安排"}</p>
                              <footer className="mt-3 flex justify-between border-t pt-3 text-[10px] text-muted-foreground">
                                <span>{i.responsible || "未指定"}</span>
                                <span>{i.deadline || "无截止日期"}</span>
                              </footer>
                            </button>
                          ))}
                          {!cards.length && (
                            <p className="board-empty text-xs text-muted-foreground">
                              暂无成果
                            </p>
                          )}
                        </div>
                      </section>
                    );
                  })}
              </div>
            </section>
          ))}
        </div>
      )}
      {editor !== undefined && (
        <OutputEditor
          item={editor || undefined}
          onClose={() => setEditor(undefined)}
          onSaved={(id) => {
            setEditor(undefined);
            setDetail({ id });
          }}
        />
      )}
      {detailItem && (
        <OutputDetail
          key={detailItem.id}
          item={detailItem}
          onClose={() => setDetail(undefined)}
          onEdit={() => {
            setEditor(detailItem);
            setDetail(undefined);
          }}
          onDelete={() => {
            setRemove(detailItem);
            setDetail(undefined);
          }}
        />
      )}
      <Confirm
        open={!!remove}
        onOpenChange={(v) => !v && setRemove(undefined)}
        title="删除这项成果？"
        description="成果档案、过程记录和任务将被删除，操作无法在页面恢复。"
        onConfirm={async () => {
          await api("/records/outputs/" + remove!.id, {}, "DELETE");
          toast.success("成果已删除");
          void refreshAfterWrite(refresh);
        }}
      />
    </>
  );
}

function OutputEditor({
  item,
  onClose,
  onSaved,
}: {
  item?: Entity;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const { state, user, refresh } = useWorkspace();
  const storedYear = Number(item?.year);
  const hasYear =
    !item ||
    (Number.isInteger(storedYear) && storedYear >= 1900 && storedYear <= 2200);
  const [value, setValue] = useState<Entity>({
      id: "",
      title: "",
      type: "论文",
      responsible: user!.name,
      details: {},
      attachments: [],
      ...item,
      year: item ? (hasYear ? storedYear : "") : Number(today().slice(0, 4)),
    }),
    [files, setFiles] = useState<File[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const flow =
    state!.output_workflows[value.type] || state!.output_other_workflow;
  const common: FieldSpec[] = [
    { key: "title", label: "成果名称", required: true, full: true },
    { key: "responsible", label: "负责人", required: true },
    {
      key: "group",
      label: "所属小组",
      placeholder: "留空时使用负责人所在小组",
    },
    {
      key: "venue",
      label: value.type === "论文" ? "目标期刊 / 会议" : "受理 / 登记平台",
    },
    { key: "authors", label: flow.authors_label },
    { key: "participants", label: "参与成员" },
    { key: "project", label: "关联项目" },
    {
      key: "year",
      label: "归属年份",
      type: "number",
      required: hasYear,
    },
    { key: "deadline", label: "下一步截止日期", type: "date" },
    { key: "next_action", label: "下一步计划", type: "textarea", full: true },
    { key: "url", label: "链接 / 在线资料", type: "url", full: true },
    { key: "description", label: "成果说明", type: "textarea", full: true },
  ];
  async function save(e: FormEvent) {
    e.preventDefault();
    const scope = captureWorkspace();
    setBusy(true);
    setError("");
    try {
      const attachments = [
        ...(value.attachments || []),
        ...(await upload(files, {}, scope)),
      ];
      const { year, ...record } = value;
      scope.requireCurrent();
      const result = await api(
        "/records/outputs" + (item ? "/" + item.id : ""),
        {
          ...record,
          ...(year === "" || year == null ? {} : { year }),
          stage: value.stage || flow.stages[0],
          attachments,
        },
        item ? "PUT" : "POST",
        scope,
      );
      if (!scope.isCurrent()) return;
      toast.success("成果档案已保存");
      onSaved(result.id);
      void refreshAfterWrite(refresh);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      open
      onOpenChange={(v) => !v && onClose()}
      title={item ? "编辑成果资料" : "建立成果档案"}
      description="按类型建立档案，过程记录会持续保留。"
      wide
    >
      <form onSubmit={save}>
        <div className="form-grid mb-5">
          <div className="field">
            <label>成果类型</label>
            <Choice
              label="成果类型"
              value={value.type}
              onChange={(type) =>
                setValue({ ...value, type, stage: "", details: {} })
              }
              options={unique([...primaryTypes, item?.type])}
              disabled={!!item}
            />
          </div>
          <div className="field">
            <label>当前阶段</label>
            <Choice
              label="当前阶段"
              value={value.stage || flow.stages[0]}
              onChange={(stage) => setValue({ ...value, stage })}
              options={flow.stages}
            />
          </div>
        </div>
        <FormFields fields={common} value={value} setValue={setValue} />
        {flow.fields.length > 0 && (
          <div className="mt-6 border-t pt-5">
            <h3 className="mb-4 text-sm font-medium">{value.type}专属资料</h3>
            <div className="form-grid">
              {flow.fields.map(([key, label, type]: string[]) => (
                <Field
                  key={key}
                  field={{ key: "detail_" + key, label, type }}
                  value={value.details[key] || ""}
                  onChange={(next) =>
                    setValue({
                      ...value,
                      details: { ...value.details, [key]: next },
                    })
                  }
                />
              ))}
            </div>
          </div>
        )}
        <div className="mt-6">
          <FilePicker
            files={files}
            onFiles={setFiles}
            saved={value.attachments}
            onSaved={(a) => setValue({ ...value, attachments: a })}
          />
        </div>
        {error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )}
        <SaveFooter busy={busy} cancel={onClose} />
      </form>
    </Modal>
  );
}
type ActivityKind = "progress" | "note" | "task" | "submission" | "revision";
type ActivityDraft = Partial<
  Record<
    | "content"
    | "stage"
    | "deadline"
    | "next_action"
    | "venue"
    | "assignee"
    | "version",
    string
  >
>;

function OutputDetail({
  item,
  onClose: afterClose,
  onEdit,
  onDelete,
}: {
  item: Entity;
  onClose: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { state, refresh } = useWorkspace();
  const closing = useOverlayClose(afterClose);
  const onClose = closing.close;
  const [tab, setTab] = useState("overview"),
    [activity, setActivity] = useState(false),
    [kind, setKind] = useState<ActivityKind>("progress"),
    [value, setValue] = useState<ActivityDraft>({}),
    [files, setFiles] = useState<File[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const flow =
    state!.output_workflows[item.type] || state!.output_other_workflow;
  const group = outputGroup(item, state!.output_member_groups);
  const changesSchedule =
    kind === "progress" || kind === "submission" || kind === "revision";
  const versioned = kind === "submission" || kind === "revision";

  function startActivity(next: ActivityKind, stage = item.stage) {
    setKind(next);
    setValue({
      content: "",
      stage,
      deadline: next === "task" ? "" : item.deadline || "",
      next_action: item.next_action || "",
      venue: item.venue || "",
      assignee: item.responsible || "",
      version: "",
    });
    setFiles([]);
    setError("");
    setActivity(true);
  }

  function closeActivity() {
    setActivity(false);
    setValue({});
    setFiles([]);
    setError("");
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    const scope = captureWorkspace();
    setBusy(true);
    setError("");
    try {
      const attachments = await upload(files, {}, scope);
      scope.requireCurrent();
      await api(
        "/outputs/" + item.id + "/activity",
        {
          kind,
          content: value.content,
          attachments,
          ...(changesSchedule
            ? { deadline: value.deadline, next_action: value.next_action }
            : {}),
          ...(kind === "progress" ? { stage: value.stage } : {}),
          ...(kind === "task"
            ? { assignee: value.assignee, deadline: value.deadline }
            : {}),
          ...(kind === "submission" ? { venue: value.venue } : {}),
          ...(versioned ? { version: value.version } : {}),
        },
        "POST",
        scope,
      );
      if (!scope.isCurrent()) return;
      closeActivity();
      setTab("history");
      toast.success("过程记录已保存");
      void refreshAfterWrite(refresh);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Sheet open={closing.open} onOpenChange={closing.onOpenChange}>
        <SheetContent
          onAnimationEnd={closing.onAnimationEnd}
          className="flex w-full flex-col gap-0 overflow-y-auto sm:max-w-[920px]"
        >
          <SheetHeader className="border-b p-6">
            <div className="mb-2 flex items-center gap-2">
              <span className="text-xs text-muted-foreground">{item.type}</span>
              <Status value={item.stage} />
            </div>
            <SheetTitle className="pr-5 text-lg leading-7">
              {item.title}
            </SheetTitle>
            <SheetDescription>
              {item.responsible || "未指定负责人"} · {group}
              {item.venue && " · " + item.venue}
            </SheetDescription>
          </SheetHeader>
          <div className="p-6">
            <div className="stage-track">
              {flow.stages.map((stage: string) => (
                <button
                  className={stage === item.stage ? "current" : ""}
                  key={stage}
                  disabled={!item._can_edit}
                  onClick={() => startActivity("progress", stage)}
                >
                  {stage}
                </button>
              ))}
            </div>
            <Tabs value={tab} onValueChange={setTab}>
              <div className="mb-6 flex flex-wrap justify-between gap-3">
                <TabsList>
                  <TabsTrigger value="overview">基本信息</TabsTrigger>
                  <TabsTrigger value="tasks">待办任务</TabsTrigger>
                  <TabsTrigger value="history">完整时间线</TabsTrigger>
                  <TabsTrigger value="files">材料附件</TabsTrigger>
                  <TabsTrigger value="experiments">关联实验</TabsTrigger>
                </TabsList>
                {item._can_edit && (
                  <Button size="sm" onClick={() => startActivity("progress")}>
                    <Plus />
                    记录进展
                  </Button>
                )}
              </div>
              <TabsContent value="experiments">
                <OutputExperiments output={item.id} editable={!!item._can_edit} />
              </TabsContent>
              <TabsContent value="overview">
                <dl className="detail-grid">
                  {[
                    ["负责人", item.responsible],
                    ["所属小组", group],
                    ["作者 / 贡献者", item.authors],
                    ["参与成员", item.participants],
                    ["目标期刊 / 平台", item.venue],
                    ["归属年份", item.year],
                    ["下一步", item.next_action],
                    ["截止日期", item.deadline],
                    ["关联项目", item.project],
                    ...flow.fields.map(([key, label]: string[]) => [
                      label,
                      item.details?.[key],
                    ]),
                  ].map(([label, value]) => (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd>{value || "—"}</dd>
                    </div>
                  ))}
                </dl>
                {item.description && (
                  <div className="mt-6 border-t pt-5">
                    <h3 className="mb-3 text-sm font-medium">成果说明</h3>
                    <p className="whitespace-pre-wrap text-sm leading-7 text-muted-foreground">
                      {item.description}
                    </p>
                  </div>
                )}
                {item.url && (
                  <a
                    href={item.url}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-4 inline-flex items-center gap-2 text-xs text-blue-600"
                  >
                    <ExternalLink size={14} />
                    查看在线资料
                  </a>
                )}
              </TabsContent>
              <TabsContent value="tasks">
                <div className="space-y-3">
                  {(item.tasks || []).map((task: Entity) => (
                    <div
                      className="flex gap-3 rounded-lg border p-4"
                      key={task.id}
                    >
                      <input
                        type="checkbox"
                        checked={task.done}
                        disabled={!item._can_edit}
                        aria-label={"完成 " + task.title}
                        onChange={async (e) => {
                          try {
                            await api("/outputs/" + item.id + "/activity", {
                              kind: "task_done",
                              task_id: task.id,
                              done: e.target.checked,
                            });
                            void refreshAfterWrite(refresh);
                          } catch (e) {
                            toast.error((e as Error).message);
                          }
                        }}
                      />
                      <div>
                        <strong
                          className={
                            "text-sm font-medium " +
                            (task.done
                              ? "text-muted-foreground line-through"
                              : "")
                          }
                        >
                          {task.title}
                        </strong>
                        <p className="mt-2 text-xs text-muted-foreground">
                          {task.assignee || "未指定"} ·{" "}
                          {task.deadline || "未设置截止日期"}
                        </p>
                      </div>
                    </div>
                  ))}
                  {!item.tasks?.length && (
                    <Empty
                      title="还没有待办任务"
                      description="把下一步拆解成具体行动，分配到成员并设置截止日期。"
                    />
                  )}
                </div>
                {item._can_edit && (
                  <Button
                    className="mt-4"
                    variant="outline"
                    onClick={() => startActivity("task")}
                  >
                    <Plus />
                    添加任务
                  </Button>
                )}
              </TabsContent>
              <TabsContent value="history">
                <div className="timeline">
                  {[...(item.history || [])]
                    .reverse()
                    .map((entry: Entity, i) => (
                      <article key={i}>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h4>
                            {entry.kind === "submission"
                              ? `第 ${entry.round} 轮投稿`
                              : entry.kind === "revision"
                                ? `第 ${entry.round} 轮返修`
                                : entry.kind === "created"
                                  ? "建立档案"
                                  : entry.kind === "task"
                                    ? "新增待办"
                                    : "过程记录"}
                          </h4>
                          <small>
                            {entry.by} · {dateTime(entry.at)}
                          </small>
                        </div>
                        {entry.from_stage && (
                          <div className="mt-3 flex items-center gap-2">
                            <Status value={entry.from_stage} />
                            <span>→</span>
                            <Status value={entry.to_stage} />
                          </div>
                        )}
                        <p>{entry.content}</p>
                        {entry.venue && <p>投稿期刊 / 会议：{entry.venue}</p>}
                        {entry.deadline && <p>截止：{entry.deadline}</p>}
                        {entry.version && <p>版本：{entry.version}</p>}
                        {entry.changes && (
                          <details className="mb-3 text-xs">
                            <summary className="text-muted-foreground">
                              查看修改字段
                            </summary>
                            {Object.entries(entry.changes).map(
                              ([key, change]: [string, any]) => (
                                <p key={key}>
                                  {key}：
                                  {typeof change.before === "object"
                                    ? JSON.stringify(change.before)
                                    : String(change.before ?? "—")}{" "}
                                  →{" "}
                                  {typeof change.after === "object"
                                    ? JSON.stringify(change.after)
                                    : String(change.after ?? "—")}
                                </p>
                              ),
                            )}
                          </details>
                        )}
                        <FileLinks files={entry.attachments} />
                      </article>
                    ))}
                </div>
              </TabsContent>
              <TabsContent value="files">
                <FileLinks files={item.attachments} />
                {(item.history || [])
                  .filter((h: Entity) => h.attachments?.length)
                  .map((h: Entity, i: number) => (
                    <div className="mt-5 rounded-lg border p-4" key={i}>
                      <p className="mb-3 text-xs text-muted-foreground">
                        {h.content} · {dateTime(h.at)}
                      </p>
                      <FileLinks files={h.attachments} />
                    </div>
                  ))}
              </TabsContent>
            </Tabs>
          </div>
          <div className="mt-auto flex justify-between border-t p-5">
            <Button
              variant="ghost"
              className="text-destructive"
              disabled={!item._can_edit}
              onClick={onDelete}
            >
              删除成果
            </Button>
            <div className="flex gap-2">
              <Button variant="outline" onClick={onClose}>
                关闭
              </Button>
              {item._can_edit && <Button onClick={onEdit}>编辑资料</Button>}
            </div>
          </div>
        </SheetContent>
      </Sheet>
      <Modal
        open={activity}
        onOpenChange={(open) => !open && !busy && closeActivity()}
        title="记录成果进展"
        description="阶段、投稿轮次、审稿意见和材料会完整保留。"
        wide
      >
        <form onSubmit={save}>
          <div className="field mb-5">
            <label>记录类型</label>
            <Choice
              label="记录类型"
              value={kind}
              onChange={(next) => startActivity(next as ActivityKind)}
              allowEmpty={false}
              disabled={busy}
              options={[
                { value: "progress", label: "推进阶段" },
                { value: "note", label: "补充记录" },
                { value: "task", label: "新增待办任务" },
                ...(item.type === "论文"
                  ? [
                      { value: "submission", label: "本轮投稿 / 转投" },
                      { value: "revision", label: "本轮返修" },
                    ]
                  : []),
              ]}
            />
          </div>
          <div className="form-grid">
            {kind === "progress" && (
              <div className="field col-span-full">
                <label>推进到哪个阶段</label>
                <Choice
                  label="推进阶段"
                  value={value.stage || ""}
                  onChange={(stage) => setValue({ ...value, stage })}
                  options={flow.stages}
                />
              </div>
            )}
            {kind === "submission" && (
              <Field
                field={{
                  key: "venue",
                  label: "本轮投稿期刊 / 会议",
                  required: true,
                  full: true,
                }}
                value={value.venue}
                onChange={(venue) => setValue({ ...value, venue })}
              />
            )}
            <Field
              field={{
                key: "content",
                label:
                  kind === "task"
                    ? "任务名称"
                    : kind === "revision"
                      ? "审稿意见与修改说明"
                      : "过程说明",
                type: "textarea",
                required: ["task", "note"].includes(kind),
                full: true,
              }}
              value={value.content}
              onChange={(content) => setValue({ ...value, content })}
            />
            {kind === "task" && (
              <Field
                field={{ key: "assignee", label: "任务负责人" }}
                value={value.assignee}
                onChange={(assignee) => setValue({ ...value, assignee })}
              />
            )}
            {(changesSchedule || kind === "task") && (
              <Field
                field={{ key: "deadline", label: "截止日期", type: "date" }}
                value={value.deadline}
                onChange={(deadline) => setValue({ ...value, deadline })}
              />
            )}
            {versioned && (
              <Field
                field={{ key: "version", label: "稿件 / 材料版本" }}
                value={value.version}
                onChange={(version) => setValue({ ...value, version })}
              />
            )}
            {changesSchedule && (
              <Field
                field={{ key: "next_action", label: "下一步计划", full: true }}
                value={value.next_action}
                onChange={(next_action) => setValue({ ...value, next_action })}
              />
            )}
          </div>
          <div className="mt-5">
            <FilePicker files={files} onFiles={setFiles} onSaved={() => {}} />
          </div>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <SaveFooter busy={busy} cancel={closeActivity} />
        </form>
      </Modal>
    </>
  );
}
