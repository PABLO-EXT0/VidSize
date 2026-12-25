import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useBack } from "../lib/back";
import { Brim } from "../tide/glass";
import { sound } from "../tide/sound";
import { tank, type Tick } from "../tide/tank";

const ICONS = {
  plus: "M12 5v14M5 12h14",
  back: "M14.5 5.5 8 12l6.5 6.5",
  folder: "M3.5 6.5h6l2 2.4h9v9.6h-17z",
  search: "M16.5 10.5a6 6 0 1 1-12 0 6 6 0 0 1 12 0M15 15l5 5",
  loud: "M4 9.6v4.8h3.4L12 18.6V5.4L7.4 9.6zM15.6 9.2c1.6 1.6 1.6 4 0 5.6M18.3 6.6c3 3 3 7.8 0 10.8",
  quiet: "M4 9.6v4.8h3.4L12 18.6V5.4L7.4 9.6zM16 9.5l5 5m0-5-5 5",
};
export const Icon = ({ name }: { name: keyof typeof ICONS }) => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d={ICONS[name]} />
  </svg>
);

/** Runs with every frame the tank draws. */
export function useTick(tick: Tick): void {
  const latest = useRef(tick);
  useLayoutEffect(() => {
    latest.current = tick;
  });
  useEffect(() => tank.onFrame((...now) => latest.current(...now)), []);
}

/** The one big button. It holds water, which sinks when you come near. */
export function Big(props: { onClick: () => void; disabled?: boolean; children: ReactNode }) {
  const button = useRef<HTMLButtonElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const brim = useRef<Brim | null>(null);
  useEffect(() => {
    const made = new Brim(button.current as HTMLElement, canvas.current as HTMLCanvasElement);
    brim.current = made;
    return () => made.dispose();
  }, []);
  useTick((...now) => brim.current?.tick(...now));
  return (
    <button ref={button} type="button" className="big" disabled={props.disabled} onClick={props.onClick}>
      <canvas ref={canvas} aria-hidden="true" />
      <span>{props.children}</span>
    </button>
  );
}

/** A word that can be pressed: the line under it turns to water when you come near. */
export function Word(props: {
  onClick: () => void;
  disabled?: boolean;
  label?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={props.className ? `word ${props.className}` : "word"}
      aria-label={props.label}
      disabled={props.disabled}
      onClick={() => {
        sound.wake();
        props.onClick();
      }}
    >
      {props.children}
    </button>
  );
}

/** Follows whether an element can be seen. */
export function useSeen(ref: React.RefObject<HTMLElement | null>): boolean {
  const [seen, set] = useState(false);
  useEffect(() => {
    const watcher = new IntersectionObserver(([entry]) => set(entry.isIntersecting));
    if (ref.current) watcher.observe(ref.current);
    return () => watcher.disconnect();
  }, [ref]);
  return seen;
}

/** Follows a CSS media query. */
export function useMedia(query: string): boolean {
  const [matches, set] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const list = matchMedia(query);
    const update = () => set(list.matches);
    update();
    list.addEventListener("change", update);
    return () => list.removeEventListener("change", update);
  }, [query]);
  return matches;
}
export const PHONE = "(max-width: 559px)";

/** The browser's own dialog: it keeps the keyboard inside and closes on Escape. */
export function Dialog(props: { label: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useBack(true, props.onClose);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    sound.click();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="ask"
      aria-label={props.label}
      onCancel={(e) => {
        e.preventDefault();
        props.onClose();
      }}
      onClick={(e) => e.target === e.currentTarget && props.onClose()}
    >
      {props.children}
    </dialog>
  );
}
