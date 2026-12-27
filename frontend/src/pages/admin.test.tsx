import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { Accounts } from "./admin";

vi.mock("@/lib/workspace", () => ({
  useWorkspace: () => ({
    user: { role: "teacher" },
    state: { research_group: { name: "课题组", join_code: "ABC234" } },
    search: "",
  }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

beforeEach(() => vi.clearAllMocks());
afterEach(() => Reflect.deleteProperty(document, "execCommand"));

it.each([true, false])(
  "reports the actual result of the HTTP clipboard fallback (%s)",
  async (copied) => {
    const user = userEvent.setup();
    vi.spyOn(navigator, "clipboard", "get").mockReturnValue(
      undefined as unknown as Clipboard,
    );
    const copy = vi.fn(() => {
      expect(document.querySelector("textarea")).toHaveValue("ABC234");
      return copied;
    });
    Object.defineProperty(document, "execCommand", {
      configurable: true,
      value: copy,
    });
    render(<Accounts />);
    const button = screen.getByRole("button", { name: "ABC234" });
    await user.click(button);
    expect(copy).toHaveBeenCalledWith("copy");
    expect(document.querySelector("textarea")).toBeNull();
    expect(button).toHaveFocus();
    if (copied) expect(toast.success).toHaveBeenCalledWith("识别码已复制");
    else {
      expect(toast.success).not.toHaveBeenCalled();
      expect(toast.error).toHaveBeenCalledWith(
        expect.stringContaining("无法自动复制"),
      );
    }
  },
);
