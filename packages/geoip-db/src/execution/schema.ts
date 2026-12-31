import {
	count,
	identifier,
	releaseRequestSchema,
	releaseValidationConfigurationSchema,
	sha256,
	timestamp,
} from "@geo-db/contracts";
import { z } from "zod";
import { buildOptionsSchema } from "../orchestrate/inputs.js";
import { releasePinSchema } from "../publish/bundle.js";
import { publisherCommandSchema } from "../publish/command.js";

export const remotePinSchema = z.strictObject({
	key: z
		.string()
		.min(1)
		.max(1024)
		.refine(
			(key) =>
				!key.startsWith("/") &&
				!key.split("/").some((part) => part === ".." || part === ".") &&
				/^[A-Za-z0-9][A-Za-z0-9/._-]*$/.test(key),
		),
	sha256,
	bytes: count.positive().max(128 * 1024 ** 2),
});
export type RemotePin = z.infer<typeof remotePinSchema>;
/** The owner approves these rules one time. Each build then imports a new benchmark. */
export const benchmarkImportSchema = z.strictObject({
	source: z.literal("ripe-atlas"),
	approval: z.strictObject({
		reviewerId: identifier,
		reviewedAt: timestamp,
		/** The saved permission of the RIPE NCC. The file is private. */
		permissionSha256: sha256,
	}),
	minimumAddresses: z.strictObject({
		all: count.positive(),
		ipv4: count.positive(),
		ipv6: count.positive(),
		residential: count.positive(),
		hosting: count.positive(),
	}),
	minimumKeptPercent: count.positive().max(100),
	minimumRemovedProbes: z.strictObject({
		geoipLocation: count.positive(),
		impossibleLocation: count.positive(),
	}),
});
export type BenchmarkImport = z.infer<typeof benchmarkImportSchema>;
export const runtimeSchema = z.strictObject({
	commit: releaseRequestSchema.shape.build.shape.commit,
	lockfileSha256: sha256,
	exporterSha256: sha256,
});
export const settingsSchema = z
	.strictObject({
		schemaVersion: z.literal("1"),
		environment: z.enum(["staging", "production"]),
		storage: publisherCommandSchema.shape.storage,
		policy: remotePinSchema.extend({
			bytes: count.positive().max(5 * 1024 ** 2),
		}),
		benchmark: z.union([remotePinSchema, benchmarkImportSchema]),
		publicationEnabled: z.boolean(),
		limits: buildOptionsSchema.shape.limits,
		intake: buildOptionsSchema.shape.intake,
		budgets: buildOptionsSchema.shape.budgets,
		maxAssessmentAgeMs: buildOptionsSchema.shape.maxAssessmentAgeMs,
		resources: z.strictObject({
			memoryMiB: z.number().int().min(1024).max(32768),
			scratchGiB: z.number().int().min(1).max(64),
			timeoutSeconds: z.number().int().min(60).max(604800),
		}),
	})
	.refine(
		(settings) =>
			settings.budgets.maxDurationMs <
				settings.resources.timeoutSeconds * 1000 &&
			settings.budgets.maxRssBytes <=
				settings.resources.memoryMiB * 1024 ** 2 * 0.7 &&
			settings.budgets.maxScratchBytes <=
				settings.resources.scratchGiB * 1024 ** 3 * 0.7,
		"Execution resources must cover duration and 30% memory/scratch headroom",
	);
export type ExecutionSettings = z.infer<typeof settingsSchema>;
export const invocationSchema = z
	.strictObject({
		trigger: z.enum(["schedule", "manual"]),
		order: releaseRequestSchema.shape.order,
		mode: releaseRequestSchema.shape.mode,
		replayReleaseId: identifier.nullable(),
	})
	.refine(
		(value) => (value.mode === "replay") === (value.replayReleaseId !== null),
		"Replay requires an archived release ID",
	);
export const executionSchema = z.strictObject({
	schemaVersion: z.literal("1"),
	trigger: z.enum(["schedule", "manual"]),
	request: releaseRequestSchema,
	configuration: releaseValidationConfigurationSchema,
	settings: settingsSchema,
	policy: remotePinSchema,
	benchmark: remotePinSchema,
	baseline: releasePinSchema.nullable(),
	replayArchive: remotePinSchema.nullable(),
});
export type Execution = z.infer<typeof executionSchema>;
export const ticketSchema = z.strictObject({
	releaseId: identifier,
	requestSha256: sha256,
	executionSha256: sha256,
});
export type ExecutionTicket = z.infer<typeof ticketSchema>;
export const executionKey = (releaseId: string) =>
	`runs/${identifier.parse(releaseId)}/execution.json`;
