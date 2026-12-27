import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { useQueryFilters } from "./use-query-filters";

it("applies an immediate patch while keeping unrelated draft edits pending", () => {
  const initial: { type: string; group: string; unread: boolean } = {
    type: "",
    group: "",
    unread: false,
  };
  const { result } = renderHook(() => useQueryFilters(initial));

  act(() => {
    result.current.setDraft({ group: "医学视觉组" });
    result.current.setDraft((previous) => ({ ...previous, unread: true }));
    result.current.applyNow({ type: "论文" });
  });
  expect(result.current.draft).toEqual({
    type: "论文",
    group: "医学视觉组",
    unread: true,
  });
  expect(result.current.applied).toEqual({ ...initial, type: "论文" });
  expect(result.current.dirty).toBe(true);

  act(() => result.current.submit({ type: "专利" }));
  expect(result.current.draft).toEqual({
    type: "专利",
    group: "医学视觉组",
    unread: true,
  });
  expect(result.current.applied).toEqual(result.current.draft);
  expect(result.current.dirty).toBe(false);
});

it("keeps reset stable and restores the initial snapshot after a rerender", () => {
  const initial = { group: "医学视觉组" };
  const { result, rerender } = renderHook(
    ({ initial }) => useQueryFilters(initial),
    { initialProps: { initial } },
  );
  const reset = result.current.reset;
  initial.group = "算法组";
  act(() => result.current.applyNow({ group: "报告生成组" }));
  rerender({ initial: { group: "数据要素组" } });

  expect(result.current.reset).toBe(reset);
  act(reset);
  expect(result.current.draft).toEqual({ group: "医学视觉组" });
  expect(result.current.applied).toEqual(result.current.draft);
  expect(result.current.dirty).toBe(false);
});
