import { expect, it } from "vitest";
import fixture from "../fixtures/release-index.json";
import { type ReleaseIndex, releaseIndexSchema } from "../src/index";

const older = {
	...fixture.releases[0],
	releaseId: "2026-09-19.123456788.1",
	order: {
		createdAt: "2026-09-19T00:23:00Z",
		runId: "123456788",
		runAttempt: "1",
	},
};
const valid = {
	...fixture,
	releases: [fixture.releases[0], older],
} as ReleaseIndex;

it("accepts a rollback to an older release and ignores fields from a newer publisher", () => {
	const index = { ...valid, currentReleaseId: older.releaseId };
	expect(
		releaseIndexSchema.parse({
			...index,
			added: true,
			releases: index.releases.map((release) => ({ ...release, added: 1 })),
		}),
	).toEqual(index);
});
it.each([
	["a current release that is not in the list", { currentReleaseId: "other" }],
	["the oldest release first", { releases: [older, fixture.releases[0]] }],
	[
		"one release two times",
		{ releases: [valid.releases[0], ...valid.releases] },
	],
	["no release", { releases: [] }],
	["an unknown version", { schemaVersion: "2" }],
])("rejects %s", (_name, patch) => {
	expect(releaseIndexSchema.safeParse({ ...valid, ...patch }).success).toBe(
		false,
	);
});
