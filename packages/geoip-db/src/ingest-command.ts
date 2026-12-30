import type { IngestRun } from "./types.js";

/** Translate persisted stage outcomes into an exit status for command chains. */
export async function runIngestCommand(
	label: string,
	execute: () => Promise<IngestRun>,
): Promise<number> {
	try {
		const run = await execute();
		console.log(
			`${label} ${run.status}: ${run.recordsProcessed} records processed`,
		);
		if (run.errors.length > 0) {
			console.error("Errors:", run.errors);
		}
		return run.status === "completed" && run.errors.length === 0 ? 0 : 1;
	} catch (error) {
		console.error("Fatal error:", error);
		return 1;
	}
}
