import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { reason } from "./lib/api";
import { usePress } from "./store/press";
import "./ui/app.css";

const { start, say } = usePress.getState();
start().catch((e) => say(`VidSize could not start properly: ${reason(e)}`, true));

createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
