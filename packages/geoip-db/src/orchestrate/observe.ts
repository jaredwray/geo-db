import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { BuildOptions } from "./inputs.js";

/** Sample logical scratch bytes without following symlinks or counting installed bundles twice. */
export function scratchBytes(path: string): number {
	try {
		const info = lstatSync(path);
		if (info.isSymbolicLink()) return 0;
		if (!info.isDirectory()) return info.size;
		return readdirSync(path).reduce(
			(sum, name) => sum + scratchBytes(join(path, name)),
			0,
		);
	} catch (error) {
		if ((error as NodeJS.ErrnoException | null | undefined)?.code === "ENOENT")
			return 0;
		throw error;
	}
}

/** Linux process-tree RSS includes the supervisor, stage child, and Go exporter. */
export function processTreeRss(pid: number): number {
	try {
		const status = readFileSync(`/proc/${pid}/status`, "utf8");
		const children = readFileSync(
			`/proc/${pid}/task/${pid}/children`,
			"utf8",
		).trim();
		const own = Number(status.match(/^VmRSS:\s+(\d+) kB$/m)?.[1] ?? 0) * 1024;
		return (
			own +
			(children
				? children
						.split(/\s+/)
						.reduce((sum, child) => sum + processTreeRss(Number(child)), 0)
				: 0)
		);
	} catch (error) {
		if ((error as NodeJS.ErrnoException | null | undefined)?.code === "ENOENT")
			return 0;
		throw error;
	}
}

/** Heavy synchronous stages run in children so the sampling timer can keep running. */
export class BuildObserver {
	private readonly started = performance.now();
	private readonly timer: ReturnType<typeof setInterval>;
	private peakRssBytes = 0;
	private peakScratchBytes = 0;
	private samples = 0;
	private failed = false;
	constructor(
		private readonly directory: string,
		private readonly budgets: BuildOptions["budgets"],
	) {
		this.sample();
		this.timer = setInterval(() => this.sample(), 250);
	}
	private sample() {
		try {
			const rss = processTreeRss(process.pid);
			if (rss === 0) throw new Error("Missing supervisor RSS");
			this.peakRssBytes = Math.max(this.peakRssBytes, rss);
			this.peakScratchBytes = Math.max(
				this.peakScratchBytes,
				scratchBytes(this.directory),
			);
			this.samples++;
		} catch {
			this.failed = true;
		}
	}
	snapshot() {
		this.sample();
		if (this.failed) throw new Error("Build resource observation failed");
		const durationMs = Math.max(1, Math.ceil(performance.now() - this.started));
		const exceeded = (
			[
				["duration", durationMs, this.budgets.maxDurationMs, "ms"],
				["memory", this.peakRssBytes, this.budgets.maxRssBytes, "bytes"],
				[
					"scratch",
					this.peakScratchBytes,
					this.budgets.maxScratchBytes,
					"bytes",
				],
			] as const
		)
			.filter(([, used, limit]) => used > limit)
			.map(
				([name, used, limit, unit]) => `${name} ${used} of ${limit} ${unit}`,
			);
		if (exceeded.length > 0)
			throw new Error(
				`Build exceeded its execution budget: ${exceeded.join(", ")}`,
			);
		return {
			durationMs,
			peakRssBytes: this.peakRssBytes,
			peakScratchBytes: this.peakScratchBytes,
			samples: this.samples,
			sampleIntervalMs: 250,
		};
	}
	close() {
		clearInterval(this.timer);
	}
}
