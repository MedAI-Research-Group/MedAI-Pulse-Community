import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useOverlayClose } from "./use-overlay-close";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";

function Example({ afterClose }: { afterClose: () => void }) {
  const closing = useOverlayClose(afterClose);
  return (
    <Sheet open={closing.open} onOpenChange={closing.onOpenChange}>
      <SheetContent data-testid="panel" onAnimationEnd={closing.onAnimationEnd}>
        <SheetHeader>
          <SheetTitle>成果详情</SheetTitle>
          <SheetDescription>过程记录</SheetDescription>
        </SheetHeader>
        <span data-testid="child">子内容</span>
      </SheetContent>
    </Sheet>
  );
}
afterEach(() => vi.useRealTimers());
describe("overlay close lifecycle", () => {
  it("delays parent unmount when an animation-end event is unavailable", () => {
    vi.useFakeTimers();
    const afterClose = vi.fn();
    const view = render(<Example afterClose={afterClose} />);
    fireEvent.click(screen.getByRole("button", { name: "关闭详情" }));
    expect(afterClose).not.toHaveBeenCalled();
    // Radix may remove its DOM immediately when CSS animations are absent in jsdom.
    act(() => vi.advanceTimersByTime(349));
    expect(afterClose).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(afterClose).toHaveBeenCalledOnce();
    view.unmount();
  });
  it("finishes once on its own exit animation and ignores a nested animation", () => {
    vi.useFakeTimers();
    const afterClose = vi.fn();
    function Probe() {
      const closing = useOverlayClose(afterClose);
      return (
        <div
          data-testid="root"
          data-state={closing.open ? "open" : "closed"}
          onAnimationEnd={closing.onAnimationEnd}
        >
          <button onClick={closing.close}>关闭</button>
          <i data-testid="nested" />
        </div>
      );
    }
    render(<Probe />);
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    fireEvent.animationEnd(screen.getByTestId("nested"));
    expect(afterClose).not.toHaveBeenCalled();
    fireEvent.animationEnd(screen.getByTestId("root"));
    act(() => vi.advanceTimersByTime(500));
    expect(afterClose).toHaveBeenCalledOnce();
  });
  it("honors reduced motion and cancels pending callbacks if the page unmounts", () => {
    vi.useFakeTimers();
    const afterClose = vi.fn();
    const view = render(<Example afterClose={afterClose} />);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    view.unmount();
    act(() => vi.advanceTimersByTime(500));
    expect(afterClose).not.toHaveBeenCalled();
    vi.spyOn(window, "matchMedia").mockReturnValue({
      matches: true,
    } as MediaQueryList);
    render(<Example afterClose={afterClose} />);
    fireEvent.click(screen.getByRole("button", { name: "关闭详情" }));
    expect(afterClose).toHaveBeenCalledOnce();
  });
});
