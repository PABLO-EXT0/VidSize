// Android's back swipe walks the web view's history, and closes the app when there is none.
// So there is one history entry for each thing Back should undo: a page, a question, a panel.
import { useEffect, useLayoutEffect, useRef } from "react";

type Close = () => void;
type History = Pick<globalThis.History, "state" | "pushState" | "go">;

export function backStack(history: () => History) {
  const open: { close: Close }[] = [];
  let waiting = false;
  let moving = false;

  const at = (): number => history().state?.back ?? 0;
  /** Makes the history as deep as what is open, once the screen has settled. */
  const match = () => {
    if (waiting) return;
    waiting = true;
    setTimeout(() => {
      waiting = false;
      if (moving) return; // popped() comes back here
      const have = at();
      for (let i = have + 1; i <= open.length; i++) history().pushState({ back: i }, "");
      if (open.length < have) {
        moving = true;
        history().go(open.length - have);
      }
    });
  };

  return {
    /** Adds something Back closes. Call the result once it has closed by any means. */
    add(close: Close) {
      const layer = { close };
      open.push(layer);
      match();
      return () => {
        const i = open.indexOf(layer);
        if (i >= 0) open.splice(i, 1);
        match();
      };
    },
    /** The history moved: by match(), or by a back swipe. */
    popped() {
      if (moving) moving = false;
      // Newest first. One that refuses to close stays, and gets its entry back.
      else for (const layer of open.slice(at()).reverse()) layer.close();
      match();
    },
  };
}

const stack = backStack(() => window.history);
if (typeof window !== "undefined") window.addEventListener("popstate", () => stack.popped());

/** While `open`, the back swipe calls `close`. */
export function useBack(open: boolean, close: Close): void {
  const latest = useRef(close);
  useLayoutEffect(() => {
    latest.current = close;
  });
  useEffect(() => {
    if (open) return stack.add(() => latest.current());
  }, [open]);
}
