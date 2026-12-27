import { useEffect, useState, type FormEvent } from "react";
import { ArrowRight, Loader2, GraduationCap } from "lucide-react";
import { toast } from "sonner";
import { useWorkspace } from "@/lib/workspace";
import { api } from "@/lib/api";
import type { Entity } from "@/lib/types";
import {
  Button,
  FormFields,
  Input,
  Label,
  Modal,
  SaveFooter,
} from "@/components/shared";

const USERNAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{2,31}$/;

export function Auth() {
  const { login } = useWorkspace();
  const [username, setUsername] = useState(""),
    [password, setPassword] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [register, setRegister] = useState<"student" | "teacher">();
  const [contact, setContact] = useState("");
  useEffect(() => {
    let live = true;
    api<{ admin_contact_email?: string }>("/public-config", undefined, "GET", {
      workspaceId: "",
    })
      .then((config) => {
        if (live) setContact(config.admin_contact_email || "");
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await login(username, password);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="auth-layout">
      <div className="auth-art">
        <div className="app-brand p-0">
          <img src="/assets/medai-logo.png" alt="MedAI 实验室" />
          <div>
            <strong>MedAI课题组</strong>
            <small className="text-slate-400">Research, together.</small>
          </div>
        </div>
        <blockquote>
          让每一次研究推进，
          <br />
          都清晰可见。
          <small>
            连接成员、进展与成果，
            <br />
            为团队积累可持续的研究价值。
          </small>
        </blockquote>
        <p className="text-[11px] text-slate-500">MedAI Research Workspace</p>
      </div>
      <div className="auth-form">
        <div>
          <div className="mb-8 flex items-center gap-2 text-xs text-muted-foreground">
            <GraduationCap size={17} />
            研究工作空间
          </div>
          <h1>欢迎回来</h1>
          <p>登录你的课题组账号，继续今天的研究。</p>
          <form onSubmit={submit}>
            <div className="field">
              <Label htmlFor="login-username">账号</Label>
              <Input
                id="login-username"
                autoComplete="username"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="输入登录账号"
              />
            </div>
            <div className="field">
              <Label htmlFor="login-password">密码</Label>
              <Input
                id="login-password"
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="输入密码"
              />
            </div>
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            <Button disabled={busy} className="w-full">
              {busy ? <Loader2 className="animate-spin" /> : null}登录工作台
              {!busy && <ArrowRight size={15} />}
            </Button>
          </form>
          <div className="mt-6 flex items-center gap-3">
            <div className="h-px flex-1 bg-border" />
            <span className="text-[11px] text-muted-foreground">
              还没有账号？
            </span>
            <div className="h-px flex-1 bg-border" />
          </div>
          <div className="mt-5 grid grid-cols-2 gap-3">
            <Button variant="outline" onClick={() => setRegister("student")}>
              学生申请入组
            </Button>
            <Button variant="outline" onClick={() => setRegister("teacher")}>
              教师注册课题组
            </Button>
          </div>
          <p className="auth-footer">
            学生申请需课题组负责人审核。
            <br />
            教师注册审核通过后，将建立独立课题组。
            {contact && (
              <>
                <br />
                平台管理员邮箱：
                <a className="underline" href={"mailto:" + contact}>
                  {contact}
                </a>
              </>
            )}
          </p>
        </div>
      </div>
      {register && (
        <Registration kind={register} onClose={() => setRegister(undefined)} />
      )}
    </div>
  );
}

export function PasswordChangeRequired() {
  const { changePassword, logout } = useWorkspace();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [repeat, setRepeat] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="grid min-h-dvh place-items-center p-6">
      <section className="w-full max-w-md rounded-lg border bg-card p-6">
        <h1 className="text-xl font-semibold">请修改临时密码</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          新密码至少 8 位，需包含字母和数字或符号。
        </p>
        <form
          className="mt-5 space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void run(async () => {
              if (next !== repeat) throw new Error("两次输入的新密码不一致");
              await changePassword(current, next);
              toast.success("密码已更新");
            });
          }}
        >
          <div className="field">
            <Label htmlFor="temporary-password">当前密码</Label>
            <Input
              id="temporary-password"
              type="password"
              autoComplete="current-password"
              value={current}
              onChange={(event) => setCurrent(event.target.value)}
              required
            />
          </div>
          <div className="field">
            <Label htmlFor="new-password">新密码</Label>
            <Input
              id="new-password"
              type="password"
              autoComplete="new-password"
              minLength={8}
              value={next}
              onChange={(event) => setNext(event.target.value)}
              required
            />
          </div>
          <div className="field">
            <Label htmlFor="repeat-password">再次输入新密码</Label>
            <Input
              id="repeat-password"
              type="password"
              autoComplete="new-password"
              value={repeat}
              onChange={(event) => setRepeat(event.target.value)}
              required
            />
          </div>
          {error && (
            <p role="alert" className="form-error">
              {error}
            </p>
          )}
          <div className="flex justify-between gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => void run(logout)}
            >
              退出登录
            </Button>
            <Button type="submit" disabled={busy}>
              修改密码
            </Button>
          </div>
        </form>
      </section>
    </main>
  );
}

function Registration({
  kind,
  onClose,
}: {
  kind: "student" | "teacher";
  onClose: () => void;
}) {
  const [value, setValue] = useState<Entity>({
      id: "",
      username: "",
      name: "",
      password: "",
      email: "",
      join_code: "",
      institution: "",
      group_name: "",
    }),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  return (
    <Modal
      open
      onOpenChange={(v) => !v && onClose()}
      title={kind === "student" ? "申请加入课题组" : "注册教师课题组"}
      description={
        kind === "student"
          ? "向课题组负责人获取六位识别码，审核后即可登录。"
          : "提交资料后由平台管理员审核。"
      }
      wide
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (!USERNAME_PATTERN.test(value.username.trim())) {
            const accountLabel = kind === "student" ? "学号" : "账号";
            setError(
              `${accountLabel}需为 3–32 位字母、数字、点、横线或下划线，且以字母或数字开头。邮箱请填在「联系邮箱」。`,
            );
            return;
          }
          setBusy(true);
          setError("");
          try {
            const result = await api("/register/" + kind, value);
            toast.success(result.message || "申请已提交，请等待审核");
            onClose();
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <FormFields
          fields={[
            {
              key: "username",
              label: kind === "student" ? "登录账号（学号）" : "登录账号",
              required: true,
            },
            { key: "name", label: "姓名", required: true },
            ...(kind === "student"
              ? [
                  {
                    key: "join_code",
                    label: "六位课题组识别码",
                    required: true,
                  },
                ]
              : [
                  { key: "group_name", label: "课题组名称", required: true },
                  { key: "institution", label: "学校 / 机构", required: true },
                ]),
            {
              key: "email",
              label: "联系邮箱",
              type: "email",
              required: kind === "teacher",
            },
            {
              key: "password",
              label: "密码（至少 8 位，含字母和数字 / 符号）",
              type: "password",
              required: true,
              full: true,
            },
          ]}
          value={value}
          setValue={setValue}
        />
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <SaveFooter busy={busy} cancel={onClose} label="提交申请" />
      </form>
    </Modal>
  );
}
