import { useState } from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, within, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Choice, DataTable, FilePicker, FileLinks } from "./shared";
import { setWorkspaceId } from "@/lib/api";
describe("shared controls", () => {
  it("preserves the workspace on attachment downloads and saved image previews", async () => {
    setWorkspaceId(2);
    const files = [
      {
        id: "proof",
        filename: "result.png",
        mime_type: "image/png",
        size: 10,
        url: "/api/attachments/proof?workspace_id=7",
      },
    ];
    render(
      <>
        <FileLinks files={files} />
        <FilePicker
          files={[]}
          onFiles={() => {}}
          saved={files}
          onSaved={() => {}}
          images
        />
        <FilePicker
          files={[]}
          onFiles={() => {}}
          saved={files}
          onSaved={() => {}}
        />
      </>,
    );
    const url = "/api/attachments/proof?workspace_id=7";
    expect(screen.getByRole("link", { name: "result.png" })).toHaveAttribute(
      "href",
      url,
    );
    expect(screen.getByRole("img", { name: "result.png" })).toHaveAttribute(
      "src",
      url,
    );
    const user = userEvent.setup();
    const buttons = screen.getAllByRole("button", { name: "预览 result.png" });
    expect(buttons).toHaveLength(2);
    for (const button of buttons) {
      await user.click(button);
      const preview = within(screen.getByRole("dialog", { name: "图片预览" }));
      expect(preview.getByRole("img", { name: "result.png" })).toHaveAttribute(
        "src",
        url,
      );
      expect(preview.getByRole("link", { name: "下载原图" })).toHaveAttribute(
        "href",
        url,
      );
      await user.keyboard("{Escape}");
    }
    setWorkspaceId("");
  });
  it("keeps required choices invalid until a real option is selected", async () => {
    const user = userEvent.setup();
    function Example() {
      const [value, setValue] = useState("");
      return (
        <form data-testid="form">
          <Choice
            required
            label="成果类型"
            value={value}
            onChange={setValue}
            options={["论文", "专利", "软著"]}
          />
        </form>
      );
    }
    render(<Example />);
    const form = screen.getByTestId("form") as HTMLFormElement;
    expect(form.checkValidity()).toBe(false);
    await user.click(screen.getByRole("combobox"));
    await user.click(screen.getByRole("option", { name: "论文" }));
    expect(form.checkValidity()).toBe(true);
    await user.click(screen.getByRole("combobox"));
    await user.click(screen.getByRole("option", { name: "请选择" }));
    expect(form.checkValidity()).toBe(false);
  });
  it("selects a value with the HTML menu and supports keyboard reopening", async () => {
    const user = userEvent.setup();
    function Example() {
      const [value, setValue] = useState("");
      return (
        <>
          <Choice
            label="任务状态"
            value={value}
            onChange={setValue}
            options={["未开始", "进行中", "已完成"]}
          />
          <output data-testid="saved">{value}</output>
        </>
      );
    }
    render(<Example />);
    await user.click(screen.getByRole("combobox", { name: "任务状态" }));
    await user.click(screen.getByRole("option", { name: "已完成" }));
    expect(screen.getByTestId("saved")).toHaveTextContent("已完成");
    expect(screen.getByRole("combobox")).toHaveTextContent("已完成");
    screen.getByRole("combobox").focus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("listbox")).toBeVisible();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });
  it("sorts actual records and paginates without losing selection", async () => {
    const user = userEvent.setup(),
      selected = vi.fn();
    const items = Array.from({ length: 13 }, (_, i) => ({
      id: String(i),
      title: "项目 " + String(i + 1).padStart(2, "0"),
    }));
    render(
      <DataTable
        items={items}
        columns={[{ key: "title", label: "项目", sortable: true }]}
        selectable
        onSelected={selected}
      />,
    );
    expect(screen.getAllByRole("row")).toHaveLength(11);
    await user.click(screen.getByRole("checkbox", { name: "选择 项目 01" }));
    expect(selected).toHaveBeenLastCalledWith(["0"]);
    await user.click(screen.getByRole("button", { name: "下一页" }));
    expect(screen.getAllByRole("row")).toHaveLength(4);
    await user.click(screen.getByRole("button", { name: "上一页" }));
    expect(
      screen.getByRole("checkbox", { name: "选择 项目 01" }),
    ).toBeChecked();
    await user.click(screen.getByRole("button", { name: "项目" }));
    await user.click(screen.getByRole("button", { name: "项目" }));
    expect(
      within(screen.getAllByRole("row")[1]).getByText("项目 13"),
    ).toBeVisible();
  });
  it("offers only usable page sizes and orders decimal values numerically", async () => {
    const user = userEvent.setup();
    render(
      <DataTable
        items={[
          { id: "larger", amount: 9.9 },
          { id: "smaller", amount: 9.15 },
        ]}
        columns={[{ key: "amount", label: "金额", sortable: true }]}
      />,
    );
    await user.click(screen.getByRole("combobox", { name: "每页条数" }));
    expect(
      screen.getAllByRole("option").map((item) => item.textContent),
    ).toEqual(["10", "20", "50"]);
    await user.click(screen.getByRole("option", { name: "20" }));
    expect(screen.getAllByRole("cell").map((cell) => cell.textContent)).toEqual(
      ["9.9", "9.15"],
    );
    await user.click(screen.getByRole("button", { name: "金额" }));
    expect(screen.getAllByRole("cell").map((cell) => cell.textContent)).toEqual(
      ["9.15", "9.9"],
    );
  });
  it("prunes removed rows from selection after the table data changes", async () => {
    const user = userEvent.setup();
    const selected = vi.fn();
    const first = { id: "first", name: "甲" },
      second = { id: "second", name: "乙" };
    const columns = [{ key: "name", label: "成员" }];
    const view = render(
      <DataTable
        items={[first, second]}
        columns={columns}
        selectable
        onSelected={selected}
      />,
    );
    await user.click(screen.getByRole("checkbox", { name: "选择当前页" }));
    view.rerender(
      <DataTable
        items={[second]}
        columns={columns}
        selectable
        onSelected={selected}
      />,
    );
    expect(selected).toHaveBeenLastCalledWith(["second"]);
    expect(screen.getByText(/已选 1 项/)).toBeVisible();
    view.rerender(
      <DataTable
        items={[first, second]}
        columns={columns}
        selectable
        onSelected={selected}
      />,
    );
    expect(screen.getByRole("checkbox", { name: "选择 甲" })).not.toBeChecked();
  });
  it("removes only the chosen preview and keeps other task images", async () => {
    const user = userEvent.setup();
    const image = new File(["png"], "result.png", { type: "image/png" });
    function Example() {
      const [files, setFiles] = useState<File[]>([]);
      return (
        <>
          <FilePicker
            images
            compact
            files={files}
            onFiles={setFiles}
            onSaved={() => {}}
          />
          <output data-testid="files">{files.length}</output>
          <div>任务行仍保留</div>
        </>
      );
    }
    const { container } = render(<Example />);
    await user.upload(container.querySelector("input[type=file]")!, image);
    expect(screen.getByRole("img", { name: "result.png" })).toBeVisible();
    expect(screen.getByTestId("files")).toHaveTextContent("1");
    await user.click(screen.getByRole("button", { name: "移除 result.png" }));
    expect(screen.getByTestId("files")).toHaveTextContent("0");
    expect(screen.getByText("任务行仍保留")).toBeVisible();
  });
});
