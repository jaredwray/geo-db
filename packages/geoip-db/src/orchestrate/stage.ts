import { identifier } from "@geo-db/contracts";
import { z } from "zod";
import { type ExportOptions, exportPublicDatabase } from "../export/build.js";
import { buildPublicSQLite } from "../release/sqlite.js";
import { sourceArchiveSchema } from "../sources/archive.js";
import { runReleaseValidation } from "../validate/release/command.js";

export const buildStageSchema = z.enum(["sqlite", "export", "validate"]);
export type BuildStage = z.infer<typeof buildStageSchema>;
const sqliteOptions = z.strictObject({
	releaseId: identifier,
	archive: sourceArchiveSchema,
	files: z.record(z.string(), z.string()),
	outputPath: z.string().min(1),
});

export async function executeBuildStage(stage: BuildStage, input: unknown) {
	switch (stage) {
		case "sqlite":
			return buildPublicSQLite(sqliteOptions.parse(input));
		case "export":
			return exportPublicDatabase(input as ExportOptions);
		case "validate":
			return runReleaseValidation(input, (message) => console.error(message));
	}
}
