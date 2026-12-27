import { toast } from "sonner";

export function transferredFiles(data: DataTransfer): File[] {
  if (data.files?.length) return Array.from(data.files);
  return Array.from(data.items ?? [])
    .filter((item) => item.kind === "file")
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null);
}

export function droppedFiles(data: DataTransfer, images: boolean) {
  const files = transferredFiles(data);
  if (images && !files.length)
    toast.error("没有收到图片文件，请拖入本地图片或复制截图后粘贴");
  return files;
}

function imageFile(file: File) {
  // Dropped files can lack a MIME type, while screenshots can lack a suffix.
  const ext = /\.(png|jpe?g|gif|webp)$/i.exec(file.name)?.[1].toLowerCase();
  const format = ext === "jpg" ? "jpeg" : ext;
  const type = file.type || (format ? "image/" + format : "");
  const mime = /^image\/(png|jpeg|gif|webp)$/.exec(type)?.[1];
  if (!mime || (file.type && format === mime)) return file;
  const name = format === mime ? file.name : `${file.name || "截图"}.${mime}`;
  return new File([file], name, {
    type,
    lastModified: file.lastModified,
  });
}

export function appendPickedFiles(
  files: File[],
  added: File[],
  savedCount: number,
  images: boolean,
): File[] | undefined {
  if (!added.length) return;
  if (added.some((file) => file.size > 25 * 1024 * 1024 || !file.size)) {
    toast.error("文件不能为空，且每张不得超过 25 MB");
    return;
  }
  const next = [...files];
  for (const file of images ? added.map(imageFile) : added) {
    if (images && !/^image\/(png|jpeg|gif|webp)$/.test(file.type)) {
      toast.error("请选择 PNG、JPG、GIF 或 WebP 图片");
      return;
    }
    if (
      !next.some(
        (x) =>
          x.name === file.name &&
          x.size === file.size &&
          x.lastModified === file.lastModified,
      )
    )
      next.push(file);
  }
  if (savedCount + next.length > 10) {
    toast.error("最多添加 10 个文件");
    return;
  }
  return next;
}
