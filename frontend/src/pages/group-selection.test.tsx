import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { Accounts } from "./admin";
import { CollectionPage, RecordEditor } from "./collections";
import type { Entity } from "@/lib/types";

const memberGroups = ["医学视觉组", "医学语言组", "报告生成组", "数据要素组"];
const workspace = {
  user: { id: 1, name: "教师", role: "teacher" },
  state: {
    research_group: { name: "测试课题组", join_code: "ABC234" },
    member_group_options: [...memberGroups, "已有小组"],
    members: [] as Entity[],
    events: [] as Entity[],
    student_registrations: [
      { id: "12", name: "测试同学", username: "2026000001", status: "pending" },
    ],
  },
  refresh: vi.fn(),
  search: "",
};

vi.mock("@/lib/workspace", () => ({ useWorkspace: () => workspace }));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  api: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(api).mockReset().mockResolvedValue({ ok: true });
  workspace.user.role = "teacher";
  workspace.user.name = "教师";
  workspace.state.members = [];
  workspace.state.events = [];
  workspace.refresh.mockClear();
});

it("reports partial group assignment and retries only the failed members", async () => {
  workspace.state.members = [
    { id: "A", name: "学生甲", group: "医学视觉组" },
    { id: "B", name: "学生乙", group: "医学视觉组" },
    { id: "C", name: "学生丙", group: "医学视觉组" },
  ];
  vi.mocked(api)
    .mockResolvedValueOnce({ ok: true })
    .mockRejectedValueOnce(new Error("服务器繁忙"))
    .mockResolvedValue({ ok: true });
  const user = userEvent.setup();
  render(<CollectionPage collection="members" />);
  await user.click(screen.getByRole("checkbox", { name: "选择当前页" }));
  await user.click(screen.getByRole("button", { name: "分配小组 · 3 人" }));
  await user.click(screen.getByRole("combobox", { name: "所属小组" }));
  await user.click(screen.getByRole("option", { name: "医学语言组" }));
  await user.click(screen.getByRole("button", { name: "保存" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "已更新 2 人，1 人分配失败",
  );
  expect(screen.getByRole("alert")).toHaveTextContent("学生乙");
  expect(workspace.refresh).toHaveBeenCalledOnce();
  await user.click(screen.getByRole("button", { name: "保存" }));
  expect(vi.mocked(api).mock.calls.map(([path]) => path)).toEqual([
    "/records/members/A",
    "/records/members/B",
    "/records/members/C",
    "/records/members/B",
  ]);
});

it("shows workspace-scoped attachments in read-only bookings", async () => {
  workspace.user.role = "student";
  workspace.state.events = [
    {
      id: "booking",
      title: "讨论预约",
      type: "appointment",
      attachments: [
        {
          id: "paper",
          filename: "议程.pdf",
          size: 100,
          url: "/api/attachments/paper?workspace_id=7",
        },
      ],
    },
  ];
  const user = userEvent.setup();
  vi.mocked(api)
    .mockResolvedValueOnce({ events: [] })
    .mockResolvedValueOnce(workspace.state.events[0]);
  render(<CollectionPage collection="events" />);
  await user.click(screen.getByRole("button", { name: "更多操作" }));
  await user.click(screen.getByRole("menuitem", { name: "查看详情" }));
  expect(
    await screen.findByRole("link", { name: /议程\.pdf/ }),
  ).toHaveAttribute("href", "/api/attachments/paper?workspace_id=7");
});

it("submits the selected member group with a student approval", async () => {
  const user = userEvent.setup();
  render(<Accounts />);
  await user.click(
    screen.getByRole("combobox", { name: "测试同学的所属小组" }),
  );
  for (const name of memberGroups) {
    expect(screen.getByRole("option", { name })).toBeInTheDocument();
  }
  await user.click(screen.getByRole("option", { name: "报告生成组" }));
  await user.click(screen.getByRole("button", { name: "同意" }));
  expect(api).toHaveBeenCalledWith("/student-registrations/12/approve", {
    group: "报告生成组",
  });
});

it("allows a teacher to select an existing or custom group when editing a member", async () => {
  const user = userEvent.setup();
  render(
    <RecordEditor
      collection="members"
      item={{ id: "member-1", name: "测试同学", group: "已有小组" }}
      onClose={vi.fn()}
    />,
  );
  const group = screen.getByRole("combobox", { name: "所属小组" });
  expect(group).toHaveTextContent("已有小组");
  await user.click(group);
  await user.click(screen.getByRole("option", { name: "自定义小组" }));
  await user.type(
    screen.getByRole("textbox", { name: "自定义小组名称" }),
    "临床统计组",
  );
  await user.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith(
      "/records/members/member-1",
      expect.objectContaining({ group: "临床统计组" }),
      "PUT",
      expect.objectContaining({ workspaceId: expect.any(String) }),
    ),
  );
});
