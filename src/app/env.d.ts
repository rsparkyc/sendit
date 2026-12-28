/// <reference types="vite/client" />

declare module 'virtual:core-wasm' {
  /** URLs of the Rust core's module (content-hashed in a build; vite.config.ts), without and with SIMD128 (null: not built). */
  export const scalar: string;
  export const simd: string | null;
}

/** Build stamp (vite.config.ts): short commit SHA or "dev", ISO build time, CI run number or "". */
declare const __BUILD_SHA__: string;
declare const __BUILD_TIME__: string;
declare const __BUILD_RUN__: string;
