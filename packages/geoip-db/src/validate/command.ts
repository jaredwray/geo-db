import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
	buildReport,
	determineVerdict,
	formatDisagreementsCsv,
	formatReport,
	type ValidationReport,
} from "./report.js";

export interface ValidationPaths {
	customDbPath: string;
	maxmindPath: string;
}

/** Always persist machine-readable results and make failed checks fail the CLI. */
export async function runValidationCommand(options: {
	/** Update paths as each input resolves so failed reports retain known inputs. */
	run: (paths: ValidationPaths) => Promise<ValidationReport>;
	output: string;
	customDbPath: string;
	maxmindPath: string;
	log: (message: string) => void;
}): Promise<0 | 1> {
	const paths: ValidationPaths = {
		customDbPath: options.customDbPath,
		maxmindPath: options.maxmindPath,
	};
	let report: ValidationReport;
	try {
		report = await options.run(paths);
	} catch (error) {
		options.log(
			`Validation failed: ${error instanceof Error ? error.message : String(error)}`,
		);
		report = buildReport([], paths.customDbPath, paths.maxmindPath);
	}
	// AI annotations and a caller-supplied verdict cannot turn failed checks into a pass.
	report.verdict = determineVerdict(report.fieldStats, report.coverage);
	const output = path.resolve(
		options.output || "reports/validation-report.json",
	);
	const jsonPath = output.endsWith(".csv")
		? `${output.slice(0, -4)}.json`
		: output;
	try {
		mkdirSync(path.dirname(jsonPath), { recursive: true });
		writeFileSync(jsonPath, JSON.stringify(report, null, 2));
		options.log(formatReport(report));
		options.log(`JSON report written to: ${jsonPath}`);
		if (output.endsWith(".csv")) {
			writeFileSync(output, formatDisagreementsCsv(report));
			options.log(`CSV report written to: ${output}`);
		}
	} catch (error) {
		options.log(
			`Unable to write validation report: ${error instanceof Error ? error.message : String(error)}`,
		);
		return 1;
	}
	return report.verdict === "PASS" ? 0 : 1;
}
