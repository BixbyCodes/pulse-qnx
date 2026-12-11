/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Override the collector's WebSocket URL. See useSnapshot.ts for the default. */
  readonly VITE_PULSE_WS?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
