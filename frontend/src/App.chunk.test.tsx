import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import App from "./App";

vi.mock("./lib/workspace", () => ({
  useWorkspace: () => ({ user: null, state: null, loading: false }),
}));
vi.mock("./pages/auth", () => {
  throw new Error("Failed to load auth chunk");
});

it("offers a reload when the authentication chunk fails to load", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  render(<App />);
  expect(await screen.findByRole("button", { name: "刷新页面" })).toBeVisible();
});
