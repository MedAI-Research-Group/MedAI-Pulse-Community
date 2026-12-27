import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Conferences } from "./conferences";
import { api } from "@/lib/api";

const fixture = vi.hoisted(() => ({
  watches: [] as object[],
  search: "",
  setSearch: vi.fn(),
  target: undefined as { id: string; record_id?: string } | undefined,
}));
vi.mock("@/lib/workspace", () => ({
  useWorkspace: () => ({
    state: { conference_watches: fixture.watches },
    search: fixture.search,
    setSearch: fixture.setSearch,
    target: fixture.target,
    refresh: vi.fn(),
  }),
}));
vi.mock("@/lib/api", async (load) => ({
  ...(await load<typeof import("@/lib/api")>()),
  api: vi.fn(),
}));
function watch(title: string, deadline: string | null) {
  return {
    id: title,
    mode: "manual",
    snapshot: { title, year: 2027, deadline, label: "全文投稿截止" },
  };
}
beforeEach(() => {
  fixture.search = "";
  fixture.target = undefined;
  fixture.setSearch.mockClear();
  fixture.watches = [
    watch("FAST", "2000-03-18T11:59:59Z"),
    watch("CVPR", "2099-11-17T11:59:59Z"),
    watch("MICCAI", null),
  ];
  vi.mocked(api).mockResolvedValue({ id: "catalog", editions: [] });
});
describe("followed conference visibility", () => {
  it("shows and focuses an expired watch requested by workbench navigation", async () => {
    fixture.target = { id: "workbench-item", record_id: "FAST" };
    render(<Conferences />);
    await screen.findByRole("heading", { name: "FAST 2027" });
    expect(screen.getByRole("checkbox", { name: "显示已截止" })).toBeChecked();
    expect(screen.getByRole("article", { name: "FAST 2027" })).toHaveFocus();
  });
  it("shows only upcoming and undated watches by default", async () => {
    render(<Conferences />);
    await waitFor(() => expect(api).toHaveBeenCalled());
    expect(
      screen.getByRole("checkbox", { name: "显示已截止" }),
    ).not.toBeChecked();
    expect(
      screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent),
    ).toEqual(["CVPR 2027", "MICCAI 2027"]);
    expect(screen.getByText(/当前显示 2 \/ 3 个已关注节点/)).toBeVisible();
    expect(
      screen.queryByRole("heading", { name: "FAST 2027" }),
    ).not.toBeInTheDocument();
  });
  it("switches to expired only and restores upcoming when unchecked", async () => {
    const user = userEvent.setup();
    render(<Conferences />);
    await user.click(screen.getByRole("checkbox", { name: "显示已截止" }));
    expect(screen.getByRole("heading", { name: "FAST 2027" })).toBeVisible();
    expect(
      screen.queryByRole("heading", { name: "CVPR 2027" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "MICCAI 2027" }),
    ).not.toBeInTheDocument();
    expect(screen.getByText(/当前显示 1 \/ 3 个已关注节点/)).toBeVisible();
    await user.click(screen.getByRole("checkbox", { name: "显示已截止" }));
    expect(screen.getByRole("heading", { name: "CVPR 2027" })).toBeVisible();
    expect(
      screen.queryByRole("heading", { name: "FAST 2027" }),
    ).not.toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: /另有 1 个已截止节点/ }),
    );
    expect(screen.getByRole("checkbox", { name: "显示已截止" })).toBeChecked();
    expect(screen.getByRole("heading", { name: "FAST 2027" })).toBeVisible();
  });
  it("distinguishes a filtered empty result from having no followed conferences", async () => {
    fixture.watches = [watch("FAST", "2000-03-18T11:59:59Z")];
    const user = userEvent.setup();
    render(<Conferences />);
    expect(
      screen.getByRole("heading", { name: "当前筛选没有匹配的会议" }),
    ).toBeVisible();
    expect(screen.queryByText("还没有关注的会议节点")).not.toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: "显示已截止" }));
    expect(screen.getByRole("heading", { name: "FAST 2027" })).toBeVisible();
  });
});
