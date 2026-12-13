import { defineConfig } from '@playwright/test';

// End-to-end tests for show-and-tell: real recorder, real server, real Chrome (fake media).
// Run with `npm run test:e2e`. Needs: Google Chrome, python3, ffmpeg, and the skill's setup
// (`bash scripts/setup.sh`) for clip processing and transcripts. Never touches a real conversation:
// each test starts its own server on its own port with its own home folder.
export default defineConfig({
  testDir: 'tests/e2e',
  globalSetup: './tests/e2e/global-setup.ts',
  outputDir: 'tests/e2e/.results',
  timeout: 90_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  // Each test runs a server, whisper.cpp and Chrome: keep it to a few at once.
  workers: process.env.CI ? 1 : 3,
  // One retry: a test that passes on retry is reported as "flaky" (shown, not hidden), not failed.
  retries: 1,
  reporter: [['list'], ['html', { outputFolder: 'tests/e2e/.report', open: 'never' }]],
  use: { trace: 'retain-on-failure', screenshot: 'only-on-failure', video: 'off' },
});
