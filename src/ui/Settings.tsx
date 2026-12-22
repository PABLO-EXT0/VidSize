import { usePress } from "../store/press";
import type { Profile } from "../types/vidsize";
import { CODEC_CHOICES } from "./Options";
import { Choice, Icon, Toggle } from "./parts";
import { CODECS, machine, PROFILES } from "./words";

const PROFILE_CHOICES = (Object.keys(PROFILES) as Profile[]).map((p) => [p, PROFILES[p].name] as const);
const AT_ONCE = ["One at a time. Quietest.", "Two. Good for most computers.", "Three.", "Four. Uses everything you have."];

export function Settings() {
  const { settings, caps, ready, saveSettings, chooseOutputDir } = usePress();
  const phone = caps.platform === "android";
  const here = machine(caps);
  return (
    <main className="page">
      <div>
        <h1>Settings</h1>
        <div className="set">
          <section>
            <h2>New videos</h2>
            <div className="row col">
              <div>
                <b>Size for new videos</b>
                <small>{PROFILES[settings.default_profile].about}</small>
              </div>
              <Choice
                label="Size for new videos"
                options={PROFILE_CHOICES}
                value={settings.default_profile}
                onChange={(default_profile) => void saveSettings({ default_profile })}
              />
            </div>
            <div className="row col">
              <div>
                <b>Codec for new videos</b>
                <small>{CODECS[settings.default_codec].about}</small>
              </div>
              <Choice
                label="Codec for new videos"
                options={CODEC_CHOICES}
                value={settings.default_codec}
                onChange={(default_codec) => void saveSettings({ default_codec })}
              />
            </div>
          </section>
          <section>
            <h2>This {phone ? "phone" : "computer"}</h2>
            <div className="row col">
              <div>
                <b>{ready ? here.title : "Testing what this machine can do…"}</b>
                {ready && <small>{here.about}</small>}
              </div>
              <ul className="hw">
                {here.list.map((name) => (
                  <li key={name} className="ok">
                    <Icon name="check" size={15} />
                    {name}
                  </li>
                ))}
              </ul>
            </div>
            <Version />
          </section>
          <section>
            <h2>Files</h2>
            <div className="row">
              <div>
                <b>Save to</b>
                <small className="path">
                  {phone ? "Movies/VidSize" : (settings.output_dir ?? "Next to the original")}
                </small>
                {!phone && settings.output_dir && (
                  <button type="button" className="link" onClick={() => void saveSettings({ output_dir: null })}>
                    Save next to the original instead
                  </button>
                )}
              </div>
              {!phone && (
                <button type="button" className="quiet" onClick={() => void chooseOutputDir()}>
                  Change
                </button>
              )}
            </div>
            {!phone && (
              <div className={settings.delete_original_after_verify ? "row danger" : "row"}>
                <div>
                  <b>Delete originals afterwards</b>
                  <small>
                    {settings.delete_original_after_verify
                      ? "On. An original is deleted only once its new file opens and plays, and never if you trimmed it or something in it would be lost."
                      : "Off. Your originals always stay where they are."}
                  </small>
                </div>
                <Toggle
                  label="Delete originals afterwards"
                  on={settings.delete_original_after_verify}
                  onChange={(on) => void saveSettings({ delete_original_after_verify: on })}
                />
              </div>
            )}
            <div className="row">
              <div>
                <b>Videos at the same time</b>
                <small>{AT_ONCE[settings.concurrency - 1] ?? `${settings.concurrency}.`}</small>
              </div>
              <Choice
                label="Videos at the same time"
                options={[1, 2, 3, 4].map((n) => [n, String(n)] as const)}
                value={settings.concurrency}
                onChange={(concurrency) => void saveSettings({ concurrency })}
              />
            </div>
          </section>
        </div>
      </div>
    </main>
  );
}

function Version() {
  const { update, version, checkUpdates, installUpdate } = usePress();
  const { state, info, error } = update;
  const found = info?.update_available && state !== "checking";
  const about = {
    idle: "Updates are checked against a signature before they install.",
    checking: "Looking for a newer version…",
    current: "You are up to date.",
    found: info?.can_install
      ? "Its signature is checked before it installs. VidSize restarts afterwards."
      : "This copy came from a package, so download the new one from its page.",
    installing: "Downloading and checking it. VidSize restarts when it is done.",
    failed: error ?? "",
  }[state];
  return (
    <div className="row">
      <div>
        <b>{found ? `VidSize ${info.latest_version} is ready` : `VidSize ${version}`}</b>
        <small role="status">{about}</small>
      </div>
      <button
        type="button"
        className="quiet"
        disabled={state === "checking" || state === "installing"}
        onClick={() => void (found ? installUpdate() : checkUpdates())}
      >
        {found ? (info.can_install ? "Install" : "Open page") : "Check"}
      </button>
    </div>
  );
}
