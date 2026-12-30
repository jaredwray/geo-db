import type { ReviewJudgment } from "@geo-db/contracts";
import { describe, expect, it } from "vitest";
import { decide } from "../../src/review/decision.js";

const judgment = (
	provider: ReviewJudgment["provider"],
	outcome: ReviewJudgment["outcome"],
	inputSha256 = "a".repeat(64),
): ReviewJudgment => ({
	provider,
	model: `${provider}-model`,
	returnedModel: `${provider}-model`,
	inputSha256,
	evidenceSha256: "b".repeat(64),
	usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 },
	evidenceIds: outcome === "insufficient_evidence" ? [] : ["e1"],
	promptVersion: "place-review-1",
	schemaVersion: "1",
	policyVersion: "place-policy-1",
	outcome,
	reason: "Synthetic judgment",
	reviewedAt: "2026-10-03T00:00:00.000Z",
});
const failures = [
	"timeout",
	"refusal",
	"rate_limit",
	"invalid_output",
] as const;

describe("review decision", () => {
	it.each([
		["same_place", "same_place", "equivalence_candidate"],
		["same_metro", "same_metro", "metro_match"],
		["different_place", "different_place", "different_place"],
		["same_place", "same_metro", "review"],
		["same_metro", "different_place", "review"],
		["different_place", "same_place", "review"],
		["insufficient_evidence", "same_place", "unresolved"],
		["same_place", "insufficient_evidence", "unresolved"],
		["insufficient_evidence", "insufficient_evidence", "unresolved"],
	] as const)("treats %s and %s as %s", (first, second, treatment) => {
		expect(decide([judgment("openai", first), judgment("grok", second)])).toBe(
			treatment,
		);
	});

	it.each(failures)(
		"never turns a %s into agreement, whichever reviewer failed",
		(failure) => {
			for (const answer of [
				"same_place",
				"same_metro",
				"different_place",
				"insufficient_evidence",
			] as const) {
				expect(
					decide([judgment("openai", failure), judgment("grok", answer)]),
				).toBe("incomplete");
				expect(
					decide([judgment("openai", answer), judgment("grok", failure)]),
				).toBe("incomplete");
			}
		},
	);

	it("needs answers from both providers", () => {
		const same = judgment("openai", "same_place");
		expect(decide([same, undefined])).toBe("incomplete");
		expect(decide([undefined, judgment("grok", "same_place")])).toBe(
			"incomplete",
		);
		expect(decide([same])).toBe("incomplete");
		expect(decide([same, same])).toBe("incomplete");
	});

	it("never counts a relationship that cites nothing as an answer", () => {
		const uncited = { ...judgment("grok", "same_place"), evidenceIds: [] };
		expect(decide([judgment("openai", "same_place"), uncited])).toBe(
			"incomplete",
		);
	});

	it("refuses to combine answers to different packets", () => {
		expect(() =>
			decide([
				judgment("openai", "same_place"),
				judgment("grok", "same_place", "c".repeat(64)),
			]),
		).toThrow("Judgments to combine must answer the same packet");
	});
});
