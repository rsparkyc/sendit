/// <reference types="vite/client" />

declare module 'virtual:core-wasm' {
  /** URL of the Rust core's module (content-hashed in a build; vite.config.ts). */
  const url: string;
  export default url;
}
