/// <reference types="vite/client" />

declare module 'virtual:core-wasm' {
  /** URL of the Rust core's module (content-hashed in a build; vite.config.ts). */
  const url: string;
  export default url;
}

/** Build stamp (vite.config.ts): short commit SHA or "dev", ISO build time, CI run number or "". */
declare const __BUILD_SHA__: string;
declare const __BUILD_TIME__: string;
declare const __BUILD_RUN__: string;
