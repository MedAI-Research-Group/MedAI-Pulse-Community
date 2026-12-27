import { useState, type FormEvent } from "react";
import {
  Plus,
  FolderPlus,
  UploadCloud,
  Folder,
  FileText,
  Star,
  Users,
  MessageSquare,
  Check,
  Send,
  ExternalLink,
  Download,
} from "lucide-react";
import { toast } from "sonner";
import { useWorkspace } from "@/lib/workspace";
import { canManageGroup } from "@/lib/permissions";
import { useOverlayClose } from "@/lib/use-overlay-close";
import { useQueryFilters } from "@/lib/use-query-filters";
import {
  api,
  captureWorkspace,
  upload,
  unique,
  dateTime,
  download,
} from "@/lib/api";
import { refreshAfterWrite } from "@/lib/refresh-after-write";
import { safeWebUrl } from "@/lib/utils";
import type { Attachment, Entity } from "@/lib/types";
import {
  Button,
  Choice,
  Confirm,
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
  Textarea,
} from "@/components/shared";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";

function resourceProjectId(item: Entity) {
  return String(item.resource_project_id ?? item.project_id ?? "");
}

export function Resources() {
  const { state, user, refresh, search } = useWorkspace();
  const { draft, applied, setDraft, submit, reset } = useQueryFilters({
    category: "",
    scope: "",
  });
  const [project, setProject] = useState(""),
    [favorites, setFavorites] = useState(false),
    [editor, setEditor] = useState<Entity | null>(),
    [projectEditor, setProjectEditor] = useState<Entity | null>(),
    [remove, setRemove] = useState<{ item: Entity; project?: boolean }>(),
    [detail, setDetail] = useState<Entity>();
  const projects = state!.resource_projects;
  const projectsById = new Map(projects.map((entry) => [entry.id, entry]));
  const projectFor = (item: Entity) =>
    projectsById.get(resourceProjectId(item));
  const matchesProject = (item: Entity, id: string) =>
    !id || (projectFor(item)?.id ?? "ungrouped") === id;
  const selected = projectsById.get(project);
  const items = state!.literature,
    shown = items.filter(
      (i) =>
        matchesProject(i, project) &&
        (!applied.category || i.category === applied.category) &&
        (!applied.scope || (i.visibility || "group") === applied.scope) &&
        (!favorites || i._favorited) &&
        (!search ||
          JSON.stringify(i).toLowerCase().includes(search.toLowerCase())),
    );
  async function action(i: Entity, kind: string, body = {}) {
    try {
      await api("/literature/" + i.id + "/" + kind, body);
      void refreshAfterWrite(refresh);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }
  return (
    <>
      <Heading
        title="组内共享资源"
        description="把资料、代码与经验沉淀为课题组的共同积累。"
        actions={
          <>
            <Button variant="outline" onClick={() => setProjectEditor(null)}>
              <FolderPlus />
              新建项目
            </Button>
            <Button onClick={() => setEditor(null)}>
              <UploadCloud />
              上传资源
            </Button>
          </>
        }
      />
      <div className="mb-6 flex gap-3 overflow-x-auto pb-2">
        {[
          { id: "", name: "全部资源" },
          { id: "ungrouped", name: "未归类" },
          ...projects,
        ].map((p) => (
          <button
            key={p.id}
            onClick={() => setProject(p.id)}
            className={
              "min-w-[150px] rounded-lg border px-4 py-3 text-left transition-colors " +
              (project === p.id
                ? "border-primary bg-accent"
                : "bg-card hover:bg-muted/50")
            }
          >
            <div className="flex items-center gap-2 text-xs">
              <Folder size={14} />
              {p.name}
            </div>
            <p className="mt-3 flex items-end justify-between">
              <strong className="text-xl font-semibold">
                {items.filter((i) => matchesProject(i, p.id)).length}
              </strong>
              <span className="text-[10px] text-muted-foreground">项资源</span>
            </p>
          </button>
        ))}
      </div>
      <div className="toolbar">
        <FilterForm
          onSubmit={submit}
          onReset={() => {
            reset();
            setFavorites(false);
          }}
        >
          <Choice
            label="资源类型"
            placeholder="全部类型"
            value={draft.category}
            onChange={(category) => setDraft({ category })}
            options={unique(items.map((i) => i.category))}
          />
          <Choice
            label="共享范围"
            placeholder="全部范围"
            value={draft.scope}
            onChange={(scope) => setDraft({ scope })}
            options={[
              { value: "group", label: "全课题组" },
              { value: "subgroup", label: "小组共享" },
            ]}
          />
          <Button
            type="button"
            aria-pressed={favorites}
            variant={favorites ? "secondary" : "outline"}
            onClick={() => setFavorites((previous) => !previous)}
          >
            <Star size={14} fill={favorites ? "currentColor" : "none"} />
            只看收藏
          </Button>
        </FilterForm>
        <div className="flex items-center gap-2">
          {selected?._can_edit && (
            <RowMenu
              actions={[
                {
                  label: "编辑资源项目",
                  onClick: () => setProjectEditor(selected),
                },
                {
                  label: "删除空项目",
                  danger: true,
                  onClick: () => setRemove({ item: selected, project: true }),
                },
              ]}
            />
          )}
          <Button
            variant="ghost"
            onClick={() =>
              download("MedAI共享资源目录.json", JSON.stringify(shown, null, 2))
            }
          >
            <Download size={14} />
            导出目录
          </Button>
        </div>
      </div>
      <div className="resource-grid">
        {shown.map((i) => (
          <article className="resource-card" key={i.id}>
            <div className="flex justify-between gap-3">
              <div className="flex size-9 items-center justify-center rounded-lg border bg-muted/30">
                <FileText size={18} />
              </div>
              {i._can_edit && (
                <RowMenu
                  actions={[
                    { label: "编辑 / 移动资源", onClick: () => setEditor(i) },
                    {
                      label: "删除资源",
                      danger: true,
                      onClick: () => setRemove({ item: i }),
                    },
                  ]}
                />
              )}
            </div>
            <div>
              <div className="mb-2 flex flex-wrap gap-2 text-[10px] text-muted-foreground">
                <span>{projectFor(i)?.name || "未归类"}</span>
                <span>·</span>
                <span>
                  {i.visibility === "subgroup" ? i.shared_group : "全课题组"}
                </span>
              </div>
              <button className="text-left" onClick={() => setDetail(i)}>
                <h3>{i.title}</h3>
              </button>
            </div>
            <p className="line-clamp-3">{i.summary || "暂无资源说明"}</p>
            <FileLinks files={i.attachments} />
            <footer>
              <span>{i.submitted_by || "课题组成员"}</span>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => action(i, "favorite")}
                  aria-label={"收藏 " + i.title}
                >
                  <Star
                    size={14}
                    fill={i._favorited ? "currentColor" : "none"}
                  />
                  {i.favorite_count || 0}
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setDetail(i)}>
                  <MessageSquare size={14} />
                  {i.comments?.length || 0}
                </Button>
              </div>
            </footer>
          </article>
        ))}
      </div>
      {!shown.length && (
        <Panel>
          <Empty
            title="暂时没有共享资源"
            description="先建立一个资源项目，再上传资料或添加在线链接。"
            action={
              <Button onClick={() => setEditor(null)}>
                <UploadCloud />
                上传资源
              </Button>
            }
          />
        </Panel>
      )}
      {editor !== undefined && (
        <ResourceEditor
          item={editor || undefined}
          project={
            editor ? (projectFor(editor)?.id ?? "") : (selected?.id ?? "")
          }
          onClose={() => setEditor(undefined)}
        />
      )}
      <Modal
        open={projectEditor !== undefined}
        onOpenChange={(v) => !v && setProjectEditor(undefined)}
        title={projectEditor ? "编辑资源项目" : "新建资源项目"}
        description="按研究主题、组会或工具用途整理共享资源。"
      >
        {projectEditor !== undefined && (
          <ProjectForm
            item={projectEditor || undefined}
            onClose={() => setProjectEditor(undefined)}
          />
        )}
      </Modal>
      <Confirm
        open={!!remove}
        onOpenChange={(v) => !v && setRemove(undefined)}
        title={remove?.project ? "删除这个资源项目？" : "删除这项共享资源？"}
        description={
          remove?.project
            ? "项目需为空，包含资源的项目不能删除。"
            : "资源记录将被删除，操作无法在页面恢复。"
        }
        onConfirm={async () => {
          await api(
            "/records/" +
              (remove!.project ? "resource_projects" : "literature") +
              "/" +
              remove!.item.id,
            {},
            "DELETE",
          );
          if (remove!.project && project === remove!.item.id) setProject("");
          toast.success("已删除");
          void refreshAfterWrite(refresh);
        }}
      />
      {detail && (
        <ResourceDetail
          key={detail.id}
          item={items.find((i) => i.id === detail.id) || detail}
          onClose={() => setDetail(undefined)}
        />
      )}
    </>
  );
}
function ProjectForm({
  item,
  onClose,
}: {
  item?: Entity;
  onClose: () => void;
}) {
  const { refresh } = useWorkspace();
  const [value, setValue] = useState<Entity>({
      id: "",
      name: "",
      description: "",
      ...item,
    }),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          await api(
            "/records/resource_projects" + (item ? "/" + item.id : ""),
            value,
            item ? "PUT" : "POST",
          );
          onClose();
          toast.success("资源项目已保存");
          void refreshAfterWrite(refresh);
        } catch (e) {
          setError((e as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <FormFields
        fields={[
          { key: "name", label: "项目名称", required: true, full: true },
          {
            key: "description",
            label: "项目说明",
            type: "textarea",
            full: true,
          },
        ]}
        value={value}
        setValue={setValue}
      />
      {error && <p className="form-error">{error}</p>}
      <SaveFooter busy={busy} cancel={onClose} />
    </form>
  );
}
function ResourceEditor({
  item,
  project,
  onClose,
}: {
  item?: Entity;
  project: string;
  onClose: () => void;
}) {
  const { state, user, refresh } = useWorkspace();
  const [value, setValue] = useState<Entity>({
      id: "",
      title: "",
      category: "其他资源",
      summary: "",
      tags: "",
      doi: "",
      visibility: "group",
      shared_group: state!.current_member_group || "",
      attachments: [],
      ...item,
      resource_project_id: project,
    }),
    [files, setFiles] = useState<File[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const groups = canManageGroup(user)
    ? unique(state!.members.map((m) => m.group))
    : [state!.current_member_group].filter(Boolean);
  async function save(e: FormEvent) {
    e.preventDefault();
    const workspace = captureWorkspace();
    setBusy(true);
    setError("");
    try {
      const scope = {
        visibility: value.visibility,
        shared_group: value.visibility === "subgroup" ? value.shared_group : "",
      };
      const body = {
        ...value,
        ...scope,
        attachments: [
          ...(value.attachments || []),
          ...(await upload(files, scope, workspace)),
        ],
      };
      workspace.requireCurrent();
      await api(
        "/records/literature" + (item ? "/" + item.id : ""),
        body,
        item ? "PUT" : "POST",
        workspace,
      );
      if (!workspace.isCurrent()) return;
      toast.success("共享资源已保存");
      onClose();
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
      title={item ? "编辑共享资源" : "上传共享资源"}
      description="选择所属项目和共享范围，成员只能访问被授权的资源。"
      wide
    >
      <form onSubmit={save}>
        <div className="form-grid">
          <Field
            field={{
              key: "title",
              label: "资源名称",
              required: true,
              full: true,
            }}
            value={value.title}
            onChange={(title) => setValue({ ...value, title })}
          />
          <div className="field">
            <label>资源项目</label>
            <Choice
              label="资源项目"
              placeholder="未归类"
              value={value.resource_project_id}
              onChange={(resource_project_id) =>
                setValue({ ...value, resource_project_id })
              }
              options={state!.resource_projects.map((p) => ({
                value: p.id,
                label: p.name,
              }))}
            />
          </div>
          <Field
            field={{ key: "category", label: "资源类型" }}
            value={value.category}
            onChange={(category) => setValue({ ...value, category })}
          />
          <div className="field">
            <label>共享范围</label>
            <Choice
              label="共享范围"
              value={value.visibility}
              onChange={(visibility) => setValue({ ...value, visibility })}
              options={[
                { value: "group", label: "全课题组" },
                {
                  value: "subgroup",
                  label: "自己小组",
                  disabled: !groups.length,
                },
              ]}
            />
          </div>
          {value.visibility === "subgroup" && (
            <div className="field">
              <label>共享小组</label>
              <Choice
                label="共享小组"
                value={value.shared_group}
                onChange={(shared_group) =>
                  setValue({ ...value, shared_group })
                }
                options={groups}
              />
            </div>
          )}
          <Field
            field={{ key: "tags", label: "关键词" }}
            value={value.tags}
            onChange={(tags) => setValue({ ...value, tags })}
          />
          <Field
            field={{ key: "doi", label: "在线链接", type: "url", full: true }}
            value={value.doi}
            onChange={(doi) => setValue({ ...value, doi })}
          />
          <Field
            field={{
              key: "summary",
              label: "资源说明",
              type: "textarea",
              full: true,
            }}
            value={value.summary}
            onChange={(summary) => setValue({ ...value, summary })}
          />
        </div>
        <div className="mt-6">
          <FilePicker
            files={files}
            onFiles={setFiles}
            saved={value.attachments}
            onSaved={(attachments) => setValue({ ...value, attachments })}
          />
        </div>
        {error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )}
        <SaveFooter busy={busy} cancel={onClose} label="保存共享资源" />
      </form>
    </Modal>
  );
}
function ResourceDetail({
  item,
  onClose: afterClose,
}: {
  item: Entity;
  onClose: () => void;
}) {
  const closing = useOverlayClose(afterClose);
  const { user, refresh } = useWorkspace();
  const [comment, setComment] = useState(""),
    [busy, setBusy] = useState(false);
  const read = item.readers?.some((i: Entity) => i.user_id === user!.id);
  const externalUrl = safeWebUrl(item.doi);
  return (
    <Sheet open={closing.open} onOpenChange={closing.onOpenChange}>
      <SheetContent
        onAnimationEnd={closing.onAnimationEnd}
        className="w-full overflow-y-auto sm:max-w-[660px]"
      >
        <SheetHeader>
          <SheetTitle>{item.title}</SheetTitle>
          <SheetDescription>
            {item.submitted_by} ·{" "}
            {item.visibility === "subgroup"
              ? item.shared_group + "共享"
              : "全课题组共享"}
          </SheetDescription>
        </SheetHeader>
        <div className="space-y-6 p-5">
          <p className="whitespace-pre-wrap text-sm leading-7">
            {item.summary || "暂无资源说明"}
          </p>
          {externalUrl ? (
            <a
              className="inline-flex items-center gap-2 text-xs text-blue-600"
              href={externalUrl}
              target="_blank"
              rel="noreferrer"
            >
              <ExternalLink size={14} />
              打开在线资源
            </a>
          ) : (
            item.doi && (
              <p className="break-all text-xs text-muted-foreground">
                {item.doi}
              </p>
            )
          )}
          <FileLinks files={item.attachments} />
          <div className="flex flex-wrap items-center gap-2 border-y py-4">
            <Button
              size="sm"
              variant="outline"
              disabled={read}
              onClick={async () => {
                try {
                  await api("/literature/" + item.id + "/read", {});
                  void refreshAfterWrite(refresh);
                } catch (error) {
                  toast.error((error as Error).message);
                }
              }}
            >
              <Check />
              {read ? "已阅读" : "标记为已阅读"}
            </Button>
            <span className="text-xs text-muted-foreground">
              {item.readers?.map((i: Entity) => i.name).join("、") ||
                "还没有阅读记录"}
            </span>
          </div>
          <div>
            <h3 className="mb-4 text-sm font-semibold">
              讨论 · {item.comments?.length || 0}
            </h3>
            <div className="space-y-4">
              {item.comments?.map((c: Entity, i: number) => (
                <div key={i} className="rounded-lg border p-4">
                  <div className="flex justify-between text-xs">
                    <strong>{c.name}</strong>
                    <span className="text-muted-foreground">
                      {dateTime(c.created_at)}
                    </span>
                  </div>
                  <p className="mt-3 whitespace-pre-wrap text-sm leading-6">
                    {c.content}
                  </p>
                </div>
              ))}
            </div>
            <form
              className="mt-5 space-y-3"
              onSubmit={async (e) => {
                e.preventDefault();
                setBusy(true);
                try {
                  await api("/literature/" + item.id + "/comment", {
                    content: comment,
                  });
                  setComment("");
                  void refreshAfterWrite(refresh);
                } catch (e) {
                  toast.error((e as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              <Textarea
                required
                maxLength={2000}
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                placeholder="交流想法或补充使用说明…"
              />
              <Button disabled={busy || !comment.trim()}>
                <Send />
                发表评论
              </Button>
            </form>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
