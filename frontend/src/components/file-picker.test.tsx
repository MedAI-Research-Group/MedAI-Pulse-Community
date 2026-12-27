import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { FilePicker } from "./shared";
import type { Attachment } from "@/lib/types";

function ImagePicker({ initialSaved = [] }: { initialSaved?: Attachment[] }) {
  const [files, setFiles] = useState<File[]>([]);
  const [saved, setSaved] = useState(initialSaved);
  return (
    <FilePicker
      images
      compact
      files={files}
      onFiles={setFiles}
      saved={saved}
      onSaved={setSaved}
    />
  );
}
function png(name: string) {
  return new File(["test image"], name, {
    type: "image/png",
    lastModified: 123,
  });
}
function drop(files: File[]) {
  fireEvent.drop(screen.getByRole("button", { name: "添加图片" }), {
    dataTransfer: { files },
  });
}

describe("task image uploads", () => {
  it("appends separate selections, ignores duplicates, and can reselect a removed image", async () => {
    const user = userEvent.setup();
    const { container } = render(<ImagePicker />);
    const input =
      container.querySelector<HTMLInputElement>('input[type="file"]')!;
    const first = png("experiment.png"),
      second = png("analysis.png");
    await user.upload(input, first);
    await user.upload(input, first);
    await user.upload(input, second);
    expect(screen.getAllByRole("img")).toHaveLength(2);
    await user.click(
      screen.getByRole("button", { name: "移除 experiment.png" }),
    );
    expect(
      screen.queryByRole("img", { name: "experiment.png" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("img", { name: "analysis.png" })).toBeVisible();
    await user.upload(input, first);
    expect(screen.getAllByRole("img")).toHaveLength(2);
    expect(input.value).toBe("");
  });

  it("accepts multiple dropped images, clears drag feedback, and deduplicates later drops", () => {
    render(<ImagePicker />);
    const area = screen.getByRole("button", { name: "添加图片" });
    fireEvent.dragOver(area);
    expect(area).toHaveClass("dragging");
    const files = [png("experiment.png"), png("analysis.png")];
    drop(files);
    expect(area).not.toHaveClass("dragging");
    expect(screen.getAllByRole("img")).toHaveLength(2);
    drop([files[0]]);
    expect(screen.getAllByRole("img")).toHaveLength(2);
    fireEvent.dragOver(area);
    fireEvent.dragLeave(area);
    expect(area).not.toHaveClass("dragging");
  });

  it("accepts dropped photos without a MIME type and explains link-only drops", () => {
    const error = vi.spyOn(toast, "error");
    render(<ImagePicker />);
    drop([new File(["photo"], "photo.JPG")]);
    expect(screen.getByRole("img", { name: "photo.JPG" })).toBeVisible();
    drop([]);
    expect(error).toHaveBeenLastCalledWith(
      expect.stringContaining("拖入本地图片"),
    );
    drop([new File(["pdf"], "fake.png", { type: "application/pdf" })]);
    expect(screen.getAllByRole("img")).toHaveLength(1);
  });

  it("rejects non-images, empty files and oversized files without losing accepted images", () => {
    const error = vi.spyOn(toast, "error");
    render(<ImagePicker />);
    drop([png("valid.png")]);
    drop([new File(["text"], "notes.txt", { type: "text/plain" })]);
    expect(error).toHaveBeenLastCalledWith("请选择 PNG、JPG、GIF 或 WebP 图片");
    drop([new File([], "empty.png", { type: "image/png" })]);
    expect(error).toHaveBeenLastCalledWith(
      "文件不能为空，且每张不得超过 25 MB",
    );
    const large = png("large.png");
    Object.defineProperty(large, "size", { value: 25 * 1024 * 1024 + 1 });
    drop([large]);
    expect(error).toHaveBeenLastCalledWith(
      "文件不能为空，且每张不得超过 25 MB",
    );
    expect(screen.getAllByRole("img")).toHaveLength(1);
    expect(screen.getByRole("img", { name: "valid.png" })).toBeVisible();
  });

  it("counts saved images toward the ten-image limit and permits additions after removal", async () => {
    const user = userEvent.setup();
    const error = vi.spyOn(toast, "error");
    const saved = Array.from({ length: 9 }, (_, i) => ({
      id: String(i),
      filename: `saved-${i}.png`,
      mime_type: "image/png",
      size: 10,
    }));
    render(<ImagePicker initialSaved={saved} />);
    drop([png("tenth.png")]);
    expect(screen.getAllByRole("img")).toHaveLength(10);
    drop([png("eleventh.png")]);
    expect(error).toHaveBeenLastCalledWith("最多添加 10 个文件");
    expect(
      screen.queryByRole("img", { name: "eleventh.png" }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "移除 saved-0.png" }));
    drop([png("eleventh.png")]);
    expect(screen.getAllByRole("img")).toHaveLength(10);
    expect(screen.getByRole("img", { name: "tenth.png" })).toBeVisible();
    expect(screen.getByRole("img", { name: "eleventh.png" })).toBeVisible();
  });
});
