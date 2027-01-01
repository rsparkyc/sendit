import { defineConfig, devices } from '@playwright/test';
import { chromiumLaunch } from './chromium-launch.mjs';

// Cross-engine browser tests. Kept apart from the vitest unit tests: files here
// are named *.e2e.ts so vitest's default *.test/*.spec glob never picks them up.
const SITE_PORT = 4173;

// CI splits the run (see .github/workflows/ci.yml); with neither variable set, everything runs as before.
//   PW_SUITE=engines  the cross-engine determinism file only (check.html, every check in the Rust core), for any --project
//   PW_SUITE=ui       every other file (the Chromium-only UI suites)
//   PW_PREBUILT=1     serve the existing dist/ (e.g. a build artifact) instead of running `pnpm build` first
const ENGINE_FILES = ['**/determinism.e2e.ts'];
const SUITE = process.env.PW_SUITE ?? '';
if (!['', 'engines', 'ui'].includes(SUITE)) throw new Error(`PW_SUITE must be engines or ui, not ${SUITE}`);
const PREBUILT = process.env.PW_PREBUILT === '1';
// Local runs go through scripts/lease.sh, which sets SENDIT_LEASE_WORKERS (and clamps --workers on the
// command line to it). Outside a lease, local runs get 1 worker; CI keeps Playwright's default.
const LEASE_WORKERS = Number(process.env.SENDIT_LEASE_WORKERS) || 0;
const WORKERS = LEASE_WORKERS || (process.env.CI ? undefined : 1);

export default defineConfig({
  testDir: '.',
  testMatch: SUITE === 'engines' ? ENGINE_FILES : '**/*.e2e.ts',
  testIgnore: SUITE === 'ui' ? ENGINE_FILES : undefined,
  timeout: 180_000,
  // Playwright's 5 s is too little for a CI runner, where two workers share the cores and WebGL draws in software: one read
  // of a field has taken 5.2 s there and given the right value (#407). In 14 CI runs of December 2026 one click or key press
  // in a thousand took over 13 to 19 s, and the slowest 32 s. A wait ends as soon as it is met, so only a
  // failing test takes longer. What must be quick is measured in the page, not by this limit.
  expect: { timeout: 30_000 },
  fullyParallel: true,
  workers: WORKERS,
  forbidOnly: !!process.env.CI,
  retries: 0,
  // No retries: a flaky test fails the run. On CI the blob report lets the shards be merged into one HTML
  // report, and the github reporter annotates each failure on the run's summary page.
  reporter: process.env.CI ? [['list'], ['github'], ['html', { open: 'never' }], ['blob']] : [['list']],
  use: { trace: 'retain-on-failure' },
  projects: [
    // On a Mac outside CI: WebGL on the GPU (SENDIT_SOFTWARE_GL=1 for SwiftShader, as on CI).
    { name: 'chromium', use: { ...devices['Desktop Chrome'], ...(chromiumLaunch.args ? { launchOptions: chromiumLaunch } : {}) } },
    // Headless Firefox on Linux has no WebGL whatever the prefs (webgl.force-enabled etc. still end in
    // FEATURE_FAILURE_WEBGL_EXHAUSTED_DRIVERS); headed Firefox under Xvfb gets Mesa llvmpipe. So on Linux CI run
    // `PW_FIREFOX_HEADED=1 xvfb-run -a pnpm test:browsers` to give Firefox the full smoke set; without it only the
    // load test runs there (smoke.e2e.ts skips the rest, saying why). macOS headless Firefox has WebGL.
    { name: 'firefox', use: { ...devices['Desktop Firefox'], ...(process.env.PW_FIREFOX_HEADED ? { headless: false } : {}) } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
  webServer: [
    {
      // The real production build of the site, served statically.
      command: `${PREBUILT ? '' : 'pnpm build && '}pnpm exec vite preview --port ${SITE_PORT} --strictPort`,
      cwd: '..',
      url: `http://localhost:${SITE_PORT}/`,
      // Never reuse a server already on the port: a stale preview once made the tests run against an old
      // build. If the port is taken, Playwright stops with an error instead. Playwright stops the servers it
      // started when the run ends (also on failure or Ctrl-C).
      reuseExistingServer: false,
      timeout: 180_000,
    },
  ],
});
