export interface Location {
	country: string;
	region: string;
	city: string;
	cityAliases: string[];
	postalCode: string;
	lat: number;
	lng: number;
	timezone: string;
	geonameId: number;
	asn: number;
	asnOrg: string;
	asnCountry: string;
	networkType: string;
	locationConfidence: string;
}

export interface GeoRangeV4 extends Location {
	id: number;
	start: number;
	end: number;
	runId: string;
	updatedAt: number;
}

export interface GeoRangeV6 extends Location {
	id: number;
	startBin: Buffer;
	endBin: Buffer;
	runId: string;
	updatedAt: number;
}

export interface GeoNamePlace {
	geonameId: number;
	countryCode: string;
	admin1Code: string;
	name: string;
	lat: number;
	lng: number;
	population: number;
	/** The name as `normalizePlaceName` keys it. */
	nameKey: string;
	/** The ASCII name as `normalizePlaceName` keys it. */
	asciiNameKey: string;
	/**
	 * Keys of the comma-separated alternate names that differ from `nameKey` and
	 * `asciiNameKey`. Only a populated place in a known country has them.
	 */
	alternateKeys: string[];
	/** The IANA name, or an empty string if GeoNames does not give one. */
	timezone: string;
}

/** A first-order administrative division (feature `A`/`ADM1`) and the names it is known by. */
export interface GeoNameAdmin1 {
	geonameId: number;
	countryCode: string;
	admin1Code: string;
	/** Keys of the name and ASCII name. */
	nameKeys: string[];
	/** Keys of the comma-separated alternate names that differ from `nameKeys`. */
	alternateKeys: string[];
}

export interface GeoNameAlternateName {
	alternateNameId: number;
	geonameId: number;
	isoLanguage: string;
	alternateName: string;
	isPreferredName: boolean;
	isShortName: boolean;
	isColloquial: boolean;
	isHistoric: boolean;
}

export interface IngestRun {
	id: string;
	source: string;
	startedAt: Date;
	completedAt?: Date;
	status: "running" | "completed" | "failed";
	recordsProcessed: number;
	/**
	 * Input rows deliberately left out: DB-IP rows inside special-purpose address
	 * space, or GeoNames divisions without a country or code.
	 */
	recordsSkipped?: number;
	errors: string[];
	completedChunks?: string[];
}
