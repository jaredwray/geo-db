import { Readable } from "node:stream";

/**
 * GET a small file from an operator-configured HTTPS URL: uncached, without
 * following redirects, and failing once it passes `limit` bytes. `name`
 * describes the file in errors.
 */
export async function fetchBytes(url: URL, limit: number, name: string) {
	const response = await fetch(url, {
		redirect: "error",
		cache: "no-store",
		headers: {
			"accept-encoding": "identity",
			"cache-control": "no-cache, no-store",
		},
		signal: AbortSignal.timeout(30000),
	});
	if (!response.ok || !response.body) {
		await response.body?.cancel();
		throw new Error(`${name} unavailable (HTTP ${response.status})`);
	}
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of Readable.fromWeb(
		response.body as Parameters<typeof Readable.fromWeb>[0],
	)) {
		const bytes = Buffer.from(chunk);
		size += bytes.length;
		if (size > limit) throw new Error(`${name} exceeds ${limit} bytes`);
		chunks.push(bytes);
	}
	return Buffer.concat(chunks);
}

/** Parse JSON that must be valid UTF-8. */
export const parseJson = (bytes: Buffer): unknown =>
	JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
