import { useState, useRef, useEffect, type ReactNode } from "react";
import {
  Plus,
  Search,
  X,
  FileText,
  Loader2,
  UploadCloud,
  File,
  Image,
  Trash2,
  MoreHorizontal,
  ArrowUpDown,
  Inbox,
  ChevronLeft,
  ChevronRight,
  Download,
} from "lucide-react";
import { toast } from "sonner";
import { appendPickedFiles, droppedFiles } from "@/lib/picked-files";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Textarea } from "./ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from "./ui/alert-dialog";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "./ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { attachmentUrl } from "@/lib/api";
import type { Attachment, Entity } from "@/lib/types";

export { Button, Input, Label, Textarea };
export function Status({ value }: { value?: string }) {
  const color =
    /已完成|已批阅|已确认|已到账|发表|授权|登记完成|录用|低|已开放|已启用/.test(
      value || "",
    )
      ? "green"
      : /进行中|开发中|撰写|已投稿|在岗/.test(value || "")
        ? "blue"
        : /需修改|返修|补正|退回|提交已暂停/.test(value || "")
          ? "orange"
          : /审稿中|导师审阅|内部审核|审核中|受理/.test(value || "")
            ? "purple"
            : /拒稿|逾期|紧急|高/.test(value || "")
              ? "red"
              : /待|准备|材料|讨论中|中/.test(value || "")
                ? "amber"
                : "gray";
  return (
    <span className={`status status-${color}`}>
      <i />
      {value || "未设置"}
    </span>
  );
}
export function Choice({
  value,
  onChange,
  options,
  label,
  placeholder = "请选择",
  disabled = false,
  className,
  required = false,
  allowEmpty = true,
  id,
}: {
  value: string;
  onChange: (s: string) => void;
  options: (string | { value: string; label: string; disabled?: boolean })[];
  label: string;
  required?: boolean;
  allowEmpty?: boolean;
  id?: string;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <Select
      value={value || ""}
      onValueChange={(s) => onChange(s === "__empty" ? "" : s)}
      disabled={disabled}
      required={required}
    >
      <SelectTrigger
        id={id}
        aria-label={label}
        className={cn("w-full", className)}
      >
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent position="popper" className="max-h-80">
        {allowEmpty && <SelectItem value="__empty">{placeholder}</SelectItem>}
        {options
          .filter((o) =>
            typeof o === "string" ? Boolean(o) : Boolean(o.value),
          )
          .map((o) => {
            const item = typeof o === "string" ? { value: o, label: o } : o;
            return (
              <SelectItem
                key={item.value}
                value={item.value}
                disabled={item.disabled}
              >
                {item.label}
              </SelectItem>
            );
          })}
      </SelectContent>
    </Select>
  );
}
export function FilterForm({
  children,
  onSubmit,
  onReset,
}: {
  children: ReactNode;
  onSubmit: () => void;
  onReset: () => void;
}) {
  return (
    <form
      className="toolbar-filters"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      {children}
      <Button type="submit">
        <Search size={14} />
        查询
      </Button>
      <Button type="button" variant="ghost" onClick={onReset}>
        重置
      </Button>
    </form>
  );
}

export interface FieldSpec {
  key: string;
  label: string;
  type?: string;
  options?: (string | { value: string; label: string })[];
  required?: boolean;
  full?: boolean;
  placeholder?: string;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
}
export function Field({
  field,
  value,
  onChange,
}: {
  field: FieldSpec;
  value: any;
  onChange: (value: any) => void;
}) {
  const id = "field-" + field.key;
  return (
    <div className={cn("field", field.full && "col-span-full")}>
      <Label htmlFor={id}>
        {field.label}
        {field.required && <span className="ml-1 text-destructive">*</span>}
      </Label>
      {field.type === "select" ? (
        <Choice
          label={field.label}
          id={id}
          required={field.required}
          value={String(value ?? "")}
          onChange={onChange}
          options={field.options || []}
          placeholder={field.placeholder}
          disabled={field.disabled}
        />
      ) : field.type === "textarea" ? (
        <Textarea
          id={id}
          value={value ?? ""}
          onChange={(e) => onChange(e.target.value)}
          placeholder={field.placeholder}
          required={field.required}
          rows={3}
        />
      ) : (
        <Input
          id={id}
          type={field.type || "text"}
          value={value ?? ""}
          onChange={(e) =>
            onChange(
              field.type === "number" && e.target.value !== ""
                ? Number(e.target.value)
                : e.target.value,
            )
          }
          required={field.required}
          disabled={field.disabled}
          min={field.min}
          max={field.max}
          step={field.step ?? (field.type === "number" ? "any" : undefined)}
          placeholder={field.placeholder}
        />
      )}
    </div>
  );
}
export function FormFields({
  fields,
  value,
  setValue,
}: {
  fields: FieldSpec[];
  value: Entity;
  setValue: (value: Entity) => void;
}) {
  return (
    <div className="form-grid">
      {fields.map((field) => (
        <Field
          key={field.key}
          field={field}
          value={value[field.key]}
          onChange={(next) => setValue({ ...value, [field.key]: next })}
        />
      ))}
    </div>
  );
}
function useRestoreFocus() {
  const opener = useRef<HTMLElement | null>(null);
  return {
    onOpenAutoFocus() {
      opener.current = null;
      const focused = document.activeElement;
      if (!(focused instanceof HTMLElement) || focused === document.body)
        return;
      const menuTrigger = focused
        .closest("[role=menu]")
        ?.getAttribute("aria-labelledby");
      opener.current =
        (menuTrigger && document.getElementById(menuTrigger)) || focused;
    },
    onCloseAutoFocus(event: Event) {
      if (!opener.current?.isConnected) return;
      event.preventDefault();
      opener.current.focus({ preventScroll: true });
      opener.current = null;
    },
  };
}

export function Modal({
  open,
  onOpenChange,
  title,
  description,
  children,
  wide = false,
}: {
  open: boolean;
  onOpenChange: (s: boolean) => void;
  title: string;
  description?: string | null;
  children: ReactNode;
  wide?: boolean;
}) {
  const focus = useRestoreFocus();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        {...focus}
        {...(description === null ? { "aria-describedby": undefined } : {})}
        className={cn("app-dialog", wide && "sm:max-w-3xl")}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description !== null && (
            <DialogDescription>
              {description || "填写并保存相关信息。"}
            </DialogDescription>
          )}
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}
export function SaveFooter({
  busy,
  disabled = false,
  cancel,
  label = "保存",
}: {
  busy: boolean;
  disabled?: boolean;
  cancel: () => void;
  label?: string;
}) {
  return (
    <DialogFooter className="form-footer">
      <Button type="button" variant="outline" onClick={cancel}>
        取消
      </Button>
      <Button disabled={busy || disabled} type="submit">
        {busy && <Loader2 className="animate-spin" />}
        {busy ? "正在保存…" : label}
      </Button>
    </DialogFooter>
  );
}
export function Confirm({
  open,
  onOpenChange,
  title,
  description,
  onConfirm,
  confirmLabel,
}: {
  open: boolean;
  onOpenChange: (b: boolean) => void;
  title: string;
  description: string;
  onConfirm: () => Promise<void>;
  confirmLabel?: string;
}) {
  const [busy, setBusy] = useState(false);
  const focus = useRestoreFocus();
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent {...focus}>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>取消</AlertDialogCancel>
          <Button
            variant="destructive"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm();
                onOpenChange(false);
              } catch (e) {
                toast.error((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? (
              <Loader2 className="animate-spin" />
            ) : (
              !confirmLabel && <Trash2 />
            )}
            {confirmLabel ?? "确认删除"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
export function Empty({
  title = "暂无记录",
  description = "新的记录会显示在这里。",
  action,
}: {
  title?: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <span className="empty-icon">
        <Inbox size={23} />
      </span>
      <h3>{title}</h3>
      <p>{description}</p>
      {action}
    </div>
  );
}
export function Heading({
  title,
  description,
  actions,
}: {
  title: string;
  description: string;
  actions?: ReactNode;
}) {
  return (
    <div className="page-heading">
      <div>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">{actions}</div>
    </div>
  );
}
export function Panel({
  title,
  description,
  action,
  children,
  className,
  hidden,
}: {
  title?: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  hidden?: boolean;
}) {
  return (
    <section className={cn("panel", className)} hidden={hidden}>
      {title && (
        <header className="panel-heading">
          <div>
            <h2>{title}</h2>
            {description && <p>{description}</p>}
          </div>
          {action}
        </header>
      )}
      {children}
    </section>
  );
}
export function Stat({
  label,
  value,
  note,
  icon,
}: {
  label: string;
  value: ReactNode;
  note?: string;
  icon: ReactNode;
}) {
  return (
    <article className="stat-card">
      <div>
        <span>{label}</span>
        {icon}
      </div>
      <strong>{value}</strong>
      <small>{note}</small>
    </article>
  );
}
export function SearchBox({
  value,
  onChange,
  placeholder = "搜索…",
}: {
  value: string;
  onChange: (s: string) => void;
  placeholder?: string;
}) {
  return (
    <div className="search-field">
      <Search size={16} />
      <Input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
      />
      {value && (
        <button
          type="button"
          aria-label="清空搜索"
          onClick={() => onChange("")}
        >
          <X size={14} />
        </button>
      )}
    </div>
  );
}
export function RowMenu({
  actions,
}: {
  actions: { label: string; onClick: () => void; danger?: boolean }[];
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label="更多操作">
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {actions.map((action) => (
          <DropdownMenuItem
            key={action.label}
            className={action.danger ? "text-destructive" : ""}
            onClick={action.onClick}
          >
            {action.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
export interface Column<T> {
  key: string;
  label: string;
  render?: (item: T) => ReactNode;
  sortable?: boolean;
}

function compareValues(a: unknown, b: unknown) {
  const left = String(a ?? "");
  const right = String(b ?? "");
  const first = left.trim() ? Number(left) : NaN;
  const second = right.trim() ? Number(right) : NaN;
  if (Number.isFinite(first) && Number.isFinite(second)) return first - second;
  return left.localeCompare(right, "zh-CN", { numeric: true });
}

export function DataTable<T extends Entity>({
  items,
  columns,
  onRow,
  empty,
  selectable,
  onSelected,
  selectedIds,
  selectionItems = items,
  pagination,
}: {
  items: T[];
  columns: Column<T>[];
  onRow?: (item: T) => void;
  empty?: ReactNode;
  selectable?: boolean;
  onSelected?: (ids: string[]) => void;
  selectedIds?: string[];
  selectionItems?: T[];
  pagination?: {
    page: number;
    pageSize: number;
    total: number;
    onPageChange: (page: number) => void;
    onPageSizeChange: (size: number) => void;
    disabled?: boolean;
  };
}) {
  const [page, setPage] = useState(0),
    [pageSize, setPageSize] = useState(10),
    [sort, setSort] = useState<{ key: string; dir: number }>(),
    [localSelection, setLocalSelection] = useState<string[]>([]);
  const selection = selectedIds ?? localSelection;
  const available = new Set(selectionItems.map((item) => item.id));
  const selected = selection.filter((id) => available.has(id));
  useEffect(() => {
    if (selected.length !== selection.length) {
      if (selectedIds === undefined) setLocalSelection(selected);
      onSelected?.(selected);
    }
  }, [selection, selectionItems, selectedIds, onSelected]);
  useEffect(() => setPage(0), [items.length, pageSize]);
  const ordered = sort
    ? [...items].sort(
        (a, b) => compareValues(a[sort.key], b[sort.key]) * sort.dir,
      )
    : items;
  const size = pagination?.pageSize ?? pageSize;
  const total = pagination?.total ?? items.length;
  const pages = Math.max(1, Math.ceil(total / size));
  const current = pagination ? pagination.page - 1 : Math.min(page, pages - 1);
  const shown = pagination
    ? ordered
    : ordered.slice(current * size, (current + 1) * size);
  function changePage(next: number) {
    if (pagination) pagination.onPageChange(next + 1);
    else setPage(next);
  }
  function choose(ids: string[]) {
    if (selectedIds === undefined) setLocalSelection(ids);
    onSelected?.(ids);
  }
  return (
    <div className="data-grid">
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              {selectable && (
                <th>
                  <input
                    type="checkbox"
                    aria-label="选择当前页"
                    checked={
                      shown.length > 0 &&
                      shown.every((x) => selected.includes(x.id))
                    }
                    onChange={(e) =>
                      choose(
                        e.target.checked
                          ? [
                              ...new Set([
                                ...selected,
                                ...shown.map((x) => x.id),
                              ]),
                            ]
                          : selected.filter(
                              (id) => !shown.some((x) => x.id === id),
                            ),
                      )
                    }
                  />
                </th>
              )}
              {columns.map((column) => (
                <th key={column.key}>
                  {column.sortable ? (
                    <button
                      onClick={() =>
                        setSort({
                          key: column.key,
                          dir: sort?.key === column.key ? -sort.dir : 1,
                        })
                      }
                    >
                      {column.label}
                      <ArrowUpDown size={13} />
                    </button>
                  ) : (
                    column.label
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((item) => (
              <tr
                key={item.id}
                onClick={onRow ? () => onRow(item) : undefined}
                className={onRow ? "clickable-row" : ""}
              >
                {selectable && (
                  <td onClick={(e) => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      aria-label={"选择 " + (item.name || item.title)}
                      checked={selected.includes(item.id)}
                      onChange={(e) =>
                        choose(
                          e.target.checked
                            ? [...selected, item.id]
                            : selected.filter((id) => id !== item.id),
                        )
                      }
                    />
                  </td>
                )}
                {columns.map((column) => (
                  <td key={column.key}>
                    {column.render
                      ? column.render(item)
                      : String(item[column.key] ?? "—")}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {!items.length && (empty || <Empty />)}
      </div>
      <div className="table-footer">
        <span>
          {selected.length ? `已选 ${selected.length} 项 · ` : ""}共 {total}{" "}
          条记录
        </span>
        <div>
          <span className="hidden sm:inline">每页</span>
          <Choice
            label="每页条数"
            value={String(size)}
            onChange={(value) => {
              const next = Number(value);
              if (pagination) pagination.onPageSizeChange(next);
              else setPageSize(Number.isInteger(next) && next > 0 ? next : 1);
            }}
            options={pagination ? ["20", "50", "100"] : ["10", "20", "50"]}
            allowEmpty={false}
            disabled={pagination?.disabled}
            className="w-20"
          />
          <span>
            {current + 1} / {pages}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={pagination?.disabled || current === 0}
            onClick={() => changePage(current - 1)}
          >
            上一页
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={pagination?.disabled || current + 1 >= pages}
            onClick={() => changePage(current + 1)}
          >
            下一页
          </Button>
        </div>
      </div>
    </div>
  );
}
export interface LightboxImage {
  id?: string;
  src: string;
  filename: string;
  downloadUrl?: string;
}

export function ImageLightbox({
  images,
  index,
  onIndexChange,
  onOpenChange,
}: {
  images: LightboxImage[];
  index: number | null;
  onIndexChange: (index: number) => void;
  onOpenChange: (open: boolean) => void;
}) {
  const current = index === null ? undefined : images[index];
  const multiple = images.length > 1;
  const focus = useRestoreFocus();
  function move(offset: number) {
    if (index !== null)
      onIndexChange((index + offset + images.length) % images.length);
  }
  return (
    <Dialog open={!!current} onOpenChange={onOpenChange}>
      <DialogContent
        {...focus}
        className="max-h-[96dvh] overflow-y-auto sm:max-w-5xl"
        onKeyDown={(event) => {
          if (!multiple) return;
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          event.preventDefault();
          event.stopPropagation();
          move(event.key === "ArrowLeft" ? -1 : 1);
        }}
      >
        {current && index !== null && (
          <>
            <DialogHeader className="min-w-0 pr-6">
              <DialogTitle>图片预览</DialogTitle>
              <DialogDescription className="break-all" aria-live="polite">
                {current.filename}
              </DialogDescription>
            </DialogHeader>
            <div className="flex min-w-0 justify-center rounded-md bg-muted/40">
              <img
                src={current.src}
                alt={current.filename}
                className="max-h-[78vh] max-w-full object-contain"
              />
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
              {multiple && (
                <div className="mr-auto flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    aria-label="上一张"
                    onClick={() => move(-1)}
                  >
                    <ChevronLeft />
                  </Button>
                  <span className="px-1 text-sm tabular-nums">
                    {index + 1} / {images.length}
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    aria-label="下一张"
                    onClick={() => move(1)}
                  >
                    <ChevronRight />
                  </Button>
                </div>
              )}
              <Button asChild variant="outline">
                <a
                  href={current.downloadUrl || current.src}
                  download={current.filename}
                >
                  <Download />
                  下载原图
                </a>
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function attachmentImage(file: Attachment): LightboxImage {
  return { id: file.id, src: attachmentUrl(file), filename: file.filename };
}

function isRasterAttachment(file: Attachment) {
  if (/\.svg$/i.test(file.filename)) return false;
  return file.mime_type
    ? /^image\/(png|jpeg|gif|webp|bmp|avif)$/i.test(file.mime_type)
    : /\.(png|jpe?g|gif|webp|bmp|avif)$/i.test(file.filename);
}

export function FileLinks({ files = [] }: { files?: Attachment[] }) {
  const [index, setIndex] = useState<number | null>(null);
  const images = files.filter(isRasterAttachment).map(attachmentImage);
  return (
    <div className="file-links">
      {files.map((file) => {
        const previewIndex = images.findIndex((image) => image.id === file.id);
        const label = (
          <>
            {previewIndex === -1 ? <FileText size={15} /> : <Image size={15} />}
            <span>{file.filename}</span>
            <small>
              {file.size > 1048576
                ? (file.size / 1048576).toFixed(1) + " MB"
                : Math.max(1, Math.round(file.size / 1024)) + " KB"}
            </small>
          </>
        );
        return previewIndex === -1 ? (
          <a
            key={file.id}
            href={attachmentUrl(file)}
            target="_blank"
            rel="noreferrer"
          >
            {label}
          </a>
        ) : (
          <button
            key={file.id}
            type="button"
            aria-label={"预览 " + file.filename}
            onClick={() => setIndex(previewIndex)}
          >
            {label}
          </button>
        );
      })}
      <ImageLightbox
        images={images}
        index={index}
        onIndexChange={setIndex}
        onOpenChange={(open) => !open && setIndex(null)}
      />
    </div>
  );
}
export function FilePicker({
  saved = [],
  onSaved,
  files,
  onFiles,
  images = false,
  compact = false,
}: {
  saved?: Attachment[];
  onSaved: (a: Attachment[]) => void;
  files: File[];
  onFiles: (a: File[]) => void;
  images?: boolean;
  compact?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null),
    [drag, setDrag] = useState(false),
    [urls, setUrls] = useState<string[]>([]),
    [index, setIndex] = useState<number | null>(null);
  const previews = images
    ? [
        ...saved.map(attachmentImage),
        ...files.map((file, i) => ({ filename: file.name, src: urls[i] })),
      ]
    : [];
  useEffect(() => {
    const next = files.map((file) => URL.createObjectURL(file));
    setUrls(next);
    return () => next.forEach(URL.revokeObjectURL);
  }, [files]);
  function accept(added: File[]) {
    if (input.current?.matches(":disabled")) return;
    const next = appendPickedFiles(files, added, saved.length, images);
    if (next) onFiles(next);
  }
  return (
    <div className={cn("file-picker", compact && "compact")}>
      <input
        ref={input}
        type="file"
        multiple
        className="hidden"
        accept={
          images ? "image/png,image/jpeg,image/gif,image/webp" : undefined
        }
        onChange={(e) => {
          accept(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />
      <button
        type="button"
        className={cn("file-drop", drag && "dragging")}
        onClick={() => input.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          accept(droppedFiles(e.dataTransfer, images));
        }}
      >
        <UploadCloud size={compact ? 16 : 22} />
        <span>{compact ? "添加图片" : "拖入文件，或点击上传"}</span>
        {!compact && <small>单个文件不超过 25 MB，最多 10 个</small>}
      </button>
      {(files.length > 0 || saved.length > 0) && (
        <div className="file-previews">
          {saved.map((file, i) => (
            <div key={file.id}>
              {images ? (
                <button
                  type="button"
                  className="block cursor-zoom-in rounded-sm"
                  aria-label={"预览 " + file.filename}
                  onClick={() => setIndex(i)}
                >
                  <img src={previews[i].src} alt={file.filename} />
                </button>
              ) : (
                <a href={attachmentUrl(file)} target="_blank" rel="noreferrer">
                  <File size={16} />
                  {file.filename}
                </a>
              )}
              <button
                type="button"
                className="file-remove"
                aria-label={"移除 " + file.filename}
                onClick={() => onSaved(saved.filter((x) => x.id !== file.id))}
              >
                <X size={12} />
              </button>
            </div>
          ))}
          {files.map((file, i) => (
            <div key={i}>
              {images ? (
                <button
                  type="button"
                  className="block cursor-zoom-in rounded-sm"
                  aria-label={"预览 " + file.name}
                  disabled={!urls[i]}
                  onClick={() => setIndex(saved.length + i)}
                >
                  <img src={urls[i]} alt={file.name} />
                </button>
              ) : (
                <span>
                  <File size={16} />
                  {file.name}
                </span>
              )}
              <button
                type="button"
                className="file-remove"
                aria-label={"移除 " + file.name}
                onClick={() => onFiles(files.filter((_, index) => index !== i))}
              >
                <X size={12} />
              </button>
            </div>
          ))}
        </div>
      )}
      {images && (
        <ImageLightbox
          images={previews}
          index={index}
          onIndexChange={setIndex}
          onOpenChange={(open) => !open && setIndex(null)}
        />
      )}
    </div>
  );
}
