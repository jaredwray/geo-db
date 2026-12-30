import type { LatestRelease } from "@geo-db/contracts";
import { expect, it } from "vitest";
import { releaseHealth, weeklySlot } from "../../src/execution/monitor.js";

it.each([
	["2026-09-22T14:16:59Z", "2026-09-15T14:17:00.000Z"],
	["2026-09-22T14:17:00Z", "2026-09-22T14:17:00.000Z"],
	["2026-09-28T23:59:59Z", "2026-09-22T14:17:00.000Z"],
])("assigns the weekly slot for %s", (now, expected) => {
	expect(weeklySlot(new Date(now)).toISOString()).toBe(expected);
});
it("alarms on a missed start after six hours independently of publication", () => {
	expect(
		releaseHealth(new Date("2026-09-22T20:16:59Z"), null, 0, false).ok,
	).toBe(true);
	expect(
		releaseHealth(new Date("2026-09-22T20:17:00Z"), null, 0, false)
			.missingStart,
	).toBe(true);
	expect(
		releaseHealth(new Date("2026-09-22T20:17:00Z"), null, 1, false).ok,
	).toBe(true);
});
it.each([
	"missing",
	"current",
	"old-publication",
	"old-source",
	"future-publication",
	"future-source",
])("assesses %s freshness including rollback source age", (kind) => {
	const latest =
		kind === "missing"
			? null
			: ({
					releaseId: "fixture",
					publishedAt:
						kind === "old-publication"
							? "2026-09-01T00:00:00Z"
							: kind === "future-publication"
								? "2026-09-30T00:00:00Z"
								: "2026-09-20T01:00:00Z",
					order: {
						createdAt:
							kind === "old-source"
								? "2026-09-01T00:00:00Z"
								: kind === "future-source"
									? "2026-09-30T00:00:00Z"
									: "2026-09-20T00:23:00Z",
					},
				} as LatestRelease);
	expect(
		releaseHealth(new Date("2026-09-20T02:00:00Z"), latest, 1, true)
			.staleRelease,
	).toBe(kind !== "current");
});
