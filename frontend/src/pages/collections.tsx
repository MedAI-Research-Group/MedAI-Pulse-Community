import { useEffect, useId, useState, type FormEvent } from "react";
import {
  Plus,
  Download,
  Upload,
  Users,
  FolderOpen,
  Calendar,
  FileText,
  Trash2,
  ArrowUpRight,
  Check,
} from "lucide-react";
import { toast } from "sonner";
import { useWorkspace } from "@/lib/workspace";
import { SubmissionDetails } from "./conference-tasks";
import { SchedulePage } from "./schedule";
import { useQueryFilters } from "@/lib/use-query-filters";
import { canManageGroup } from "@/lib/permissions";
import {
  api,
  captureWorkspace,
  download,
  today,
  unique,
  dateTime,
} from "@/lib/api";
import { refreshAfterWrite } from "@/lib/refresh-after-write";
import type { Entity } from "@/lib/types";
import {
  Button,
  Choice,
  Confirm,
  DataTable,
  Empty,
  Field,
  FilterForm,
  Heading,
  Input,
  Label,
  Modal,
  Panel,
  RowMenu,
  SaveFooter,
  SearchBox,
  Status,
  type FieldSpec,
} from "@/components/shared";

export const schemas: Record<
  string,
  {
    title: string;
    singular: string;
    description: string;
    fields: FieldSpec[];
    columns: [string, string][];
  }
> = {
  members: {
    title: "研究组成员",
    singular: "成员",
    description: "让成员、研究方向与小组协作清晰有序。",
    fields: [
      { key: "name", label: "姓名", required: true },
      { key: "group", label: "所属小组" },
      {
        key: "role",
        label: "身份",
        type: "select",
        options: [
          "学生",
          "博士生",
          "硕士生",
          "本科生",
          "研究助理",
          "教师",
          "访问学者",
        ],
      },
      { key: "area", label: "研究方向" },
      {
        key: "status",
        label: "在岗状态",
        type: "select",
        options: ["在岗", "讨论中", "外出", "请假", "远程", "离组"],
      },
      { key: "email", label: "邮箱", type: "email" },
      { key: "joined", label: "加入日期", type: "date" },
    ],
    columns: [
      ["name", "成员"],
      ["group", "所属小组"],
      ["role", "身份"],
      ["area", "研究方向"],
      ["status", "状态"],
    ],
  },
  projects: {
    title: "研究项目",
    singular: "项目",
    description: "跟踪研究进展、里程碑与需要关注的风险。",
    fields: [
      { key: "name", label: "项目名称", required: true, full: true },
      { key: "owner", label: "负责人" },
      { key: "group", label: "所属小组" },
      {
        key: "status",
        label: "项目状态",
        type: "select",
        required: true,
        options: ["进行中", "已完成", "已暂停"],
      },
      {
        key: "progress",
        label: "完成度（%）",
        type: "number",
        min: 0,
        max: 100,
      },
      {
        key: "risk",
        label: "风险等级",
        type: "select",
        options: ["低", "中", "高"],
      },
      { key: "deadline", label: "截止日期", type: "date" },
      { key: "milestone", label: "下一里程碑", full: true },
      { key: "description", label: "项目说明", type: "textarea", full: true },
    ],
    columns: [
      ["name", "项目名称"],
      ["owner", "负责人"],
      ["status", "状态"],
      ["progress", "完成度"],
      ["deadline", "截止日期"],
      ["risk", "风险"],
    ],
  },
  todos: {
    title: "个人计划",
    singular: "待办",
    description: "记录接下来要推进的具体行动。",
    fields: [
      { key: "title", label: "待办事项", required: true, full: true },
      { key: "date", label: "计划日期", type: "date", required: true },
      { key: "note", label: "说明", type: "textarea", full: true },
    ],
    columns: [
      ["title", "待办事项"],
      ["date", "计划日期"],
    ],
  },
  announcements: {
    title: "课题组公告",
    singular: "公告",
    description: "重要通知与协作安排，在这里及时传达。",
    fields: [
      { key: "title", label: "公告标题", required: true, full: true },
      {
        key: "level",
        label: "重要程度",
        type: "select",
        options: ["普通", "重要", "紧急"],
      },
      {
        key: "content",
        label: "公告内容",
        type: "textarea",
        required: true,
        full: true,
      },
    ],
    columns: [
      ["title", "公告标题"],
      ["level", "重要程度"],
      ["author", "发布人"],
      ["published_at", "发布时间"],
    ],
  },
};

function MemberGroupPicker({
  groups,
  value,
  onChange,
}: {
  groups: string[];
  value: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const [custom, setCustom] = useState(false);
  const options = [...new Set([...groups, value])]
    .filter(Boolean)
    .map((name) => ({ value: "group:" + name, label: name }));
  return (
    <div className="field">
      <Label htmlFor={id}>所属小组</Label>
      <Choice
        id={id}
        label="所属小组"
        placeholder="未分组"
        options={[...options, { value: "custom", label: "自定义小组" }]}
        value={custom ? "custom" : value && "group:" + value}
        onChange={(choice) => {
          setCustom(choice === "custom");
          onChange(choice.startsWith("group:") ? choice.slice(6) : "");
        }}
      />
      {custom && (
        <Input
          aria-label="自定义小组名称"
          placeholder="输入自定义小组名称"
          required
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </div>
  );
}

export function RecordEditor({
  collection,
  item,
  onClose,
  onSaved,
}: {
  collection: string;
  item?: Entity;
  onClose: () => void;
  onSaved?: (record: Record<string, unknown>) => void;
}) {
  const { state, user, refresh } = useWorkspace(),
    schema = schemas[collection];
  const [value, setValue] = useState<Entity>({
      id: "",
      status:
        collection === "projects"
          ? "进行中"
          : collection === "members"
            ? "在岗"
            : "",
      type: "",
      level: "普通",
      role: "学生",
      date: today(),
      ...item,
    }),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const groupManager = canManageGroup(user);
  const canAssignTodo = collection === "todos" && groupManager && !item?.id;
  let fields = schema.fields;
  if (canAssignTodo) {
    fields = [
      ...fields,
      {
        key: "assignee_id",
        label: "指派给",
        type: "select",
        placeholder: "自己",
        full: true,
        options: (state?.accounts ?? [])
          .filter((account) => account.role === "student" && account.active)
          .map((account) => ({
            value: String(account.id),
            label: `${account.name}（${account.username}）`,
          })),
      },
    ];
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    const scope = captureWorkspace();
    setBusy(true);
    setError("");
    try {
      let body: Record<string, unknown>;
      if (collection === "todos") {
        body = {
          title: value.title,
          date: value.date,
          note: value.note ?? "",
        };
        if (canAssignTodo && value.assignee_id) {
          body.assignee_id = Number(value.assignee_id);
        }
      } else {
        body = { ...value, attachments: value.attachments || [] };
        delete body.id;
      }
      scope.requireCurrent();
      await api(
        "/records/" + collection + (item?.id ? "/" + item.id : ""),
        body,
        item?.id ? "PUT" : "POST",
        scope,
      );
      if (!scope.isCurrent()) return;
      toast.success(
        body.assignee_id ? "待办已指派" : schema.singular + "已保存",
      );
      onSaved?.(body);
      onClose();
      void refreshAfterWrite(refresh);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  if (collection === "todos" && item?._can_edit === false) {
    return (
      <Modal
        open
        onOpenChange={(open) => !open && onClose()}
        title={item.title}
        description={
          item.assigned_by ? `由 ${item.assigned_by} 指派` : "待办详情"
        }
      >
        <dl className="detail-grid">
          <div>
            <dt>{item.submission ? "内部截稿" : "计划日期"}</dt>
            <dd>
              {item.submission
                ? dateTime(item.submission.due)
                : item.date || "未设置"}
            </dd>
          </div>
          <div>
            <dt>状态</dt>
            <dd>{item.completed ? "已完成" : "待完成"}</dd>
          </div>
        </dl>
        <SubmissionDetails link={item.submission} />
        {item.note && (
          <p className="mt-4 whitespace-pre-wrap text-sm">
            {String(item.note)}
          </p>
        )}
      </Modal>
    );
  }
  return (
    <Modal
      open
      onOpenChange={(v) => !v && onClose()}
      title={(item?.id ? "编辑" : "新建") + schema.singular}
      description={
        collection === "todos" && item?.assigned_by
          ? `指派给 ${item.owner}`
          : schema.description
      }
      wide
    >
      <form onSubmit={save}>
        <div className="form-grid">
          {fields.map((field) =>
            collection === "members" && field.key === "group" ? (
              <MemberGroupPicker
                key={field.key}
                groups={state?.member_group_options ?? []}
                value={String(value.group || "")}
                onChange={(group) => setValue({ ...value, group })}
              />
            ) : (
              <Field
                key={field.key}
                field={field}
                value={value[field.key]}
                onChange={(next) => setValue({ ...value, [field.key]: next })}
              />
            ),
          )}
        </div>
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
export function CollectionPage({ collection }: { collection: string }) {
  return collection === "events" ? (
    <SchedulePage />
  ) : (
    <OtherCollection collection={collection} />
  );
}
function OtherCollection({ collection }: { collection: string }) {
  const { state, user, refresh, search, go, target } = useWorkspace(),
    schema = schemas[collection];
  const items = (state?.[collection] || []) as Entity[];
  const groupManager = canManageGroup(user);
  const memberGroups = state?.member_group_options ?? [];
  const { draft, applied, setDraft, submit, reset } = useQueryFilters({
    filter: "",
    group: "",
    source: "",
  });
  const [editor, setEditor] = useState<Entity | null>(),
    [remove, setRemove] = useState<Entity>(),
    [selected, setSelected] = useState<string[]>([]),
    [groupEditor, setGroupEditor] = useState(false),
    [newGroup, setNewGroup] = useState(""),
    [groupError, setGroupError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    reset();
  }, [collection, reset]);
  useEffect(() => {
    if (target) {
      const found = items.find((i) => i.id === (target.record_id || target.id));
      if (found) setEditor(groupManager ? found : { ...found, _read: true });
    }
  }, [target]);
  const canAdd = groupManager;
  const shown = items.filter(
    (i) =>
      (!applied.filter ||
        [i.status, i.role, i.type, i.level].includes(applied.filter)) &&
      (!applied.group || (i.group || "未分组") === applied.group) &&
      (!search ||
        JSON.stringify(i).toLowerCase().includes(search.toLowerCase())),
  );
  const canEdit = () => groupManager;
  return (
    <>
      <Heading
        title={schema.title}
        description={schema.description}
        actions={
          <>
            <Button
              variant="outline"
              onClick={() =>
                download(collection + ".json", JSON.stringify(shown, null, 2))
              }
            >
              <Download />
              导出
            </Button>
            {canAdd && (
              <Button onClick={() => setEditor(null)}>
                <Plus />
                新建{schema.singular}
              </Button>
            )}
          </>
        }
      />
      <div className="toolbar">
        <FilterForm onSubmit={submit} onReset={reset}>
          <Choice
            label="状态筛选"
            placeholder="全部状态"
            value={draft.filter}
            onChange={(value) => setDraft({ filter: value })}
            options={unique(
              items.flatMap((i) => [i.status, i.role, i.type, i.level]),
            ).map((value) =>
              value === "appointment" ? { value, label: "预约申请" } : value,
            )}
          />
          {collection === "members" && (
            <Choice
              label="小组筛选"
              value={draft.group}
              onChange={(group) => setDraft({ group })}
              placeholder="全部小组"
              options={[
                ...new Set([
                  ...memberGroups,
                  ...items.map((i) => String(i.group || "未分组")),
                ]),
              ]}
            />
          )}
        </FilterForm>
        {groupManager && collection === "members" && selected.length > 0 && (
          <Button
            variant="outline"
            onClick={() => {
              setGroupError("");
              setNewGroup("");
              setGroupEditor(true);
            }}
          >
            分配小组 · {selected.length} 人
          </Button>
        )}
      </div>
      <DataTable
        items={shown}
        selectable={groupManager && collection === "members"}
        selectedIds={selected}
        selectionItems={items}
        onSelected={setSelected}
        columns={[
          ...schema.columns.map(([key, label]) => ({
            key,
            label,
            sortable: true,
            render: (i: Entity) =>
              ["status", "risk", "level"].includes(key) ? (
                <Status value={i[key]} />
              ) : key === "progress" ? (
                <div className="flex w-32 items-center gap-3">
                  <div className="h-1.5 flex-1 overflow-hidden rounded bg-muted">
                    <div
                      className="h-full bg-primary"
                      style={{
                        width: Math.min(100, Number(i.progress || 0)) + "%",
                      }}
                    />
                  </div>
                  <span className="text-xs tabular-nums">
                    {i.progress || 0}%
                  </span>
                </div>
              ) : key === "name" || key === "title" ? (
                <div className="flex items-center gap-3">
                  {collection === "members" && (
                    <span className="user-avatar">{i.name?.slice(0, 1)}</span>
                  )}
                  <div>
                    <strong className="record-title">{i[key]}</strong>
                    {i.milestone && (
                      <small className="record-subtitle">{i.milestone}</small>
                    )}
                    {i.email && (
                      <small className="record-subtitle">{i.email}</small>
                    )}
                  </div>
                </div>
              ) : key === "published_at" ? (
                dateTime(i[key])
              ) : (
                i[key] || "—"
              ),
          })),
          {
            key: "actions",
            label: "",
            render: (i: Entity) => (
              <RowMenu
                actions={
                  canEdit()
                    ? [
                        {
                          label: "编辑" + schema.singular,
                          onClick: () => setEditor(i),
                        },
                        {
                          label: "删除",
                          danger: true,
                          onClick: () => setRemove(i),
                        },
                      ]
                    : [
                        {
                          label: "查看详情",
                          onClick: () => setEditor({ ...i, _read: true }),
                        },
                      ]
                }
              />
            ),
          },
        ]}
        empty={
          <Empty
            title={"还没有" + schema.singular}
            description={schema.description}
            action={
              canAdd && (
                <Button onClick={() => setEditor(null)}>
                  <Plus />
                  新建{schema.singular}
                </Button>
              )
            }
          />
        }
      />
      {editor !== undefined &&
        (editor?._read ? (
          <Modal
            open
            onOpenChange={(v) => !v && setEditor(undefined)}
            title={editor.name || editor.title}
            description={schema.description}
          >
            <dl className="detail-grid">
              {schema.fields.map((f) => (
                <div key={f.key}>
                  <dt>{f.label}</dt>
                  <dd>
                    {f.key === "type" && editor.type === "appointment"
                      ? "预约申请"
                      : String(editor[f.key] || "—")}
                  </dd>
                </div>
              ))}
            </dl>
          </Modal>
        ) : (
          <RecordEditor
            collection={collection}
            item={editor || undefined}
            onClose={() => setEditor(undefined)}
          />
        ))}
      <Confirm
        open={!!remove}
        onOpenChange={(v) => !v && setRemove(undefined)}
        title={"删除" + schema.singular + "？"}
        description="删除后无法在页面恢复。"
        onConfirm={async () => {
          await api("/records/" + collection + "/" + remove!.id, {}, "DELETE");
          toast.success("已删除");
          void refreshAfterWrite(refresh);
        }}
      />
      <Modal
        open={groupEditor}
        onOpenChange={(open) => !busy && setGroupEditor(open)}
        title="分配所属小组"
        description={`为选中的 ${selected.length} 位成员设置小组。`}
      >
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const scope = captureWorkspace();
            const members = items.filter((item) => selected.includes(item.id));
            const failures: { id: string; message: string }[] = [];
            setBusy(true);
            setGroupError("");
            try {
              for (const member of members) {
                if (!scope.isCurrent()) return;
                try {
                  await api(
                    "/records/members/" + member.id,
                    { group: newGroup },
                    "PUT",
                    scope,
                  );
                } catch (error) {
                  failures.push({
                    id: member.id,
                    message: `${member.name}：${(error as Error).message}`,
                  });
                }
              }
              if (!scope.isCurrent()) return;
              setSelected(failures.map((failure) => failure.id));
              if (failures.length) {
                const updated = members.length - failures.length;
                setGroupError(
                  `已更新 ${updated} 人，${failures.length} 人分配失败。\n${failures.map((failure) => failure.message).join("\n")}`,
                );
              } else {
                setGroupEditor(false);
                toast.success("小组分配已更新");
              }
              if (members.length > failures.length)
                void refreshAfterWrite(refresh);
              else
                void refresh().catch((error) =>
                  toast.error((error as Error).message),
                );
            } finally {
              setBusy(false);
            }
          }}
        >
          <MemberGroupPicker
            groups={memberGroups}
            value={newGroup}
            onChange={setNewGroup}
          />
          {groupError && (
            <p className="form-error whitespace-pre-line" role="alert">
              {groupError}
            </p>
          )}
          <SaveFooter
            busy={busy}
            disabled={!selected.length}
            cancel={() => !busy && setGroupEditor(false)}
          />
        </form>
      </Modal>
    </>
  );
}

export function Announcements() {
  const { state, user, refresh, search } = useWorkspace();
  const groupManager = canManageGroup(user);
  const [editor, setEditor] = useState<Entity | null>(),
    [remove, setRemove] = useState<Entity>();
  const unread = new Set(
    (state?.unread_announcements || []).map((i: Entity) => i.id),
  );
  const items = (state?.announcements || []).filter(
    (i) => !search || (i.title + i.content).includes(search),
  );
  return (
    <>
      <Heading
        title="课题组公告"
        description="保持信息同步，让重要事项被及时看见。"
        actions={
          groupManager && (
            <Button onClick={() => setEditor(null)}>
              <Plus />
              发布公告
            </Button>
          )
        }
      />
      <div className="space-y-4">
        {items.map((i) => (
          <Panel key={i.id}>
            <div className="flex justify-between gap-4">
              <div>
                <div className="mb-3 flex items-center gap-2">
                  <Status value={i.level} />
                  {unread.has(i.id) && (
                    <span className="text-xs text-blue-600">未读</span>
                  )}
                </div>
                <h2 className="text-base font-semibold">{i.title}</h2>
                <p className="mt-2 text-xs text-muted-foreground">
                  {i.author} · {dateTime(i.published_at)}
                </p>
              </div>
              {groupManager && (
                <RowMenu
                  actions={[
                    { label: "编辑公告", onClick: () => setEditor(i) },
                    {
                      label: "删除公告",
                      danger: true,
                      onClick: () => setRemove(i),
                    },
                  ]}
                />
              )}
            </div>
            <p className="my-5 whitespace-pre-wrap text-sm leading-7">
              {i.content}
            </p>
            {unread.has(i.id) && (
              <Button
                variant="outline"
                size="sm"
                onClick={async () => {
                  try {
                    await api("/announcements/" + i.id + "/read", {});
                    void refreshAfterWrite(refresh);
                  } catch (error) {
                    toast.error((error as Error).message);
                  }
                }}
              >
                <Check />
                标记已读
              </Button>
            )}
          </Panel>
        ))}
        {!items.length && (
          <Panel>
            <Empty
              title="暂时没有公告"
              description="新的课题组通知会显示在这里。"
            />
          </Panel>
        )}
      </div>
      {editor !== undefined && (
        <RecordEditor
          collection="announcements"
          item={editor || undefined}
          onClose={() => setEditor(undefined)}
        />
      )}
      <Confirm
        open={!!remove}
        onOpenChange={(v) => !v && setRemove(undefined)}
        title="删除公告？"
        description="此操作会删除这条公告。"
        onConfirm={async () => {
          await api("/records/announcements/" + remove!.id, {}, "DELETE");
          toast.success("公告已删除");
          void refreshAfterWrite(refresh);
        }}
      />
    </>
  );
}
