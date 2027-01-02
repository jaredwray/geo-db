import { execFileSync } from "node:child_process";
import {
	createReadStream,
	createWriteStream,
	mkdirSync,
	readFileSync,
} from "node:fs";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { releaseValidationPolicySchema } from "@geo-db/contracts";
import { z } from "zod";
import { findFile } from "../compare/databases.js";
import { scoreDatabases } from "../compare/score.js";
import { downloadToFile } from "../download.js";
import { encode, hash, readRecord, writeExact } from "../publish/records.js";
import type { ObjectStore } from "../release/objects.js";
import { restoreHandoff } from "./handoff.js";
import { restoreInputs } from "./inputs.js";
import type { ExecutionTicket } from "./schema.js";

/** The accounts of the providers that do not have a public download. */
const accountsSchema = z.object({
	MAXMIND_ACCOUNT_ID: z.string().min(1),
	MAXMIND_LICENSE_KEY: z.string().min(1),
	IP2LOCATION_TOKEN: z.string().optional(),
});

async function downloadGeoLite2(
	account: string,
	key: string,
	directory: string,
) {
	const archive = join(directory, "geolite2.tar.gz");
	await downloadToFile(
		"https://updates.maxmind.com/geoip/databases/GeoLite2-City/download?suffix=tar.gz",
		archive,
		{
			headers: {
				// fetch() does not send this header to the storage server of the redirect.
				authorization: `Basic ${Buffer.from(`${account}:${key}`).toString("base64")}`,
			},
		},
	);
	execFileSync("tar", [
		"-xzf",
		archive,
		"--strip-components=1",
		"-C",
		directory,
	]);
	return join(directory, "GeoLite2-City.mmdb");
}

async function downloadIp2Location(token: string, directory: string) {
	const url = new URL("https://www.ip2location.com/download");
	url.searchParams.set("token", token);
	url.searchParams.set("file", "DB11LITEBINIPV6");
	const archive = join(directory, "ip2location.zip");
	await downloadToFile(url.href, archive);
	const path = join(directory, "ip2location.bin");
	await pipeline(
		(await findFile(archive, ".BIN")).stream(),
		createWriteStream(path),
	);
	return path;
}

/**
 * Compare a build with other databases before its publication.
 * The comparison uses the benchmark and the policy that assessed the build.
 */
export async function compareBuild(
	stores: { control: ObjectStore; api: ObjectStore },
	ticket: ExecutionTicket,
	environment: NodeJS.ProcessEnv,
	directory: string,
) {
	const key = `releases/${ticket.releaseId}/comparison.json`;
	// A second try must not change a public file.
	if ((await readRecord(stores.api, key)) !== null) return { key };
	const accounts = accountsSchema.parse(environment);
	const { build, execution } = await restoreInputs(
		stores.control,
		ticket,
		join(directory, "inputs"),
	);
	const { artifacts } = await restoreHandoff(
		stores.control,
		ticket,
		execution,
		join(directory, "build"),
	);
	const path = join(directory, "canonical.sqlite");
	await pipeline(
		createReadStream(artifacts.sqliteGzip.path),
		createGunzip(),
		createWriteStream(path),
	);
	const downloads = join(directory, "downloads");
	mkdirSync(downloads, { mode: 0o700 });
	const { comparison } = await scoreDatabases(
		{
			release: { releaseId: ticket.releaseId, path },
			benchmark: readFileSync(build.benchmark.path, "utf8"),
			policy: releaseValidationPolicySchema.parse(
				JSON.parse(readFileSync(build.policy.path, "utf8")),
			).quality,
			geolite2: await downloadGeoLite2(
				accounts.MAXMIND_ACCOUNT_ID,
				accounts.MAXMIND_LICENSE_KEY,
				downloads,
			),
			ip2location: accounts.IP2LOCATION_TOKEN
				? await downloadIp2Location(accounts.IP2LOCATION_TOKEN, downloads)
				: undefined,
			directory: downloads,
		},
		[],
		() => null,
	);
	const body = encode(comparison);
	await writeExact(stores.api, key, body, "absent");
	return { key, sha256: hash(body) };
}
