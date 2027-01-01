import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { close, open } from "../../src/db.js";
import {
	createGeonameIdResolver,
	DEFAULT_MAX_DISTANCE_KM,
} from "../../src/derive/geonameId.js";
import { normalizePlaceName } from "../../src/geo/name.js";

interface Place {
	geonameId: number;
	country: string;
	admin1: string;
	name: string;
	asciiName?: string;
	alternates?: string[];
	lat: number;
	lng: number;
	population?: number;
}

// Portland, Oregon and Portland, Maine share a name; Kansas City straddles a state line.
const PORTLAND_OR: Place = {
	geonameId: 5746545,
	country: "US",
	admin1: "OR",
	name: "Portland",
	lat: 45.52345,
	lng: -122.67621,
	population: 652503,
};
const PORTLAND_ME: Place = {
	geonameId: 4975802,
	country: "US",
	admin1: "ME",
	name: "Portland",
	lat: 43.66147,
	lng: -70.25533,
	population: 66881,
};
const KANSAS_CITY_MO: Place = {
	geonameId: 4393217,
	country: "US",
	admin1: "MO",
	name: "Kansas City",
	lat: 39.09973,
	lng: -94.57857,
	population: 508090,
};
const SEATTLE: Place = {
	geonameId: 5809844,
	country: "US",
	admin1: "WA",
	name: "Seattle",
	lat: 47.60621,
	lng: -122.33207,
	population: 737015,
};
// GeoNames has "New York" and "Washington D.C." only as alternate names.
const NEW_YORK_CITY: Place = {
	geonameId: 5128581,
	country: "US",
	admin1: "NY",
	name: "New York City",
	alternates: ["New York", "NYC", "Nueva York"],
	lat: 40.71427,
	lng: -74.00597,
	population: 8804190,
};
const WASHINGTON_DC: Place = {
	geonameId: 4140963,
	country: "US",
	admin1: "DC",
	name: "Washington",
	alternates: ["Washington D.C.", "District of Columbia"],
	lat: 38.89511,
	lng: -77.03637,
	population: 689545,
};
const KANSAS_CITY_KS: Place = {
	geonameId: 4273837,
	country: "US",
	admin1: "KS",
	name: "Kansas City",
	lat: 39.11417,
	lng: -94.62746,
	population: 152960,
};

describe("createGeonameIdResolver", () => {
	let db: ReturnType<typeof open>;

	beforeEach(() => {
		db = open(":memory:");
	});

	afterEach(() => {
		if (db?.open) close(db);
	});

	function insertPlace(place: Place) {
		db.prepare(
			"INSERT INTO geonames_places (geonameId, countryCode, admin1Code, name, lat, lng, population, nameKey, asciiNameKey) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
		).run(
			place.geonameId,
			place.country,
			place.admin1,
			place.name,
			place.lat,
			place.lng,
			place.population ?? 0,
			normalizePlaceName(place.name),
			normalizePlaceName(place.asciiName ?? place.name),
		);
		const insertAlternate = db.prepare(
			"INSERT INTO geonames_place_alternates (geonameId, nameKey) VALUES (?, ?)",
		);
		for (const alternate of place.alternates ?? [])
			insertAlternate.run(place.geonameId, normalizePlaceName(alternate));
	}

	function insertAdmin1(
		country: string,
		admin1: string,
		names: string[],
		alternates: string[] = [],
	) {
		const insert = db.prepare(
			"INSERT INTO geonames_admin1 (countryCode, nameKey, admin1Code, geonameId, preferred) VALUES (?, ?, ?, 0, ?)",
		);
		for (const name of names)
			insert.run(country, normalizePlaceName(name), admin1, 1);
		for (const name of alternates)
			insert.run(country, normalizePlaceName(name), admin1, 0);
	}

	function insertUsStates() {
		insertAdmin1("US", "OR", ["Oregon"], ["OR", "Ore."]);
		insertAdmin1("US", "ME", ["Maine"], ["ME"]);
		insertAdmin1("US", "MO", ["Missouri"], ["MO"]);
		insertAdmin1("US", "KS", ["Kansas"], ["KS"]);
		insertAdmin1("US", "WA", ["Washington"], ["WA"]);
		insertAdmin1("US", "NY", ["New York"], ["NY"]);
		insertAdmin1("US", "NJ", ["New Jersey"], ["NJ"]);
		insertAdmin1("US", "DC", ["District of Columbia"], ["Washington, D.C."]);
	}

	it.each([
		["country", "", "Oregon", "Portland", 45.52, -122.68],
		["city", "US", "Oregon", "", 45.52, -122.68],
		["coordinates", "US", "Oregon", "Portland", 0, 0],
	])(
		"resolves nothing without a %s",
		(_field, country, region, city, lat, lng) => {
			insertPlace(PORTLAND_OR);
			insertUsStates();
			const resolver = createGeonameIdResolver(db);
			expect(resolver.resolve(country, region, city, lat, lng)).toBe(0);
		},
	);

	it("resolves a place whose region and coordinates agree with the name", () => {
		insertPlace(PORTLAND_OR);
		insertPlace(PORTLAND_ME);
		insertUsStates();
		const resolver = createGeonameIdResolver(db);
		expect(resolver.resolve("US", "Oregon", "Portland", 45.52, -122.68)).toBe(
			5746545,
		);
		expect(resolver.resolve("US", "Maine", "Portland", 43.66, -70.26)).toBe(
			4975802,
		);
	});

	it("can match an explicit zero coordinate without changing legacy missing-value behavior", () => {
		insertPlace({ ...PORTLAND_OR, lat: 0, lng: 0 });
		expect(
			createGeonameIdResolver(db).resolve("US", "", "Portland", 0, 0),
		).toBe(0);
		expect(
			createGeonameIdResolver(db, undefined, true).resolve(
				"US",
				"",
				"Portland",
				0,
				0,
			),
		).toBe(PORTLAND_OR.geonameId);
	});

	it("lets the stated region decide between same-name places within reach", () => {
		insertPlace(KANSAS_CITY_MO);
		insertPlace(KANSAS_CITY_KS);
		insertUsStates();
		const resolver = createGeonameIdResolver(db);
		// The coordinates sit on the Kansas side, but the row says Missouri.
		expect(
			resolver.resolve("US", "Missouri", "Kansas City", 39.114, -94.627),
		).toBe(4393217);
		expect(
			resolver.resolve("US", "Kansas", "Kansas City", 39.114, -94.627),
		).toBe(4273837);
	});

	it("resolves nothing when the stated region has no such place", () => {
		insertPlace(KANSAS_CITY_KS);
		insertUsStates();
		const resolver = createGeonameIdResolver(db);
		// Kansas City, Kansas is 5 km away, but the row places it in Missouri.
		expect(
			resolver.resolve("US", "Missouri", "Kansas City", 39.114, -94.627),
		).toBe(0);
	});

	it("uses the nearest same-name place when the region is blank or unknown", () => {
		insertPlace(PORTLAND_OR);
		insertPlace(PORTLAND_ME);
		insertUsStates();
		const resolver = createGeonameIdResolver(db);
		// Maine's Portland is far smaller, but it is the one at these coordinates.
		expect(resolver.resolve("US", "", "Portland", 43.66, -70.26)).toBe(4975802);
		expect(
			resolver.resolve("US", "New England", "Portland", 43.66, -70.26),
		).toBe(4975802);
	});

	it("resolves nothing when every same-name place is out of reach", () => {
		insertPlace(PORTLAND_OR);
		insertPlace(PORTLAND_ME);
		insertUsStates();
		const resolver = createGeonameIdResolver(db);
		// Coordinates in Kansas City with the name Portland: neither Portland is near.
		expect(resolver.resolve("US", "", "Portland", 39.1, -94.6)).toBe(0);
		expect(resolver.resolve("US", "Oregon", "Portland", 39.1, -94.6)).toBe(0);
	});

	it("accepts a place exactly at the distance bound and rejects one beyond it", () => {
		insertPlace({ ...PORTLAND_OR, lat: 45, lng: -122 });
		const resolver = createGeonameIdResolver(db, 100);
		// One degree of latitude is about 111 km.
		expect(resolver.resolve("US", "", "Portland", 46, -122)).toBe(0);
		expect(resolver.resolve("US", "", "Portland", 45.8, -122)).toBe(5746545);
		expect(DEFAULT_MAX_DISTANCE_KM).toBe(50);
	});

	it("matches the region through an alternate name and the city through its ASCII name", () => {
		insertPlace({
			geonameId: 3448439,
			country: "BR",
			admin1: "27",
			name: "São Paulo",
			asciiName: "Sao Paulo",
			lat: -23.5475,
			lng: -46.63611,
		});
		insertAdmin1("BR", "27", ["São Paulo"], ["SP", "Estado de Sao Paulo"]);
		const resolver = createGeonameIdResolver(db);
		expect(
			resolver.resolve(
				"BR",
				"Estado de São Paulo",
				"Sao Paulo",
				-23.55,
				-46.64,
			),
		).toBe(3448439);
		expect(resolver.resolve("BR", "SP", "SÃO PAULO", -23.55, -46.64)).toBe(
			3448439,
		);
	});

	it("matches a city name that has no ASCII decomposition", () => {
		insertPlace({
			geonameId: 3093133,
			country: "PL",
			admin1: "74",
			name: "Łódź",
			asciiName: "Lodz",
			lat: 51.75,
			lng: 19.46667,
		});
		const resolver = createGeonameIdResolver(db);
		expect(resolver.resolve("PL", "", "Łódź", 51.75, 19.47)).toBe(3093133);
		expect(resolver.resolve("PL", "", "Lodz", 51.75, 19.47)).toBe(3093133);
	});

	it("ignores a region name shared by several divisions", () => {
		insertPlace(PORTLAND_OR);
		insertPlace(PORTLAND_ME);
		insertAdmin1("US", "OR", ["Oregon"], ["Pacific Northwest"]);
		insertAdmin1("US", "WA", ["Washington"], ["Pacific Northwest"]);
		const resolver = createGeonameIdResolver(db);
		// Neither division can be required, so the coordinates decide alone.
		expect(
			resolver.resolve("US", "Pacific Northwest", "Portland", 45.52, -122.68),
		).toBe(5746545);
		expect(
			resolver.resolve("US", "Pacific Northwest", "Portland", 43.66, -70.26),
		).toBe(4975802);
	});

	it("prefers the division a region is a primary name of over alternate uses", () => {
		insertPlace({ ...PORTLAND_OR, admin1: "WA", geonameId: 1 });
		insertPlace({ ...PORTLAND_OR, admin1: "DC", geonameId: 2 });
		insertAdmin1("US", "WA", ["Washington"]);
		insertAdmin1("US", "DC", ["District of Columbia"], ["Washington"]);
		const resolver = createGeonameIdResolver(db);
		expect(
			resolver.resolve("US", "Washington", "Portland", 45.52, -122.68),
		).toBe(1);
	});

	it("ignores a region that is a primary name of several divisions", () => {
		insertPlace({ ...PORTLAND_OR, admin1: "AA", geonameId: 1 });
		insertPlace({ ...PORTLAND_OR, admin1: "BB", geonameId: 2, population: 1 });
		insertAdmin1("US", "AA", ["Twin"]);
		insertAdmin1("US", "BB", ["Twin"]);
		const resolver = createGeonameIdResolver(db);
		expect(resolver.resolve("US", "Twin", "Portland", 45.52, -122.68)).toBe(1);
	});

	it("breaks a distance tie by population, then by the lower ID", () => {
		insertPlace({ ...PORTLAND_OR, geonameId: 20, population: 5 });
		insertPlace({ ...PORTLAND_OR, geonameId: 10, population: 5 });
		insertPlace({ ...PORTLAND_OR, geonameId: 30, population: 9 });
		const resolver = createGeonameIdResolver(db);
		expect(
			resolver.resolve("US", "", "Portland", PORTLAND_OR.lat, PORTLAND_OR.lng),
		).toBe(30);
		db.prepare("DELETE FROM geonames_places WHERE geonameId = 30").run();
		expect(
			createGeonameIdResolver(db).resolve(
				"US",
				"",
				"Portland",
				PORTLAND_OR.lat,
				PORTLAND_OR.lng,
			),
		).toBe(10);
	});

	it("finds the city of a district that DB-IP gives in parentheses", () => {
		insertPlace(SEATTLE);
		insertUsStates();
		const resolver = createGeonameIdResolver(db);
		expect(
			resolver.resolve(
				"US",
				"Washington",
				"Seattle (Downtown Seattle)",
				47.6157,
				-122.336,
			),
		).toBe(SEATTLE.geonameId);
		expect(
			resolver.resolve(
				"US",
				"",
				"Seattle  (South Lake Union) ",
				47.62,
				-122.34,
			),
		).toBe(SEATTLE.geonameId);
		// DB-IP has districts with parentheses, for example "Seoul (Euljiro 2(i)-ga)".
		expect(
			resolver.resolve(
				"US",
				"",
				"Seattle (Pike (east) / Pine)",
				47.61,
				-122.33,
			),
		).toBe(SEATTLE.geonameId);
	});

	it("finds a place by an alternate name", () => {
		insertPlace(NEW_YORK_CITY);
		insertPlace(WASHINGTON_DC);
		insertUsStates();
		const resolver = createGeonameIdResolver(db);
		expect(resolver.resolve("US", "New York", "New York", 40.71, -74.01)).toBe(
			NEW_YORK_CITY.geonameId,
		);
		expect(
			resolver.resolve(
				"US",
				"District of Columbia",
				"Washington D.C.",
				38.9072,
				-77.0369,
			),
		).toBe(WASHINGTON_DC.geonameId);
		// An alternate name finds a place only in the country of the row.
		expect(resolver.resolve("CA", "", "New York", 40.71, -74.01)).toBe(0);
		// The district is not a name of the city, but the text before it is an alternate name.
		expect(
			resolver.resolve("US", "New York", "New York (Midtown)", 40.75, -73.98),
		).toBe(NEW_YORK_CITY.geonameId);
	});

	it.each([
		// The row gives a different division than the division of the place.
		[
			"district",
			"region",
			"Maine",
			"Seattle (Downtown Seattle)",
			47.61,
			-122.33,
		],
		["alternate name", "region", "New Jersey", "New York", 40.71, -74.01],
		// One degree of latitude is approximately 111 km.
		["district", "distance", "Washington", "Seattle (Ballard)", 48.61, -122.33],
		["alternate name", "distance", "New York", "New York", 41.71, -74.01],
	])(
		"applies the %s step with the same %s check",
		(_step, _check, region, city, lat, lng) => {
			insertPlace(SEATTLE);
			insertPlace(NEW_YORK_CITY);
			insertUsStates();
			const resolver = createGeonameIdResolver(db);
			expect(resolver.resolve("US", region, city, lat, lng)).toBe(0);
		},
	);

	it("keeps the place that a more exact step finds", () => {
		// Each place is farther from the coordinates than the place of the next step.
		const exact = {
			...SEATTLE,
			geonameId: 1,
			name: "Halle (Saale)",
			lat: 47.9,
		};
		const city = { ...SEATTLE, geonameId: 2, name: "Halle", lat: 47.8 };
		const alternate = {
			...SEATTLE,
			geonameId: 3,
			name: "Other name",
			alternates: ["Halle (Saale)"],
			lat: 47.7,
		};
		const cityAlternate = {
			...SEATTLE,
			geonameId: 4,
			name: "Different name",
			alternates: ["Halle"],
			lat: 47.6,
		};
		for (const place of [exact, city, alternate, cityAlternate]) {
			insertPlace(place);
		}
		for (const expected of [1, 2, 3, 4]) {
			expect(
				createGeonameIdResolver(db).resolve(
					"US",
					"",
					"Halle (Saale)",
					47.6,
					SEATTLE.lng,
				),
			).toBe(expected);
			db.prepare("DELETE FROM geonames_places WHERE geonameId = ?").run(
				expected,
			);
		}
	});

	it("removes only a complete part in parentheses at the end of the name", () => {
		insertPlace(SEATTLE);
		const resolver = createGeonameIdResolver(db);
		expect(
			resolver.resolve("US", "", "Seattle (Downtown) East", 47.61, -122.33),
		).toBe(0);
		// The last parenthesis has no start.
		expect(
			resolver.resolve("US", "", "Seattle Downtown)", 47.61, -122.33),
		).toBe(0);
		// The name has no text before the parentheses, thus it is not the name of a place without a name.
		insertPlace({ ...SEATTLE, geonameId: 9, name: "" });
		expect(resolver.resolve("US", "", "(Downtown)", 47.61, -122.33)).toBe(0);
	});

	it("caches each row's answer, including a miss", () => {
		insertPlace(PORTLAND_OR);
		const resolver = createGeonameIdResolver(db);
		expect(resolver.resolve("US", "", "Portland", 45.52, -122.68)).toBe(
			5746545,
		);
		expect(resolver.resolve("US", "", "Salem", 44.94, -123.03)).toBe(0);
		db.prepare("DELETE FROM geonames_places").run();
		insertPlace({ ...PORTLAND_OR, name: "Salem", lat: 44.94, lng: -123.03 });
		expect(resolver.resolve("US", "", "Portland", 45.52, -122.68)).toBe(
			5746545,
		);
		expect(resolver.resolve("US", "", "Salem", 44.94, -123.03)).toBe(0);
	});
});
