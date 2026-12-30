import { randomUUID } from "node:crypto";
import {
	accessSync,
	constants,
	linkSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { type ReviewJudgment, reviewJudgmentSchema } from "@geo-db/contracts";
import { sha256 } from "./packet.js";

type Request = { provider: string; model: string; inputSha256: string };
const code = (error: unknown) =>
	(error as NodeJS.ErrnoException | null | undefined)?.code;

/**
 * Answered judgments, one file per reviewer request, keyed by provider,
 * model and the complete model input. A later run reuses them instead of
 * paying again, so an interrupted run resumes where it stopped, and a replay
 * rebuilds a report from them without any call. Failures are not archived,
 * so the next run retries them.
 */
export class JudgmentArchive {
	constructor(private readonly directory: string) {}

	/** Create the archive and check that it can be written, before any paid call. */
	prepare() {
		mkdirSync(this.directory, { recursive: true, mode: 0o700 });
		accessSync(this.directory, constants.R_OK | constants.W_OK);
	}

	read(request: Request): ReviewJudgment | undefined {
		let text: string;
		try {
			text = readFileSync(this.path(request), "utf8");
		} catch (error) {
			if (code(error) === "ENOENT") return undefined;
			throw error;
		}
		return this.check(text, request);
	}

	/**
	 * Archive a judgment unless one is already archived for its request, and
	 * return the archived judgment. The first answer stands, so a replay
	 * reproduces every run, including one that answered the same request in
	 * parallel.
	 */
	write(judgment: ReviewJudgment): ReviewJudgment {
		this.prepare();
		const path = this.path(judgment);
		// Written in full under a unique name, then linked into place, which
		// fails rather than replace an archived answer.
		const partial = `${path}.${randomUUID()}.partial`;
		writeFileSync(partial, `${JSON.stringify(judgment)}\n`, {
			flag: "wx",
			mode: 0o600,
		});
		try {
			linkSync(partial, path);
			return judgment;
		} catch (error) {
			if (code(error) !== "EEXIST") throw error;
			return this.check(readFileSync(path, "utf8"), judgment);
		} finally {
			rmSync(partial, { force: true });
		}
	}

	private check(text: string, request: Request) {
		const judgment = reviewJudgmentSchema.parse(JSON.parse(text));
		if (
			judgment.provider !== request.provider ||
			judgment.model !== request.model ||
			judgment.inputSha256 !== request.inputSha256
		)
			throw new Error(
				`Archived judgment ${this.path(request)} answers a different request`,
			);
		return judgment;
	}

	private path({ provider, model, inputSha256 }: Request) {
		return join(
			this.directory,
			`${sha256(JSON.stringify([provider, model, inputSha256]))}.json`,
		);
	}
}
