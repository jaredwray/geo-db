import { basename } from "node:path";

/** Scheme, host, and path only, so credentials in userinfo or presigned query strings are never recorded. */
export function redactUrl(url: string): string {
	const parsed = new URL(url);
	parsed.username = "";
	parsed.password = "";
	parsed.search = "";
	parsed.hash = "";
	return parsed.href;
}

/** The last path segment of a URL, ignoring any query string, or the fallback when there is none. */
export function urlFileName(url: string, fallback: string): string {
	return basename(new URL(url).pathname) || fallback;
}
