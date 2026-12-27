import { useState, type FormEvent } from "react";
import { Check, ChevronDown, GraduationCap, Plus } from "lucide-react";
import { toast } from "sonner";
import { useWorkspace } from "@/lib/workspace";
import { api } from "@/lib/api";
import { Button, Field, Modal, SaveFooter } from "./shared";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "./ui/dropdown-menu";

export function WorkspaceSwitcher({ collapsed }: { collapsed: boolean }) {
  const { user, state, page, switchWorkspace } = useWorkspace();
  const [create, setCreate] = useState(false);
  if (!user || !state || user.role !== "teacher") return null;
  const current = state.research_group;
  const blocked = page === "report-editor";
  return (
    <>
      <div className="workspace-switcher">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="outline"
              className="workspace-trigger"
              data-collapsed={collapsed}
              aria-label={`切换管理空间：${current.workspace_label || current.name}`}
              disabled={blocked}
              title={blocked ? "请先保存或退出周报填写" : "切换管理空间"}
            >
              <GraduationCap className="shrink-0" />
              <span className="workspace-trigger-label">
                {current.workspace_label || "当前管理空间"}
              </span>
              <ChevronDown className="workspace-trigger-chevron size-3 shrink-0" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-60">
            <DropdownMenuLabel>独立管理空间</DropdownMenuLabel>
            {(state.workspaces || []).map(
              (space: {
                id: number;
                name: string;
                workspace_label: string;
              }) => (
                <DropdownMenuItem
                  key={space.id}
                  onSelect={async () => {
                    try {
                      await switchWorkspace(space.id);
                    } catch (error) {
                      toast.error((error as Error).message);
                    }
                  }}
                >
                  <GraduationCap />
                  <span className="flex-1 truncate">
                    {space.workspace_label || space.name}
                  </span>
                  {String(space.id) === String(current.id) && (
                    <Check className="size-4" />
                  )}
                </DropdownMenuItem>
              ),
            )}
            {current.owner_user_id === user.id && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => setCreate(true)}>
                  <Plus />
                  新建独立空间
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {create && <CreateWorkspace onClose={() => setCreate(false)} />}
    </>
  );
}

function CreateWorkspace({ onClose }: { onClose: () => void }) {
  const { state, switchWorkspace } = useWorkspace();
  const [label, setLabel] = useState("本科生");
  const [currentLabel, setCurrentLabel] = useState(
    state!.research_group.workspace_label || "研究生",
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const result = await api("/workspaces", {
        label,
        current_label: currentLabel,
      });
      await switchWorkspace(result.id);
      toast.success("独立管理空间已创建");
      onClose();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      open
      onOpenChange={(open) => !open && !busy && onClose()}
      title="新建独立管理空间"
      description="新空间使用独立的成员、周报、公告、资源、项目、成果及财务台账，继续由当前教师账号管理。"
    >
      <form onSubmit={submit} className="space-y-5">
        {!state!.research_group.workspace_label && (
          <Field
            field={{
              key: "current-space-label",
              label: "现有空间名称",
              required: true,
            }}
            value={currentLabel}
            onChange={setCurrentLabel}
          />
        )}
        <Field
          field={{
            key: "new-space-label",
            label: "新空间名称",
            required: true,
          }}
          value={label}
          onChange={setLabel}
        />
        <p className="rounded-lg border bg-muted/40 p-3 text-xs leading-6 text-muted-foreground">
          现有记录保留在“{currentLabel}
          ”，新空间初始为空。每个空间有自己的入组识别码，学生加入对应空间后只能看到其中的数据。
        </p>
        {error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )}
        <SaveFooter busy={busy} cancel={onClose} label="创建并进入新空间" />
      </form>
    </Modal>
  );
}
