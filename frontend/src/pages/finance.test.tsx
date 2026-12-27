import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { api, download } from "@/lib/api";
import { Finance } from "./finance";

vi.mock("@/lib/workspace", () => ({
  useWorkspace: () => ({ user: { id: 1, roles: ["finance"] }, search: "" }),
}));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  api: vi.fn(),
  download: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(api).mockReset();
  vi.mocked(download).mockClear();
});

it("exports new matching rows and excludes rows that stopped matching after the on-screen fetch", async () => {
  const old = { id: "old", title: "刚刚到账的报销", status: "材料准备" };
  const statuses = ["材料准备", "已到账"];
  vi.mocked(api)
    .mockResolvedValueOnce({ statuses, items: [old] })
    .mockResolvedValueOnce({
      statuses,
      items: [
        { ...old, status: "已到账" },
        { id: "new", title: "刚发起的报销", status: "材料准备" },
      ],
    });
  const user = userEvent.setup();
  render(<Finance />);
  await screen.findByText(old.title);
  await user.click(screen.getByRole("combobox", { name: "办理状态" }));
  await user.click(screen.getByRole("option", { name: "材料准备" }));
  await user.click(screen.getByRole("button", { name: "查询" }));
  await user.click(screen.getByRole("button", { name: "导出" }));

  expect(download).toHaveBeenCalledOnce();
  const csv = vi.mocked(download).mock.calls[0][1];
  expect(csv).toContain("刚发起的报销");
  expect(csv).not.toContain(old.title);
});

it("filters the ledger and CSV only after querying and clears dates and status on reset", async () => {
  const matching = {
    id: "matching",
    title: "二月实验材料",
    status: "材料准备",
    initiated_at: "2027-02-10",
  };
  const excluded = [
    {
      ...matching,
      id: "early",
      title: "一月实验材料",
      initiated_at: "2027-01-31",
    },
    {
      ...matching,
      id: "late",
      title: "三月实验材料",
      initiated_at: "2027-03-01",
    },
    {
      ...matching,
      id: "received",
      title: "已经到账的实验材料",
      status: "已到账",
    },
  ];
  vi.mocked(api).mockResolvedValue({
    statuses: ["材料准备", "已到账"],
    items: [matching, ...excluded],
  });
  const user = userEvent.setup();
  render(<Finance />);
  await screen.findByText(matching.title);
  const exportButton = screen.getByRole("button", { name: "导出" });
  await user.click(exportButton);
  const initialCsv = vi.mocked(download).mock.lastCall![1];
  for (const item of [matching, ...excluded]) {
    expect(initialCsv).toContain(item.title);
  }

  const status = screen.getByRole("combobox", { name: "办理状态" });
  const from = screen.getByLabelText("发起日期从");
  const to = screen.getByLabelText("发起日期至");
  await user.click(status);
  await user.click(screen.getByRole("option", { name: "材料准备" }));
  fireEvent.change(from, { target: { value: "2027-02-01" } });
  fireEvent.change(to, { target: { value: "2027-02-28" } });
  for (const item of excluded) {
    expect(screen.getByText(item.title)).toBeVisible();
  }
  await user.click(exportButton);
  expect(download).toHaveBeenCalledTimes(2);
  expect(vi.mocked(download).mock.lastCall![1]).toBe(initialCsv);

  await user.click(screen.getByRole("button", { name: "查询" }));
  expect(screen.getByText(matching.title)).toBeVisible();
  await user.click(exportButton);
  expect(download).toHaveBeenCalledTimes(3);
  const filteredCsv = vi.mocked(download).mock.lastCall![1];
  expect(filteredCsv).toContain(matching.title);
  for (const item of excluded) {
    expect(screen.queryByText(item.title)).not.toBeInTheDocument();
    expect(filteredCsv).not.toContain(item.title);
  }

  await user.click(screen.getByRole("button", { name: "重置" }));
  expect(status).toHaveTextContent("全部状态");
  expect(from).toHaveValue("");
  expect(to).toHaveValue("");
  for (const item of excluded) {
    expect(screen.getByText(item.title)).toBeVisible();
  }
  await user.click(exportButton);
  expect(download).toHaveBeenCalledTimes(4);
  expect(vi.mocked(download).mock.lastCall![1]).toBe(initialCsv);
});
