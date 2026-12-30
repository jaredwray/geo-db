import { describe, expect, it } from "vitest";
import latest from "../fixtures/latest-release-v2.json";
import manifest from "../fixtures/release-manifest-v2.json";
import report from "../fixtures/release-report-v2.json";
import request from "../fixtures/release-request-v2.json";
import {
	compareReleaseOrder,
	createReleaseId,
	latestReleaseSchema,
	r2ArtifactSchema,
	r2CandidateManifestSchema,
	r2ReleaseBundleSchema,
	r2ReleaseManifestSchema,
	releaseReportSchema,
	releaseRequestSchema,
	releaseSourceSchema,
} from "../src/index";

describe("R2 release contracts", () => {
	it.each([
		[releaseRequestSchema, request],
		[releaseReportSchema, report],
		[r2ReleaseManifestSchema, manifest],
		[latestReleaseSchema, latest],
	])("accepts the synthetic v2 fixture %#", (schema, fixture) => {
		expect(schema.parse(fixture)).toEqual(fixture);
	});

	it.each([
		{ generation: "1" },
		{ storage: "gcs" },
		{ etag: "" },
		{ bytes: 0 },
		{ sha256: "opaque-etag" },
		{ objectKey: "releases/../city.mmdb" },
	])("rejects malformed R2 artifacts %#", (patch) => {
		expect(
			r2ArtifactSchema.safeParse({ ...manifest.artifacts.cityMmdb, ...patch })
				.success,
		).toBe(false);
	});

	it("keeps original retrieval time on a later freshness check", () => {
		const source = {
			...manifest.sources[0],
			checkedAt: "2026-09-21T00:00:00Z",
		};
		expect(releaseSourceSchema.parse(source)).toEqual(source);
		expect(
			releaseSourceSchema.safeParse({
				...source,
				checkedAt: "2026-09-19T00:00:00Z",
			}).success,
		).toBe(false);
	});

	it("accepts an unfinished private candidate but refuses to publish it", () => {
		const candidate = {
			...manifest,
			state: "candidate",
			sources: [{ ...manifest.sources[0], publication: "blocked" }],
			artifacts: null,
			sourceManifest: null,
			notices: null,
			verification: null,
		};
		expect(r2CandidateManifestSchema.parse(candidate)).toEqual(candidate);
		expect(r2ReleaseManifestSchema.safeParse(candidate).success).toBe(false);
	});

	it.each([
		{ artifacts: null },
		{ sourceManifest: null },
		{ notices: null },
		{ verification: null },
	])("accepts a partially built candidate %#", (patch) => {
		const candidate = { ...manifest, state: "candidate", ...patch };
		expect(r2CandidateManifestSchema.parse(candidate)).toEqual(candidate);
	});

	it.each(["pass", "fail", "incomplete"])(
		"retains a candidate's %s report reference",
		(verdict) => {
			const candidate = {
				...manifest,
				state: "candidate",
				verification: { ...manifest.verification, verdict },
			};
			expect(r2CandidateManifestSchema.parse(candidate)).toEqual(candidate);
			expect(
				r2ReleaseManifestSchema.safeParse({ ...candidate, state: "published" })
					.success,
			).toBe(verdict === "pass");
		},
	);

	it.each(["blocked", "reference_only"])(
		"rejects %s source publication",
		(publication) => {
			expect(
				r2ReleaseManifestSchema.safeParse({
					...manifest,
					sources: [{ ...manifest.sources[0], publication }],
				}).success,
			).toBe(false);
		},
	);

	describe.each([
		["candidate", r2CandidateManifestSchema],
		["published", r2ReleaseManifestSchema],
	] as const)("%s manifest consistency", (state, schema) => {
		it("rejects duplicate sources and mismatched workflow identity", () => {
			expect(
				schema.safeParse({
					...manifest,
					state,
					sources: [...manifest.sources, ...manifest.sources],
				}).success,
			).toBe(false);
			expect(
				schema.safeParse({
					...manifest,
					state,
					order: { ...manifest.order, runAttempt: "2" },
				}).success,
			).toBe(false);
		});

		it.each([
			"cityMmdb",
			"asnMmdb",
			"sqliteGzip",
			"sourceManifest",
			"notices",
			"verification",
		] as const)("rejects invalid object keys for %s", (slot) => {
			for (const objectKey of [
				"releases/other/artifact",
				`releases/${manifest.releaseId}/manifest.json`,
				slot === "cityMmdb"
					? manifest.artifacts.asnMmdb.objectKey
					: manifest.artifacts.cityMmdb.objectKey,
			]) {
				const invalid = structuredClone({ ...manifest, state });
				if (
					slot === "cityMmdb" ||
					slot === "asnMmdb" ||
					slot === "sqliteGzip"
				) {
					invalid.artifacts[slot].objectKey = objectKey;
				} else if (slot === "verification") {
					invalid.verification.artifact.objectKey = objectKey;
				} else {
					invalid[slot].objectKey = objectKey;
				}
				expect(schema.safeParse(invalid).success, objectKey).toBe(false);
			}
		});
	});

	it("preserves verdict and denominator checks from version 1", () => {
		expect(
			releaseReportSchema.safeParse({ ...report, verdict: "fail" }).success,
		).toBe(false);
		expect(
			releaseReportSchema.safeParse({
				...report,
				coverage: { eligible: 2, found: 3 },
			}).success,
		).toBe(false);
		expect(
			releaseReportSchema.safeParse({
				...report,
				verdict: "incomplete",
				checks: [{ ...report.checks[0], status: "incomplete" }],
			}).success,
		).toBe(true);
	});

	it.each([
		["measured", 2, true],
		["measured", 0, false],
		["not-measured", 0, true],
		["not-measured", 2, false],
		[undefined, 2, false],
	])(
		"agrees the accuracy status %s with a sample of %i",
		(accuracyStatus, eligible, success) => {
			const metric = { eligible: 0, correct: 0 };
			expect(
				releaseReportSchema.safeParse({
					...report,
					accuracyStatus,
					coverage: { eligible, found: eligible },
					accuracy: { country: metric, region: metric, city: metric },
				}).success,
			).toBe(success);
		},
	);

	it("binds passing evidence to the bytes of the complete release", () => {
		expect(r2ReleaseBundleSchema.parse({ manifest, report })).toEqual({
			manifest,
			report,
		});
	});

	it.each([
		{ verdict: "fail", checks: [{ ...report.checks[0], status: "fail" }] },
		{ releaseId: "another" },
		{ requestSha256: "0".repeat(64) },
		{ sourceSetSha256: "0".repeat(64) },
		{ candidateSha256: "0".repeat(64) },
		{ policyVersion: "another" },
		{ policySha256: "0".repeat(64) },
		{ benchmarkSha256: "0".repeat(64) },
		{
			artifactDigests: { ...report.artifactDigests, cityMmdb: "0".repeat(64) },
		},
		{ artifactDigests: { ...report.artifactDigests, asnMmdb: "0".repeat(64) } },
		{
			artifactDigests: {
				...report.artifactDigests,
				sqliteGzip: "0".repeat(64),
			},
		},
	])("rejects mismatched or failed evidence %#", (patch) => {
		expect(
			r2ReleaseBundleSchema.safeParse({
				manifest,
				report: { ...report, ...patch },
			}).success,
		).toBe(false);
	});
});

describe("release request identity and ordering", () => {
	it("creates one release identity including the original attempt", () => {
		expect(createReleaseId(request.order)).toBe(request.releaseId);
		expect(() =>
			createReleaseId({ ...request.order, runId: "../invalid" }),
		).toThrow();
		expect(
			releaseRequestSchema.safeParse({ ...request, releaseId: "another" })
				.success,
		).toBe(false);
	});

	it("requires an archive only for replay", () => {
		expect(
			releaseRequestSchema.safeParse({
				...request,
				mode: "replay",
				replayReleaseId: "archived",
			}).success,
		).toBe(true);
		expect(
			releaseRequestSchema.safeParse({ ...request, mode: "replay" }).success,
		).toBe(false);
		expect(
			releaseRequestSchema.safeParse({
				...request,
				replayReleaseId: "archived",
			}).success,
		).toBe(false);
	});

	it.each([
		[{ createdAt: "2026-09-19T00:00:00Z" }, -1],
		[{ createdAt: "2026-09-21T00:00:00Z" }, 1],
		[{ runId: "9" }, -1],
		[{ runId: "9007199254740993" }, 1],
		[{ runAttempt: "2" }, 1],
		[{}, 0],
	])("compares workflow order without string sorting %#", (patch, expected) => {
		expect(
			compareReleaseOrder({ ...request.order, ...patch }, request.order),
		).toBe(expected);
	});

	it("preserves adjacent IDs above the safe JavaScript integer limit", () => {
		expect(
			compareReleaseOrder(
				{ ...request.order, runId: "9007199254740992" },
				{ ...request.order, runId: "9007199254740993" },
			),
		).toBe(-1);
		expect(
			compareReleaseOrder(request.order, { ...request.order, runAttempt: "2" }),
		).toBe(-1);
	});
});

describe("latest release pointer", () => {
	it("requires this release's immutable manifest", () => {
		expect(
			latestReleaseSchema.safeParse({ ...latest, releaseId: "other" }).success,
		).toBe(false);
		expect(
			latestReleaseSchema.safeParse({
				...latest,
				manifestKey: `releases/${latest.releaseId}/city.mmdb`,
			}).success,
		).toBe(false);
	});

	it("records rollback identity and reason separately from build ordering", () => {
		const rollback = {
			...latest,
			action: "rollback",
			previousReleaseId: "previous",
			reason: "Regression in the new release",
		};
		expect(latestReleaseSchema.parse(rollback)).toEqual(rollback);
		expect(
			latestReleaseSchema.safeParse({ ...rollback, previousReleaseId: null })
				.success,
		).toBe(false);
		expect(
			latestReleaseSchema.safeParse({ ...rollback, reason: null }).success,
		).toBe(false);
	});

	it("rejects a rollback to the release being replaced", () => {
		expect(
			latestReleaseSchema.safeParse({
				...latest,
				action: "rollback",
				previousReleaseId: latest.releaseId,
				reason: "Regression in the new release",
			}).success,
		).toBe(false);
	});

	it.each(["", "   ", "\t\n"])(
		"rejects a blank rollback reason %j",
		(reason) => {
			expect(
				latestReleaseSchema.safeParse({
					...latest,
					action: "rollback",
					previousReleaseId: "previous",
					reason,
				}).success,
			).toBe(false);
		},
	);

	it("trims meaningful rollback reasons", () => {
		expect(
			latestReleaseSchema.parse({
				...latest,
				action: "rollback",
				previousReleaseId: "previous",
				reason: "  Regression in the new release\n",
			}).reason,
		).toBe("Regression in the new release");
	});
});
