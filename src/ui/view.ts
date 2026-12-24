// Everything the screens need to know about one video, worked out in one place.
import { bytes, encoderPlace, resolution, time } from "../lib/format";
import { isBusy, planOf, usePress, type Job } from "../store/press";
import type { HardwareCaps, Plan, Profile } from "../types/vidsize";
import { CODECS, notes, PROFILES, verdict } from "./words";

export type Phase = "ready" | "waiting" | "working" | "paused" | "done" | "failed";
export type MarkId = "original" | "large" | "medium" | "small" | "limit";

export interface View {
  id: string;
  job: Job;
  plan: Plan;
  phase: Phase;
  /** Waiting because everything is paused. */
  held: boolean;
  /** Bytes of the part that is kept. */
  original: number;
  target: number;
  /** What it weighs at this moment: falls from original to target while working. */
  now: number;
  /** The same two as a share of the original. */
  share: number;
  shareNow: number;
  percent: number;
  progress: number;
  marks: { id: Exclude<Profile, "custom">; name: string; bytes: number; share: number; on: boolean }[];
  /** Below this share the picture breaks up. null when the clip should be left alone. */
  limit: number | null;
  /** 1 is fine. Below 1 the picture is breaking up, 0 is mush. */
  quality: number;
  say: { ok: boolean; title: string; why: string; fix: { label: string; run: () => void } | null };
  canStart: boolean;
}

const PHASES = {
  ready: "ready",
  queued: "waiting",
  compressing: "working",
  paused: "paused",
  success: "done",
  failed: "failed",
} as const;
const views = new WeakMap<Job, { caps: HardwareCaps; held: boolean; view: View }>();

export function viewOf(job: Job, caps: HardwareCaps, held: boolean): View {
  const known = views.get(job);
  if (known?.caps === caps && known.held === held) return known.view;
  const view = look(job, caps, held);
  views.set(job, { caps, held, view });
  return view;
}

function look(job: Job, caps: HardwareCaps, held: boolean): View {
  const plan = planOf(job, caps);
  const phase = PHASES[job.state];
  const progress = job.progress / 100;
  const original = plan.source_bytes;
  const target = job.output?.size ?? plan.output_bytes;
  const now = isBusy(job) ? original + (target - original) * progress : target;
  const share = (b: number) => Math.min(1, b / Math.max(1, original));
  return {
    id: job.id,
    job,
    plan,
    phase,
    held: held && job.state === "queued",
    original,
    target,
    now,
    share: share(target),
    shareNow: share(now),
    percent: Math.max(0, Math.round((1 - target / Math.max(1, original)) * 100)),
    progress,
    marks: (["large", "medium", "small"] as const).map((id) => {
      const b = plan[`${id}_bytes`];
      return { id, name: PROFILES[id].name, bytes: b, share: share(b), on: job.options.profile === id };
    }),
    limit: plan.guard === "leave" ? null : share(plan.floor_bytes),
    quality: plan.guard === "safe" ? 1 : Math.max(0, Math.min(1, plan.quality)),
    say: sayReady(job, plan, caps),
    canStart: plan.encoder !== null,
  };
}

/** What is said about the chosen size, with the way out when there is one. */
function sayReady(job: Job, plan: Plan, caps: HardwareCaps): View["say"] {
  const phone = caps.platform === "android";
  // Until the machine has been tested nothing is known to be missing.
  if (plan.encoder === null && caps.platform) {
    return caps.encoders.length
      ? {
          ok: false,
          title: `This ${phone ? "phone" : "computer"} cannot make ${CODECS[job.options.codec].name}`,
          why: "Pick another codec.",
          fix: null,
        }
      : {
          ok: false,
          title: "The video engine is missing",
          why: "VidSize cannot shrink anything without it. Install the app again.",
          fix: null,
        };
  }
  const { title, why } = verdict(job.media, plan);
  const { fix, remove } = usePress.getState();
  const way = {
    safe: null,
    leave: { label: "Take it out", run: () => remove(job.id) },
    downscale: { label: "Make it 1080p", run: () => fix(job.id) },
    tight: { label: `Go up to ${bytes(plan.floor_bytes * 1.02)}`, run: () => fix(job.id) },
  }[plan.guard];
  return { ok: plan.guard === "safe", title, why: [why, ...notes(plan, phone)].join(" "), fix: way };
}

/** The words under the water, for every state. `told` ones are shown in full even on a phone. */
export function speech(v: View): { title: string; why: string; bad: boolean; told: boolean } {
  const { caps, jobs, settings } = usePress.getState();
  const phone = caps.platform === "android";
  const { job } = v;
  switch (v.phase) {
    case "ready":
      return { title: v.say.title, why: v.say.why, bad: !v.say.ok, told: false };
    case "waiting": {
      if (v.held) {
        return {
          title: "On hold",
          why: phone
            ? "Everything is paused. This one starts from the beginning."
            : "Everything is paused. Nothing is lost.",
          bad: false,
          told: true,
        };
      }
      const ahead = jobs.filter((j) => j.state === "compressing").length;
      return {
        title: "Waiting its turn",
        why:
          ahead === 0 ? "It starts in a moment." : ahead === 1 ? "One video goes first." : `${ahead} videos go first.`,
        bad: false,
        told: true,
      };
    }
    case "working":
      return {
        title: "Shrinking",
        why: `The ${encoderPlace(v.plan.encoder)} is on it. ${!phone && settings.delete_original_after_verify ? "The original stays until the new file checks out." : "The original stays where it is."}`,
        bad: false,
        told: false,
      };
    case "paused":
      return {
        title: "Paused",
        why: `Nothing is lost. It carries on from ${Math.round(v.progress * 100)}%.`,
        bad: false,
        told: true,
      };
    case "done": {
      const { path = "", encoder = "", note = null, deletedOriginal = false } = job.output ?? {};
      const why = [
        `${path.split(/[/\\]/).pop()} is ${phone ? "in Movies/VidSize" : job.options.output_dir ? "in your folder" : "next to the original"}.`,
        encoder && encoder !== v.plan.encoder && !note ? `The ${encoderPlace(encoder)} did the work.` : "",
        deletedOriginal ? "The original was deleted." : "",
        note ?? "",
      ];
      return { title: "Done", why: why.filter(Boolean).join(" "), bad: false, told: true };
    }
    case "failed":
      return { title: "This one did not work", why: job.error ?? "", bad: true, told: true };
  }
}

/** The word under a glass. */
export function cupWord(v: View): string {
  switch (v.phase) {
    case "ready":
      return v.say.ok ? bytes(v.target) : v.plan.guard === "leave" ? "Leave it" : v.canStart ? "Blocky" : "No codec";
    case "waiting":
      return v.held ? "On hold" : "Waiting";
    case "working":
      return `${Math.floor(v.progress * 100)}%`;
    case "paused":
      return "Paused";
    case "done":
      return "Done";
    case "failed":
      return "Failed";
  }
}

export const kept = (v: View): string => {
  const { media, options } = v.job;
  return v.plan.is_trimmed
    ? `${time(options.trim_start_sec ?? 0)} to ${time(options.trim_end_sec ?? media.duration_sec)}`
    : `all ${time(media.duration_sec)}`;
};
export const stays = (v: View): string => resolution(v.job.media.width, v.job.media.height);
