import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { compareReleaseOrder, timestamp } from "@geo-db/contracts";
import {
	type PublicReport,
	type ReleaseReader,
	readPublicReport,
	type releasePinSchema,
} from "@geo-db/geoip-db/reporting";
import type { z } from "zod";
import type { SiteConfig } from "./config.js";
import { cleanupAfter } from "./files.js";
import { fetchLatest } from "./latest.js";

export type Pin = z.infer<typeof releasePinSchema>;
export type Selection = {
	state: "empty" | "archive" | "pinned" | "latest" | "fallback";
	checkedAt: string;
	publishedAt: string | null;
	current: PublicReport | null;
	reports: PublicReport[];
};

/**
 * Verify the releases a build will show. `kept` lists the releases the
 * published site lists, each of which keeps its page.
 */
export async function selectReleases(
	config: SiteConfig,
	reader: ReleaseReader,
	scratch: string,
	checkedAt: string,
	discover = fetchLatest,
	kept: readonly Pin[] = [],
): Promise<Selection> {
	timestamp.parse(checkedAt);
	if (kept.length && config.origin === null)
		throw new Error(
			"The published site lists releases, so a download origin is required to verify them",
		);
	const verified = new Map<string, PublicReport>();
	const read = async (pin: Pin) => {
		const existing = verified.get(pin.releaseId);
		if (existing) {
			if (existing.pin.manifestSha256 !== pin.manifestSha256)
				throw new Error("Release pin conflicts with the verified archive");
			return existing;
		}
		const directory = mkdtempSync(join(scratch, ".metadata-"));
		const report = await cleanupAfter(
			() => readPublicReport(reader, pin, directory),
			() => rmSync(directory, { recursive: true, force: true }),
		);
		return report;
	};
	// Archived and published releases must all verify, even if latest discovery succeeds.
	for (const pin of [...config.archive, ...kept])
		verified.set(pin.releaseId, await read(pin));
	let current: PublicReport | null = null;
	let state: Selection["state"] = verified.size ? "archive" : "empty";
	let publishedAt: string | null = null;
	if (config.discoverLatest) {
		try {
			const pointer = await discover(config.origin as string);
			const report = await read({
				releaseId: pointer.releaseId,
				manifestSha256: pointer.manifestSha256,
			});
			if (
				!isDeepStrictEqual(pointer.order, report.manifest.order) ||
				Date.parse(pointer.publishedAt) < Date.parse(report.report.createdAt) ||
				Date.parse(pointer.publishedAt) > Date.parse(checkedAt) + 300000
			)
				throw new Error(
					"Discovery does not match verified release order or publication time",
				);
			current = report;
			publishedAt = pointer.publishedAt;
			state = "latest";
		} catch (error) {
			if (error instanceof AggregateError) throw error;
			if (config.fallback === null)
				throw new Error(
					config.publishedSite === null
						? "Latest release could not be verified and no fallback is configured"
						: "Latest release could not be verified, so the published site is kept as it is",
					{ cause: error },
				);
			current = await read(config.fallback);
			state = "fallback";
		}
	} else if (config.fallback !== null) {
		current = await read(config.fallback);
		state = "pinned";
	}
	if (current !== null) verified.set(current.pin.releaseId, current);
	return {
		state,
		checkedAt,
		publishedAt,
		current,
		reports: [...verified.values()].sort((a, b) =>
			compareReleaseOrder(b.manifest.order, a.manifest.order),
		),
	};
}
