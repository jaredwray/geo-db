import { google } from "@ai-sdk/google";
import { generateObject } from "ai";
import { z } from "zod";
import type { FieldDisagreementRow } from "./report.js";

export type AiVerdict = "similar" | "different" | "unclear";

export interface AiValidationResult {
	verdict: AiVerdict;
	reason: string;
}

export type AiField = "country" | "region" | "city";

const verdictSchema = z.object({
	verdict: z.enum(["similar", "different", "unclear"]),
	reason: z.string().describe("A short justification (under 120 characters)."),
});

const FIELD_GUIDANCE: Record<AiField, string> = {
	country:
		"Two country values are SIMILAR if they refer to the same country (e.g., ISO alpha-2 codes match, 'GB' and 'UK', 'US' and 'United States', 'KR' and 'South Korea', 'DE' and 'Germany'). They are DIFFERENT if they are clearly different countries.",
	region:
		"Two region/state values are SIMILAR if they refer to the same first-level administrative subdivision (e.g., 'California' and 'CA', 'Bayern' and 'Bavaria', 'Île-de-France' and 'Ile de France'). They are DIFFERENT if they are clearly different states/provinces. Generic prefixes like 'State of' or 'Province of' should be ignored.",
	city: "Two city values are SIMILAR if they refer to the same city or neighborhood within the same metro (e.g., 'Manhattan' and 'New York City', 'Köln' and 'Cologne', 'Mountain View' and 'Mountain View, CA', a borough and its parent city, a suburb and its parent metro). They are DIFFERENT if they are clearly different cities in different metros (e.g., 'San Francisco' and 'Los Angeles').",
};

export interface ValidatorDeps {
	model?: Parameters<typeof generateObject>[0]["model"];
}

const DEFAULT_MODEL_ID = "gemini-4-hydrogen";

export async function validateDisagreement(
	field: AiField,
	row: FieldDisagreementRow,
	deps: ValidatorDeps = {},
): Promise<AiValidationResult> {
	const model = deps.model ?? google(DEFAULT_MODEL_ID);

	const prompt = [
		`You are validating a geolocation result from geo-db against two reference databases for IP "${row.ip}" on the ${field} field.`,
		"",
		`- geo-db (the value being validated): "${row.geodb}"`,
		`- maxmind (reference): "${row.maxmind}"`,
		`- ip2location (reference): "${row.ip2}"`,
		"",
		"Your job: decide whether the geo-db value is essentially the SAME place as EITHER maxmind OR ip2location. The two reference databases do NOT need to agree with each other — geo-db only needs to match one of them to be considered correct.",
		"",
		FIELD_GUIDANCE[field],
		"",
		"Respond with:",
		"- verdict: 'similar' if geo-db matches either maxmind OR ip2location (counting spelling/translation/abbreviation/sub-region variants as a match). 'different' if geo-db disagrees with BOTH references and they refer to clearly different places. 'unclear' if you cannot determine.",
		"- reason: a short justification under 120 characters that names which reference geo-db matched (or 'neither' if it didn't).",
	].join("\n");

	try {
		const { object } = await generateObject({
			model,
			schema: verdictSchema,
			prompt,
		});
		return object;
	} catch (error) {
		const fullMessage = formatAiError(error);
		// Log the full error to stderr so it's visible during the run, not just truncated in the report
		console.error(`[ai-disagreement] ${row.ip} ${field}: ${fullMessage}`);
		return {
			verdict: "unclear",
			reason: `AI error: ${fullMessage}`.slice(0, 200),
		};
	}
}

function formatAiError(error: unknown): string {
	if (!(error instanceof Error)) {
		return String(error);
	}

	// AI SDK wraps retry failures with "Failed after N attempts. Last error: <inner>"
	// Walk the cause chain to surface the most useful underlying message.
	let current: Error | undefined = error;
	const seen = new Set<Error>();
	let deepest = error.message;
	while (current && !seen.has(current)) {
		seen.add(current);
		if (current.message) {
			deepest = current.message;
		}

		const cause: unknown = (current as { cause?: unknown }).cause;
		current = cause instanceof Error ? cause : undefined;
	}

	return deepest;
}

export interface BatchInput {
	field: AiField;
	row: FieldDisagreementRow;
}

export interface BatchOutput {
	field: AiField;
	row: FieldDisagreementRow;
	result: AiValidationResult;
}

export async function validateGroundTruth(
	field: AiField,
	candidate: string,
	truth: string,
	deps: ValidatorDeps = {},
): Promise<AiValidationResult> {
	const model = deps.model ?? google(DEFAULT_MODEL_ID);

	const prompt = [
		`You are validating a geolocation result against a known ground-truth value on the ${field} field.`,
		"",
		`- candidate value (from a database being evaluated): "${candidate}"`,
		`- ground truth (known correct value): "${truth}"`,
		"",
		"Your job: decide whether the candidate value refers to the SAME place as the ground truth, accounting for spelling, translation, abbreviation, and sub-region variants.",
		"",
		FIELD_GUIDANCE[field],
		"",
		"Respond with:",
		"- verdict: 'similar' if candidate refers to the same place as truth (counting variants as a match). 'different' if they clearly refer to different places. 'unclear' if you cannot determine.",
		"- reason: a short justification under 120 characters.",
	].join("\n");

	try {
		const { object } = await generateObject({
			model,
			schema: verdictSchema,
			prompt,
		});
		return object;
	} catch (error) {
		const fullMessage = formatAiError(error);
		console.error(
			`[ai-ground-truth] ${field} "${candidate}" vs "${truth}": ${fullMessage}`,
		);
		return {
			verdict: "unclear",
			reason: `AI error: ${fullMessage}`.slice(0, 200),
		};
	}
}

export interface GroundTruthBatchInput {
	field: AiField;
	candidate: string;
	truth: string;
}

export interface GroundTruthBatchOutput {
	field: AiField;
	candidate: string;
	truth: string;
	result: AiValidationResult;
}

export async function validateAllGroundTruth(
	inputs: GroundTruthBatchInput[],
	deps: ValidatorDeps & {
		concurrency?: number;
		delayMs?: number;
		onProgress?: (done: number, total: number) => void;
	} = {},
): Promise<GroundTruthBatchOutput[]> {
	const concurrency = deps.concurrency ?? DEFAULT_CONCURRENCY;
	const delayMs = deps.delayMs ?? DEFAULT_DELAY_MS;
	const results: GroundTruthBatchOutput[] = new Array(inputs.length);
	let nextIndex = 0;
	let completed = 0;

	async function worker(): Promise<void> {
		while (true) {
			const i = nextIndex++;
			if (i >= inputs.length) {
				return;
			}

			const { field, candidate, truth } = inputs[i];
			const result = await validateGroundTruth(field, candidate, truth, {
				model: deps.model,
			});
			results[i] = { field, candidate, truth, result };
			completed++;
			deps.onProgress?.(completed, inputs.length);

			if (delayMs > 0 && nextIndex < inputs.length) {
				await sleep(delayMs);
			}
		}
	}

	const workerCount = Math.min(concurrency, inputs.length);
	const workers: Promise<void>[] = [];
	for (let i = 0; i < workerCount; i++) {
		workers.push(worker());
	}

	await Promise.all(workers);
	return results;
}

const DEFAULT_CONCURRENCY = 2;
const DEFAULT_DELAY_MS = 200;

export async function validateAllDisagreements(
	inputs: BatchInput[],
	deps: ValidatorDeps & {
		concurrency?: number;
		delayMs?: number;
		onProgress?: (done: number, total: number) => void;
	} = {},
): Promise<BatchOutput[]> {
	const concurrency = deps.concurrency ?? DEFAULT_CONCURRENCY;
	const delayMs = deps.delayMs ?? DEFAULT_DELAY_MS;
	const results: BatchOutput[] = new Array(inputs.length);
	let nextIndex = 0;
	let completed = 0;

	async function worker(): Promise<void> {
		while (true) {
			const i = nextIndex++;
			if (i >= inputs.length) {
				return;
			}

			const { field, row } = inputs[i];
			const result = await validateDisagreement(field, row, {
				model: deps.model,
			});
			results[i] = { field, row, result };
			completed++;
			deps.onProgress?.(completed, inputs.length);

			// Pace requests to stay under provider rate limits.
			if (delayMs > 0 && nextIndex < inputs.length) {
				await sleep(delayMs);
			}
		}
	}

	const workerCount = Math.min(concurrency, inputs.length);
	const workers: Promise<void>[] = [];
	for (let i = 0; i < workerCount; i++) {
		workers.push(worker());
	}

	await Promise.all(workers);
	return results;
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}
