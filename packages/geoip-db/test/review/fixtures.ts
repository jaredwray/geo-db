import { APICallError } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import type { PlaceReviewPacket } from "../../src/review/packet.js";
import type { ReviewerConfig } from "../../src/review/reviewer.js";

export const packet: PlaceReviewPacket = {
	schemaVersion: "1",
	id: "packet-1",
	candidate: {
		name: "Koeln",
		region: "North Rhine-Westphalia",
		country: "DE",
		canonicalId: null,
	},
	reference: {
		name: "Cologne",
		region: "Nordrhein-Westfalen",
		country: "DE",
		canonicalId: "geonames-2886242",
	},
	evidence: [
		{
			id: "e1",
			source: "GeoNames 2026-09-01",
			text: "geonames-2886242: Köln, also Cologne and Koeln; seat of a second-order division in DE region 07; population 1075935",
		},
		{
			id: "e2",
			source: "Candidate source record",
			text: "Range labelled Koeln, North Rhine-Westphalia, DE",
		},
	],
};

export const settings = {
	timeoutMs: 5000,
	maxOutputTokens: 500,
	maxRetries: 0,
};
export const openai: ReviewerConfig = {
	provider: "openai",
	model: "gpt-test",
	inputUsdPerMillionTokens: 2,
	outputUsdPerMillionTokens: 8,
};
export const grok: ReviewerConfig = {
	provider: "grok",
	model: "grok-test",
	inputUsdPerMillionTokens: 3,
	outputUsdPerMillionTokens: 15,
};

export const usage = (input = 1000, output = 100) => ({
	inputTokens: {
		total: input,
		noCache: input,
		cacheRead: undefined,
		cacheWrite: undefined,
	},
	outputTokens: { total: output, text: output, reasoning: undefined },
});

type Finish = "stop" | "length" | "content-filter" | "other";

/** A model that answers `answer`, as text or as JSON, finishing with `finish`. */
export function answering(
	answer: unknown,
	{
		finish = "stop",
		modelId = "gpt-test-2026-09-01",
	}: { finish?: Finish; modelId?: string } = {},
) {
	return new MockLanguageModelV4({
		modelId,
		doGenerate: async () => ({
			content: [
				{
					type: "text",
					text: typeof answer === "string" ? answer : JSON.stringify(answer),
				},
			],
			finishReason: { unified: finish, raw: undefined },
			usage: usage(),
			warnings: [],
			response: { modelId },
		}),
	});
}

export const failing = (error: unknown) =>
	new MockLanguageModelV4({
		doGenerate: async () => {
			throw error;
		},
	});

export const apiError = (statusCode: number, responseBody?: string) =>
	new APICallError({
		message: `HTTP ${statusCode}`,
		url: "https://api.example/v1/responses",
		requestBodyValues: {},
		statusCode,
		responseBody,
		isRetryable: statusCode === 429 || statusCode >= 500,
	});

export const samePlace = {
	relationship: "same_place",
	evidenceIds: ["e1"],
	reason: "Köln, Cologne and Koeln are names of one city.",
};
