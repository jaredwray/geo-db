import { inspect } from "node:util";
import { reviewJudgmentSchema } from "@geo-db/contracts";
import { RetryError } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";
import { sha256 } from "../../src/review/packet.js";
import { instructions, PROMPT_VERSION } from "../../src/review/prompt.js";
import {
	createReviewer,
	isSubstantive,
	POLICY_VERSION,
} from "../../src/review/reviewer.js";
import {
	answering,
	apiError,
	failing,
	grok,
	openai,
	packet,
	samePlace,
	settings,
} from "./fixtures.js";

const judgmentOf = async (model: MockLanguageModelV4) => {
	const review = await createReviewer(openai, settings, model).review(packet);
	if (!("judgment" in review)) throw new Error("expected a judgment");
	return review.judgment;
};

describe("place reviewer", () => {
	it("records a cited relationship with the returned model and its cost", async () => {
		vi.useFakeTimers({
			toFake: ["Date"],
			now: Date.parse("2026-10-03T23:30:00Z"),
		});
		const model = answering({
			...samePlace,
			evidenceIds: ["e1", "e2", "e1"],
			reason: "  Köln, Cologne and Koeln are names of one city.  ",
		});
		const judgment = await judgmentOf(model);
		expect(judgment).toEqual({
			provider: "openai",
			model: "gpt-test",
			returnedModel: "gpt-test-2026-09-01",
			inputSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
			evidenceSha256: sha256(JSON.stringify(packet.evidence)),
			usage: { inputTokens: 1000, outputTokens: 100, costUsd: 0.0028 },
			evidenceIds: ["e1", "e2"],
			promptVersion: PROMPT_VERSION,
			schemaVersion: "1",
			policyVersion: POLICY_VERSION,
			outcome: "same_place",
			reason: "Köln, Cologne and Koeln are names of one city.",
			reviewedAt: "2026-10-03T23:30:00.000Z",
		});
		vi.useRealTimers();
		expect(reviewJudgmentSchema.parse(judgment)).toEqual(judgment);
		const [call] = model.doGenerateCalls;
		expect(call.prompt[0]).toEqual({ role: "system", content: instructions });
		const prompt = JSON.stringify(call.prompt[1]);
		for (const text of ["Koeln", "Cologne", "geonames-2886242", "e2"])
			expect(prompt).toContain(text);
		expect(prompt).not.toContain("packet-1");
		expect(call.responseFormat).toMatchObject({
			type: "json",
			name: "place_review",
			schema: { required: ["relationship", "evidenceIds", "reason"] },
		});
		expect(call.maxOutputTokens).toBe(500);
		expect(call.providerOptions).toEqual({
			openai: { store: false },
			xai: { store: false },
		});
	});

	it("asks every reviewer the same question, whatever its provider", () => {
		const first = createReviewer(openai, settings).request(packet);
		const second = createReviewer(grok, settings).request(packet);
		expect(second.inputSha256).toBe(first.inputSha256);
		expect(second.evidenceSha256).toBe(first.evidenceSha256);
		const changed = createReviewer(openai, settings).request({
			...packet,
			candidate: { ...packet.candidate, name: "Bonn" },
		});
		expect(changed.inputSha256).not.toBe(first.inputSha256);
	});

	it("bounds the charge of one review, retries included", () => {
		const { prompt, maxCostUsd } = createReviewer(openai, {
			...settings,
			maxRetries: 2,
		}).request(packet);
		const input =
			Buffer.byteLength(instructions) + Buffer.byteLength(prompt) + 2000;
		expect(maxCostUsd).toBeCloseTo(((input * 2 + 500 * 8) / 1e6) * 3, 12);
	});

	it("accepts insufficient evidence without a citation", async () => {
		const judgment = await judgmentOf(
			answering({
				relationship: "insufficient_evidence",
				evidenceIds: [],
				reason: "Nothing ties the two names together.",
			}),
		);
		expect(judgment.outcome).toBe("insufficient_evidence");
		expect(judgment.evidenceIds).toEqual([]);
	});

	it("keeps a long reason within the contract", async () => {
		const judgment = await judgmentOf(
			answering({ ...samePlace, reason: "x".repeat(1500) }),
		);
		expect(judgment.reason).toHaveLength(1000);
	});

	it.each([
		[
			"cites evidence the packet lacks",
			answering({ ...samePlace, evidenceIds: ["e1", "invented"] }),
			"Cited 1 evidence ID(s) that the packet does not contain",
		],
		[
			"gives a relationship without a citation",
			answering({ ...samePlace, evidenceIds: [] }),
			"Gave a relationship without citing evidence",
		],
		[
			"gives no reason",
			answering({ ...samePlace, reason: "   " }),
			"Gave no reason",
		],
		[
			"answers outside the schema",
			answering({ ...samePlace, relationship: "nearby" }),
			"The answer did not match the output schema",
		],
		[
			"lists more than 100 evidence IDs",
			answering({
				...samePlace,
				evidenceIds: Array.from({ length: 101 }, () => "e1"),
			}),
			"The answer did not match the output schema",
		],
		[
			"answers with prose",
			answering("They are the same city."),
			"The answer did not match the output schema",
		],
		[
			"stops at its token limit",
			answering("", { finish: "length" }),
			"The answer did not finish (length)",
		],
		[
			"finishes for another reason",
			answering(samePlace, { finish: "other" }),
			"The answer did not finish (other)",
		],
	])("records invalid output when the model %s", async (_, model, reason) => {
		const judgment = await judgmentOf(model);
		expect(judgment).toMatchObject({
			outcome: "invalid_output",
			reason,
			evidenceIds: [],
			usage: { inputTokens: 1000, outputTokens: 100, costUsd: 0.0028 },
		});
		expect(isSubstantive(judgment)).toBe(false);
	});

	it.each([
		["an empty answer", answering("", { finish: "content-filter" })],
		["a partial answer", answering("{", { finish: "content-filter" })],
	])("records a refusal when the content filter stops %s", async (_, model) => {
		expect(await judgmentOf(model)).toMatchObject({
			outcome: "refusal",
			reason: "The provider's content filter stopped the answer",
			returnedModel: "gpt-test-2026-09-01",
			usage: { costUsd: 0.0028 },
		});
	});

	it.each([
		[
			"a refusal OpenAI reports as content",
			JSON.stringify({
				output: [
					{ type: "message", content: [{ type: "refusal", refusal: "No." }] },
				],
			}),
			"refusal",
		],
		[
			"an unreadable response",
			'{"output":[{"type":"other"}]}',
			"invalid_output",
		],
		["a response without output", '{"id":"resp_1"}', "invalid_output"],
		["a response that is not JSON", "<html>", "invalid_output"],
		["a response without a body", undefined, "invalid_output"],
	])("reads %s", async (_, body, outcome) => {
		expect((await judgmentOf(failing(apiError(200, body)))).outcome).toBe(
			outcome,
		);
	});

	it.each([
		["a rate limit", apiError(429)],
		[
			"a rate limit that outlasted its retries",
			new RetryError({
				message: "Failed after 3 attempts",
				reason: "maxRetriesExceeded",
				errors: [apiError(500), apiError(429)],
			}),
		],
	])("records %s", async (_, error) => {
		expect(await judgmentOf(failing(error))).toMatchObject({
			outcome: "rate_limit",
			returnedModel: "gpt-test",
			usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
		});
	});

	it("records a timeout when the review outlasts its deadline", async () => {
		const model = new MockLanguageModelV4({
			doGenerate: ({ abortSignal }) =>
				new Promise((_, reject) =>
					abortSignal?.addEventListener("abort", () =>
						reject(abortSignal.reason),
					),
				),
		});
		const review = await createReviewer(
			openai,
			{ ...settings, timeoutMs: 20 },
			model,
		).review(packet);
		expect(review).toMatchObject({
			judgment: {
				outcome: "timeout",
				reason: "The review did not finish before its deadline",
			},
		});
	});

	it.each([
		["a server error", apiError(503), "HTTP 503"],
		["a network failure", new TypeError("fetch failed"), "fetch failed"],
		["a thrown value", "socket hang up", "socket hang up"],
	])("leaves the review pending after %s", async (_, error, detail) => {
		expect(
			await createReviewer(openai, settings, failing(error)).review(packet),
		).toEqual({ unavailable: detail, costUsd: 0 });
	});

	it("stops the run when the provider rejects the request, keeping the packet out of the error", async () => {
		const rejected = Object.assign(apiError(401), {
			requestBodyValues: { input: "Koeln and Cologne, evidence e1" },
		});
		const error = await createReviewer(grok, settings, failing(rejected))
			.review(packet)
			.catch((caught: unknown) => caught as Error);
		expect(error).toBeInstanceOf(Error);
		expect((error as Error).message).toBe(
			"grok rejected the request for grok-test (HTTP 401): HTTP 401",
		);
		expect((error as Error).cause).toBeUndefined();
		expect(inspect(error, { depth: 10 })).not.toContain("Cologne");
	});
});
