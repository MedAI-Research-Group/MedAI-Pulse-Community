import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { Conferences } from "./conferences";
import type { Entity } from "@/lib/types";

const watch = {
  id: "watch",
  mode: "manual",
  visibility: "group",
  _can_edit: true,
  snapshot: {
    title: "MICCAI",
    label: "全文投稿截止",
    year: 2099,
    deadline: "2099-03-11T11:59:59+00:00",
    website: "https://example.org/conference",
  },
};
const state = {
  conference_watches: [watch],
  accounts: [
    { id: 2, name: "林同学", username: "aaa", role: "student", active: 1 },
    { id: 3, name: "林同学", username: "bbb", role: "student", active: 1 },
    { id: 4, name: "王老师", username: "ccc", role: "teacher", active: 1 },
    { id: 5, name: "停用", username: "ddd", role: "student", active: 0 },
  ],
  todos: [] as Entity[],
};
const workspace = {
  user: { id: 1, role: "teacher" },
  state,
  refresh: vi.fn(),
  search: "",
};
vi.mock("@/lib/workspace", () => ({ useWorkspace: () => workspace }));
vi.mock("@/lib/api", async (load) => ({
  ...(await load<typeof import("@/lib/api")>()),
  api: vi.fn(),
}));
beforeEach(() => {
  workspace.user.role = "teacher";
  state.todos = [];
  vi.mocked(api).mockReset().mockResolvedValue({ editions: [] });
});

it("assigns a shared deadline to two distinct students and previews Beijing time", async () => {
  const user = userEvent.setup();
  render(<Conferences />);
  await user.click(screen.getByRole("button", { name: "指派投稿" }));
  const due = screen.getByLabelText(/内部截稿时间/);
  expect(due).toHaveValue("2099-03-04T19:59:59");
  const save = screen.getByRole("button", { name: "确认指派" });
  expect(save).toBeDisabled();
  expect(screen.queryByText("王老师")).toBeNull();
  expect(screen.queryByText("停用")).toBeNull();
  await user.click(screen.getByRole("checkbox", { name: /aaa/ }));
  await user.click(screen.getByRole("checkbox", { name: /bbb/ }));
  fireEvent.change(due, { target: { value: "2099-03-12T10:00" } });
  expect(save).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "提前 3 天" }));
  await user.click(save);
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith(
      "/conferences/assign",
      expect.objectContaining({
        watch_id: "watch",
        assignee_ids: [2, 3],
        expected_title: "MICCAI",
        expected_deadline: watch.snapshot.deadline,
        due: "2099-03-08T19:59:59+08:00",
      }),
      "POST",
      expect.anything(),
    ),
  );
});

it("shows the sender progress and prevents repeat pending assignments", async () => {
  const user = userEvent.setup();
  const submission = { watch_id: "watch", due: watch.snapshot.deadline };
  state.todos = [
    { id: "t1", owner_id: 2, assigned_by_id: 1, completed: true, submission },
    { id: "t2", owner_id: 3, assigned_by_id: 1, completed: false, submission },
    {
      id: "other",
      owner_id: 4,
      assigned_by_id: 7,
      completed: false,
      submission,
    },
  ];
  render(<Conferences />);
  await user.click(screen.getByRole("button", { name: /投稿进度.*1\/2/ }));
  expect(screen.getByText("已完成")).toBeVisible();
  expect(screen.getByText("待完成")).toBeVisible();
  expect(screen.queryByRole("checkbox", { name: /bbb/ })).toBeNull();
});

it("keeps assignment controls out of student countdowns", async () => {
  workspace.user.role = "student";
  render(<Conferences />);
  await screen.findByRole("heading", { name: "MICCAI 2099" });
  expect(screen.queryByRole("button", { name: "指派投稿" })).toBeNull();
});
