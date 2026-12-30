import * as fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runValidationCommand } from "../../src/validate/command";
import { compareRecords, type LookupResult } from "../../src/validate/compare";
import { buildReport } from "../../src/validate/report";

vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();
	return { ...actual, writeFileSync: vi.fn(actual.writeFileSync) };
});

const record: LookupResult = {
	country: "US",
	region: "Virginia",
	city: "Ashburn",
	postalCode: "20149",
	lat: 39,
	lng: -77,
	timezone: "America/New_York",
	geonameId: 1,
};
const passing = () =>
	buildReport(
		[compareRecords(record, record, undefined, "192.0.2.1", 4, "synthetic")],
		"candidate.db",
		"reference.mmdb",
	);
const failing = () => buildReport([], "candidate.db", "reference.mmdb");
let dir: string;

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "verifier-"));
});
afterEach(() => {
	vi.restoreAllMocks();
	fs.rmSync(dir, { recursive: true, force: true });
});

function options() {
	return {
		run: async () => passing(),
		output: path.join(dir, "nested/report.json"),
		customDbPath: "candidate.db",
		maxmindPath: "reference.mmdb",
		log: vi.fn(),
	};
}

describe("validation command outcome", () => {
	it("saves a passing JSON report and returns zero", async () => {
		const opts = options();
		expect(await runValidationCommand(opts)).toBe(0);
		expect(JSON.parse(fs.readFileSync(opts.output, "utf8")).verdict).toBe(
			"PASS",
		);
		expect(opts.log).toHaveBeenCalledWith(
			expect.stringContaining("Verdict: PASS"),
		);
	});

	it("saves a failed report and returns nonzero", async () => {
		const opts = { ...options(), run: async () => failing() };
		expect(await runValidationCommand(opts)).toBe(1);
		expect(JSON.parse(fs.readFileSync(opts.output, "utf8")).verdict).toBe(
			"NEEDS_REVIEW",
		);
	});

	it("does not let caller or AI annotations upgrade failed deterministic checks", async () => {
		const report = failing();
		report.verdict = "PASS";
		const opts = { ...options(), run: async () => report };
		expect(await runValidationCommand(opts)).toBe(1);
		expect(report.verdict).toBe("NEEDS_REVIEW");
	});

	it("writes a JSON companion even when CSV is requested", async () => {
		const opts = { ...options(), output: path.join(dir, "report.csv") };
		expect(await runValidationCommand(opts)).toBe(0);
		expect(fs.readFileSync(opts.output, "utf8")).toContain("ip,version,label");
		expect(
			JSON.parse(fs.readFileSync(path.join(dir, "report.json"), "utf8"))
				.verdict,
		).toBe("PASS");
	});

	it("saves reports/validation-report.json when no output is requested", async () => {
		vi.spyOn(process, "cwd").mockReturnValue(dir);
		expect(await runValidationCommand({ ...options(), output: "" })).toBe(0);
		expect(
			fs.existsSync(path.join(dir, "reports/validation-report.json")),
		).toBe(true);
	});

	it.each([new Error("corrupt reader"), "source unavailable"])(
		"saves a failing empty report after a runner failure %#",
		async (error) => {
			const opts = {
				...options(),
				run: async () => {
					throw error;
				},
			};
			expect(await runValidationCommand(opts)).toBe(1);
			const report = JSON.parse(fs.readFileSync(opts.output, "utf8"));
			expect(report.coverage.total).toBe(0);
			expect(report.verdict).toBe("NEEDS_REVIEW");
			expect(opts.log).toHaveBeenCalledWith(
				expect.stringContaining("Validation failed:"),
			);
		},
	);

	it.each([new Error("disk full"), "read-only filesystem"])(
		"returns failure if report persistence fails %#",
		async (error) => {
			vi.mocked(fs.writeFileSync).mockImplementationOnce(() => {
				throw error;
			});
			const opts = options();
			expect(await runValidationCommand(opts)).toBe(1);
			expect(opts.log).toHaveBeenCalledWith(
				expect.stringContaining("Unable to write validation report:"),
			);
		},
	);
});
