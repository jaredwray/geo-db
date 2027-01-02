import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { z } from "zod";
import { errorMessage } from "../errors.js";
import { runReleaseBuild } from "../orchestrate/build.js";
import { assertEqual } from "../publish/bundle.js";
import { HttpReleaseReader } from "../publish/http.js";
import type { ReleaseUploader } from "../publish/multipart.js";
import { publishRelease, recoverPublication } from "../publish/publisher.js";
import { encode, writeExact } from "../publish/records.js";
import { cancelPublication } from "../publish/state.js";
import type { ObjectStore } from "../release/objects.js";
import { compareBuild } from "./comparison.js";
import { privateCompletionKey } from "./completion.js";
import { restoreHandoff } from "./handoff.js";
import { readExecution, restoreInputs } from "./inputs.js";
import type {
	ExecutionSettings,
	ExecutionTicket,
	runtimeSchema,
} from "./schema.js";

export async function runFrozenExecution(
	stores: { control: ObjectStore; api: ObjectStore; uploader: ReleaseUploader },
	action: "build" | "compare" | "publish" | "recover" | "cancel" | "fail",
	input: {
		ticket: ExecutionTicket;
		settings: ExecutionSettings;
		runtime: z.infer<typeof runtimeSchema>;
		executionId: string;
		environment: NodeJS.ProcessEnv;
	},
	directory: string,
	diagnostic: (message: string) => void,
) {
	const { ticket } = input;
	const execution = await readExecution(stores.control, ticket);
	assertEqual(execution.settings, input.settings, "execution settings");
	assertEqual(
		[
			execution.request.build.commit,
			execution.request.build.lockfileSha256,
			execution.configuration.exporterSha256,
		],
		[
			input.runtime.commit,
			input.runtime.lockfileSha256,
			input.runtime.exporterSha256,
		],
		"admitted runtime",
	);
	const startedAt = new Date().toISOString();
	const attemptId = randomUUID();
	const prefix = `runs/${ticket.releaseId}/executions/${action}/${attemptId}`;
	const context = {
		schemaVersion: "1",
		action,
		ticket,
		executionId: input.executionId,
		startedAt,
	};
	await writeExact(
		stores.control,
		`${prefix}/started.json`,
		encode(context),
		"absent",
	);
	let result: unknown = null;
	let ok = false;
	try {
		const publicationStores = {
			...stores,
			publicReader: new HttpReleaseReader(execution.settings.storage.origin),
		};
		switch (action) {
			case "build": {
				const restored = await restoreInputs(
					stores.control,
					ticket,
					join(directory, "inputs"),
				);
				const built = await runReleaseBuild(
					stores.control,
					restored.build,
					diagnostic,
				);
				result = built;
				// A private build is complete without approval. A publication is not.
				ok =
					built.status === "ready" ||
					(built.status === "incomplete" &&
						execution.request.mode !== "publish");
				if (ok && built.status === "incomplete")
					await writeExact(
						stores.control,
						privateCompletionKey(ticket.releaseId),
						encode(ticket),
						"absent",
					);
				break;
			}
			case "compare":
				result = await compareBuild(
					stores,
					ticket,
					input.environment,
					directory,
				);
				ok = true;
				break;
			case "publish": {
				const options = await restoreHandoff(
					stores.control,
					ticket,
					execution,
					join(directory, "publication"),
				);
				result = await publishRelease(publicationStores, options);
				ok = true;
				break;
			}
			case "recover": {
				assertEqual(execution.request.mode, "publish", "recover mode");
				const scratchDirectory = join(directory, "recovery");
				mkdirSync(scratchDirectory, { mode: 0o700 });
				result = await recoverPublication(publicationStores, {
					kind: "publish",
					id: ticket.releaseId,
					bindingSha256: ticket.requestSha256,
					scratchDirectory,
					limits: execution.settings.limits,
				});
				ok = true;
				break;
			}
			case "cancel":
				result = await cancelPublication(
					stores.control,
					ticket.releaseId,
					ticket.requestSha256,
					"cancelled through execution operations",
				);
				ok = true;
				break;
			case "fail":
				result = { reason: "executor-failed-or-interrupted" };
				break;
		}
	} catch (error) {
		diagnostic(errorMessage(error));
		result = { reason: "execution-failed", diagnostic: errorMessage(error) };
	}
	const outcome = {
		...context,
		attemptId,
		completedAt: new Date().toISOString(),
		ok,
		result,
	};
	await writeExact(
		stores.control,
		`${prefix}/outcome.json`,
		encode(outcome),
		"absent",
	);
	return outcome;
}
