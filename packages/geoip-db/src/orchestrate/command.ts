import { S3Client } from "@aws-sdk/client-s3";
import { z } from "zod";
import { publisherCommandSchema } from "../publish/command.js";
import { HttpReleaseReader } from "../publish/http.js";
import { R2ObjectStore } from "../release/objects.js";
import { runReleaseBuild } from "./build.js";
import { buildOptionsSchema } from "./inputs.js";

export const buildCommandSchema = z.strictObject({
	storage: z.strictObject({
		endpoint: publisherCommandSchema.shape.storage.shape.endpoint,
		bucket: z.string().min(3),
	}),
	build: buildOptionsSchema,
});

export async function runBuildCommand(
	input: unknown,
	environment: NodeJS.ProcessEnv,
	diagnostic: (message: string) => void,
) {
	const options = buildCommandSchema.parse(input);
	new HttpReleaseReader(options.build.origin);
	if (process.platform !== "linux")
		throw new Error("Build resource observation requires Linux /proc");
	const credentials = z
		.object({
			accessKeyId: z.string().min(1),
			secretAccessKey: z.string().min(1),
		})
		.parse({
			accessKeyId: environment.R2_ACCESS_KEY_ID,
			secretAccessKey: environment.R2_SECRET_ACCESS_KEY,
		});
	const client = new S3Client({
		region: "auto",
		endpoint: options.storage.endpoint,
		credentials,
		maxAttempts: 1,
		requestHandler: {
			requestTimeout: 1800000,
			throwOnRequestTimeout: true,
			socketTimeout: 1800000,
		},
	});
	try {
		return await runReleaseBuild(
			new R2ObjectStore(client, options.storage.bucket),
			options.build,
			diagnostic,
		);
	} finally {
		client.destroy();
	}
}
