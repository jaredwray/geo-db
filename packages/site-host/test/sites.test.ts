import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { repositoryRoot } from "../src/prepare.js";
import {
	contentSecurityPolicy,
	environmentName,
	environments,
	headersDocument,
	packageName,
	site,
	wranglerConfig,
} from "../src/sites.js";

const root = fileURLToPath(new URL("../../..", import.meta.url));

it("resolves the repository root", () => {
	expect(repositoryRoot()).toBe(root);
});

it("names the workspace package", () => {
	const manifest = JSON.parse(
		readFileSync(new URL("../package.json", import.meta.url), "utf8"),
	) as { name: string };
	expect(packageName).toBe(manifest.name);
});

it("accepts only the two environments", () => {
	for (const environment of environments)
		expect(environmentName(environment)).toBe(environment);
	expect(() => environmentName("staging")).toThrow(
		"The environment must be development or production.",
	);
});

it("sets the static response headers on every path", () => {
	expect(headersDocument("production")).toBe(
		[
			"/*",
			"  X-Content-Type-Options: nosniff",
			"  Referrer-Policy: strict-origin-when-cross-origin",
			"  Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
			"  Cache-Control: no-cache",
			"",
		].join("\n"),
	);
	expect(contentSecurityPolicy).toContain("script-src 'self';");
	expect(contentSecurityPolicy).not.toMatch(/unsafe|https?:|\*/);
	expect(headersDocument("development")).toContain(
		"\n  X-Robots-Tag: noindex\n",
	);
});

it("commits the Wrangler configuration the deploy command uses", () => {
	const config = wranglerConfig();
	expect(config.workers_dev).toBe(false);
	expect(config.env.development).toMatchObject({
		name: "geo-db-site-development",
		workers_dev: false,
		routes: [{ pattern: "dev.geo-db.org", custom_domain: true }],
	});
	expect(config.env.production).toMatchObject({
		name: "geo-db-site",
		workers_dev: false,
		routes: [{ pattern: "geo-db.org", custom_domain: true }],
	});
	// The base settings do not give their variables to an environment.
	for (const environment of environments)
		expect(config.env[environment].vars.RELEASE_ORIGIN).toBe(
			"https://download.geo-db.org/",
		);
	const file = join(root, site.packageDir, "wrangler.json");
	expect(readFileSync(file, "utf8")).toBe(
		`${JSON.stringify(config, null, "\t")}\n`,
	);
});

it("commits a site configuration for the hostname of each environment", () => {
	for (const environment of environments) {
		const file = join(root, site.packageDir, "config", `${environment}.json`);
		expect(JSON.parse(readFileSync(file, "utf8")).siteUrl).toBe(
			`https://${site.hostname[environment]}/`,
		);
	}
});
