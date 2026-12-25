import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { backStack } from "../lib/back";

/** A history like the web view's: go() answers later. */
function phone() {
  const entries: unknown[] = [null];
  let at = 0;
  const back = backStack(() => ({
    get state() {
      return entries[at] as { back: number } | null;
    },
    pushState: (state: unknown) => void entries.splice(++at, Infinity, state),
    go: (n = 0) => void setTimeout(() => ((at += n), back.popped())),
  }));
  return {
    back,
    settle: () => vi.runAllTimers(),
    depth: () => at,
    swipe() {
      if (!at) return "leaves";
      at--;
      back.popped();
      vi.runAllTimers();
    },
  };
}

describe("back swipe", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("closes the newest thing first, and only then leaves", () => {
    const p = phone();
    const closed: string[] = [];
    for (const name of ["page", "question"]) {
      const gone = p.back.add(() => (closed.push(name), gone()));
      p.settle();
    }
    expect(p.swipe()).toBeUndefined();
    expect(closed).toEqual(["question"]);
    p.swipe();
    expect(closed).toEqual(["question", "page"]);
    expect(p.swipe()).toBe("leaves");
  });

  it("forgets what was closed by its own button", () => {
    const p = phone();
    const gone = p.back.add(() => {});
    p.settle();
    gone();
    p.settle();
    expect(p.depth()).toBe(0);
  });

  it("stays when something will not close", () => {
    const p = phone();
    p.back.add(() => {});
    p.settle();
    p.swipe();
    expect(p.depth()).toBe(1);
  });
});
