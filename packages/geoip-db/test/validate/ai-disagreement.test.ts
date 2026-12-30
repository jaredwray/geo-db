import { beforeEach, describe, expect, it, vi } from "vitest";

const generateObjectMock = vi.fn();

vi.mock("ai", () => ({
	generateObject: (...args: unknown[]) => generateObjectMock(...args),
}));

vi.mock("@ai-sdk/google", () => ({
	google: vi.fn().mockReturnValue({ __mocked: "google-model" }),
}));

const {
	validateDisagreement,
	validateAllDisagreements,
	validateGroundTruth,
	validateAllGroundTruth,
} = await import("../../src/validate/ai-disagreement.js");
const { google } = await import("@ai-sdk/google");

import type { FieldDisagreementRow } from "../../src/validate/report.js";

function row(
	overrides: Partial<FieldDisagreementRow> = {},
): FieldDisagreementRow {
	return {
		ip: "1.2.3.4",
		geodb: "US",
		maxmind: "United States",
		ip2: "USA",
		...overrides,
	};
}

describe("validateDisagreement", () => {
	beforeEach(() => {
		generateObjectMock.mockReset();
		// Silence the stderr error logging the validator does on failure
		vi.spyOn(console, "error").mockImplementation(() => {});
	});

	it("should return the verdict from generateObject", async () => {
		generateObjectMock.mockResolvedValueOnce({
			object: { verdict: "similar", reason: "all the same country" },
		});

		const result = await validateDisagreement("country", row());
		expect(result.verdict).toBe("similar");
		expect(result.reason).toBe("all the same country");
		expect(google).toHaveBeenCalledWith("gemini-4-hydrogen");
	});

	it("should pass the schema and prompt to generateObject", async () => {
		generateObjectMock.mockResolvedValueOnce({
			object: { verdict: "different", reason: "no match" },
		});

		await validateDisagreement(
			"city",
			row({ geodb: "Paris", maxmind: "Lyon", ip2: "Marseille" }),
		);

		expect(generateObjectMock).toHaveBeenCalledOnce();
		const call = generateObjectMock.mock.calls[0][0];
		expect(call.model).toBeDefined();
		expect(call.schema).toBeDefined();
		expect(call.prompt).toContain("city");
		expect(call.prompt).toContain("Paris");
		expect(call.prompt).toContain("Lyon");
		expect(call.prompt).toContain("Marseille");
	});

	it("should include field-specific guidance for country", async () => {
		generateObjectMock.mockResolvedValueOnce({
			object: { verdict: "similar", reason: "" },
		});
		await validateDisagreement("country", row());
		const prompt = generateObjectMock.mock.calls[0][0].prompt;
		expect(prompt).toContain("ISO alpha-2");
	});

	it("should include field-specific guidance for region", async () => {
		generateObjectMock.mockResolvedValueOnce({
			object: { verdict: "similar", reason: "" },
		});
		await validateDisagreement("region", row());
		const prompt = generateObjectMock.mock.calls[0][0].prompt;
		expect(prompt).toContain("administrative subdivision");
	});

	it("should include field-specific guidance for city", async () => {
		generateObjectMock.mockResolvedValueOnce({
			object: { verdict: "similar", reason: "" },
		});
		await validateDisagreement("city", row());
		const prompt = generateObjectMock.mock.calls[0][0].prompt;
		expect(prompt).toContain("metro");
	});

	it("should accept a custom model via deps", async () => {
		generateObjectMock.mockResolvedValueOnce({
			object: { verdict: "similar", reason: "" },
		});
		const customModel = { custom: true };
		await validateDisagreement("country", row(), {
			model: customModel as never,
		});
		expect(generateObjectMock.mock.calls[0][0].model).toBe(customModel);
	});

	it("should return 'unclear' when generateObject throws", async () => {
		generateObjectMock.mockRejectedValueOnce(new Error("rate limited"));
		const result = await validateDisagreement("country", row());
		expect(result.verdict).toBe("unclear");
		expect(result.reason).toContain("rate limited");
	});

	it("should handle non-Error throws gracefully", async () => {
		generateObjectMock.mockRejectedValueOnce("network gone");
		const result = await validateDisagreement("country", row());
		expect(result.verdict).toBe("unclear");
		expect(result.reason).toContain("network gone");
	});

	it("should truncate very long error messages to 200 chars", async () => {
		const longError = "x".repeat(500);
		generateObjectMock.mockRejectedValueOnce(new Error(longError));
		const result = await validateDisagreement("country", row());
		expect(result.reason.length).toBeLessThanOrEqual(200);
	});

	it("should walk the error cause chain to surface the deepest message", async () => {
		// Simulate the AI SDK's retry wrapper: outer error wraps an inner error via .cause
		const innerError = new Error(
			"Rate limit exceeded: too many concurrent requests",
		);
		const outerError = new Error(
			"Failed after 3 attempts. Last error: Rate limit exceeded: too many concurrent requests",
		);
		(outerError as { cause?: unknown }).cause = innerError;
		generateObjectMock.mockRejectedValueOnce(outerError);

		const result = await validateDisagreement("country", row());
		expect(result.reason).toContain("Rate limit exceeded");
		expect(result.reason).toContain("too many concurrent requests");
	});

	it("should skip empty messages when walking the cause chain", async () => {
		const innerError = new Error("actual root cause");
		const outerError = new Error(""); // empty message — should be skipped
		(outerError as { cause?: unknown }).cause = innerError;
		generateObjectMock.mockRejectedValueOnce(outerError);

		const result = await validateDisagreement("country", row());
		expect(result.reason).toContain("actual root cause");
	});
});

describe("validateAllDisagreements", () => {
	beforeEach(() => {
		generateObjectMock.mockReset();
		vi.spyOn(console, "error").mockImplementation(() => {});
	});

	it("should validate every input and return them in order", async () => {
		generateObjectMock.mockImplementation(async ({ prompt }) => {
			const verdict = prompt.includes("Paris") ? "different" : "similar";
			return { object: { verdict, reason: "test" } };
		});

		const inputs = [
			{ field: "country" as const, row: row({ ip: "1.1.1.1" }) },
			{
				field: "city" as const,
				row: row({
					ip: "2.2.2.2",
					geodb: "Paris",
					maxmind: "Lyon",
					ip2: "Marseille",
				}),
			},
			{ field: "region" as const, row: row({ ip: "3.3.3.3" }) },
		];

		const results = await validateAllDisagreements(inputs, { delayMs: 0 });
		expect(results).toHaveLength(3);
		expect(results[0].row.ip).toBe("1.1.1.1");
		expect(results[0].result.verdict).toBe("similar");
		expect(results[1].row.ip).toBe("2.2.2.2");
		expect(results[1].result.verdict).toBe("different");
		expect(results[2].row.ip).toBe("3.3.3.3");
	});

	it("should report progress via onProgress callback", async () => {
		generateObjectMock.mockResolvedValue({
			object: { verdict: "similar", reason: "ok" },
		});

		const progress: Array<[number, number]> = [];
		const inputs = [
			{ field: "country" as const, row: row({ ip: "1.1.1.1" }) },
			{ field: "country" as const, row: row({ ip: "2.2.2.2" }) },
			{ field: "country" as const, row: row({ ip: "3.3.3.3" }) },
		];

		await validateAllDisagreements(inputs, {
			delayMs: 0,
			onProgress: (done, total) => progress.push([done, total]),
		});

		expect(progress).toHaveLength(3);
		expect(progress[2]).toEqual([3, 3]);
	});

	it("should respect the concurrency limit", async () => {
		let inFlight = 0;
		let maxInFlight = 0;
		generateObjectMock.mockImplementation(async () => {
			inFlight++;
			maxInFlight = Math.max(maxInFlight, inFlight);
			await new Promise((resolve) => setTimeout(resolve, 5));
			inFlight--;
			return { object: { verdict: "similar", reason: "ok" } };
		});

		const inputs = Array.from({ length: 12 }, (_, i) => ({
			field: "country" as const,
			row: row({ ip: `10.0.0.${i}` }),
		}));

		await validateAllDisagreements(inputs, { concurrency: 3, delayMs: 0 });
		expect(maxInFlight).toBeLessThanOrEqual(3);
	});

	it("should pace requests with the configured delayMs", async () => {
		generateObjectMock.mockResolvedValue({
			object: { verdict: "similar", reason: "ok" },
		});

		const inputs = [
			{ field: "country" as const, row: row({ ip: "1.1.1.1" }) },
			{ field: "country" as const, row: row({ ip: "2.2.2.2" }) },
			{ field: "country" as const, row: row({ ip: "3.3.3.3" }) },
		];

		const start = Date.now();
		await validateAllDisagreements(inputs, { concurrency: 1, delayMs: 30 });
		const elapsed = Date.now() - start;
		// 3 requests with 30ms delay between them = at least 60ms (no delay after last)
		expect(elapsed).toBeGreaterThanOrEqual(50);
	});

	it("should handle an empty input array", async () => {
		const results = await validateAllDisagreements([]);
		expect(results).toEqual([]);
		expect(generateObjectMock).not.toHaveBeenCalled();
	});

	it("should still complete when individual rows fail", async () => {
		generateObjectMock
			.mockResolvedValueOnce({
				object: { verdict: "similar", reason: "ok" },
			})
			.mockRejectedValueOnce(new Error("boom"))
			.mockResolvedValueOnce({
				object: { verdict: "different", reason: "no" },
			});

		const inputs = [
			{ field: "country" as const, row: row({ ip: "1.1.1.1" }) },
			{ field: "country" as const, row: row({ ip: "2.2.2.2" }) },
			{ field: "country" as const, row: row({ ip: "3.3.3.3" }) },
		];

		const results = await validateAllDisagreements(inputs, {
			concurrency: 1,
			delayMs: 0,
		});
		expect(results).toHaveLength(3);
		expect(results[0].result.verdict).toBe("similar");
		expect(results[1].result.verdict).toBe("unclear");
		expect(results[2].result.verdict).toBe("different");
	});
});

describe("validateGroundTruth", () => {
	beforeEach(() => {
		generateObjectMock.mockReset();
		vi.spyOn(console, "error").mockImplementation(() => {});
	});

	it("should return the verdict from generateObject", async () => {
		generateObjectMock.mockResolvedValueOnce({
			object: { verdict: "similar", reason: "Köln is Cologne in German" },
		});

		const result = await validateGroundTruth("city", "Köln", "Cologne");
		expect(result.verdict).toBe("similar");
		expect(result.reason).toContain("Cologne");
		expect(google).toHaveBeenCalledWith("gemini-4-hydrogen");
	});

	it("should include candidate, truth, and field guidance in the prompt", async () => {
		generateObjectMock.mockResolvedValueOnce({
			object: { verdict: "similar", reason: "" },
		});

		await validateGroundTruth("city", "Köln", "Cologne");

		const call = generateObjectMock.mock.calls[0][0];
		expect(call.prompt).toContain("Köln");
		expect(call.prompt).toContain("Cologne");
		expect(call.prompt).toContain("city");
		expect(call.prompt).toContain("metro");
	});

	it("should accept a custom model via deps", async () => {
		generateObjectMock.mockResolvedValueOnce({
			object: { verdict: "similar", reason: "" },
		});
		const customModel = { custom: true };
		await validateGroundTruth("country", "US", "United States", {
			model: customModel as never,
		});
		expect(generateObjectMock.mock.calls[0][0].model).toBe(customModel);
	});

	it("should return 'unclear' when generateObject throws", async () => {
		generateObjectMock.mockRejectedValueOnce(new Error("rate limited"));
		const result = await validateGroundTruth("city", "Paris", "Lyon");
		expect(result.verdict).toBe("unclear");
		expect(result.reason).toContain("rate limited");
	});

	it("should handle non-Error throws gracefully", async () => {
		generateObjectMock.mockRejectedValueOnce("network gone");
		const result = await validateGroundTruth("city", "Paris", "Lyon");
		expect(result.verdict).toBe("unclear");
		expect(result.reason).toContain("network gone");
	});

	it("should truncate very long error messages to 200 chars", async () => {
		const longError = "x".repeat(500);
		generateObjectMock.mockRejectedValueOnce(new Error(longError));
		const result = await validateGroundTruth("city", "a", "b");
		expect(result.reason.length).toBeLessThanOrEqual(200);
	});
});

describe("validateAllGroundTruth", () => {
	beforeEach(() => {
		generateObjectMock.mockReset();
		vi.spyOn(console, "error").mockImplementation(() => {});
	});

	it("should validate every input and preserve order", async () => {
		generateObjectMock.mockImplementation(async ({ prompt }) => {
			const verdict = prompt.includes("Paris") ? "different" : "similar";
			return { object: { verdict, reason: "test" } };
		});

		const inputs = [
			{ field: "city" as const, candidate: "Köln", truth: "Cologne" },
			{ field: "city" as const, candidate: "Paris", truth: "Lyon" },
			{ field: "city" as const, candidate: "NYC", truth: "New York" },
		];

		const results = await validateAllGroundTruth(inputs, { delayMs: 0 });
		expect(results).toHaveLength(3);
		expect(results[0].candidate).toBe("Köln");
		expect(results[0].result.verdict).toBe("similar");
		expect(results[1].candidate).toBe("Paris");
		expect(results[1].result.verdict).toBe("different");
		expect(results[2].candidate).toBe("NYC");
		expect(results[2].result.verdict).toBe("similar");
	});

	it("should report progress via onProgress callback", async () => {
		generateObjectMock.mockResolvedValue({
			object: { verdict: "similar", reason: "ok" },
		});

		const progress: Array<[number, number]> = [];
		const inputs = [
			{ field: "city" as const, candidate: "a", truth: "a1" },
			{ field: "city" as const, candidate: "b", truth: "b1" },
			{ field: "city" as const, candidate: "c", truth: "c1" },
		];

		await validateAllGroundTruth(inputs, {
			delayMs: 0,
			onProgress: (done, total) => progress.push([done, total]),
		});

		expect(progress).toHaveLength(3);
		expect(progress[2]).toEqual([3, 3]);
	});

	it("should respect concurrency limit", async () => {
		let inFlight = 0;
		let maxInFlight = 0;
		generateObjectMock.mockImplementation(async () => {
			inFlight++;
			maxInFlight = Math.max(maxInFlight, inFlight);
			await new Promise((resolve) => setTimeout(resolve, 5));
			inFlight--;
			return { object: { verdict: "similar", reason: "ok" } };
		});

		const inputs = Array.from({ length: 10 }, (_, i) => ({
			field: "city" as const,
			candidate: `c${i}`,
			truth: `t${i}`,
		}));

		await validateAllGroundTruth(inputs, { concurrency: 3, delayMs: 0 });
		expect(maxInFlight).toBeLessThanOrEqual(3);
	});

	it("should pace requests with delayMs", async () => {
		generateObjectMock.mockResolvedValue({
			object: { verdict: "similar", reason: "ok" },
		});

		const inputs = [
			{ field: "city" as const, candidate: "a", truth: "a1" },
			{ field: "city" as const, candidate: "b", truth: "b1" },
			{ field: "city" as const, candidate: "c", truth: "c1" },
		];

		const start = Date.now();
		await validateAllGroundTruth(inputs, { concurrency: 1, delayMs: 30 });
		const elapsed = Date.now() - start;
		expect(elapsed).toBeGreaterThanOrEqual(50);
	});

	it("should handle an empty input array", async () => {
		const results = await validateAllGroundTruth([]);
		expect(results).toEqual([]);
		expect(generateObjectMock).not.toHaveBeenCalled();
	});
});
