import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import App from "./App";
import { TooltipProvider } from "./components/ui/tooltip";
import { WorkspaceProvider } from "./lib/workspace";

vi.mock("recharts", async (original) => ({
  ...(await original<typeof import("recharts")>()),
  ResponsiveContainer: () => null,
}));

const studentPaper = {
  id: "student-paper",
  title: "学生负责的论文",
  type: "论文",
  stage: "撰写",
  responsible: "林同学",
};
const otherPatent = {
  id: "other-patent",
  title: "其他成员的专利",
  type: "专利",
  stage: "受理",
  responsible: "陈同学",
};

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
});

async function openOverview(
  role: "student" | "teacher",
  outputsButtonName: string,
  outputs = [studentPaper, otherPatent],
) {
  const user = {
    id: 1,
    username: "test-user",
    name: role === "student" ? "林同学" : "王老师",
    role,
    roles: [],
    group_id: 1,
  };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    if (url === "/api/me") return Response.json({ user, csrf: "test-csrf" });
    if (url === "/api/state")
      return Response.json({
        user,
        outputs,
        research_group: { id: 1, name: "课题组" },
        reports: [],
        projects: [],
        members: [],
        events: [],
        workspaces: [],
        report_schedule: {
          week: 1,
          opens_at: "2026-12-06T10:00:00+08:00",
          closes_at: "2026-12-08T18:00:00+08:00",
        },
      });
    if (url === "/api/workbench")
      return Response.json({ items: [], counts: {} });
    throw new Error(`Unexpected request ${url}`);
  });
  render(
    <WorkspaceProvider>
      <TooltipProvider>
        <App />
      </TooltipProvider>
    </WorkspaceProvider>,
  );
  const userEvents = userEvent.setup();
  await screen.findByRole("button", { name: "总览" });
  const overview = within(screen.getByRole("main"));
  await userEvents.click(
    await overview.findByRole("button", { name: outputsButtonName }),
  );
  await screen.findByRole("heading", { name: "成果全过程管理" });
  return userEvents;
}

it("shows the student's output count and opens the matching outputs", async () => {
  const user = await openOverview("student", "科研成果 1");
  expect(screen.getByRole("combobox", { name: "负责人" })).toHaveTextContent(
    "林同学",
  );
  expect(
    screen.getByRole("button", { name: studentPaper.title }),
  ).toBeVisible();
  expect(
    screen.queryByRole("button", { name: otherPatent.title }),
  ).not.toBeInTheDocument();
  expect(screen.getByText("显示 1 / 2 项成果")).toBeVisible();

  await user.click(screen.getByRole("button", { name: "重置" }));
  expect(screen.getByRole("combobox", { name: "负责人" })).toHaveTextContent(
    "全部负责人",
  );
  expect(screen.getByRole("button", { name: otherPatent.title })).toBeVisible();
});

it("shows zero and keeps the student's filter selected with no matching outputs", async () => {
  await openOverview("student", "科研成果 0", [otherPatent]);
  expect(screen.getByRole("combobox", { name: "负责人" })).toHaveTextContent(
    "林同学",
  );
  expect(screen.getByText("显示 0 / 1 项成果")).toBeVisible();
});

it("opens the unfiltered outputs from the teacher's overview", async () => {
  await openOverview("teacher", "科研成果");
  expect(screen.getByRole("combobox", { name: "负责人" })).toHaveTextContent(
    "全部负责人",
  );
  expect(
    screen.getByRole("button", { name: studentPaper.title }),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: otherPatent.title })).toBeVisible();
});
