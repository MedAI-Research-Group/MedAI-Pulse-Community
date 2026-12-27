import { useState, type FormEvent } from "react";
import {
  Plus,
  Users,
  ShieldCheck,
  Download,
  Upload,
  Copy,
  Check,
  Settings2,
  KeyRound,
} from "lucide-react";
import { toast } from "sonner";
import { useWorkspace } from "@/lib/workspace";
import { api, dateTime, download } from "@/lib/api";
import {
  canManageGroup,
  hasAdminRole,
  hasExtraRole,
  isPlatformAdmin,
  isProtectedAccount,
  isStudentAdmin,
  isTeacherPlatformAdmin,
  ownsWorkspace,
} from "@/lib/permissions";
import { refreshAfterWrite } from "@/lib/refresh-after-write";
import { copyText } from "@/lib/utils";
import type { Entity, ExtraRole, User } from "@/lib/types";
import {
  Button,
  Choice,
  Confirm,
  DataTable,
  Field,
  FormFields,
  Heading,
  Input,
  Modal,
  Panel,
  RowMenu,
  SaveFooter,
  Status,
  type FieldSpec,
} from "@/components/shared";
const profileFields: FieldSpec[] = [
  { key: "name", label: "姓名", required: true },
  { key: "title", label: "职称 / 年级" },
  { key: "institution", label: "学校 / 机构" },
  { key: "research_area", label: "研究方向" },
  { key: "email", label: "联系邮箱", type: "email" },
  { key: "phone", label: "联系电话" },
  { key: "avatar_url", label: "头像链接", type: "url", full: true },
  { key: "bio", label: "个人简介", type: "textarea", full: true },
];
export function ProfileDialog({
  mode,
  onClose,
}: {
  mode: "profile" | "password";
  onClose: () => void;
}) {
  const { user, refresh, changePassword } = useWorkspace();
  const [value, setValue] = useState<Entity>(
      mode === "profile"
        ? { ...user! }
        : { id: "", current_password: "", new_password: "", repeat: "" },
    ),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (mode === "password" && value.new_password !== value.repeat)
        throw new Error("两次输入的新密码不一致");
      if (mode === "password") {
        await changePassword(value.current_password, value.new_password);
      } else {
        await api("/profile", value, "PUT");
        void refreshAfterWrite(refresh);
      }
      toast.success(mode === "profile" ? "个人资料已更新" : "密码已更新");
      onClose();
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
      title={mode === "profile" ? "个人资料" : "修改登录密码"}
      description={
        mode === "profile"
          ? "维护研究方向与联系资料。"
          : "使用至少 8 位的新密码，包含字母和数字或符号。"
      }
      wide={mode === "profile"}
    >
      <form onSubmit={save}>
        <FormFields
          fields={
            mode === "profile"
              ? profileFields
              : [
                  {
                    key: "current_password",
                    label: "当前密码",
                    type: "password",
                    required: true,
                    full: true,
                  },
                  {
                    key: "new_password",
                    label: "新密码",
                    type: "password",
                    required: true,
                    full: true,
                  },
                  {
                    key: "repeat",
                    label: "再次输入新密码",
                    type: "password",
                    required: true,
                    full: true,
                  },
                ]
          }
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
export function Accounts() {
  const { state, user, refresh, search, go } = useWorkspace();
  const [applicationGroups, setApplicationGroups] = useState<
    Record<string, string>
  >({});
  const [create, setCreate] = useState(false),
    [roles, setRoles] = useState<User>(),
    [finance, setFinance] = useState(false),
    [admin, setAdmin] = useState(false),
    [reset, setReset] = useState<Entity>(),
    [password, setPassword] = useState(""),
    [remove, setRemove] = useState<Entity>(),
    [busy, setBusy] = useState(false);
  if (!state || !user || !canManageGroup(user)) return null;
  const teacher = user.role === "teacher";
  const teacherPlatformAdmin = isTeacherPlatformAdmin(user);
  const canSetAdmin = teacherPlatformAdmin && roles?.role === "student";
  const accounts = (state.accounts || []).filter(
    (i) =>
      !search ||
      (i.name + i.username).toLowerCase().includes(search.toLowerCase()),
  );
  const pendingStudents = (state.student_registrations ?? []).filter(
    (i: Entity) => i.status === "pending",
  );
  const pendingTeachers = (state.teacher_registrations ?? []).filter(
    (i) => i.status === "pending",
  ).length;
  async function approval(i: Entity, approved: boolean) {
    try {
      await api(
        `/student-registrations/${i.id}/${approved ? "approve" : "reject"}`,
        approved ? { group: applicationGroups[i.id] ?? "" } : {},
      );
      toast.success(approved ? "申请已通过" : "申请已拒绝");
      void refreshAfterWrite(refresh);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }
  return (
    <>
      <Heading
        title="账号与权限"
        description="管理课题组账号、入组申请与多重身份。"
        actions={
          <Button onClick={() => setCreate(true)}>
            <Plus />
            创建账号
          </Button>
        }
      />
      {isPlatformAdmin(user) && (
        <Panel className="mb-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="flex items-center gap-2 text-sm">
              <ShieldCheck size={16} />
              {teacherPlatformAdmin
                ? `当前有 ${pendingTeachers} 条教师注册申请等待审核`
                : "查看平台状态、会话、审计日志与备份"}
            </p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => go("platform-admin")}
            >
              前往平台管理
            </Button>
          </div>
        </Panel>
      )}
      <Panel
        className="mb-6"
        title={state.research_group.name}
        description="学生申请加入时填写课题组识别码。"
        action={
          <Button
            variant="outline"
            size="sm"
            onClick={async () => {
              if (await copyText(state.research_group.join_code))
                toast.success("识别码已复制");
              else toast.error("无法自动复制识别码，请手动复制。");
            }}
          >
            <Copy size={14} />
            <span className="select-text">
              {state.research_group.join_code}
            </span>
          </Button>
        }
      >
        <p className="text-xs text-muted-foreground">
          学生账号可获得管理员身份，用于课题组协管和平台管理。财务数据仅向具有财务管理身份的账号开放。
        </p>
      </Panel>
      {pendingStudents.length > 0 && (
        <Panel
          className="mb-6"
          title="学生入组申请"
          description={`${pendingStudents.length} 条申请等待审核`}
        >
          <div className="mini-list">
            {pendingStudents.map((i: Entity) => (
              <article key={i.id} className="flex-wrap">
                <span className="user-avatar">{i.name.slice(0, 1)}</span>
                <div className="list-content">
                  <strong>
                    {i.name}{" "}
                    <span className="font-normal text-muted-foreground">
                      @{i.username}
                    </span>
                  </strong>
                  <small>
                    {i.email || "未填写邮箱"}
                    {i.group_name ? " · " + i.group_name : ""}
                  </small>
                </div>
                <div className="flex w-full shrink-0 flex-wrap items-center gap-2 sm:w-auto">
                  <div className="w-36">
                    <Choice
                      label={`${i.name}的所属小组`}
                      placeholder="选择小组"
                      options={state.member_group_options ?? []}
                      value={applicationGroups[i.id] ?? ""}
                      onChange={(group) =>
                        setApplicationGroups((current) => ({
                          ...current,
                          [i.id]: group,
                        }))
                      }
                    />
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => approval(i, false)}
                  >
                    拒绝
                  </Button>
                  <Button size="sm" onClick={() => approval(i, true)}>
                    同意
                  </Button>
                </div>
              </article>
            ))}
          </div>
        </Panel>
      )}
      <DataTable
        items={accounts}
        columns={[
          {
            key: "name",
            label: "成员",
            sortable: true,
            render: (i) => (
              <div className="flex items-center gap-3">
                <span className="user-avatar">{i.name.slice(0, 1)}</span>
                <div>
                  <strong className="text-sm font-medium">{i.name}</strong>
                  <small className="record-subtitle">@{i.username}</small>
                </div>
              </div>
            ),
          },
          {
            key: "role",
            label: "身份",
            render: (i) => (
              <div className="flex gap-2">
                <Status value={i.role === "teacher" ? "教师" : "学生"} />
                {hasExtraRole(i, "finance") && <Status value="财务管理" />}
                {isStudentAdmin(i) && <Status value="管理员" />}
              </div>
            ),
          },
          {
            key: "active",
            label: "账号状态",
            render: (i) => <Status value={i.active ? "已启用" : "已停用"} />,
          },
          {
            key: "created_at",
            label: "创建日期",
            render: (i) => (
              <span className="text-xs text-muted-foreground">
                {dateTime(i.created_at)}
              </span>
            ),
          },
          {
            key: "action",
            label: "",
            render: (i) => {
              const self = String(i.id) === String(user.id);
              const protectedAccount = isProtectedAccount(
                i,
                state.research_group,
              );
              const canChangeAccess =
                !self && (teacherPlatformAdmin || !protectedAccount);
              const canSetProtectedFinance =
                !i.is_platform_admin &&
                ((self && !hasAdminRole(i)) ||
                  (isStudentAdmin(i) &&
                    !ownsWorkspace(i, state.research_group)));
              const canSetExtraRoles =
                teacher &&
                (teacherPlatformAdmin ||
                  !protectedAccount ||
                  canSetProtectedFinance);
              if (!canSetExtraRoles && !canChangeAccess) return null;
              return (
                <RowMenu
                  actions={[
                    ...(canSetExtraRoles
                      ? [
                          {
                            label: "设置附加身份",
                            onClick: () => {
                              setRoles(i);
                              setFinance(hasExtraRole(i, "finance"));
                              setAdmin(hasAdminRole(i));
                            },
                          },
                        ]
                      : []),
                    ...(canChangeAccess
                      ? [
                          {
                            label: "重置密码",
                            onClick: () => {
                              setReset(i);
                              setPassword("");
                            },
                          },
                          {
                            label: i.active ? "停用账号" : "启用账号",
                            onClick: async () => {
                              try {
                                await api(
                                  "/accounts/" + i.id,
                                  { active: !i.active },
                                  "PUT",
                                );
                                void refreshAfterWrite(refresh);
                              } catch (e) {
                                toast.error((e as Error).message);
                              }
                            },
                          },
                          {
                            label: "删除账号",
                            danger: true,
                            onClick: () => setRemove(i),
                          },
                        ]
                      : []),
                  ]}
                />
              );
            },
          },
        ]}
      />
      {isStudentAdmin(user) && (
        <div className="mt-6 max-w-3xl space-y-6">
          <ResearchData />
        </div>
      )}
      {create && <CreateAccount onClose={() => setCreate(false)} />}
      <Modal
        open={teacher && !!roles}
        onOpenChange={(v) => !v && setRoles(undefined)}
        title="设置附加身份"
        description={`${roles?.name || ""} · 基础身份保持不变。`}
      >
        <form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!teacher || !roles) return;
            const extraRoles: ExtraRole[] = [];
            if (finance) extraRoles.push("finance");
            if (
              roles.role === "student" &&
              (canSetAdmin ? admin : hasAdminRole(roles))
            )
              extraRoles.push("admin");
            setBusy(true);
            try {
              await api(
                "/accounts/" + roles.id,
                { extra_roles: extraRoles },
                "PUT",
              );
              setRoles(undefined);
              toast.success("身份已更新");
              void refreshAfterWrite(refresh);
            } catch (e) {
              toast.error((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <label className="flex cursor-pointer items-start gap-3 rounded-lg border p-4">
            <input
              type="checkbox"
              aria-label="财务管理"
              className="mt-0.5"
              checked={finance}
              onChange={(e) => setFinance(e.target.checked)}
            />
            <div>
              <strong className="text-sm font-medium">财务管理</strong>
              <p className="mt-2 text-xs leading-6 text-muted-foreground">
                可以查看、登记、修改、删除和导出课题组报销台账。
              </p>
            </div>
          </label>
          {canSetAdmin && (
            <label className="flex cursor-pointer items-start gap-3 rounded-lg border p-4">
              <input
                type="checkbox"
                aria-label="管理员"
                aria-describedby="admin-role-description"
                className="mt-0.5"
                checked={admin}
                onChange={(e) => setAdmin(e.target.checked)}
              />
              <div>
                <strong className="text-sm font-medium">管理员</strong>
                <p
                  id="admin-role-description"
                  className="mt-2 text-xs leading-6 text-muted-foreground"
                >
                  保留学生身份，获得课题组协管和平台管理权限。周报仅向提交者和本组教师开放，教师与管理员账号由教师平台管理员维护。
                </p>
              </div>
            </label>
          )}
          <SaveFooter busy={busy} cancel={() => setRoles(undefined)} />
        </form>
      </Modal>
      <Modal
        open={!!reset}
        onOpenChange={(v) => !v && setReset(undefined)}
        title="重置账号密码"
        description={`为 ${reset?.name || ""} 设置临时密码，成员登录后需要修改。`}
      >
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            try {
              await api("/accounts/" + reset!.id, { password }, "PUT");
              setReset(undefined);
              toast.success("密码已重置");
              void refreshAfterWrite(refresh);
            } catch (e) {
              toast.error((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <Input
            type="password"
            aria-label="临时密码"
            minLength={8}
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="输入至少 8 位临时密码"
          />
          <SaveFooter busy={busy} cancel={() => setReset(undefined)} />
        </form>
      </Modal>
      <Confirm
        open={!!remove}
        onOpenChange={(v) => !v && setRemove(undefined)}
        title="删除账号？"
        description="该成员将无法继续登录，其历史研究记录会保留。"
        onConfirm={async () => {
          await api("/accounts/" + remove!.id, {}, "DELETE");
          toast.success("账号已删除");
          void refreshAfterWrite(refresh);
        }}
      />
    </>
  );
}
function CreateAccount({ onClose }: { onClose: () => void }) {
  const { user, refresh } = useWorkspace();
  const teacher = user?.role === "teacher";
  const [value, setValue] = useState<Entity>({
      id: "",
      username: "",
      name: "",
      role: "student",
      password: "",
    }),
    [finance, setFinance] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  return (
    <Modal
      open
      onOpenChange={(v) => !v && onClose()}
      title="创建课题组账号"
      description={
        teacher
          ? "为成员设置基础身份和初始登录信息。"
          : "为学生设置初始登录信息。"
      }
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            await api("/accounts", {
              username: value.username,
              name: value.name,
              password: value.password,
              role: teacher ? value.role : "student",
              ...(teacher ? { extra_roles: finance ? ["finance"] : [] } : {}),
            });
            toast.success("账号已创建");
            onClose();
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
            { key: "username", label: "登录账号", required: true },
            { key: "name", label: "姓名", required: true },
            ...(teacher
              ? [
                  {
                    key: "role",
                    label: "基础身份",
                    type: "select" as const,
                    options: [
                      { value: "student", label: "学生" },
                      { value: "teacher", label: "教师" },
                    ],
                    required: true,
                  },
                ]
              : []),
            {
              key: "password",
              label: "初始密码（至少 8 位）",
              type: "password",
              required: true,
            },
          ]}
          value={value}
          setValue={setValue}
        />
        {teacher && (
          <label className="mt-5 flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={finance}
              onChange={(e) => setFinance(e.target.checked)}
            />
            同时添加财务管理身份
          </label>
        )}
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
export function Settings() {
  const { state, user, refresh } = useWorkspace();
  const [name, setName] = useState(state?.research_group.name ?? ""),
    [workspaceLabel, setWorkspaceLabel] = useState(
      state?.research_group.workspace_label || "",
    ),
    [rotate, setRotate] = useState(false),
    [busy, setBusy] = useState(false);
  if (!state || user?.role !== "teacher") return null;
  return (
    <>
      <Heading
        title="工作空间设置"
        description="维护课题组信息，安全管理研究数据。"
      />
      <div className="max-w-3xl space-y-6">
        <Panel
          title="课题组信息"
          description="识别码用于学生申请入组。只有课题组负责人可以修改。"
        >
          <form
            className="space-y-5"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              try {
                await api(
                  "/research-group",
                  {
                    name,
                    workspace_label: workspaceLabel,
                    regenerate_code: rotate,
                  },
                  "PUT",
                );
                setRotate(false);
                toast.success("课题组信息已更新");
                void refreshAfterWrite(refresh);
              } catch (e) {
                toast.error((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            <Field
              field={{ key: "name", label: "课题组名称", required: true }}
              value={name}
              onChange={setName}
            />
            <Field
              field={{
                key: "workspace-label",
                label: "管理空间名称",
                placeholder: "例如：研究生、本科生",
              }}
              value={workspaceLabel}
              onChange={setWorkspaceLabel}
            />
            <p className="text-xs leading-6 text-muted-foreground">
              识别码只用于加入当前空间；公告、资源、周报、项目、成果和财务台账按空间独立保存。
            </p>
            <div className="flex items-center justify-between rounded-md border bg-muted/30 p-3 text-xs">
              <span>当前识别码</span>
              <code>{state.research_group.join_code}</code>
            </div>
            <label className="flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={rotate}
                onChange={(e) => setRotate(e.target.checked)}
              />
              保存时重新生成识别码
            </label>
            <Button
              disabled={
                busy ||
                String(state.research_group.owner_user_id) !== String(user.id)
              }
            >
              {busy ? "正在保存…" : "保存设置"}
            </Button>
          </form>
        </Panel>
        <ResearchData />
        <Panel title="使用提示" description="让日常研究协作更顺手。">
          <p className="text-xs leading-7 text-muted-foreground">
            可以使用右上角按钮切换深浅主题，按 Ctrl + K
            快速查找页面与记录。研究数据按课题组隔离，财务台账仅向拥有财务管理身份的成员开放。
          </p>
        </Panel>
      </div>
    </>
  );
}

function ResearchData() {
  const { state, user, refresh } = useWorkspace();
  const [busy, setBusy] = useState(false),
    [payload, setPayload] = useState<Record<string, Entity[]> | null>(null),
    [replace, setReplace] = useState(false);
  if (!state || !canManageGroup(user)) return null;
  const teacher = user?.role === "teacher";
  const collections = [
    "members",
    ...(teacher ? ["reports"] : []),
    "projects",
    "outputs",
    "events",
    "announcements",
    "todos",
    "resource_projects",
    "literature",
    "conference_watches",
  ];
  return (
    <>
      <Panel
        title="导出研究数据"
        description={
          teacher
            ? "导出当前课题组的研究记录。财务数据请在财务管理页面单独导出。"
            : "导出当前课题组的协管记录。个人周报可在「我的周报」导出。"
        }
      >
        <Button
          variant="outline"
          onClick={() =>
            download(
              "MedAI研究数据备份-" +
                new Date().toISOString().slice(0, 10) +
                ".json",
              JSON.stringify(
                Object.fromEntries(
                  collections.map((key) => [key, state[key] || []]),
                ),
                null,
                2,
              ),
            )
          }
        >
          <Download />
          导出 JSON 备份
        </Button>
      </Panel>
      <Panel
        title="导入研究数据"
        description="选择平台导出的 JSON 备份，默认追加到现有记录。"
      >
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!payload) return;
            setBusy(true);
            try {
              await api("/import", { data: payload, replace });
              setPayload(null);
              toast.success("研究数据已导入");
              void refreshAfterWrite(refresh);
            } catch (e) {
              toast.error((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <Input
            type="file"
            accept=".json,application/json"
            aria-label="选择研究数据备份"
            onChange={async (e) => {
              try {
                const file = e.target.files?.[0];
                if (!file) return;
                const data = JSON.parse(await file.text());
                if (
                  !data ||
                  typeof data !== "object" ||
                  Array.isArray(data) ||
                  !Object.values(data).every(Array.isArray)
                )
                  throw new Error("请选择平台导出的 JSON 备份");
                const records = Object.fromEntries(
                  collections
                    .filter((key) => Object.hasOwn(data, key))
                    .map((key) => [key, data[key]]),
                );
                if (!Object.keys(records).length)
                  throw new Error("备份中没有当前账号可导入的研究数据");
                setPayload(records);
              } catch (e) {
                setPayload(null);
                toast.error((e as Error).message);
              }
            }}
          />
          {payload && (
            <p className="text-xs text-muted-foreground">
              已识别 {Object.values(payload).reduce((n, a) => n + a.length, 0)}{" "}
              条记录
            </p>
          )}
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={replace}
              onChange={(e) => setReplace(e.target.checked)}
            />
            导入前清空对应栏目（覆盖已有记录）
          </label>
          <Button disabled={busy || !payload}>
            <Upload />
            导入数据
          </Button>
        </form>
      </Panel>
    </>
  );
}
