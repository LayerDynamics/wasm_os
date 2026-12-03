import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
  timeout: 30_000,
  // Fail on the first broken behavior rather than multiplying long VM timeouts.
  retries: 0,
  globalTimeout: process.env.CI ? 5 * 60_000 : undefined,
  use: { trace: "retain-on-failure", baseURL: "http://localhost:8080", ...devices["Desktop Chrome"] },
  // Browser lanes: the "fast" suite is the kernel, process, shell, desktop, and IPC + light Linux guest integration checks that run in
  // seconds; the "slow" suite boots a real Linux in the TinyEMU RISC-V emulator (multi-second,
  // multi-MB). CI runs every lane against one prepared build and one server.
  projects: [
    { name: "fast", testIgnore: /emulator-.*\.spec\.ts/ },
    { name: "mobile-webkit", testMatch: /(?:embedded-mobile|storage-fallback|terminal-backspace|text-app-backspace)\.spec\.ts/, use: { ...devices["iPhone 13"], browserName: "webkit" }, workers: 1 },
    { name: "slow", testMatch: /emulator-.*\.spec\.ts/, timeout: 120_000 },
  ],
  webServer: {
    command: process.env.WASMOS_E2E_PREBUILT === "1"
      ? "node tools/serve.mjs"
      : "npm run build && npm run build:guests && npm run bundle && npm run bundle:harness && npm run build:web && node tools/serve.mjs",
    url: "http://localhost:8080/",
    timeout: 120_000,
    reuseExistingServer: false,
  },
});
