import type { LatestRelease } from "@geo-db/contracts";

/** Most recent Tuesday 14:17 UTC, including the previous week before today's trigger. */
export function weeklySlot(now: Date): Date {
	const slot = new Date(now);
	slot.setUTCHours(14, 17, 0, 0);
	slot.setUTCDate(slot.getUTCDate() - ((slot.getUTCDay() + 5) % 7));
	if (slot.getTime() > now.getTime()) slot.setUTCDate(slot.getUTCDate() - 7);
	return slot;
}

export function releaseHealth(
	now: Date,
	latest: LatestRelease | null,
	weeklyRequests: number,
	publicationEnabled: boolean,
) {
	const slot = weeklySlot(now);
	const missingStart =
		now.getTime() - slot.getTime() >= 6 * 3600000 && weeklyRequests === 0;
	const publishedAge =
		latest === null ? null : now.getTime() - Date.parse(latest.publishedAt);
	const sourceAge =
		latest === null ? null : now.getTime() - Date.parse(latest.order.createdAt);
	const stale =
		publicationEnabled &&
		(publishedAge === null ||
			sourceAge === null ||
			publishedAge < 0 ||
			sourceAge < 0 ||
			Math.max(publishedAge, sourceAge) > 8 * 86400000);
	return {
		ok: !missingStart && !stale,
		checkedAt: now.toISOString(),
		weeklySlot: slot.toISOString(),
		weeklyRequests,
		missingStart,
		staleRelease: stale,
		releaseId: latest?.releaseId ?? null,
	};
}
