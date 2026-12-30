import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { latestReleaseSchema } from "@geo-db/contracts";
import { afterAll, beforeAll, beforeEach } from "vitest";
import {
	commit,
	type Fixture,
	releaseFixture,
} from "../../geoip-db/test/publish/fixture.js";
import { MemoryStore } from "../../geoip-db/test/release/memory-store.js";
import type { SiteConfig } from "../src/config.js";
import { publishedPages } from "../src/pages.js";

export const checkedAt = "2026-09-22T17:00:00Z";
export const empty: SiteConfig = {
	schemaVersion: "1",
	siteUrl: "https://geo-db.org/",
	origin: null,
	publishedSite: null,
	discoverLatest: false,
	fallback: null,
	archive: [],
};
export function fixtures() {
	const state = {} as {
		root: string;
		directory: string;
		current: Fixture;
		prior: Fixture;
		config: SiteConfig;
	};
	let seed: Fixture, prior: Fixture;
	beforeAll(async () => {
		state.root = mkdtempSync(join(tmpdir(), "geo-db-site-"));
		const a = join(state.root, "current"),
			b = join(state.root, "prior");
		mkdirSync(a);
		mkdirSync(b);
		seed = await releaseFixture(a);
		prior = await releaseFixture(b, "2026-09-19");
	});
	beforeEach(() => {
		state.directory = mkdtempSync(join(state.root, "case-"));
		const clone = (fixture: Fixture): Fixture => {
			const store = new MemoryStore();
			for (const [key, value] of fixture.store.objects)
				store.set(key, value.bytes);
			return {
				...fixture,
				store,
				manifest: structuredClone(fixture.manifest),
				report: structuredClone(fixture.report),
				details: structuredClone(fixture.details),
			};
		};
		state.current = clone(seed);
		state.prior = clone(prior);
		const fallback = commit(state.prior);
		for (const [key, value] of state.prior.store.objects)
			state.current.store.set(key, value.bytes);
		commit(state.current);
		state.config = {
			...empty,
			origin: "https://releases.example/",
			discoverLatest: true,
			fallback,
			archive: [fallback],
		};
	});
	afterAll(() => rmSync(state.root, { recursive: true, force: true }));
	return state;
}
export function pointer(fixture: Fixture) {
	return latestReleaseSchema.parse({
		schemaVersion: "2",
		publicationId: "site-test",
		publishedAt: "2026-09-22T16:00:00Z",
		...commit(fixture),
		order: fixture.manifest.order,
		manifestKey: `releases/${fixture.manifest.releaseId}/manifest.json`,
		previousReleaseId: null,
		action: "publish",
		reason: null,
	});
}
/** A fast stand-in for Docula: a page at each registered path the build does not write itself. */
export async function stubRender(_content: string, output: string) {
	mkdirSync(output);
	for (const path of publishedPages.pages) {
		if (path === "/reports/") continue;
		const file = join(output, path, "index.html");
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, "<!doctype html><title>Fixture</title>");
	}
}
