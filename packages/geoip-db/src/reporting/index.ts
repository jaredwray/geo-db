/** Public-metadata consumers share the same verification and presentation boundary. */
export { type ReleaseReader, releasePinSchema } from "../publish/bundle.js";
export { HttpReleaseReader } from "../publish/http.js";
export { escapeHtml } from "../validate/quality/render.js";
export { type PublicReport, readPublicReport } from "./read.js";
export {
	type ArchivedRelease,
	accuracyMeasured,
	accuracyNotMeasured,
	archivedRelease,
	fileSize,
	releaseDate,
	renderReleasePage,
	renderReportIndex,
	reportPath,
	reportStyle,
} from "./render.js";
