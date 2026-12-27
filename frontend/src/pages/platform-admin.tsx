import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import {
  Building2,
  Download,
  FolderArchive,
  GraduationCap,
  Monitor,
  RefreshCw,
  UserRoundCheck,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import {
  Button,
  Choice,
  Confirm,
  DataTable,
  Empty,
  Heading,
  Input,
  Modal,
  Panel,
  SaveFooter,
  Stat,
  Status,
} from "@/components/shared";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { api, apiDownload, dateTime } from "@/lib/api";
import { isPlatformAdmin, isTeacherPlatformAdmin } from "@/lib/permissions";
import { refreshAfterWrite } from "@/lib/refresh-after-write";
import type {
  PendingOutputClaim,
  PendingOutputsResponse,
  PlatformAuditLogResponse,
  PlatformBackupItem,
  PlatformOverview,
  PlatformReleaseNote,
  PlatformSessionItem,
  PlatformTeacher,
  ReleaseNoteAudience,
  ReleaseNoteStatus,
} from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { FeedbackManagement } from "./platform-feedback";

const tabs = [
  ["overview", "系统总览"],
  ["governance", "账号与审批"],
  ["feedback", "反馈管理"],
  ["sessions", "会话管理"],
  ["audit", "审计日志"],
  ["release-notes", "更新公告"],
  ["backups", "备份管理"],
] as const;
const count = new Intl.NumberFormat("zh-CN");
const size = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 });

function bytes(value: number) {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${size.format(value)} ${units[unit]}`;
}

function uptime(startedAt: string, serverNow: string) {
  const minutes = Math.floor(
    (Date.parse(serverNow) - Date.parse(startedAt)) / 60000,
  );
  if (!Number.isFinite(minutes) || minutes < 0) return "—";
  if (minutes === 0) return "不到 1 分钟";
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const elapsed = [
    days && `${days} 天`,
    hours && `${hours} 小时`,
    minutes % 60 && `${minutes % 60} 分钟`,
  ];
  return elapsed.filter(Boolean).join(" ");
}

function AccountName({ name, username }: { name: string; username: string }) {
  return (
    <>
      {name || (username ? `@${username}` : "—")}
      {name && username && (
        <small className="record-subtitle">@{username}</small>
      )}
    </>
  );
}

function Integrity({ value }: { value: string }) {
  return value === "ok" ? (
    <Status value="已通过" />
  ) : (
    <span>{value || "—"}</span>
  );
}

function Details({ entries }: { entries: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-3 text-sm">
      {entries.map(([label, value]) => (
        <div className="contents" key={label}>
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="wrap-anywhere">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

interface PlatformData<T> {
  data?: T;
  loading: boolean;
  error: string;
  reload: () => void;
}

function usePlatformData<T>(path: string): PlatformData<T> {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{
    path: string;
    revision: number;
    data?: T;
    error: string;
  }>();
  useEffect(() => {
    let active = true;
    api<T>(path).then(
      (data) => {
        if (active) setResult({ path, revision, data, error: "" });
      },
      (error: Error) => {
        if (active)
          setResult((previous) => ({
            path,
            revision,
            data: previous?.data,
            error: error.message,
          }));
      },
    );
    return () => {
      active = false;
    };
  }, [path, revision]);
  const loading = result?.path !== path || result.revision !== revision;
  return {
    data: result?.data,
    loading,
    error: loading ? "" : result.error,
    reload: () => setRevision((current) => current + 1),
  };
}

function LoadFeedback({
  error,
  reload,
}: Pick<PlatformData<unknown>, "error" | "reload">) {
  if (!error)
    return (
      <p className="py-4 text-sm text-muted-foreground" role="status">
        正在加载…
      </p>
    );
  return (
    <Empty
      title="数据加载失败"
      description={error}
      action={
        <Button variant="outline" onClick={reload}>
          重试
        </Button>
      }
    />
  );
}

export function PlatformAdmin() {
  const { user } = useWorkspace();
  if (!isPlatformAdmin(user)) return null;
  return (
    <PlatformConsole teacherPlatformAdmin={isTeacherPlatformAdmin(user)} />
  );
}

function PlatformConsole({
  teacherPlatformAdmin,
}: {
  teacherPlatformAdmin: boolean;
}) {
  const overview = usePlatformData<PlatformOverview>("/platform/overview");
  const canManageTeachers =
    teacherPlatformAdmin && overview.data?.can_manage_teachers !== false;
  return (
    <>
      <Heading
        title="平台管理"
        description="查看运行状态，处理平台反馈，管理账号、会话和备份。"
      />
      <Tabs defaultValue="overview" className="gap-4">
        <TabsList aria-label="平台管理功能">
          {tabs.map(([value, label]) => (
            <TabsTrigger key={value} value={value}>
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="overview">
          <Overview overview={overview} />
        </TabsContent>
        <TabsContent value="governance">
          <Governance
            canManageTeachers={canManageTeachers}
            reloadOverview={overview.reload}
          />
        </TabsContent>
        <TabsContent value="feedback">
          <FeedbackManagement />
        </TabsContent>
        <TabsContent value="sessions">
          <Sessions
            canManageTeachers={canManageTeachers}
            reloadOverview={overview.reload}
          />
        </TabsContent>
        <TabsContent value="audit">
          <AuditLogs />
        </TabsContent>
        <TabsContent value="release-notes">
          <ReleaseNotes />
        </TabsContent>
        <TabsContent value="backups">
          <Backups />
        </TabsContent>
      </Tabs>
    </>
  );
}

const releaseNotesPath = "/platform/release-notes";
const targetLabels: Record<ReleaseNoteAudience, string> = {
  admin: "仅管理端",
  student: "仅学生端",
  all: "全部成员",
};
const blankReleaseNote = {
  title: "",
  content: "",
  version: "",
  audience: "all" as ReleaseNoteAudience,
  status: "draft" as ReleaseNoteStatus,
  reset_reads: false,
};

function ReleaseNotes() {
  const { refresh } = useWorkspace();
  const resource = usePlatformData<{ items: PlatformReleaseNote[] }>(
    releaseNotesPath,
  );
  const [draft, setDraft] = useState<
    typeof blankReleaseNote & { id?: number }
  >();
  const [pendingDelete, setPendingDelete] = useState<PlatformReleaseNote>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function reload() {
    resource.reload();
    void refreshAfterWrite(refresh);
  }

  function edit(note?: PlatformReleaseNote) {
    setError("");
    setDraft(
      note
        ? {
            id: note.id,
            title: note.title,
            content: note.content,
            version: note.version,
            audience: note.audience,
            status: note.status,
            reset_reads: false,
          }
        : blankReleaseNote,
    );
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft || busy) return;
    setBusy(true);
    setError("");
    try {
      const { id, ...values } = draft;
      await api(
        id ? `${releaseNotesPath}/${id}` : releaseNotesPath,
        values,
        id ? "PUT" : "POST",
      );
      setDraft(undefined);
      reload();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function withdraw(note: PlatformReleaseNote) {
    setBusy(true);
    try {
      await api(`${releaseNotesPath}/${note.id}`, { status: "draft" }, "PUT");
      reload();
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel title="更新公告">
      <div className="mb-4 flex justify-end">
        <Button disabled={busy} onClick={() => edit()}>
          新建更新公告
        </Button>
      </div>
      {!resource.data || resource.error ? (
        <LoadFeedback {...resource} />
      ) : (
        <DataTable
          items={resource.data.items.map((note) => ({
            ...note,
            id: String(note.id),
          }))}
          empty={<Empty title="暂无更新公告" />}
          columns={[
            {
              key: "title",
              label: "标题",
              render: (note) => <strong>{note.title}</strong>,
            },
            {
              key: "audience",
              label: "目标受众",
              render: (note) => targetLabels[note.audience],
            },
            {
              key: "status",
              label: "状态",
              render: (note) => (
                <Status
                  value={note.status === "published" ? "已发布" : "草稿"}
                />
              ),
            },
            {
              key: "read_count",
              label: "阅读进度",
              render: (note) =>
                `已读 ${note.read_count} / ${note.target_count}`,
            },
            {
              key: "published_at",
              label: "发布时间",
              render: (note) =>
                note.published_at ? dateTime(note.published_at) : "—",
            },
            {
              key: "actions",
              label: "操作",
              render: (row) => {
                const note = { ...row, id: Number(row.id) };
                return (
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => edit(note)}
                    >
                      编辑
                    </Button>
                    {note.status === "published" ? (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busy || resource.loading}
                        onClick={() => void withdraw(note)}
                      >
                        撤回
                      </Button>
                    ) : (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        onClick={() => edit({ ...note, status: "published" })}
                      >
                        发布
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => setPendingDelete(note)}
                    >
                      删除
                    </Button>
                  </div>
                );
              },
            },
          ]}
        />
      )}
      {draft && (
        <Modal
          open
          title={draft.id ? "编辑更新公告" : "新建更新公告"}
          description="选择目标受众，并设置公告的发布状态。"
          onOpenChange={(open) => !open && !busy && setDraft(undefined)}
        >
          <form className="space-y-4" onSubmit={save}>
            <label className="field">
              <span>标题</span>
              <Input
                required
                maxLength={120}
                value={draft.title}
                onChange={(e) => setDraft({ ...draft, title: e.target.value })}
              />
            </label>
            <label className="field">
              <span>版本</span>
              <Input
                maxLength={40}
                value={draft.version}
                onChange={(e) =>
                  setDraft({ ...draft, version: e.target.value })
                }
              />
            </label>
            <label className="field">
              <span>内容</span>
              <Textarea
                required
                rows={5}
                maxLength={4000}
                value={draft.content}
                onChange={(e) =>
                  setDraft({ ...draft, content: e.target.value })
                }
              />
            </label>
            <div className="grid grid-cols-2 gap-4">
              <label className="field">
                <span>目标受众</span>
                <select
                  className="h-9 rounded-md border bg-background px-2"
                  value={draft.audience}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      audience: e.target.value as ReleaseNoteAudience,
                    })
                  }
                >
                  {Object.entries(targetLabels).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>状态</span>
                <select
                  className="h-9 rounded-md border bg-background px-2"
                  value={draft.status}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      status: e.target.value as ReleaseNoteStatus,
                      reset_reads: false,
                    })
                  }
                >
                  <option value="draft">草稿</option>
                  <option value="published">已发布</option>
                </select>
              </label>
            </div>
            {draft.id && draft.status === "published" && (
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={draft.reset_reads}
                  onChange={(e) =>
                    setDraft({ ...draft, reset_reads: e.target.checked })
                  }
                />
                重新向目标成员弹窗提醒
              </label>
            )}
            {error && (
              <p role="alert" className="form-error">
                {error}
              </p>
            )}
            <SaveFooter
              busy={busy}
              disabled={!draft.title.trim() || !draft.content.trim()}
              cancel={() => !busy && setDraft(undefined)}
            />
          </form>
        </Modal>
      )}
      {pendingDelete && (
        <Confirm
          open
          title="删除更新公告"
          description={`删除「${pendingDelete.title}」及其已读记录？`}
          confirmLabel="删除"
          onOpenChange={(open) => !open && setPendingDelete(undefined)}
          onConfirm={async () => {
            await api(
              `${releaseNotesPath}/${pendingDelete.id}`,
              undefined,
              "DELETE",
            );
            reload();
          }}
        />
      )}
    </Panel>
  );
}

function Overview({ overview }: { overview: PlatformData<PlatformOverview> }) {
  const health = usePlatformData<{ ok: boolean }>("/health");
  const { data, error, loading, reload } = overview;
  if (!data || error)
    return (
      <Panel>
        <LoadFeedback {...overview} />
      </Panel>
    );
  const { service, storage, metrics, workspaces, config } = data;
  return (
    <div className="grid min-w-0 grid-cols-1 gap-4">
      <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6">
        <Stat
          label="课题组空间"
          value={count.format(metrics.workspaces)}
          icon={<Building2 />}
        />
        <Stat
          label="启用账号"
          value={count.format(metrics.active_users)}
          note={`教师 ${metrics.active_teachers} · 学生 ${metrics.active_students}`}
          icon={<Users />}
        />
        <Stat
          label="有效会话"
          value={count.format(metrics.active_sessions)}
          icon={<Monitor />}
        />
        <Stat
          label="待审核教师申请"
          value={count.format(metrics.pending_teacher_registrations)}
          icon={<UserRoundCheck />}
        />
        <Stat
          label="待审核学生申请"
          value={count.format(metrics.pending_student_registrations)}
          icon={<GraduationCap />}
        />
        <Stat
          label="自有空间待认领成果"
          value={count.format(metrics.pending_output_claims)}
          icon={<FolderArchive />}
        />
      </div>
      <div className="grid min-w-0 gap-4 xl:grid-cols-2">
        <Panel
          title="服务与存储"
          description={`检测时间 ${dateTime(service.server_now)}`}
          action={
            <Button
              variant="outline"
              size="sm"
              disabled={loading || health.loading}
              onClick={() => {
                reload();
                health.reload();
              }}
            >
              <RefreshCw />
              刷新
            </Button>
          }
        >
          <Details
            entries={[
              [
                "服务状态",
                health.loading ? (
                  "检测中…"
                ) : (
                  <Status
                    value={
                      health.data?.ok && !health.error ? "运行中" : "检测失败"
                    }
                  />
                ),
              ],
              ["启动时间", dateTime(service.started_at)],
              ["运行时长", uptime(service.started_at, service.server_now)],
              [
                "运行版本",
                `Python ${service.python_version} · SQLite ${service.sqlite_version}`,
              ],
              [
                "数据库 / WAL",
                `${bytes(storage.db_size)} / ${bytes(storage.wal_size)}`,
              ],
              ["SQLite 完整性", <Integrity value={storage.integrity} />],
              [
                "附件",
                `${count.format(storage.attachments_count)} 个 · ${bytes(storage.attachments_bytes)}`,
              ],
              [
                "磁盘可用 / 总量",
                `${bytes(storage.disk_free_bytes)} / ${bytes(storage.disk_total_bytes)}`,
              ],
            ]}
          />
        </Panel>
        <Panel title="运行配置" description="只读">
          <Details
            entries={[
              ["安全 Cookie", config.cookie_secure ? "已启用" : "未启用"],
              ["信任代理", config.trust_proxy ? "已启用" : "未启用"],
              ["管理员联系邮箱", config.admin_contact_email || "—"],
              ["SMTP", config.smtp_configured ? "已配置" : "未配置"],
              ["SMTP 主机", config.smtp_host || "—"],
              ["备份目录", config.backup_dir],
            ]}
          />
        </Panel>
      </div>
      <Panel title="课题组空间">
        <DataTable
          items={workspaces.map((item) => ({ ...item, id: String(item.id) }))}
          columns={[
            { key: "id", label: "空间 ID" },
            { key: "name", label: "空间名称" },
            {
              key: "workspace_label",
              label: "管理标签",
              render: (item) => item.workspace_label || "—",
            },
            {
              key: "owner",
              label: "负责人",
              render: (item) => (
                <AccountName
                  name={item.owner_name}
                  username={item.owner_username}
                />
              ),
            },
            {
              key: "members",
              label: "启用成员",
              render: (item) =>
                `${item.active_users} 人 · 教师 ${item.teacher_count} / 学生 ${item.student_count}`,
            },
            {
              key: "created_at",
              label: "创建时间",
              render: (item) => dateTime(item.created_at),
            },
          ]}
        />
      </Panel>
    </div>
  );
}

const registrationStatuses = {
  pending: "待审核",
  approved: "已通过",
  rejected: "已拒绝",
};

function Governance({
  canManageTeachers,
  reloadOverview,
}: {
  canManageTeachers: boolean;
  reloadOverview: () => void;
}) {
  const { state, user, refresh } = useWorkspace();
  const [saving, setSaving] = useState(false);
  const [resetTeacher, setResetTeacher] = useState<
    Pick<PlatformTeacher, "name"> & { id: string }
  >();
  const registrations = state?.teacher_registrations ?? [];
  const pending = registrations.filter(
    (item) => item.status === "pending",
  ).length;
  const platformTeachers = state?.platform_teachers ?? [];
  const workspaceTeachersOnly = !canManageTeachers && !platformTeachers.length;
  const teachers = (
    workspaceTeachersOnly
      ? (state?.accounts ?? []).filter((account) => account.role === "teacher")
      : platformTeachers
  ).map((item) => ({
    ...item,
    id: String(item.id),
    group_name: workspaceTeachersOnly
      ? state?.research_group.name
      : item.group_name,
  }));

  async function updateAccount(
    path: string,
    body: object,
    method: string,
    message: string,
  ) {
    setSaving(true);
    try {
      await api(path, body, method);
      toast.success(message);
      reloadOverview();
      await refreshAfterWrite(refresh);
    } finally {
      setSaving(false);
    }
  }

  function review(id: string, approved: boolean) {
    void updateAccount(
      `/teacher-registrations/${id}/${approved ? "approve" : "reject"}`,
      {},
      "POST",
      approved ? "申请已通过" : "申请已拒绝",
    ).catch((error: Error) => toast.error(error.message));
  }

  return (
    <div className="grid min-w-0 grid-cols-1 gap-4">
      {canManageTeachers && (
        <Panel title="教师注册申请" description={`${pending} 条申请等待审核`}>
          <DataTable
            items={registrations
              .map((item) => ({ ...item, id: String(item.id) }))
              .sort(
                (a, b) =>
                  Number(b.status === "pending") -
                  Number(a.status === "pending"),
              )}
            columns={[
              {
                key: "name",
                label: "申请人",
                render: (item) => (
                  <AccountName name={item.name} username={item.username} />
                ),
              },
              { key: "group_name", label: "申请空间" },
              {
                key: "institution",
                label: "学校 / 机构",
                render: (item) => item.institution || "—",
              },
              {
                key: "email",
                label: "邮箱",
                render: (item) => item.email || "—",
              },
              {
                key: "created_at",
                label: "申请时间",
                render: (item) => dateTime(item.created_at),
              },
              {
                key: "status",
                label: "状态",
                render: (item) => (
                  <Status value={registrationStatuses[item.status]} />
                ),
              },
              {
                key: "actions",
                label: "操作",
                render: (item) =>
                  item.status === "pending" && (
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={saving}
                        onClick={() => review(item.id, false)}
                      >
                        拒绝
                      </Button>
                      <Button
                        size="sm"
                        disabled={saving}
                        onClick={() => review(item.id, true)}
                      >
                        同意
                      </Button>
                    </div>
                  ),
              },
            ]}
          />
        </Panel>
      )}
      <Panel
        title="平台教师账号"
        description={
          canManageTeachers
            ? undefined
            : workspaceTeachersOnly
              ? "当前显示本课题组的教师账号。仅教师平台管理员可以修改教师账号。"
              : "仅教师平台管理员可以修改教师账号。"
        }
      >
        <DataTable
          items={teachers}
          columns={[
            {
              key: "name",
              label: "教师",
              render: (item) => (
                <AccountName name={item.name} username={item.username} />
              ),
            },
            { key: "group_name", label: "所属空间" },
            {
              key: "role",
              label: "身份",
              render: (item) => (
                <Status
                  value={item.is_platform_admin ? "平台管理员" : "教师"}
                />
              ),
            },
            {
              key: "active",
              label: "账号状态",
              render: (item) => (
                <Status value={item.active ? "已启用" : "已停用"} />
              ),
            },
            {
              key: "created_at",
              label: "创建时间",
              render: (item) => dateTime(item.created_at),
            },
            ...(canManageTeachers
              ? [
                  {
                    key: "actions",
                    label: "操作",
                    render: (item: (typeof teachers)[number]) => (
                      <div className="flex gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={saving}
                          onClick={() => setResetTeacher(item)}
                        >
                          重置密码
                        </Button>
                        {item.id !== String(user?.id) && (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={saving}
                            onClick={() => {
                              void updateAccount(
                                `/platform/teachers/${item.id}`,
                                { active: !item.active },
                                "PUT",
                                item.active ? "账号已停用" : "账号已启用",
                              ).catch((error: Error) =>
                                toast.error(error.message),
                              );
                            }}
                          >
                            {item.active ? "停用" : "启用"}
                          </Button>
                        )}
                      </div>
                    ),
                  },
                ]
              : []),
          ]}
        />
      </Panel>
      <PendingOutputs reloadOverview={reloadOverview} />
      {canManageTeachers && resetTeacher && (
        <PasswordDialog
          title="重置教师密码"
          description={
            resetTeacher.id === String(user?.id)
              ? "提交后需用临时密码重新登录，并立即修改密码。"
              : `为 ${resetTeacher.name} 设置临时密码，成员登录后需要修改。`
          }
          label="临时密码"
          autoComplete="new-password"
          minLength={8}
          submitLabel="重置密码"
          onClose={() => setResetTeacher(undefined)}
          onSubmit={(password) =>
            updateAccount(
              `/platform/teachers/${resetTeacher.id}`,
              { password },
              "PUT",
              "密码已重置",
            )
          }
        />
      )}
    </div>
  );
}

function PendingOutputs({ reloadOverview }: { reloadOverview: () => void }) {
  const { refresh } = useWorkspace();
  const resource = usePlatformData<PendingOutputsResponse>(
    "/platform/pending-outputs",
  );
  const { data, error, loading, reload } = resource;
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [dismiss, setDismiss] = useState<PendingOutputClaim>();
  const [saving, setSaving] = useState(false);

  async function updateClaim(item: PendingOutputClaim, studentId?: number) {
    setSaving(true);
    try {
      const path = `/platform/pending-outputs/${encodeURIComponent(item.output_id)}`;
      if (studentId === undefined) await api(path, undefined, "DELETE");
      else await api(path + "/bind", { student_id: studentId }, "POST");
      setSelected((current) => {
        const next = { ...current };
        delete next[item.output_id];
        return next;
      });
      toast.success(
        studentId === undefined ? "已取消待认领" : "成果归属已绑定",
      );
      reload();
      reloadOverview();
      if (studentId !== undefined) void refreshAfterWrite(refresh);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Panel title="自有空间待认领历史成果">
      {!data || error ? (
        <LoadFeedback {...resource} />
      ) : (
        <DataTable
          items={data.items.map((item) => ({ ...item, id: item.output_id }))}
          empty={
            <Empty
              title="暂无待认领成果"
              description="自有空间的待认领历史成果会显示在这里。"
            />
          }
          columns={[
            {
              key: "workspace",
              label: "所属空间",
              render: (item) => (
                <>
                  <Status value={item.workspace_label || item.group_name} />
                  {item.workspace_label &&
                    item.workspace_label !== item.group_name && (
                      <small className="record-subtitle">
                        {item.group_name}
                      </small>
                    )}
                </>
              ),
            },
            {
              key: "title",
              label: "成果",
              render: (item) => (
                <>
                  {item.title}
                  <small className="record-subtitle">{item.type}</small>
                </>
              ),
            },
            { key: "student_name", label: "原负责人" },
            {
              key: "owner",
              label: "当前挂靠账号",
              render: (item) => (
                <AccountName
                  name={item.current_owner_name}
                  username={item.current_owner_username}
                />
              ),
            },
            {
              key: "actions",
              label: "操作",
              render: (item) => {
                const candidates =
                  data.candidates_by_group[item.group_id] ?? [];
                const student = candidates.find(
                  (candidate) => String(candidate.id) === selected[item.id],
                );
                return (
                  <div className="flex flex-wrap items-center gap-2">
                    <Choice
                      label={`${item.title}的归属学生`}
                      placeholder={
                        candidates.length ? "选择归属学生" : "暂无可选学生"
                      }
                      className="w-40"
                      value={student ? String(student.id) : ""}
                      disabled={saving || loading || !candidates.length}
                      options={candidates.map((candidate) => ({
                        value: String(candidate.id),
                        label: `${candidate.name} @${candidate.username}`,
                      }))}
                      onChange={(value) =>
                        setSelected((current) => ({
                          ...current,
                          [item.id]: value,
                        }))
                      }
                    />
                    <Button
                      size="sm"
                      disabled={saving || loading || !student}
                      onClick={() => {
                        if (student)
                          void updateClaim(item, student.id).catch(
                            (error: Error) => toast.error(error.message),
                          );
                      }}
                    >
                      绑定归属
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={saving || loading}
                      onClick={() => setDismiss(item)}
                    >
                      取消待认领
                    </Button>
                  </div>
                );
              },
            },
          ]}
        />
      )}
      {dismiss && (
        <Confirm
          open
          onOpenChange={(open) => !open && setDismiss(undefined)}
          title="取消待认领？"
          description={`「${dismiss.title}」将保留在当前挂靠账号下。`}
          confirmLabel="确认取消待认领"
          onConfirm={() => updateClaim(dismiss)}
        />
      )}
    </Panel>
  );
}

type Revocation =
  | { mode: "single"; session_id: string }
  | { mode: "user"; user_id: number }
  | { mode: "others" };

function Sessions({
  canManageTeachers,
  reloadOverview,
}: {
  canManageTeachers: boolean;
  reloadOverview: () => void;
}) {
  const { user } = useWorkspace();
  const resource = usePlatformData<{
    current_session_id: string;
    items: PlatformSessionItem[];
  }>("/platform/sessions");
  const { data, error, loading, reload } = resource;
  const [confirmation, setConfirmation] = useState<{
    body: Revocation;
    title: string;
    description: string;
  }>();
  const isRestricted = (item: PlatformSessionItem) =>
    !canManageTeachers &&
    String(item.user_id) !== String(user?.id) &&
    (item.protected ??
      (item.role === "teacher" ||
        item.is_platform_admin ||
        !!item.is_admin_role));
  const otherSessions =
    data?.items.filter((item) => item.session_id !== data.current_session_id) ??
    [];
  const hasOwnOtherSessions = otherSessions.some(
    (item) => String(item.user_id) === String(user?.id),
  );
  const canRevokeOtherSessions = otherSessions.some(
    (item) => !isRestricted(item),
  );
  const others = {
    body: { mode: "others" } as const,
    title: "下线除当前外全部会话",
    description: canManageTeachers
      ? "除正在使用的会话外，所有已登录设备均需重新登录。"
      : "当前会话及其他受保护账号的会话会保留。其余设备需重新登录。",
  };
  return (
    <Panel
      title="有效会话"
      description={
        data && !error ? `当前共有 ${data.items.length} 个有效会话` : undefined
      }
      action={
        <Button
          variant="outline"
          size="sm"
          disabled={loading || !!error || !canRevokeOtherSessions}
          onClick={() => setConfirmation(others)}
        >
          {others.title}
        </Button>
      }
    >
      {!canManageTeachers && (
        <p className="mb-4 text-xs text-muted-foreground">
          「下线除当前外全部会话」会跳过其他教师、管理员等受保护账号的会话。
        </p>
      )}
      {!data || error ? (
        <LoadFeedback {...resource} />
      ) : (
        <DataTable
          items={data.items.map((item) => ({ ...item, id: item.session_id }))}
          columns={[
            {
              key: "session_id",
              label: "会话 ID",
              render: (item) => (
                <>
                  <code>{item.session_id}</code>
                  {item.session_id === data.current_session_id && (
                    <div className="mt-1">
                      <Status value="当前会话" />
                    </div>
                  )}
                </>
              ),
            },
            {
              key: "name",
              label: "账号",
              render: (item) => (
                <AccountName name={item.name} username={item.username} />
              ),
            },
            {
              key: "role",
              label: "身份",
              render: (item) => (
                <div className="flex flex-wrap gap-1">
                  <Status value={item.role === "teacher" ? "教师" : "学生"} />
                  {item.is_platform_admin && <Status value="平台管理员" />}
                  {item.is_admin_role && <Status value="管理员" />}
                  {isRestricted(item) && <Status value="受保护" />}
                </div>
              ),
            },
            {
              key: "client_ip",
              label: "来源 IP",
              render: (item) => item.client_ip || "—",
            },
            {
              key: "device_summary",
              label: "设备",
              render: (item) => item.device_summary || "—",
            },
            {
              key: "created_at",
              label: "登录时间",
              render: (item) => dateTime(item.created_at),
            },
            {
              key: "last_seen_at",
              label: "最近活跃",
              render: (item) => dateTime(item.last_seen_at),
            },
            {
              key: "expires_at",
              label: "过期时间",
              render: (item) => dateTime(item.expires_at),
            },
            {
              key: "actions",
              label: "操作",
              render: (item) => {
                if (isRestricted(item)) return null;
                const current = item.session_id === data.current_session_id;
                const self = String(item.user_id) === String(user?.id);
                const title = self ? "下线其他会话" : "下线该账号全部";
                return (
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={loading || current}
                      title={current ? "无法下线当前登录会话" : undefined}
                      onClick={() =>
                        setConfirmation({
                          body: { mode: "single", session_id: item.session_id },
                          title: "强制下线",
                          description: `@${item.username} 的会话 ${item.session_id} 将被下线。`,
                        })
                      }
                    >
                      强制下线
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={loading || (self && !hasOwnOtherSessions)}
                      onClick={() =>
                        setConfirmation({
                          body: { mode: "user", user_id: item.user_id },
                          title,
                          description: self
                            ? "此账号在其他设备上需要重新登录，当前会话会保留。"
                            : `@${item.username} 的所有设备均需重新登录。`,
                        })
                      }
                    >
                      {title}
                    </Button>
                  </div>
                );
              },
            },
          ]}
        />
      )}
      {confirmation && (
        <Confirm
          open
          onOpenChange={(open) => !open && setConfirmation(undefined)}
          title={confirmation.title + "？"}
          description={confirmation.description}
          confirmLabel="确认下线"
          onConfirm={async () => {
            const result = await api<{ revoked: number }>(
              "/platform/sessions/revoke",
              confirmation.body,
              "POST",
            );
            toast.success(`已下线 ${result.revoked} 个会话`);
            reload();
            reloadOverview();
          }}
        />
      )}
    </Panel>
  );
}

const emptyFilters = { from: "", to: "", category: "", action: "", q: "" };

function auditParams(filters: typeof emptyFilters) {
  return new URLSearchParams(
    Object.entries(filters)
      .map(([key, value]) => [key, value.trim()])
      .filter(([, value]) => value !== ""),
  );
}

function AuditLogs() {
  const [draft, setDraft] = useState(emptyFilters);
  const [query, setQuery] = useState({
    filters: emptyFilters,
    page: 1,
    pageSize: 20,
  });
  const [exporting, setExporting] = useState(false);
  const params = auditParams(query.filters);
  params.set("page", String(query.page));
  params.set("page_size", String(query.pageSize));
  const resource = usePlatformData<PlatformAuditLogResponse>(
    `/platform/audit-logs?${params}`,
  );
  const { data, error, loading, reload } = resource;

  function filter(field: keyof typeof emptyFilters, value: string) {
    setDraft((current) => ({ ...current, [field]: value }));
  }

  function applyFilters(filters: typeof emptyFilters) {
    setQuery((current) => ({ ...current, filters, page: 1 }));
    reload();
  }

  async function exportLogs(format: "csv" | "json") {
    setExporting(true);
    try {
      const exportParams = auditParams(query.filters);
      exportParams.set("format", format);
      await apiDownload(
        `/platform/audit-logs/export?${exportParams}`,
        undefined,
        "GET",
        `zhixing-audit-logs.${format}`,
      );
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="grid min-w-0 grid-cols-1 gap-4">
      <Panel
        title="筛选日志"
        description="日期按北京时间筛选。每次最多导出 10,000 条记录。"
      >
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            applyFilters(draft);
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
            <label className="grid gap-1.5 text-sm">
              开始日期
              <Input
                type="date"
                value={draft.from}
                onChange={(event) => filter("from", event.target.value)}
              />
            </label>
            <label className="grid gap-1.5 text-sm">
              结束日期
              <Input
                type="date"
                value={draft.to}
                onChange={(event) => filter("to", event.target.value)}
              />
            </label>
            <div className="grid gap-1.5 text-sm">
              <label htmlFor="platform-audit-category">事件分类</label>
              <Choice
                id="platform-audit-category"
                label="事件分类"
                placeholder="全部分类"
                value={draft.category}
                options={data?.categories ?? []}
                onChange={(value) => filter("category", value)}
              />
            </div>
            <div className="grid gap-1.5 text-sm">
              <label htmlFor="platform-audit-action">动作</label>
              <Choice
                id="platform-audit-action"
                label="动作"
                placeholder="全部动作"
                value={draft.action}
                options={data?.actions ?? []}
                onChange={(value) => filter("action", value)}
              />
            </div>
            <label className="grid gap-1.5 text-sm">
              关键词
              <Input
                value={draft.q}
                placeholder="操作人或目标"
                onChange={(event) => filter("q", event.target.value)}
              />
            </label>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit">查询</Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setDraft(emptyFilters);
                applyFilters(emptyFilters);
              }}
            >
              重置
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={!data || loading || !!error || exporting}
              onClick={() => void exportLogs("csv")}
            >
              <Download />
              导出 CSV
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={!data || loading || !!error || exporting}
              onClick={() => void exportLogs("json")}
            >
              <Download />
              导出 JSON
            </Button>
          </div>
        </form>
      </Panel>
      <Panel title="审计记录">
        {!data || error ? (
          <LoadFeedback {...resource} />
        ) : (
          <div aria-busy={loading}>
            <DataTable
              items={data.items.map((item) => ({
                ...item,
                id: String(item.id),
              }))}
              empty={
                <Empty
                  title="没有符合筛选条件的记录"
                  description="可调整日期、分类或关键词后重新查询。"
                />
              }
              pagination={{
                page: data.page,
                pageSize: data.page_size,
                total: data.total,
                disabled: loading,
                onPageChange: (page) =>
                  setQuery((current) => ({ ...current, page })),
                onPageSizeChange: (pageSize) =>
                  setQuery((current) => ({ ...current, page: 1, pageSize })),
              }}
              columns={[
                {
                  key: "created_at",
                  label: "时间",
                  render: (item) => dateTime(item.created_at),
                },
                {
                  key: "category_label",
                  label: "分类",
                  render: (item) => <Status value={item.category_label} />,
                },
                { key: "action", label: "动作" },
                {
                  key: "actor",
                  label: "操作人",
                  render: (item) => (
                    <AccountName
                      name={item.actor_name}
                      username={item.actor_username}
                    />
                  ),
                },
                {
                  key: "workspace_name",
                  label: "所属空间",
                  render: (item) => item.workspace_name || "—",
                },
                {
                  key: "client_ip",
                  label: "来源 IP",
                  render: (item) => item.client_ip || "—",
                },
                {
                  key: "target",
                  label: "目标",
                  render: (item) => (
                    <span className="block max-w-lg wrap-anywhere whitespace-normal">
                      {item.target || "—"}
                    </span>
                  ),
                },
              ]}
            />
          </div>
        )}
      </Panel>
    </div>
  );
}

function Backups() {
  const resource = usePlatformData<{
    backup_dir: string;
    items: PlatformBackupItem[];
  }>("/platform/backups");
  const { data, error, loading, reload } = resource;
  const [creating, setCreating] = useState(false);
  const [downloadBackup, setDownloadBackup] = useState<PlatformBackupItem>();
  async function createBackup() {
    setCreating(true);
    try {
      await api("/platform/backups/create", {}, "POST");
      toast.success("手动备份已创建");
      reload();
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setCreating(false);
    }
  }

  return (
    <Panel
      title="备份清单"
      description={data?.backup_dir}
      action={
        <Button disabled={creating} onClick={() => void createBackup()}>
          {creating ? "正在创建备份…" : "立即创建手动备份"}
        </Button>
      }
    >
      {!data || error ? (
        <LoadFeedback {...resource} />
      ) : (
        <DataTable
          items={data.items}
          columns={[
            { key: "id", label: "备份 ID" },
            {
              key: "kind_label",
              label: "来源",
              render: (item) => <Status value={item.kind_label} />,
            },
            {
              key: "created_at",
              label: "创建时间",
              render: (item) => dateTime(item.created_at),
            },
            {
              key: "db_size",
              label: "数据库",
              render: (item) => bytes(item.db_size),
            },
            {
              key: "attachments_size",
              label: "附件包",
              render: (item) =>
                item.has_attachments
                  ? bytes(item.attachments_size)
                  : `${bytes(item.attachments_size)} · 无附件`,
            },
            {
              key: "integrity",
              label: "SQLite 完整性",
              render: (item) => <Integrity value={item.integrity} />,
            },
            {
              key: "actions",
              label: "操作",
              render: (item) => (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={loading}
                  onClick={() => setDownloadBackup(item)}
                >
                  <Download />
                  下载备份
                </Button>
              ),
            },
          ]}
        />
      )}
      {downloadBackup && (
        <PasswordDialog
          title="下载备份"
          description={`请验证当前密码以下载 ${downloadBackup.id}。`}
          label="当前密码"
          autoComplete="current-password"
          submitLabel="确认下载"
          onClose={() => setDownloadBackup(undefined)}
          onSubmit={(password) =>
            apiDownload(
              "/platform/backups/download",
              { id: downloadBackup.id, password },
              "POST",
              `zhixing-${downloadBackup.kind}-${downloadBackup.name}.zip`,
            )
          }
        />
      )}
    </Panel>
  );
}

function PasswordDialog({
  title,
  description,
  label,
  autoComplete,
  minLength,
  submitLabel,
  onClose,
  onSubmit,
}: {
  title: string;
  description: string;
  label: string;
  autoComplete: "current-password" | "new-password";
  minLength?: number;
  submitLabel: string;
  onClose: () => void;
  onSubmit: (password: string) => Promise<void>;
}) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  function close() {
    setPassword("");
    onClose();
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await onSubmit(password);
      close();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      open
      onOpenChange={(open) => !open && !busy && close()}
      title={title}
      description={description}
    >
      <form className="grid gap-3" onSubmit={submit}>
        <label className="grid gap-1.5 text-sm">
          {label}
          <Input
            type="password"
            required
            autoComplete={autoComplete}
            minLength={minLength}
            value={password}
            disabled={busy}
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={close}
          >
            取消
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? "正在处理…" : submitLabel}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
