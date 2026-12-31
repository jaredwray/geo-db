/** The builder writes this version. Schema 3 adds the postal code and the time zone. */
export const sqliteSchemaVersion = "3";

/** A published release with one of these versions can be a baseline or a download. */
export type ReadableSchemaVersion = "2" | typeof sqliteSchemaVersion;

export function isReadableSchema(
	version: unknown,
): version is ReadableSchemaVersion {
	return version === "2" || version === sqliteSchemaVersion;
}
