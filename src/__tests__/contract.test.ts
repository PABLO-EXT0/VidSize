import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import cases from "../../crates/vidsize-core/fixtures/plan_cases.json";
import { plan } from "../lib/plan";
import type { EncoderCaps, JobOptions, MediaInfo, Plan } from "../types/vidsize";

describe("the interface and the encoder agree", () => {
  it.each(cases.map((c, i) => [i, c] as const))("on case %i", (_, c) => {
    const mine = plan(c.media as MediaInfo, c.options as JobOptions, c.caps as EncoderCaps);
    const theirs = c.plan as Plan;
    expect(Object.keys(mine).sort()).toEqual(Object.keys(theirs).sort());
    for (const key of Object.keys(theirs) as (keyof Plan)[]) {
      const [a, b] = [mine[key], theirs[key]];
      if (typeof b === "number") {
        expect(Math.abs((a as number) - b), key).toBeLessThanOrEqual(Math.max(1, Math.abs(b) * 1e-6));
      } else expect(a, key).toEqual(b);
    }
  });
});

// Tauri refuses a call whose argument names do not match, so check them here.
describe("calls match the commands in Rust", () => {
  const rust = readFileSync("src-tauri/src/commands.rs", "utf8");
  const registered = readFileSync("src-tauri/src/lib.rs", "utf8");
  const commands = new Map(
    [...rust.matchAll(/#\[tauri::command\]\s*pub async fn (\w+)\(([\s\S]*?)\)\s*->/g)].map(([, name, args]) => [
      name,
      [...args.matchAll(/(\w+): (?!State|AppHandle)(Option<)?/g)].map(([, arg, optional]) => ({
        name: arg.replace(/_(\w)/g, (_, c: string) => c.toUpperCase()),
        optional: Boolean(optional),
      })),
    ]),
  );
  const source = readFileSync("src/lib/api.ts", "utf8");
  const calls = [...source.matchAll(/invoke\("(\w+)"(?:, \{ ([^}]*) \})?\)/g)].map(
    ([, name, args]) => [name, args ? args.split(", ") : []] as [string, string[]],
  );

  it("covers every command", () => {
    expect(commands.size).toBeGreaterThan(10);
    expect(calls.map(([name]) => name).sort()).toEqual([...commands.keys()].sort());
  });
  it.each(calls)("%s", (name, args) => {
    expect(registered).toContain(`commands::${name}`);
    const wanted = commands.get(name) ?? [];
    expect(wanted.map((w) => w.name)).toEqual(expect.arrayContaining(args));
    for (const w of wanted) if (!w.optional) expect(args).toContain(w.name);
  });
});
