import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { Outputs } from "./outputs";
import { Reports } from "./reports";

const memberGroups = ["医学视觉组", "医学语言组", "报告生成组", "数据要素组"];
const workspace = {
  user: { id: 1, role: "teacher" },
  state: {
    member_group_options: memberGroups,
    reports: [],
    output_member_groups: { imported: "医学视觉组" },
    output_workflows: { 论文: { stages: ["撰写"] } },
    outputs: [
      {
        id: "imported",
        title: "导入的论文",
        type: "论文",
        stage: "撰写",
        group: "",
      },
      {
        id: "ungrouped",
        title: "未匹配的论文",
        type: "论文",
        stage: "撰写",
        group: "",
      },
      {
        id: "custom",
        title: "指定小组的论文",
        type: "论文",
        stage: "撰写",
        group: "自定义课题组",
      },
    ],
  },
  refresh: vi.fn(),
  go: vi.fn(),
  search: "",
};

vi.mock("@/lib/workspace", () => ({ useWorkspace: () => workspace }));

it("shows member group options before any weekly reports are submitted", async () => {
  const user = userEvent.setup();
  render(<Reports />);
  await user.click(screen.getByRole("combobox", { name: "所属小组" }));
  for (const group of memberGroups) {
    expect(screen.getByRole("option", { name: group })).toBeInTheDocument();
  }
});

it("filters results by the responsible member's group and keeps manual group options", async () => {
  const user = userEvent.setup();
  render(<Outputs />);
  await user.click(screen.getByRole("combobox", { name: "所属小组" }));
  for (const group of [...memberGroups, "自定义课题组", "未分组"]) {
    expect(screen.getByRole("option", { name: group })).toBeInTheDocument();
  }
  await user.click(screen.getByRole("option", { name: "医学视觉组" }));
  expect(screen.getByRole("button", { name: "未匹配的论文" })).toBeVisible();
  expect(screen.getByRole("button", { name: "指定小组的论文" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "查询" }));
  expect(
    screen.getByRole("button", { name: "导入的论文" }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "未匹配的论文" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "指定小组的论文" }),
  ).not.toBeInTheDocument();
});
