import { latestReleaseSchema } from "@geo-db/contracts";
import { HttpReleaseReader } from "@geo-db/geoip-db/reporting";
import { fetchBytes, parseJson } from "./http.js";

/** Discovery trusts the operator's HTTPS origin; it never selects another server. */
export async function fetchLatest(origin: string) {
	new HttpReleaseReader(origin);
	return latestReleaseSchema.parse(
		parseJson(
			await fetchBytes(
				new URL("latest.json", origin),
				16384,
				"Latest discovery",
			),
		),
	);
}
