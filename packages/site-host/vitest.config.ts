import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		include: ["test/**/*.test.ts"],
		coverage: {
			provider: "v8",
			include: ["src/**/*.ts"],
			// Codecov needs paths from the repository root. Two packages have src/cli.ts.
			reporter: ["json", "text", ["lcov", { projectRoot: "../.." }]],
			thresholds: {
				statements: 100,
				branches: 100,
				functions: 100,
				lines: 100,
			},
		},
	},
});
