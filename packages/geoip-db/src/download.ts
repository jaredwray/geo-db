import {
	createWriteStream,
	existsSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { writeFileAtomically } from "./atomic-file.js";
import { redactUrl } from "./sources/url.js";

export interface DownloadOptions {
	retries?: number;
	force?: boolean;
	signal?: AbortSignal;
	headers?: Record<string, string>;
}

/** Beside every cached download, the URL (without credentials) its bytes came from. */
export function cacheOriginPath(destPath: string): string {
	return `${destPath}.url`;
}

/**
 * Download into the cache unless the cached file already came from this URL.
 * A cached file from a different URL is downloaded again rather than relabelled.
 */
export async function downloadToFile(
	url: string,
	destPath: string,
	options?: DownloadOptions,
): Promise<string> {
	const { retries = 3, force = false, signal, headers } = options ?? {};
	const origin = redactUrl(url);
	const originPath = cacheOriginPath(destPath);

	if (!force && existsSync(destPath)) {
		const cachedOrigin = existsSync(originPath)
			? readFileSync(originPath, "utf8").trim()
			: undefined;
		if (cachedOrigin === undefined) {
			// A file placed in the cache by hand or by an earlier version is adopted for this URL.
			writeFileSync(originPath, `${origin}\n`);
		}
		if (cachedOrigin === undefined || cachedOrigin === origin) {
			console.log(`Using cached file: ${destPath}`);
			return destPath;
		}
		console.log(
			`Cached file ${destPath} came from ${cachedOrigin}, not ${origin}; downloading again`,
		);
	}

	let lastError: unknown;
	for (let attempt = 1; attempt <= retries; attempt++) {
		try {
			console.log(`Downloading ${origin} (attempt ${attempt}/${retries})...`);
			const response = await fetch(
				url,
				...(signal || headers ? [{ signal, headers }] : []),
			);
			if (!response.ok) {
				throw new Error(`HTTP ${response.status}`);
			}

			if (!response.body) {
				throw new Error("Response body is null");
			}

			const nodeStream = Readable.fromWeb(
				response.body as Parameters<typeof Readable.fromWeb>[0],
			);
			await writeFileAtomically(destPath, async (temporaryPath) => {
				await pipeline(nodeStream, createWriteStream(temporaryPath));
			});
			writeFileSync(originPath, `${origin}\n`);

			console.log(`Downloaded to ${destPath}`);
			return destPath;
		} catch (error) {
			lastError = error;
			if (signal?.aborted) break;
			if (attempt < retries) {
				const delay = 1000 * 2 ** (attempt - 1);
				console.log(
					`Download attempt ${attempt} failed, retrying in ${delay}ms...`,
				);
				await new Promise((resolve) => setTimeout(resolve, delay));
			}
		}
	}

	throw lastError;
}
