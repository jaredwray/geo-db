import {
	HttpReleaseReader,
	releasePinSchema,
} from "@geo-db/geoip-db/reporting";
import { z } from "zod";

const baseUrl = z.string().refine((value) => {
	try {
		new HttpReleaseReader(value);
		return true;
	} catch {
		return false;
	}
}, "Expected an HTTPS base URL without credentials, query or fragment");

export const siteConfigSchema = z
	.strictObject({
		schemaVersion: z.literal("1"),
		siteUrl: baseUrl.refine((value) => {
			try {
				return /^\/(?:[a-zA-Z0-9_-]+\/)*$/.test(new URL(value).pathname);
			} catch {
				return false;
			}
		}, "Site paths must contain plain directory names and end in /"),
		origin: baseUrl.nullable(),
		/**
		 * The deployed site this build continues, or null before the first
		 * deployment. The build keeps every release and page it published.
		 */
		publishedSite: baseUrl.nullable(),
		discoverLatest: z.boolean(),
		fallback: releasePinSchema.nullable(),
		archive: z.array(releasePinSchema),
	})
	.refine(
		(value) =>
			value.origin !== null ||
			(!value.discoverLatest &&
				value.fallback === null &&
				value.archive.length === 0),
		"Release configuration requires a public download origin",
	)
	.refine(
		(value) =>
			new Set(value.archive.map((pin) => pin.releaseId)).size ===
			value.archive.length,
		"Archive release IDs must be unique",
	)
	.refine(
		(value) =>
			value.fallback === null ||
			value.archive.every(
				(pin) =>
					pin.releaseId !== value.fallback?.releaseId ||
					pin.manifestSha256 === value.fallback.manifestSha256,
			),
		"A fallback cannot change an archived release's pin",
	)
	.refine(
		(value) =>
			value.publishedSite === null ||
			!value.discoverLatest ||
			value.fallback === null,
		"A published site is kept when the latest release cannot be verified, so it takes no fallback",
	);
export type SiteConfig = z.infer<typeof siteConfigSchema>;
