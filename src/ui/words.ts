// What the app says about sizes, codecs and warnings.
import { bytes, rate, resolution } from "../lib/format";
import type { AudioMode, Codec, HardwareCaps, MediaInfo, Note, Plan, Profile } from "../types/vidsize";

export const PROFILES: Record<Profile, { name: string; about: string }> = {
  large: { name: "Large", about: "Closest to the original. For masters and clips you will edit again." },
  medium: { name: "Medium", about: "Much smaller with no softness you would notice. Good for most videos." },
  small: { name: "Small", about: "As small as most clips can go. For messages, uploads and phones." },
  custom: { name: "Exact size", about: "Starts each video at a size you can change to the MB." },
};
export const CODECS: Record<Codec, { name: string; hint: string; about: string }> = {
  hevc: { name: "H.265", hint: "Best default", about: "Small files, fast on most graphics cards and phones." },
  h264: { name: "H.264", hint: "Plays anywhere", about: "Bigger files, but old TVs and browsers can open them." },
  av1: { name: "AV1", hint: "Smallest", about: "The smallest files. Slow without a recent graphics card." },
};
export const SOUND: Record<AudioMode, string> = { keep: "Keep", compress: "Lighter", mute: "None" };

const NOTES: Record<Note, string | null> = {
  no_encoder: null,
  processor_only: "No graphics card here handles this codec, so the processor does it. It takes longer.",
  hdr_kept: "HDR is kept.",
  hdr_to_sdr: "H.264 has no room for HDR, so colours are converted to normal ones. H.265 and AV1 keep HDR.",
  hdr_looks_flat: "HDR will look flat in H.264. H.265 and AV1 keep it.",
  audio_converted: "The sound is converted to AAC, because MP4 cannot hold this kind.",
  extra_audio_dropped: "Only the first sound track is kept.",
  subtitles_dropped: "Subtitles are left out.",
};
const PHONE_PROCESSOR =
  "This phone's video chip cannot make this codec, so the processor does it. It takes much longer.";
export const notes = (p: Plan, phone = false): string[] =>
  p.notes.flatMap((n) => (phone && n === "processor_only" ? PHONE_PROCESSOR : (NOTES[n] ?? [])));

export function verdict(media: MediaInfo, p: Plan): { title: string; why: string } {
  switch (p.guard) {
    case "safe":
      return { title: "Looks right at this size", why: `The picture keeps enough detail at ${rate(p.video_bps)}.` };
    case "leave":
      return {
        title: "Leave this one alone",
        why: `It is already squeezed to ${rate((media.size_bytes * 8) / Math.max(media.duration_sec, 0.1))}. Doing it again would hurt the picture and save very little.`,
      };
    case "downscale":
      return {
        title: `Too small to stay ${resolution(media.width, media.height)}`,
        why: "Skies and shadows would turn blocky. At 1080p the same clip has detail to spare.",
      };
    case "tight":
      return {
        title: "Too small for this clip",
        why: `Below about ${bytes(p.floor_bytes)} it turns blocky. Go up to that, or trim it.`,
      };
  }
}

const FAMILIES: [suffix: string, name: string][] = [
  ["_nvenc", "NVIDIA"],
  ["_qsv", "Intel"],
  ["_amf", "AMD"],
  ["_vaapi", "VAAPI"],
  ["_mediacodec", "Phone chip"],
];
const SOFTWARE: Record<string, string> = {
  libx265: "Processor H.265",
  libx264: "Processor H.264",
  libsvtav1: "Processor AV1",
  "libaom-av1": "Processor AV1",
};

/** Everything that passed its test here, graphics cards first. */
export function machine(caps: HardwareCaps): { title: string; about: string; list: string[] } {
  const hardware = FAMILIES.flatMap(([suffix, name]) =>
    (Object.keys(CODECS) as Codec[])
      .filter((c) => caps.encoders.includes(c + suffix))
      .map((c) => `${name} ${CODECS[c].name}`),
  );
  const software = caps.encoders.flatMap((e) => SOFTWARE[e] ?? []);
  const phone = caps.platform === "android";
  if (!caps.encoders.length) {
    return {
      title: "The video engine is missing",
      about: "VidSize cannot shrink anything without it. Installing the app again brings it back.",
      list: [],
    };
  }
  return {
    title: hardware.length
      ? phone
        ? "Your phone's video chip does the work"
        : "Your graphics card does the work"
      : "Your processor does the work",
    about: hardware.length
      ? phone
        ? "Each one was tested on this phone when VidSize opened."
        : "Each one was tested when VidSize opened. If the card fails on a video, the processor takes over."
      : "No graphics card here passed the test for making video. The result is just as good, only slower.",
    list: [...hardware, ...software],
  };
}
