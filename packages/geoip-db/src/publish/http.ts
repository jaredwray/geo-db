import { Readable } from "node:stream";
import { artifactSchema } from "@geo-db/contracts";
import type { ReleaseReader } from "./bundle.js";

/** The operator chooses the HTTPS origin. Manifest URLs never select the server. */
export class HttpReleaseReader implements ReleaseReader {
	private readonly origin: URL;
	constructor(
		origin: string,
		private readonly timeoutMs = 30 * 60 * 1000,
	) {
		this.origin = new URL(origin);
		if (
			this.origin.protocol !== "https:" ||
			this.origin.username ||
			this.origin.password ||
			this.origin.search ||
			this.origin.hash ||
			!this.origin.pathname.endsWith("/")
		)
			throw new Error(
				"Expected an HTTPS base URL ending in / without credentials, query or fragment",
			);
	}

	async get(key: string) {
		artifactSchema.shape.objectKey.parse(key);
		const response = await fetch(new URL(key, this.origin), {
			// Workers does not support "error". A redirect is not a successful response.
			redirect: "manual",
			cache: "no-store",
			headers: {
				"accept-encoding": "identity",
				"cache-control": "no-cache, no-store",
			},
			signal: AbortSignal.timeout(this.timeoutMs),
		});
		if (!response.ok) {
			await response.body?.cancel();
			if (response.status === 404) return undefined;
			throw new Error(`Release download returned HTTP ${response.status}`);
		}
		const etag = response.headers.get("etag");
		if (!response.body || !etag) {
			await response.body?.cancel();
			throw new Error("Release response is missing its body or ETag");
		}
		return {
			body: Readable.fromWeb(
				response.body as Parameters<typeof Readable.fromWeb>[0],
			),
			etag,
		};
	}
}
