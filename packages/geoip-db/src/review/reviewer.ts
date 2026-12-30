import { createOpenAI } from "@ai-sdk/openai";
import { createXai } from "@ai-sdk/xai";
import { type ReviewJudgment, reviewJudgmentSchema } from "@geo-db/contracts";
import {
	APICallError,
	generateText,
	type LanguageModel,
	type LanguageModelUsage,
	NoObjectGeneratedError,
	Output,
	RetryError,
} from "ai";
import { type PlaceReviewPacket, sha256 } from "./packet.js";
import {
	instructions,
	PROMPT_VERSION,
	placeReviewOutputSchema,
	renderPrompt,
} from "./prompt.js";

/** Versions the rule that combines two judgments; see `./decision.ts`. */
export const POLICY_VERSION = "place-policy-1";

export type Provider = ReviewJudgment["provider"];
export type ReviewerConfig = {
	provider: Provider;
	/** The explicit model or snapshot ID; there is no default. */
	model: string;
	inputUsdPerMillionTokens: number;
	outputUsdPerMillionTokens: number;
};
export type ReviewSettings = {
	/** The deadline for one review, retries included. */
	timeoutMs: number;
	maxOutputTokens: number;
	/** Retries after a rate limit or a temporary provider failure. */
	maxRetries: number;
};
/**
 * A recorded judgment, or no judgment because the provider was unavailable,
 * which leaves the review pending for a later run.
 */
export type Review =
	| { judgment: ReviewJudgment }
	| { unavailable: string; costUsd: 0 };

/** Message framing and the output schema, in tokens; generous on purpose. */
const OVERHEAD_TOKENS = 2000;
const relationships = new Set<string>([
	"same_place",
	"same_metro",
	"different_place",
]);

/** The provider's language model, using its Responses API and environment key. */
export function providerModel(
	config: ReviewerConfig,
	fetch?: typeof globalThis.fetch,
): LanguageModel {
	return config.provider === "openai"
		? createOpenAI({ fetch }).responses(config.model)
		: createXai({ fetch }).responses(config.model);
}

/**
 * One AI reviewer. Each review asks the model about a single packet on its
 * own, so neither reviewer sees the other's answer, and turns whatever
 * happens into a contract judgment: a relationship that cites only supplied
 * evidence, or a timeout, refusal, rate limit or invalid output. A provider
 * outage returns no judgment, and a rejected request (a bad key or model, for
 * example) throws, because retrying cannot fix it.
 */
export function createReviewer(
	config: ReviewerConfig,
	settings: ReviewSettings,
	model: LanguageModel = providerModel(config),
) {
	const costUsd = (usage: LanguageModelUsage | undefined) =>
		((usage?.inputTokens ?? 0) * config.inputUsdPerMillionTokens +
			(usage?.outputTokens ?? 0) * config.outputUsdPerMillionTokens) /
		1_000_000;
	const request = (packet: PlaceReviewPacket) => {
		const prompt = renderPrompt(packet);
		const inputTokens =
			Buffer.byteLength(instructions) +
			Buffer.byteLength(prompt) +
			OVERHEAD_TOKENS;
		return {
			prompt,
			inputSha256: sha256(
				JSON.stringify([PROMPT_VERSION, instructions, prompt]),
			),
			evidenceSha256: sha256(JSON.stringify(packet.evidence)),
			// A token covers at least one byte, so this bounds the charge for
			// every attempt the retries allow.
			maxCostUsd:
				costUsd({
					inputTokens,
					outputTokens: settings.maxOutputTokens,
				} as LanguageModelUsage) *
				(settings.maxRetries + 1),
		};
	};
	return {
		provider: config.provider,
		model: config.model,
		request,
		async review(packet: PlaceReviewPacket): Promise<Review> {
			const { prompt, inputSha256, evidenceSha256 } = request(packet);
			const judge = (
				outcome: ReviewJudgment["outcome"],
				reason: string,
				response: {
					usage?: LanguageModelUsage;
					returnedModel?: string;
					evidenceIds?: string[];
				} = {},
			): Review => ({
				judgment: reviewJudgmentSchema.parse({
					provider: config.provider,
					model: config.model,
					inputSha256,
					evidenceSha256,
					returnedModel: response.returnedModel || config.model,
					usage: {
						inputTokens: response.usage?.inputTokens ?? 0,
						outputTokens: response.usage?.outputTokens ?? 0,
						costUsd: costUsd(response.usage),
					},
					evidenceIds: response.evidenceIds ?? [],
					promptVersion: PROMPT_VERSION,
					schemaVersion: "1",
					policyVersion: POLICY_VERSION,
					outcome,
					reason,
					reviewedAt: new Date().toISOString(),
				}),
			});
			const attempt = await generateText({
				model,
				system: instructions,
				prompt,
				output: Output.object({
					schema: placeReviewOutputSchema,
					name: "place_review",
				}),
				maxOutputTokens: settings.maxOutputTokens,
				maxRetries: settings.maxRetries,
				timeout: settings.timeoutMs,
				// Keep packets out of the providers' stored conversations.
				providerOptions: { openai: { store: false }, xai: { store: false } },
			}).then(
				(result) => ({ result }),
				(error: unknown) => ({ error }),
			);
			if ("error" in attempt) return failure(attempt.error, judge, config);
			const { result } = attempt;
			const response = {
				usage: result.usage,
				returnedModel: result.response.modelId,
			};
			if (result.finishReason === "content-filter")
				return judge(
					"refusal",
					"The provider's content filter stopped the answer",
					response,
				);
			// Only a finished answer has an output to read.
			if (result.finishReason !== "stop")
				return judge(
					"invalid_output",
					`The answer did not finish (${result.finishReason})`,
					response,
				);
			const answer = result.output;
			const supplied = new Set(packet.evidence.map((item) => item.id));
			const cited = [...new Set(answer.evidenceIds)];
			const unknown = cited.filter((id) => !supplied.has(id)).length;
			if (unknown)
				return judge(
					"invalid_output",
					`Cited ${unknown} evidence ID(s) that the packet does not contain`,
					response,
				);
			if (answer.relationship !== "insufficient_evidence" && !cited.length)
				return judge(
					"invalid_output",
					"Gave a relationship without citing evidence",
					response,
				);
			const reason = answer.reason.trim().slice(0, 1000);
			if (!reason) return judge("invalid_output", "Gave no reason", response);
			return judge(answer.relationship, reason, {
				...response,
				evidenceIds: cited,
			});
		},
	};
}
export type Reviewer = ReturnType<typeof createReviewer>;

/**
 * Whether a judgment answered the question: a relationship that cites
 * evidence, or too little evidence to name one. Anything else failed.
 */
export const isSubstantive = (judgment: ReviewJudgment) =>
	judgment.outcome === "insufficient_evidence" ||
	(relationships.has(judgment.outcome) && judgment.evidenceIds.length > 0);

function failure(
	error: unknown,
	judge: (
		outcome: ReviewJudgment["outcome"],
		reason: string,
		response?: { usage?: LanguageModelUsage; returnedModel?: string },
	) => Review,
	config: ReviewerConfig,
): Review {
	const cause = RetryError.isInstance(error) ? error.lastError : error;
	if (cause instanceof Error && cause.name === "TimeoutError")
		return judge("timeout", "The review did not finish before its deadline");
	if (NoObjectGeneratedError.isInstance(cause))
		return cause.finishReason === "content-filter"
			? judge("refusal", "The provider's content filter stopped the answer", {
					usage: cause.usage,
					returnedModel: cause.response?.modelId,
				})
			: judge("invalid_output", "The answer did not match the output schema", {
					usage: cause.usage,
					returnedModel: cause.response?.modelId,
				});
	if (APICallError.isInstance(cause)) {
		if (cause.statusCode === 429)
			return judge("rate_limit", "The provider rate-limited the request");
		// A response the provider accepted but the SDK could not read.
		if (cause.statusCode === 200)
			return refused(cause.responseBody)
				? judge("refusal", "The model refused to answer")
				: judge("invalid_output", "The provider's response could not be read");
		// The provider's error holds the request body, and with it the packet,
		// so it is not kept as the cause: logs get the status and the message.
		if (!cause.isRetryable)
			throw new Error(
				`${config.provider} rejected the request for ${config.model} (HTTP ${cause.statusCode}): ${cause.message.slice(0, 300)}`,
			);
	}
	return {
		unavailable: cause instanceof Error ? cause.message : String(cause),
		costUsd: 0,
	};
}

/** OpenAI reports a refusal as a content part the SDK does not parse. */
function refused(body: string | undefined) {
	try {
		const parsed = JSON.parse(body ?? "") as {
			output?: { content?: { type?: unknown }[] }[];
		};
		return (
			parsed.output?.some((item) =>
				item.content?.some((part) => part.type === "refusal"),
			) ?? false
		);
	} catch {
		return false;
	}
}
