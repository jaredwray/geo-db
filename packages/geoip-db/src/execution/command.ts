import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { R2MultipartUploader } from "../publish/multipart.js";
import { readLatest } from "../publish/records.js";
import { admitExecution } from "./admit.js";
import { scheduledCompletion } from "./completion.js";
import { readRuntime } from "./inputs.js";
import { archiveExecutionLog } from "./log.js";
import { releaseHealth, weeklySlot } from "./monitor.js";
import { auditRetention } from "./retention.js";
import { runFrozenExecution } from "./run.js";
import { settingsSchema, ticketSchema } from "./schema.js";
import { executionStores, listObjects } from "./storage.js";

export const executionActionSchema = z.enum([
	"admit",
	"build",
	"compare",
	"publish",
	"recover",
	"cancel",
	"fail",
	"health",
	"retention",
	"log",
]);
export async function runExecutionCommand(
	actionInput: unknown,
	environment: NodeJS.ProcessEnv,
	root: string,
	diagnostic: (message: string) => void,
) {
	const action = executionActionSchema.parse(actionInput);
	const settings = settingsSchema.parse(
		JSON.parse(z.string().min(1).parse(environment.GEO_DB_SETTINGS_JSON)),
	);
	const runtime = await readRuntime(root);
	const stores = executionStores(settings, environment);
	try {
		if (action === "log")
			return {
				ok: true,
				result: await archiveExecutionLog(
					stores.control,
					z.string().min(1).parse(environment.GEO_DB_WORKSPACE),
					z.string().min(1).max(2048).parse(environment.GEO_DB_EXECUTION_ID),
					z
						.enum([
							"admit",
							"build",
							"compare",
							"publish",
							"recover",
							"cancel",
							"fail",
						])
						.parse(environment.GEO_DB_LOG_ACTION),
				),
			};
		if (action === "health") {
			const now = new Date();
			const prefix = `schedules/${settings.environment}/${weeklySlot(now).toISOString().slice(0, 10)}/`;
			const requests = await listObjects(
				stores.client,
				settings.storage.bucket,
				prefix,
			);
			const latest = await readLatest(stores.api);
			const report = releaseHealth(
				now,
				latest?.value ?? null,
				requests.length,
				settings.publicationEnabled,
			);
			const completions = [];
			for (const request of requests)
				completions.push(
					await scheduledCompletion(stores.control, request.key, now),
				);
			const ok = report.ok && completions.every((request) => !request.overdue);
			return { ok, result: { ...report, ok, completions } };
		}
		if (action === "retention") {
			const objects = await listObjects(
				stores.client,
				settings.storage.bucket,
				"",
			);
			// The download domain serves only these keys.
			const isPublic = ({ key }: { key: string }) =>
				["index.json", "latest.json"].includes(key) ||
				key.startsWith("releases/");
			const inventory = {
				private: objects.filter((object) => !isPublic(object)),
				public: objects.filter(isPublic),
			};
			return {
				ok: true,
				result: await auditRetention(stores, inventory, new Date()),
			};
		}
		const directory = mkdtempSync(
			join(z.string().min(1).parse(environment.GEO_DB_WORKSPACE), `${action}-`),
		);
		if (action === "admit") {
			const invocation = JSON.parse(
				z.string().min(1).parse(environment.GEO_DB_INVOCATION_JSON),
			);
			return {
				ok: true,
				result: await admitExecution(
					stores,
					{ settings, invocation, runtime },
					directory,
					diagnostic,
				),
			};
		}
		const ticket = ticketSchema.parse(
			JSON.parse(z.string().min(1).parse(environment.GEO_DB_TICKET_JSON)),
		);
		const outcome = await runFrozenExecution(
			{
				...stores,
				uploader: new R2MultipartUploader(
					stores.client,
					settings.storage.bucket,
					stores.control,
				),
			},
			action,
			{
				ticket,
				settings,
				runtime,
				executionId: z
					.string()
					.min(1)
					.max(2048)
					.parse(environment.GEO_DB_EXECUTION_ID),
				environment,
			},
			directory,
			diagnostic,
		);
		// A failure reporter must itself exit successfully after persisting the failure.
		return { ok: action === "fail" || outcome.ok, result: outcome };
	} finally {
		stores.client.destroy();
	}
}
