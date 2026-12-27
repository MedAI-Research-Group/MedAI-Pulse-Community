import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { CollectionPage } from "./collections";

const members = [
  { id: "1", name: "林同学", status: "在岗", group: "医学视觉组" },
  { id: "2", name: "黄同学", status: "请假", group: "医学视觉组" },
  { id: "3", name: "蒋同学", status: "在岗", group: "算法组" },
];
const projects = [
  { id: "4", name: "已完成的项目", status: "已完成", group: "算法组" },
  { id: "5", name: "进行中的项目", status: "进行中", group: "算法组" },
];

vi.mock("@/lib/workspace", () => ({
  useWorkspace: () => ({
    state: { members, projects },
    user: { role: "student", id: 1 },
    search: "",
  }),
}));

it("queries member status and group together and clears both on reset", async () => {
  const user = userEvent.setup();
  render(<CollectionPage collection="members" />);
  const status = screen.getByRole("combobox", { name: "状态筛选" });
  const group = screen.getByRole("combobox", { name: "小组筛选" });
  await user.click(status);
  await user.click(screen.getByRole("option", { name: "在岗" }));
  await user.click(group);
  await user.click(screen.getByRole("option", { name: "医学视觉组" }));
  for (const { name } of members) expect(screen.getByText(name)).toBeVisible();

  await user.click(screen.getByRole("button", { name: "查询" }));
  expect(screen.getByText(members[0].name)).toBeVisible();
  expect(screen.queryByText(members[1].name)).not.toBeInTheDocument();
  expect(screen.queryByText(members[2].name)).not.toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "重置" }));
  expect(status).toHaveTextContent("全部状态");
  expect(group).toHaveTextContent("全部小组");
  for (const { name } of members) expect(screen.getByText(name)).toBeVisible();
});

it("clears draft and applied filters when switching collections", async () => {
  const user = userEvent.setup();
  const view = render(<CollectionPage collection="members" />);
  await user.click(screen.getByRole("combobox", { name: "小组筛选" }));
  await user.click(screen.getByRole("option", { name: "医学视觉组" }));
  await user.click(screen.getByRole("button", { name: "查询" }));
  expect(screen.queryByText(members[2].name)).not.toBeInTheDocument();
  await user.click(screen.getByRole("combobox", { name: "状态筛选" }));
  await user.click(screen.getByRole("option", { name: "请假" }));

  view.rerender(<CollectionPage collection="projects" />);
  const status = screen.getByRole("combobox", { name: "状态筛选" });
  expect(status).toHaveTextContent("全部状态");
  for (const { name } of projects) expect(screen.getByText(name)).toBeVisible();

  await user.click(status);
  await user.click(screen.getByRole("option", { name: "已完成" }));
  await user.click(screen.getByRole("button", { name: "查询" }));
  expect(screen.queryByText(projects[1].name)).not.toBeInTheDocument();

  view.rerender(<CollectionPage collection="members" />);
  expect(screen.getByRole("combobox", { name: "状态筛选" })).toHaveTextContent(
    "全部状态",
  );
  expect(screen.getByRole("combobox", { name: "小组筛选" })).toHaveTextContent(
    "全部小组",
  );
  for (const { name } of members) expect(screen.getByText(name)).toBeVisible();
});
