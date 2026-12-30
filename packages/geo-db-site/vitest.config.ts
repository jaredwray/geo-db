import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		include: ["test/**/*.test.ts"],
		testTimeout: 30000,
		hookTimeout: 30000,
		coverage: {
			provider: "v8",
			include: ["src/**/*.ts"],
			reporter: ["json", "text", "lcov"],
			thresholds: { statements: 100, branches: 100, functions: 100, lines: 100 },
		},
	},
});
