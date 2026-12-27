import { toast } from "sonner";

export async function refreshAfterWrite(refresh: () => Promise<void>) {
  try {
    await refresh();
  } catch {
    toast.error("操作已保存，列表刷新失败。", {
      action: {
        label: "重试刷新",
        onClick: () => void refreshAfterWrite(refresh),
      },
    });
  }
}
