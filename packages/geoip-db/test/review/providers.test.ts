import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createReviewer,
	providerModel,
	type ReviewerConfig,
} from "../../src/review/reviewer.js";
import { grok, openai, packet, samePlace, settings } from "./fixtures.js";

afterEach(() => vi.unstubAllEnvs());

/** A Responses API reply, as both providers send it, with `content`. */
const reply = (content: unknown[], model = "returned-snapshot") =>
	new Response(
		JSON.stringify({
			id: "resp_1",
			object: "response",
			created_at: 1_759_500_000,
			status: "completed",
			model,
			output: [
				{
					type: "message",
					id: "msg_1",
					status: "completed",
					role: "assistant",
					content,
				},
			],
			usage: {
				input_tokens: 812,
				input_tokens_details: { cached_tokens: 0 },
				output_tokens: 61,
				output_tokens_details: { reasoning_tokens: 0 },
				total_tokens: 873,
			},
			incomplete_details: null,
		}),
		{ headers: { "content-type": "application/json" } },
	);
const answer = (value: unknown) =>
	reply([
		{ type: "output_text", text: JSON.stringify(value), annotations: [] },
	]);

/** Serve `response` for every request, recording what was sent. */
function provider(config: ReviewerConfig, response: () => Response) {
	const requests: {
		url: string;
		headers: Headers;
		body: Record<string, unknown>;
	}[] = [];
	const fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
		requests.push({
			url: String(url),
			headers: new Headers(init?.headers),
			body: JSON.parse(String(init?.body)),
		});
		return response();
	});
	return {
		requests,
		reviewer: createReviewer(config, settings, providerModel(config, fetch)),
	};
}

describe.each([
	[openai, "https://api.openai.com/v1/responses", "OPENAI_API_KEY"],
	[grok, "https://api.x.ai/v1/responses", "XAI_API_KEY"],
])("$provider reviewer contract", (config, url, key) => {
	it("sends one strict structured-output request, unstored, with the environment's key", async () => {
		vi.stubEnv(key, "test-key");
		const { requests, reviewer } = provider(config, () => answer(samePlace));
		const review = await reviewer.review(packet);
		expect(review).toMatchObject({
			judgment: {
				provider: config.provider,
				model: config.model,
				returnedModel: "returned-snapshot",
				outcome: "same_place",
				evidenceIds: ["e1"],
				usage: { inputTokens: 812, outputTokens: 61 },
			},
		});
		expect(requests).toHaveLength(1);
		const [request] = requests;
		expect(request.url).toBe(url);
		expect(request.headers.get("authorization")).toBe("Bearer test-key");
		expect(request.body).toMatchObject({
			model: config.model,
			store: false,
			max_output_tokens: settings.maxOutputTokens,
			text: {
				format: {
					type: "json_schema",
					strict: true,
					name: "place_review",
					schema: {
						properties: {
							relationship: {
								enum: [
									"same_place",
									"same_metro",
									"different_place",
									"insufficient_evidence",
								],
							},
						},
						additionalProperties: false,
					},
				},
			},
		});
		expect(JSON.stringify(request.body)).toContain("Cologne");
	});

	it("records the provider's rate limit", async () => {
		vi.stubEnv(key, "test-key");
		const { reviewer } = provider(
			config,
			() =>
				new Response(
					JSON.stringify({
						error: { message: "Slow down", type: "rate_limit" },
					}),
					{ status: 429, headers: { "content-type": "application/json" } },
				),
		);
		expect(await reviewer.review(packet)).toMatchObject({
			judgment: { outcome: "rate_limit" },
		});
	});
});

describe("provider models", () => {
	it("records OpenAI's refusal content as a refusal", async () => {
		vi.stubEnv("OPENAI_API_KEY", "test-key");
		const { reviewer } = provider(openai, () =>
			reply([{ type: "refusal", refusal: "I can't help with that." }]),
		);
		expect(await reviewer.review(packet)).toMatchObject({
			judgment: { outcome: "refusal", reason: "The model refused to answer" },
		});
	});

	it("uses each provider's Responses API with the configured model", () => {
		expect(providerModel(openai)).toMatchObject({
			provider: "openai.responses",
			modelId: "gpt-test",
		});
		expect(providerModel(grok)).toMatchObject({
			provider: "xai.responses",
			modelId: "grok-test",
		});
	});
});
