import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		exclude: ["test/integration/**", "node_modules/**"],
		coverage: {
			include: [
				"src/**/*.ts",
				"scripts/export-public.ts",
				"scripts/profile-export.ts",
				"scripts/report-quality.ts",
				"scripts/atlas-benchmark.ts",
				"scripts/compare-databases.ts",
				"scripts/validate-release.ts",
				"scripts/fetch-release.ts",
				"scripts/publish-release.ts",
				"scripts/build-release.ts",
				"scripts/build-stage.ts",
				"scripts/run-execution.ts",
				"scripts/report-release.ts",
				"scripts/review-places.ts",
				"scripts/exporter-toolchain.mjs",
			],
			thresholds: {
				statements: 100,
				branches: 100,
				functions: 100,
				lines: 100,
			},
			// Codecov needs paths from the repository root. Two packages have src/cli.ts.
			reporter: ["json", "text", ["lcov", { projectRoot: "../.." }]],
			exclude: [
				"vitest.config.ts",
				"test/**",
				"dist/**",
				"node_modules/**",
				"src/types.ts",
			],
		},
	},
});
