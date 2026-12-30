import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { type Environment, packageName, site } from "./sites.js";

export function deployPlan(environment: Environment, repoRoot: string) {
	const config = join(repoRoot, site.packageDir, "wrangler.json");
	return {
		config,
		args: [
			"--filter",
			packageName,
			"exec",
			"--",
			"wrangler",
			"deploy",
			"--config",
			config,
			"--env",
			environment,
		],
		options: {
			cwd: repoRoot,
			stdio: "inherit" as const,
			env: process.env,
		},
	};
}

export function deploySite(environment: Environment, repoRoot: string): void {
	if (!process.env.CLOUDFLARE_API_TOKEN || !process.env.CLOUDFLARE_ACCOUNT_ID)
		throw new Error("Set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.");
	const plan = deployPlan(environment, repoRoot);
	if (!existsSync(plan.config))
		throw new Error("The Wrangler configuration is missing.");
	const result = spawnSync("pnpm", plan.args, plan.options);
	if (result.error) throw result.error;
	if (result.status !== 0)
		throw new Error(`Wrangler deploy failed for the ${environment} site.`);
}
