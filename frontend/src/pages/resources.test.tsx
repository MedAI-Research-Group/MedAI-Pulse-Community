import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { Resources } from "./resources";
import type { Entity } from "@/lib/types";

const state = {
  resource_projects: [{ id: "project", name: "实验工具" }],
  literature: [
    {
      id: "missing",
      title: "未分配的资源",
      doi: "/docs/help",
      category: "代码",
      visibility: "subgroup",
      _favorited: true,
    },
    {
      id: "removed",
      title: "原项目已删除的资源",
      resource_project_id: "old",
      doi: "data:text/plain,blocked",
      category: "文献",
      visibility: "group",
      _favorited: true,
    },
    {
      id: "legacy",
      title: "原格式归类的资源",
      project_id: "project",
      category: "文献",
      visibility: "subgroup",
    },
  ] as Entity[],
};
vi.mock("@/lib/workspace", () => ({
  useWorkspace: () => ({
    state,
    user: { role: "teacher", id: 1 },
    refresh: vi.fn(),
    search: "",
  }),
}));

it("lists both missing and dangling project links under 未归类", async () => {
  const user = userEvent.setup();
  render(<Resources />);
  const ungrouped = screen.getByRole("button", { name: /^未归类/ });
  expect(ungrouped).toHaveTextContent("2");
  await user.click(ungrouped);
  expect(screen.getByRole("button", { name: "未分配的资源" })).toBeVisible();
  expect(
    screen.getByRole("button", { name: "原项目已删除的资源" }),
  ).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "原格式归类的资源" }),
  ).not.toBeInTheDocument();
});

it("queries resource type and scope, toggles favorites immediately, and resets all three", async () => {
  const user = userEvent.setup();
  render(<Resources />);
  const [code, groupResource, subgroupResource] = state.literature;
  const category = screen.getByRole("combobox", { name: "资源类型" });
  const scope = screen.getByRole("combobox", { name: "共享范围" });
  const favorites = screen.getByRole("button", { name: "只看收藏" });
  const expectAllResources = () => {
    for (const { title } of state.literature) {
      expect(screen.getByRole("button", { name: title })).toBeVisible();
    }
  };

  await user.click(category);
  await user.click(screen.getByRole("option", { name: "文献" }));
  await user.click(scope);
  await user.click(screen.getByRole("option", { name: "小组共享" }));
  expectAllResources();

  expect(favorites).toHaveAttribute("type", "button");
  await user.click(favorites);
  expect(favorites).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("button", { name: code.title })).toBeVisible();
  expect(
    screen.getByRole("button", { name: groupResource.title }),
  ).toBeVisible();
  expect(
    screen.queryByRole("button", { name: subgroupResource.title }),
  ).not.toBeInTheDocument();

  await user.click(favorites);
  expectAllResources();
  await user.click(screen.getByRole("button", { name: "查询" }));
  expect(
    screen.getByRole("button", { name: subgroupResource.title }),
  ).toBeVisible();
  expect(
    screen.queryByRole("button", { name: code.title }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: groupResource.title }),
  ).not.toBeInTheDocument();

  await user.click(favorites);
  expect(
    screen.queryByRole("button", { name: subgroupResource.title }),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "重置" }));
  expect(category).toHaveTextContent("全部类型");
  expect(scope).toHaveTextContent("全部范围");
  expect(favorites).toHaveAttribute("aria-pressed", "false");
  expectAllResources();
});

it.each([
  ["https://example.test/download", "https://example.test/download"],
  ["http://example.test/download", "http://example.test/download"],
  ["/docs/help", "/docs/help"],
  ["//example.test/download", undefined],
  ["/\\example.test/download", undefined],
  ["data:text/plain,blocked", undefined],
])(
  "renders a clickable link only for allowed resource URLs (%s)",
  async (doi, href) => {
    const item = state.literature[0];
    const original = item.doi;
    item.doi = doi;
    try {
      const user = userEvent.setup();
      render(<Resources />);
      await user.click(screen.getByRole("button", { name: item.title }));
      if (href)
        expect(
          screen.getByRole("link", { name: "打开在线资源" }),
        ).toHaveAttribute("href", href);
      else {
        expect(
          screen.queryByRole("link", { name: "打开在线资源" }),
        ).not.toBeInTheDocument();
        expect(screen.getByText(doi)).toBeVisible();
      }
    } finally {
      item.doi = original;
    }
  },
);
