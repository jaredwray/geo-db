import { beforeEach, describe, expect, it, vi } from "vitest";

// Mock the ip2location-nodejs module before importing our wrapper.
const openMock = vi.fn();
const closeMock = vi.fn();
const getAllMock = vi.fn();

vi.mock("ip2location-nodejs", () => {
	return {
		IP2Location: class {
			open(path: string) {
				openMock(path);
			}
			close() {
				closeMock();
			}
			getAll(ip: string) {
				return getAllMock(ip);
			}
		},
	};
});

const { openIp2Reader } = await import("../../src/validate/ip2location.js");

describe("openIp2Reader", () => {
	beforeEach(() => {
		openMock.mockClear();
		closeMock.mockClear();
		getAllMock.mockClear();
	});

	it("should call IP2Location.open with the given path", () => {
		openIp2Reader("/tmp/fake.bin");
		expect(openMock).toHaveBeenCalledWith("/tmp/fake.bin");
	});

	it("should normalize a valid lookup result into LookupResult shape", () => {
		getAllMock.mockReturnValue({
			countryShort: "US",
			region: "California",
			city: "Mountain View",
			zipCode: "94043",
			latitude: 37.3861,
			longitude: -122.0839,
			timeZone: "-08:00",
		});

		const reader = openIp2Reader("/tmp/fake.bin");
		const result = reader.lookup("8.8.8.8");

		expect(result).toEqual({
			country: "US",
			region: "California",
			city: "Mountain View",
			postalCode: "94043",
			lat: 37.3861,
			lng: -122.0839,
			timezone: "-08:00",
			geonameId: 0,
		});
	});

	it("should return undefined when IP2 returns the '?' sentinel", () => {
		getAllMock.mockReturnValue({
			countryShort: "?",
			region: "?",
			city: "?",
		});
		const reader = openIp2Reader("/tmp/fake.bin");
		expect(reader.lookup("0.0.0.0")).toBeUndefined();
	});

	it("should return undefined when IP2 returns INVALID_IP_ADDRESS", () => {
		getAllMock.mockReturnValue({
			countryShort: "INVALID_IP_ADDRESS",
			region: "INVALID_IP_ADDRESS",
		});
		const reader = openIp2Reader("/tmp/fake.bin");
		expect(reader.lookup("not-an-ip")).toBeUndefined();
	});

	it("should return undefined when IP2 returns IPV6_NOT_SUPPORTED", () => {
		getAllMock.mockReturnValue({
			countryShort: "IPV6_NOT_SUPPORTED",
		});
		const reader = openIp2Reader("/tmp/fake.bin");
		expect(reader.lookup("2001:db8::1")).toBeUndefined();
	});

	it("should return undefined when getAll returns null/undefined", () => {
		getAllMock.mockReturnValue(undefined);
		const reader = openIp2Reader("/tmp/fake.bin");
		expect(reader.lookup("8.8.8.8")).toBeUndefined();
	});

	it("should strip sentinel values from individual fields", () => {
		getAllMock.mockReturnValue({
			countryShort: "US",
			region: "?",
			city: "Mountain View",
			zipCode: "?",
			latitude: 37.3861,
			longitude: -122.0839,
			timeZone: "?",
		});

		const reader = openIp2Reader("/tmp/fake.bin");
		const result = reader.lookup("8.8.8.8");

		expect(result?.country).toBe("US");
		expect(result?.region).toBe("");
		expect(result?.city).toBe("Mountain View");
		expect(result?.postalCode).toBe("");
		expect(result?.timezone).toBe("");
	});

	it("should coerce numeric lat/lng strings into numbers", () => {
		getAllMock.mockReturnValue({
			countryShort: "US",
			region: "CA",
			city: "SF",
			zipCode: "",
			latitude: "37.5",
			longitude: "-122.5",
			timeZone: "UTC",
		});

		const reader = openIp2Reader("/tmp/fake.bin");
		const result = reader.lookup("8.8.8.8");
		expect(result?.lat).toBe(37.5);
		expect(result?.lng).toBe(-122.5);
	});

	it("should default lat/lng to 0 when values are non-numeric", () => {
		getAllMock.mockReturnValue({
			countryShort: "US",
			region: "CA",
			city: "SF",
			zipCode: "",
			latitude: "not-a-number",
			longitude: undefined,
			timeZone: "UTC",
		});

		const reader = openIp2Reader("/tmp/fake.bin");
		const result = reader.lookup("8.8.8.8");
		expect(result?.lat).toBe(0);
		expect(result?.lng).toBe(0);
	});

	it("should default missing string fields to empty string", () => {
		getAllMock.mockReturnValue({
			countryShort: "US",
			region: undefined,
			city: undefined,
			zipCode: undefined,
			latitude: 0,
			longitude: 0,
			timeZone: undefined,
		});

		const reader = openIp2Reader("/tmp/fake.bin");
		const result = reader.lookup("8.8.8.8");
		expect(result?.region).toBe("");
		expect(result?.city).toBe("");
		expect(result?.postalCode).toBe("");
		expect(result?.timezone).toBe("");
	});

	it("should proxy close() to the underlying IP2Location instance", () => {
		const reader = openIp2Reader("/tmp/fake.bin");
		reader.close();
		expect(closeMock).toHaveBeenCalled();
	});
});
