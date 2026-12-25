import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import cases from "../../crates/vidsize-core/fixtures/plan_cases.json";
import { replaceApi, type Api, type Handlers } from "../lib/api";
import { ends } from "../lib/format";
import { plan as planFor } from "../lib/plan";
import { moveTarget, planOf, usePress } from "../store/press";
import type { EnqueueRequest, JobStatus, MediaInfo } from "../types/vidsize";
import { notes } from "../ui/words";

const GB = 1024 ** 3;
const base = cases[0].media as MediaInfo;
const clip = (path: string, more: Partial<MediaInfo> = {}): MediaInfo => ({
  ...base,
  path,
  file_name: path.split("/").pop() as string,
  width: 1920,
  height: 1080,
  fps: 30,
  duration_sec: 100,
  size_bytes: 0.25 * GB,
  is_hdr: false,
  ...more,
});
const files: Record<string, MediaInfo> = {
  "/v/a.mp4": clip("/v/a.mp4"),
  "/v/b.mp4": clip("/v/b.mp4"),
  // 5 Mbps 1080p: Medium would go under what looks right.
  "/v/thin.mp4": clip("/v/thin.mp4", { size_bytes: 62_500_000 }),
  "/v/squeezed.mp4": clip("/v/squeezed.mp4", { size_bytes: 12_000_000 }),
};

let on: Handlers;
let sent: EnqueueRequest[];
/** What another app has sent and nobody has taken yet. */
let incoming: string[] = [];
const event = (job_id: string, status: JobStatus, more = {}) =>
  on.onStatus({
    job_id,
    status,
    output_path: null,
    output_size_bytes: null,
    encoder: null,
    error_message: null,
    note: null,
    deleted_original: false,
    ...more,
  });
const start = usePress.getState();
const s = () => usePress.getState();
const job = (i = 0) => s().jobs[i];
const plan = (i = 0) => planOf(job(i), s().caps);

const fake = {
  caps: async () => ({
    encoders: ["libx265", "libx264"],
    vaapi_device: null,
    can_tonemap: true,
    ffmpeg_path: "",
    ffprobe_path: "",
    platform: "linux",
    can_pause: true,
  }),
  version: async () => "1.2.3",
  settings: async () => ({
    output_dir: null,
    watch_folder: null,
    delete_original_after_verify: false,
    concurrency: 2,
    default_profile: "medium",
    default_codec: "hevc",
  }),
  saveSettings: vi.fn(async () => {}),
  history: async () => [],
  stats: vi.fn(async () => start.stats),
  frames: async (_, at) => at.map(() => "data:"),
  probe: async (paths) =>
    paths.map((path) => ({ path, media: files[path] ?? null, error: files[path] ? null : "Not a video" })),
  enqueue: async (jobs) => void sent.push(...jobs),
  cancel: vi.fn(async () => {}),
  pauseAll: vi.fn(async () => {}),
  resumeAll: vi.fn(async () => {}),
  takeShared: async () => incoming.splice(0),
  checkUpdates: async () => {
    throw "offline";
  },
  listen: async (h) => void (on = h),
} satisfies Partial<Api> as Partial<Api> as Api;

beforeEach(async () => {
  sent = [];
  usePress.setState(start, true);
  replaceApi(fake);
  await s().start();
});

describe("the watched folder", () => {
  let inFolder: { path: string; size: number; modified?: number }[];
  let done: string[];
  beforeEach(async () => {
    inFolder = [{ path: "/v/a.mp4", size: 1 }];
    done = [];
    fake.pickFolder = async () => "/v";
    // Like the app, the fake leaves out what it was told is finished with.
    fake.scanFolder = async () => ({ ready: inFolder.filter((f) => !done.includes(f.path)), waiting: 0 });
    fake.setDoneWith = async (list) => void done.push(...list.map((f) => f.path));
    await s().pickFolder();
  });
  afterEach(() => s().forgetFolder());

  it("adds what is there, then what arrives, without leaving the screen", async () => {
    expect(s().settings.watch_folder).toBe("/v");
    expect(s().jobs.map((j) => j.media.path)).toEqual(["/v/a.mp4"]);
    s().go("shelf");
    inFolder.push({ path: "/v/b.mp4", size: 1 });
    await s().refreshFolder();
    expect(s().jobs).toHaveLength(2);
    expect(s().view).toBe("shelf");
    expect(s().selected).toBe(job(0).id);
    expect(sent).toHaveLength(0);
  });
  it("tries a video that would not open again once it has been written to", async () => {
    const probe = vi.spyOn(fake, "probe");
    inFolder.push({ path: "/v/half.mp4", size: 9, modified: 1 });
    await s().refreshFolder();
    await s().refreshFolder();
    expect(probe).toHaveBeenCalledTimes(1);
    inFolder[1].modified = 2;
    await s().refreshFolder();
    expect(probe).toHaveBeenCalledTimes(2);
    probe.mockRestore();
  });
  it("does not bring a removed video back", async () => {
    s().remove(job().id);
    await s().refreshFolder(true);
    expect(s().jobs).toHaveLength(0);
    await vi.waitFor(() => expect(done).toEqual(["/v/a.mp4"]));
  });
  it("says so when the folder is gone", async () => {
    fake.scanFolder = async () => {
      throw "The folder /v is gone.";
    };
    await s().refreshFolder();
    expect(s().folderProblem).toBe("The folder /v is gone.");
    expect(s().toast).toMatchObject({ bad: true, text: "The folder /v is gone." });
  });
});

describe("moving a video out unshrunk", () => {
  const to = (dir: string | null) => usePress.setState({ settings: { ...s().settings, output_dir: dir } });

  it("is offered only with a folder to go to, and never for a phone's video", async () => {
    await s().addPaths(["/v/a.mp4"]);
    const offered = () => moveTarget(job(), s().settings, s().caps);
    expect(offered()).toBeNull();
    to("/out/VidSize output/");
    expect(offered()).toBe("VidSize output");
    to("/v/");
    expect(offered()).toBeNull();
    to("/out");
    expect(moveTarget(job(), s().settings, { ...s().caps, platform: "android" })).toBeNull();
  });
  it("takes it off the list once moved, and holds it meanwhile", async () => {
    let finish = (_: string) => {};
    fake.moveToOutput = vi.fn(() => new Promise<string>((done) => (finish = done)));
    await s().addPaths(["/v/a.mp4", "/v/b.mp4"]);
    to("/out");
    const id = job(0).id;
    const moving = s().moveToOutput(id);
    await s().press([id]);
    s().remove(id);
    void s().moveToOutput(id);
    expect(sent).toHaveLength(0);
    expect(s().jobs).toHaveLength(2);
    await vi.waitFor(() => expect(fake.moveToOutput).toHaveBeenCalledTimes(1));
    finish("/out/a (2).mp4");
    await moving;
    expect(s().jobs.map((j) => j.media.path)).toEqual(["/v/b.mp4"]);
    expect(s().selected).toBe(job(0).id);
    expect(s().toast?.text).toBe("Moved to out as a (2).mp4, so nothing was replaced");
  });
  it("keeps it on the list and says why when it cannot be moved", async () => {
    fake.moveToOutput = async () => {
      throw "There is not enough room in /out. The video stays where it was.";
    };
    await s().addPaths(["/v/a.mp4"]);
    to("/out");
    await s().moveToOutput(job().id);
    expect(s().jobs).toHaveLength(1);
    expect(job().moving).toBe(false);
    expect(s().toast).toMatchObject({ bad: true, text: "There is not enough room in /out. The video stays where it was." });
  });
});

describe("adding", () => {
  it("adds each file once and says which could not be read", async () => {
    await s().addPaths(["/v/a.mp4", "/v/nope.txt"]);
    await s().addPaths(["/v/a.mp4", "/v/b.mp4"]);
    expect(s().jobs.map((j) => j.media.path)).toEqual(["/v/a.mp4", "/v/b.mp4"]);
    await s().addPaths(["/v/nope.txt"]);
    expect(s().toast).toMatchObject({ bad: true, text: "nope.txt: Not a video" });
    await s().addPaths(["content://media/picker/0/1000001234"]);
    expect(s().toast?.text).toBe("That video: Not a video");
  });
  it("starts at the usual size, or the smallest that looks right", async () => {
    await s().addPaths(["/v/a.mp4", "/v/thin.mp4", "/v/squeezed.mp4"]);
    expect(job(0).options.profile).toBe("medium");
    expect(job(1).options.profile).toBe("custom");
    expect(plan(1).guard).toBe("safe");
    expect(plan(2).guard).toBe("leave");
  });
  it("adds what another app sent, on coming back to the front", async () => {
    incoming.push("/v/a.mp4", "/v/b.mp4");
    on.onReturn();
    await vi.waitFor(() => expect(s().jobs.map((j) => j.media.path)).toEqual(["/v/a.mp4", "/v/b.mp4"]));
    expect(incoming).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });
  it("adds files dropped on the window", async () => {
    on.onDrag("over");
    expect(s().dragging).toBe(true);
    on.onDrag("gone", ["/v/a.mp4"]);
    await vi.waitFor(() => expect(s().jobs).toHaveLength(1));
    expect(s().dragging).toBe(false);
  });
});

describe("the water", () => {
  beforeEach(() => s().addPaths(["/v/a.mp4"]));
  it("snaps to a named size", () => {
    s().dragTo(job().id, plan().small_bytes / plan().source_bytes + 0.01);
    expect(job().options).toMatchObject({ profile: "small", custom_target_mb: null });
  });
  it("sets an exact size anywhere else", () => {
    s().dragTo(job().id, 0.7);
    expect(job().options.profile).toBe("custom");
    expect(plan().output_bytes / plan().source_bytes).toBeCloseTo(0.7, 1);
  });
  it("is held by the rope until pushed well past", () => {
    const limit = plan().floor_bytes / plan().source_bytes;
    s().dragTo(job().id, limit * 0.8);
    expect(plan().guard).toBe("safe");
    // A nudge short of the limit is held at the limit, and what it is held at is safe.
    s().dragTo(job().id, limit * 0.99);
    expect(plan().guard).toBe("safe");
    s().dragTo(job().id, limit * 0.4);
    expect(plan().guard).toBe("tight");
    s().fix(job().id);
    expect(plan().guard).toBe("safe");
  });
});

it("fixes 4K by shrinking it", async () => {
  files["/v/4k.mp4"] = clip("/v/4k.mp4", { width: 3840, height: 2160 });
  await s().addPaths(["/v/4k.mp4"]);
  s().setOptions(job().id, { profile: "small", custom_target_mb: null });
  expect(plan().guard).toBe("downscale");
  s().fix(job().id);
  expect(plan()).toMatchObject({ guard: "safe", target_height: 1080 });
});

it("never lets the ends of a trim cross", async () => {
  await s().addPaths(["/v/a.mp4"]);
  s().setTrim(job().id, 99.9, 20);
  expect(plan().duration_sec).toBeGreaterThanOrEqual(1);
  s().setTrim(job().id, 0, 100);
  expect(job().options).toMatchObject({ trim_start_sec: null, trim_end_sec: null });
});

describe("the usual format", () => {
  it("carries the videos still on it along, and leaves one with its own alone", async () => {
    await s().addPaths(["/v/a.mp4", "/v/b.mp4"]);
    s().setOptions(job(1).id, { codec: "av1" });
    await s().saveSettings({ default_codec: "h264" });
    expect(s().jobs.map((j) => j.options.codec)).toEqual(["h264", "av1"]);
  });
});

describe("pressing", () => {
  beforeEach(() => s().addPaths(["/v/a.mp4", "/v/b.mp4", "/v/squeezed.mp4"]));
  it("sends everything that is safe, with today's settings", async () => {
    await s().saveSettings({ output_dir: "/out", delete_original_after_verify: true });
    await s().pressAll();
    expect(sent.map((j) => j.id)).toEqual([job(0).id, job(1).id]);
    expect(sent[0].options).toMatchObject({ output_dir: "/out", delete_original: true });
    expect(job(0).state).toBe("queued");
  });
  it("follows a job from start to finish", async () => {
    const { id } = job();
    await s().press([id]);
    event(id, "compressing");
    on.onProgress({ job_id: id, progress_pct: 40, speed: 2, eta_sec: 9 });
    expect(job()).toMatchObject({ state: "compressing", progress: 40, eta: 9 });
    s().setOptions(id, { codec: "av1" });
    expect(job().options.codec).toBe("hevc");
    fake.stats = vi.fn(async () => start.stats);
    event(id, "success", { output_path: "/v/a_vidsize.mp4", output_size_bytes: 5, encoder: "libx265" });
    expect(job()).toMatchObject({ state: "success", output: { path: "/v/a_vidsize.mp4", size: 5 } });
    // A late progress event must not move a finished job.
    on.onProgress({ job_id: id, progress_pct: 99, speed: 2, eta_sec: 0 });
    expect(job().progress).toBe(100);
    await vi.waitFor(() => expect(fake.stats).toHaveBeenCalled());
  });
  it("shows why a job failed, and goes back to ready when stopped", async () => {
    await s().press([job(0).id, job(1).id]);
    event(job(0).id, "failed", { error_message: "Disk full" });
    event(job(1).id, "cancelled");
    expect(job(0)).toMatchObject({ state: "failed", error: "Disk full" });
    expect(job(1).state).toBe("ready");
  });
  it("puts jobs back when the engine refuses them", async () => {
    replaceApi({
      ...fake,
      enqueue: async () => {
        throw "The engine is missing";
      },
    });
    await s().press([job().id]);
    expect(job().state).toBe("ready");
    expect(s().toast?.text).toBe("The engine is missing");
  });
  it("stops a running job when it is removed", async () => {
    const { id } = job();
    await s().press([id]);
    s().remove(id);
    await vi.waitFor(() => expect(fake.cancel).toHaveBeenCalledWith(id));
    expect(s().jobs.some((j) => j.id === id)).toBe(false);
  });
});

describe("pause all and start all", () => {
  beforeEach(() => s().addPaths(["/v/a.mp4", "/v/b.mp4"]));
  it("holds what is running and waiting, then carries on", async () => {
    await s().press([job(0).id]);
    event(job(0).id, "compressing");
    on.onProgress({ job_id: job(0).id, progress_pct: 40, speed: null, eta_sec: null });
    await s().pauseAll();
    expect(s().held).toBe(true);
    // A phone stops the video and puts it back in the line.
    event(job(0).id, "queued");
    expect(job(0)).toMatchObject({ state: "queued", progress: 0 });
    await s().startAll();
    expect(s().held).toBe(false);
    expect(fake.resumeAll).toHaveBeenCalled();
    // Start all also presses what had not been started.
    expect(sent.map((j) => j.id)).toEqual([job(0).id, job(1).id]);
  });
  it("can carry on without starting anything new", async () => {
    await s().press([job(0).id]);
    await s().pauseAll();
    await s().carryOn();
    expect(s().held).toBe(false);
    expect(sent.map((j) => j.id)).toEqual([job(0).id]);
  });
  it("forgets the pause once nothing is left", async () => {
    await s().press([job(0).id]);
    await s().pauseAll();
    event(job(0).id, "cancelled");
    expect(s().held).toBe(false);
  });
});

it("puts a setting back when it could not be saved", async () => {
  replaceApi({
    ...fake,
    saveSettings: async () => {
      throw "read-only disk";
    },
  });
  await s().saveSettings({ concurrency: 4 });
  expect(s().settings.concurrency).toBe(2);
});

it("only mentions a failed update check when it was asked for", async () => {
  expect(s().update.state).toBe("idle");
  await s().checkUpdates();
  expect(s().update).toMatchObject({ state: "failed", error: "offline" });
});

describe("long names on the shelf", () => {
  it("keeps the end apart and loses nothing", () => {
    expect(ends("trip to the coast_vidsize_small.mp4")).toEqual(["trip to the coast_vidsize", "_small.mp4"]);
    expect(ends("a.mp4")).toEqual(["", "a.mp4"]);
    expect(ends("🎬".repeat(12))).toEqual(["🎬🎬", "🎬".repeat(10)]);
  });
});
it("presses AV1 on the processor on a phone with no AV1 chip, and says so", () => {
  const p = planFor(
    clip("a.mp4"),
    { profile: "medium", custom_target_mb: null, codec: "av1", audio_mode: "keep", trim_start_sec: null, trim_end_sec: null, downscale_1080: false, output_dir: null, delete_original: false },
    { encoders: ["hevc_mediacodec", "libaom-av1"], vaapi_device: null, can_tonemap: true },
  );
  expect(p.encoder).toBe("libaom-av1");
  expect(notes(p, true)[0]).toContain("video chip cannot");
});

it("deletes an original only when told to, and not if the system is told no", async () => {
  const deleteOriginal = vi.fn(async () => false);
  replaceApi({ ...fake, deleteOriginal });
  await s().addPaths(["/v/a.mp4"]);
  await s().press([job().id]);
  event(job().id, "success", { output_path: "/v/a_small.mp4", output_size_bytes: 1000 });
  expect(deleteOriginal).not.toHaveBeenCalled();
  await s().deleteOriginal(job().id);
  expect(job().output?.deletedOriginal).toBe(false);
  deleteOriginal.mockResolvedValueOnce(true);
  await s().deleteOriginal(job().id);
  expect(job().output?.deletedOriginal).toBe(true);
});

describe("handing videos to another app", () => {
  it("says what went, and what was no longer there", async () => {
    fake.sendVideos = vi.fn(async () => ({ installed: true, sent: 2, gone: 1 }));
    expect(await s().send("boxcar", ["/v/a.mp4", "/v/b.mp4", "/v/c.mp4"])).toBe(true);
    expect(s().toast).toMatchObject({ bad: true, text: "Sent 2 videos to Boxcar. 1 is no longer where it was." });
  });
  it("leaves it to the caller to offer an app that is not there", async () => {
    fake.sendVideos = async () => ({ installed: false, sent: 0, gone: 0 });
    expect(await s().send("locked", ["content://media/1"])).toBe(false);
    expect(s().toast).toBeNull();
  });
});
