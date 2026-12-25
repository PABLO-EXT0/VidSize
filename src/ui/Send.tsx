import { useState } from "react";
import type { OtherApp } from "../lib/api";
import { usePress } from "../store/press";
import { Dialog, Word } from "./parts";

export interface Choice {
  /** What these are, such as "This video". */
  name: string;
  paths: string[];
}

/** Which app gets them, and if there is more than one set to choose from, which videos. */
export function Send({ choices, onClose }: { choices: Choice[]; onClose: () => void }) {
  const { caps, send, getApp } = usePress();
  const [which, setWhich] = useState(0);
  const [missing, setMissing] = useState<OtherApp | null>(null);
  const [busy, setBusy] = useState(false);
  const chosen = choices[which] ?? choices[0];
  const phone = caps.platform === "android";

  const go = async (to: OtherApp) => {
    setBusy(true);
    if (await send(to, chosen.paths)) return onClose();
    setMissing(to);
    setBusy(false);
  };
  const to = (app: OtherApp, label: string) => (
    <button type="button" className="fix" disabled={busy} onClick={() => void go(app)}>
      {label}
    </button>
  );

  if (missing) {
    const name = missing === "boxcar" ? "Boxcar" : "Sleeve";
    return (
      <Dialog key="missing" label={`Get ${name}`} onClose={onClose}>
        <h2>{name} is needed</h2>
        <p>
          {phone
            ? `It is not on this phone, or it is an old version. Get the newest ${name}, then send again.`
            : `It was not found on this computer. Install ${name}, or open it once if it is already installed, then send again.`}
        </p>
        <div className="acts">
          <button
            type="button"
            className="fix"
            onClick={() => {
              void getApp(missing);
              onClose();
            }}
          >
            Get {name}
          </button>
          <Word onClick={onClose}>Not now</Word>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog key="send" label="Send to another app" onClose={onClose}>
      <h2>Send to</h2>
      {choices.length > 1 ? (
        <div className="acts" role="group" aria-label="Which videos">
          {choices.map((c, i) => (
            <button key={c.name} type="button" className="word" aria-pressed={i === which} onClick={() => setWhich(i)}>
              {c.name}
            </button>
          ))}
        </div>
      ) : (
        <p>{chosen.name}</p>
      )}
      <div className="acts">
        {to("boxcar", "Boxcar")}
        {phone && to("sleeve", "Sleeve")}
        {phone && to("locked", "Sleeve's Locked")}
        <Word onClick={onClose}>Cancel</Word>
      </div>
    </Dialog>
  );
}
