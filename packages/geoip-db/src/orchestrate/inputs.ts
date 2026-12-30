import { releaseRequestSchema } from "@geo-db/contracts";
import { z } from "zod";
import { downloadLimitsSchema, releasePinSchema } from "../publish/bundle.js";
import { filePinSchema } from "../validate/release/inputs.js";

const document = filePinSchema.extend({
	bytes: filePinSchema.shape.bytes.max(5 * 1024 * 1024),
});
export const buildOptionsSchema = z.strictObject({
	request: document,
	configuration: document,
	policy: document,
	benchmark: filePinSchema.extend({
		bytes: filePinSchema.shape.bytes.max(128 * 1024 * 1024),
	}),
	replayArchive: document.nullable().default(null),
	baseline: releasePinSchema.nullable(),
	origin: z.string(),
	outputDirectory: z.string().min(1),
	limits: downloadLimitsSchema,
	intake: z.strictObject({
		attempts: z.number().int().min(1).max(5),
		timeoutMs: z.number().int().positive().max(1800000),
	}),
	budgets: z.strictObject({
		maxDurationMs: z.number().int().positive().max(86400000),
		maxRssBytes: z.number().int().positive().safe(),
		maxScratchBytes: z.number().int().positive().safe(),
	}),
	maxAssessmentAgeMs: z.number().int().positive().max(86400000),
});
export type BuildOptions = z.infer<typeof buildOptionsSchema>;
export const buildRequestSchema = releaseRequestSchema;
