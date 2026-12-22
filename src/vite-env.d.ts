/// <reference types="vite/client" />
import "react";

declare module "react" {
  interface CSSProperties {
    [custom: `--${string}`]: string | number;
  }
}
