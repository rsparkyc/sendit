/**
 * How Playwright's Chromium is started: options for `chromium.launch()`, and `launchOptions` in playwright.config.ts.
 *
 * On a Mac it draws WebGL on the GPU (ANGLE on Metal, still headless with no window). Playwright's own default is
 * SwiftShader, which draws in software on the CPU: with CI set, on any other system, or with SENDIT_SOFTWARE_GL=1. There
 * WebGL has no antialiasing (MSAA). With it, one frame of the map took three times the CPU time (0.7 s against 0.23 s at
 * 1280 x 720), and drawing was over 80 % of all a test used (#408). Only the edges of lines and discs look rougher; WebKit's
 * tests and Chromium's on a Mac still draw with it.
 *
 * In a script: `import { chromiumLaunch } from '<worktree>/e2e/chromium-launch.mjs'`, then `chromium.launch(chromiumLaunch)`.
 */
const gpu = process.platform === 'darwin' && !process.env.CI && process.env.SENDIT_SOFTWARE_GL !== '1';

/** @type {{ args: string[] }} */
export const chromiumLaunch = gpu ? { args: ['--use-angle=metal'] } : { args: ['--webgl-antialiasing-mode=none'] };
