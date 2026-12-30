import { expect, it } from "vitest";
import latest from "../../../contracts/fixtures/latest-release-v2.json";
import { scheduledCompletion } from "../../src/execution/completion.js";
import { encode } from "../../src/publish/records.js";
import { fixture } from "./fixture.js";

it.each([
	"publish-ready",
	"build-ready",
	"build-failed",
	"missing-outcome",
	"missing-receipt",
	"cancelled",
	"finished",
])(
	"detects scheduled %s completion independently of executor logs",
	async (kind) => {
		const env = fixture();
		if (
			kind.startsWith("build") ||
			kind === "missing-outcome" ||
			kind === "missing-receipt"
		)
			env.execution.request.mode = "build";
		env.seal();
		env.control.set("marker", encode(env.ticket));
		let state: unknown = {
			schemaVersion: "1",
			state: "active",
			bindingSha256: env.ticket.requestSha256,
			...(kind === "missing-receipt"
				? {}
				: {
						readyBuild: { attemptId: "attempt", handoffSha256: "f".repeat(64) },
					}),
		};
		if (kind === "cancelled")
			state = {
				schemaVersion: "1",
				state: "cancelled",
				bindingSha256: env.ticket.requestSha256,
				reason: "cancelled",
				cancelledAt: "2026-09-20T00:24:00Z",
			};
		if (kind === "finished")
			state = {
				schemaVersion: "1",
				state: "finished",
				bindingSha256: env.ticket.requestSha256,
				outcome: "published",
				intent: {
					owner: "owner",
					manifest: "{}",
					base: null,
					pointer: latest,
					maxAssessmentAgeMs: 1000,
				},
			};
		env.control.set(
			`runs/${env.ticket.releaseId}/publication.json`,
			encode(state),
		);
		if (kind !== "missing-outcome")
			env.control.set(
				`runs/${env.ticket.releaseId}/builds/attempt/outcome.json`,
				encode({
					releaseId: env.ticket.releaseId,
					requestSha256: env.ticket.requestSha256,
					attemptId: "attempt",
					status: kind === "build-failed" ? "failed" : "ready",
				}),
			);
		const result = await scheduledCompletion(
			env.control,
			"marker",
			new Date("2026-09-21"),
		);
		expect(result.completed).toBe(
			kind === "build-ready" || kind === "finished",
		);
		expect(result.overdue).toBe(!result.completed);
		expect(
			(
				await scheduledCompletion(
					env.control,
					"marker",
					new Date("2026-09-20T01:00:00Z"),
				)
			).overdue,
		).toBe(false);
	},
);
it("fails closed when a scheduled marker disappears", async () => {
	await expect(
		scheduledCompletion(fixture().control, "missing", new Date()),
	).rejects.toThrow("disappeared");
});
