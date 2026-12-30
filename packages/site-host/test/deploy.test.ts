import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { deployPlan, deploySite } from "../src/deploy.js";

vi.mock("node:child_process", () => ({
	spawnSync: vi.fn(() => ({ status: 0 })),
}));

const root = fileURLToPath(new URL("../../..", import.meta.url));
const spawn = vi.mocked(spawnSync);
const token = process.env.CLOUDFLARE_API_TOKEN;
const account = process.env.CLOUDFLARE_ACCOUNT_ID;

afterEach(() => {
	spawn.mockReset();
	spawn.mockReturnValue({ status: 0 } as ReturnType<typeof spawnSync>);
	if (token === undefined) delete process.env.CLOUDFLARE_API_TOKEN;
	else process.env.CLOUDFLARE_API_TOKEN = token;
	if (account === undefined) delete process.env.CLOUDFLARE_ACCOUNT_ID;
	else process.env.CLOUDFLARE_ACCOUNT_ID = account;
});

it("deploys the named environment with Wrangler arguments", () => {
	process.env.CLOUDFLARE_API_TOKEN = "token-not-an-argument";
	process.env.CLOUDFLARE_ACCOUNT_ID = "account-id";
	for (const environment of ["development", "production"] as const) {
		spawn.mockClear();
		deploySite(environment, root);
		const plan = deployPlan(environment, root);
		expect(plan.config).toBe(
			join(root, "packages", "geo-db-site", "wrangler.json"),
		);
		expect(plan.options).toMatchObject({
			cwd: root,
			stdio: "inherit",
			env: process.env,
		});
		expect(spawn).toHaveBeenCalledWith("pnpm", plan.args, plan.options);
		expect(plan.args).toEqual([
			"--filter",
			"@geo-db/site-host",
			"exec",
			"--",
			"wrangler",
			"deploy",
			"--config",
			plan.config,
			"--env",
			environment,
		]);
		expect(plan.args.join(" ")).not.toContain("token-not-an-argument");
	}
});

it("stops before Wrangler when the credentials or configuration are absent", () => {
	delete process.env.CLOUDFLARE_API_TOKEN;
	process.env.CLOUDFLARE_ACCOUNT_ID = "account-id";
	expect(() => deploySite("development", root)).toThrow(
		"Set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.",
	);
	process.env.CLOUDFLARE_API_TOKEN = "token-not-an-argument";
	delete process.env.CLOUDFLARE_ACCOUNT_ID;
	expect(() => deploySite("development", root)).toThrow(
		"Set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.",
	);
	process.env.CLOUDFLARE_ACCOUNT_ID = "account-id";
	const repo = mkdtempSync(join(tmpdir(), "site-host-deploy-"));
	try {
		expect(() => deploySite("production", repo)).toThrow(
			"The Wrangler configuration is missing.",
		);
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
	expect(spawn).not.toHaveBeenCalled();
});

it.each([
	[{ error: new Error("pnpm is missing"), status: null }, "pnpm is missing"],
	[{ status: 1 }, "Wrangler deploy failed for the production site."],
	[{ status: null }, "Wrangler deploy failed for the production site."],
] as const)("reports a failed Wrangler launch", (result, message) => {
	process.env.CLOUDFLARE_API_TOKEN = "token-not-an-argument";
	process.env.CLOUDFLARE_ACCOUNT_ID = "account-id";
	spawn.mockReturnValue(result as ReturnType<typeof spawnSync>);
	expect(() => deploySite("production", root)).toThrow(message);
});
