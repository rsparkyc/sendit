/**
 * How Playwright's Chromium is started: options for `chromium.launch()`, and `launchOptions` in playwright.config.ts.
 *
 * On a Mac it draws WebGL on the GPU (ANGLE on Metal, still headless with no window). Playwright's own default is
 * SwiftShader, which draws in software on the CPU. With CI set, on any other system, or with SENDIT_SOFTWARE_GL=1,
 * there are no options and Chromium starts as Playwright starts it.
 *
 * In a script: `import { chromiumLaunch } from '<worktree>/e2e/chromium-launch.mjs'`, then `chromium.launch(chromiumLaunch)`.
 */
const gpu = process.platform === 'darwin' && !process.env.CI && process.env.SENDIT_SOFTWARE_GL !== '1';

/** @type {{ args?: string[] }} */
export const chromiumLaunch = gpu ? { args: ['--use-angle=metal'] } : {};
