import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const directory = resolve(import.meta.dirname, "../exporter");
const dist = resolve(directory, "../dist");
/** @type {import("node:child_process").ExecFileSyncOptions} */
const options = {
	cwd: directory,
	stdio: "inherit",
	env: { ...process.env, GOTOOLCHAIN: "local", CGO_ENABLED: "0" },
};
const version = execFileSync("go", ["version"], { encoding: "utf8" });
if (!version.startsWith("go version go1.26.12 "))
	throw new Error("MMDB exporter requires Go 1.26.12");
mkdirSync(dist, { recursive: true });
if (process.argv[2] === "test") {
	const format = execFileSync("gofmt", ["-l", "."], {
		cwd: directory,
		encoding: "utf8",
	});
	if (format.trim()) throw new Error(`Run gofmt on: ${format}`);
	execFileSync("go", ["vet", "./..."], options);
	const coverage = resolve(dist, "exporter-coverage.out");
	execFileSync(
		"go",
		["test", "-count=1", "-coverprofile", coverage, "./..."],
		options,
	);
	const uncovered = readFileSync(coverage, "utf8")
		.trim()
		.split("\n")
		.slice(1)
		.filter((line) => line.endsWith(" 0"));
	if (uncovered.length)
		throw new Error(
			`Exporter coverage is below 100%:\n${uncovered.join("\n")}`,
		);
}
execFileSync(
	"go",
	[
		"build",
		"-mod=readonly",
		"-trimpath",
		"-ldflags=-buildid=",
		"-o",
		resolve(dist, "geoip-exporter"),
		".",
	],
	options,
);
