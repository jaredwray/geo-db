import { defineConfig } from "@playwright/test";

export default defineConfig({
	testDir: "./e2e",
	fullyParallel: true,
	workers: 2,
	timeout: 180000,
	retries: process.env.CI ? 1 : 0,
	reporter: [["list"], ["html", { open: "never" }]],
	use: { baseURL: "http://127.0.0.1:4187", trace: "retain-on-failure" },
	webServer: {
		command: "pnpm exec tsx e2e/serve.ts",
		url: "http://127.0.0.1:4187/empty/",
		reuseExistingServer: false,
		timeout: 120000,
	},
});
