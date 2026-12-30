import { releaseRequestSchema } from "@geo-db/contracts";
import { describe, expect, it } from "vitest";
import requestFixture from "../../../../contracts/fixtures/release-request-v2.json";
import {
	defaultReleaseSources,
	sourceArchiveSchema,
} from "../../../src/sources/archive.js";
import {
	checkSources,
	digestJson,
	sourceNotices,
} from "../../../src/validate/release/sources.js";
import { policy } from "./fixtures.js";

function input(day = "2026-09-20", edition = day.slice(0, 7)) {
	const request = releaseRequestSchema.parse({
		...requestFixture,
		releaseId: `${day}.123456789.1`,
		order: { ...requestFixture.order, createdAt: `${day}T00:23:00Z` },
	});
	const definitions = defaultReleaseSources(new Date(`${edition}-01`));
	const checkedAt = `${day}T00:24:00Z`,
		sha256 = "a".repeat(64);
	const archive = sourceArchiveSchema.parse({
		schemaVersion: "1",
		releaseId: request.releaseId,
		definitionSha256: digestJson(definitions),
		createdAt: `${day}T00:25:00Z`,
		sources: definitions.map(({ format, ...source }) => ({
			format,
			key: `sources/${source.id}/${sha256}/original`,
			source: {
				...source,
				sha256,
				bytes: 100,
				retrievedAt: checkedAt,
				checkedAt,
				lastModified: null,
				httpEtag: null,
				edition: source.id === "dbip" ? edition : `${checkedAt}:${sha256}`,
			},
		})),
	});
	return {
		request,
		archive,
		assessedAt: `${day}T02:00:00Z`,
		freshness: policy().freshness,
	};
}
const run = (options: ReturnType<typeof input>) =>
	checkSources(
		options.archive,
		options.request,
		options.assessedAt,
		options.freshness,
	);
const status = (options: ReturnType<typeof input>, id: string) =>
	run(options).find((check) => check.id === id)?.status;
describe("release source policy", () => {
	it("checks all required source identities, notices, bytes metadata and freshness", () => {
		const value = input();
		expect(run(value).every((check) => check.status === "pass")).toBe(true);
		expect(sourceNotices(value.archive)).toMatch(
			/^geo-db\.org database\nCC-BY-4\.0: https:\/\/creativecommons\.org\/licenses\/by\/4\.0\//,
		);
		expect(sourceNotices(value.archive)).toContain("IP Geolocation by DB-IP");
		expect(sourceNotices(value.archive)).toContain("SHA-256:");
	});
	it.each([
		"missing",
		"format",
		"publication",
		"url",
		"edition",
		"definition",
		"identity",
	])("rejects changed source %s", (field) => {
		const value = input();
		if (field === "missing") value.archive.sources.pop();
		else if (field === "format") value.archive.sources[0].format = "asn-gzip";
		else if (field === "publication")
			value.archive.sources[0].source.publication = "blocked";
		else if (field === "url")
			value.archive.sources[0].source.url += "?token=private";
		else if (field === "edition")
			value.archive.sources[0].source.edition = "live-snapshot";
		else if (field === "definition")
			value.archive.definitionSha256 = "b".repeat(64);
		else value.archive.releaseId = "wrong";
		expect(run(value).some((check) => check.status === "fail")).toBe(true);
	});
	it.each(["missing", "malformed", "future", "previous", "too-old"])(
		"rejects unavailable DB-IP edition: %s",
		(variant) => {
			const value = input();
			const dbip = value.archive.sources.find(
				(row) => row.source.id === "dbip",
			);
			if (!dbip) throw Error("fixture");
			if (variant === "missing")
				value.archive.sources = value.archive.sources.filter(
					(row) => row !== dbip,
				);
			else
				dbip.source.edition = (
					{
						malformed: "bad",
						future: "2026-10",
						previous: "2026-08",
						"too-old": "2026-07",
					} as Record<string, string>
				)[variant];
			expect(status(value, "source-dbip-edition")).toBe("fail");
		},
	);
	it("allows only an explicit previous month inside the grace period, including January", () => {
		for (const [day, edition] of [
			["2026-10-01", "2026-09"],
			["2027-01-01", "2026-12"],
		]) {
			const value = input(day, edition);
			expect(status(value, "source-dbip-edition")).toBe("fail");
			value.freshness.allowPreviousDbipEdition = true;
			expect(run(value).every((check) => check.status === "pass")).toBe(true);
			value.assessedAt = `${day.slice(0, 8)}05T00:00:00Z`;
			expect(status(value, "source-dbip-edition")).toBe("fail");
		}
	});
	it.each(["old", "future-check", "future-retrieval", "future-modification"])(
		"rejects %s source timestamps",
		(variant) => {
			const value = input(),
				source = value.archive.sources[0].source;
			if (variant === "old") value.assessedAt = "2026-09-22T00:00:00Z";
			else if (variant === "future-check")
				source.checkedAt = "2026-09-21T00:00:00Z";
			else if (variant === "future-retrieval")
				source.retrievedAt = "2026-09-21T00:00:00Z";
			else source.lastModified = "2026-09-21T00:00:00Z";
			expect(status(value, "source-freshness")).toBe("fail");
			source.lastModified = "2026-09-01T00:00:00Z";
		},
	);
	it("checks source ordering, intake duration and family skew without re-dating replays", () => {
		const value = input();
		value.archive.sources[0].source.lastModified = "2026-09-19T00:00:00Z";
		expect(status(value, "source-freshness")).toBe("pass");
		value.archive.createdAt = "2026-09-21T03:00:00Z";
		expect(status(value, "source-intake-window")).toBe("fail");
		value.assessedAt = "2026-09-21T04:00:00Z";
		expect(status(value, "source-intake-window")).toBe("fail");
		value.archive.createdAt = "2026-09-20T00:23:00Z";
		expect(status(value, "source-intake-window")).toBe("fail");
		value.archive.createdAt = "2026-09-20T00:25:00Z";
		value.archive.sources[0].source.retrievedAt = "2026-09-19T00:00:00Z";
		expect(status(value, "source-intake-window")).toBe("fail");
		value.request.mode = "replay";
		value.request.replayReleaseId = value.archive.releaseId;
		expect(status(value, "source-intake-window")).toBe("pass");
		value.archive.sources[1].source.checkedAt = "2026-09-20T14:00:00Z";
		expect(status(value, "source-asn-skew")).toBe("fail");
	});
});
