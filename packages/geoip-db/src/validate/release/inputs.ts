import { count, sha256, timestamp } from "@geo-db/contracts";
import { z } from "zod";

export const filePinSchema = z.strictObject({
	path: z.string().min(1),
	sha256,
	bytes: count.positive(),
});
const jsonPin = filePinSchema.extend({
	bytes: count.positive().max(128 * 1024 * 1024),
});
export const releaseValidationOptionsSchema = z.strictObject({
	assessedAt: timestamp,
	request: jsonPin,
	configuration: jsonPin,
	archive: jsonPin,
	policy: jsonPin,
	benchmark: jsonPin,
	candidate: filePinSchema,
	artifacts: z.strictObject({
		cityMmdb: filePinSchema,
		asnMmdb: filePinSchema,
		sqliteGzip: filePinSchema,
	}),
	sourceFiles: z.record(z.string(), z.string().min(1)),
	buildMetrics: jsonPin.nullable(),
	baseline: z
		.strictObject({
			manifest: jsonPin,
			report: jsonPin,
			details: jsonPin,
			candidate: filePinSchema,
		})
		.nullable(),
	outputDirectory: z.string().min(1),
});
export type ReleaseValidationOptions = z.infer<
	typeof releaseValidationOptionsSchema
>;
