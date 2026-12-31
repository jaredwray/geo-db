/**
 * The motion of the home page that CSS cannot do. This is the only script of the site.
 * The page is complete without it. The build removes the types and starts `startMotion`.
 * This file has no import, because a browser reads it as one file.
 */
type View = Window & typeof globalThis;

/** The largest speed of the globe, in degrees for each second. */
const topSpeed = 240;
const limit = (value: number, size: number) =>
	Math.max(-size, Math.min(size, value));

/** A visitor can turn the globe. It then loses its speed slowly. A scroll also turns it. */
function turnGlobe(view: View, still: () => boolean) {
	const stage = view.document.querySelector(".stage") as HTMLElement;
	const globe = stage.querySelector(".globe") as HTMLElement;
	const body = stage.querySelector(".globe-body") as HTMLElement;
	// The land, the arcs, the places, and the light of each arc must show the same time.
	const turns = [
		...stage.querySelectorAll(".globe-turn, .globe-arcs span"),
	].flatMap((part) => part.getAnimations());
	const [first] = turns as [Animation];
	const duration = first.effect?.getComputedTiming().duration as number;
	const position = () => ((first.currentTime as number) / duration) * 360;
	const turnTo = (degrees: number) => {
		const time = ((((degrees % 360) + 360) % 360) / 360) * duration;
		for (const turn of turns) turn.currentTime = time;
	};

	let held: { pointer: number; x: number; y: number; time: number } | null =
		null;
	let angle = 0;
	let tilt = 0;
	let speed = 0;
	let scrolled = view.scrollY;
	let last: number | null = null;
	const step = (now: number) => {
		const seconds = Math.min(now - (last as number), 50) / 1000;
		last = now;
		if (held) turnTo(angle);
		else {
			turnTo(position() + speed * seconds);
			speed *= Math.exp(-2 * seconds);
		}
		if (held || Math.abs(speed) > 1) view.requestAnimationFrame(step);
		else last = null;
	};
	const wake = () => {
		if (last !== null) return;
		last = view.performance.now();
		view.requestAnimationFrame(step);
	};

	stage.addEventListener("pointerdown", (event) => {
		if (event.button !== 0) return;
		stage.setPointerCapture(event.pointerId);
		held = {
			pointer: event.pointerId,
			x: event.clientX,
			y: event.clientY,
			time: event.timeStamp,
		};
		angle = position();
		speed = 0;
		wake();
	});
	stage.addEventListener("pointermove", (event) => {
		if (event.pointerId !== held?.pointer) return;
		const degrees = 360 / (Math.PI * body.offsetWidth);
		const moved = (event.clientX - held.x) * degrees;
		const seconds = Math.max(event.timeStamp - held.time, 1) / 1000;
		angle += moved;
		speed = limit(speed * 0.6 + (moved / seconds) * 0.4, topSpeed);
		tilt = limit(tilt - (event.clientY - held.y) * degrees, 28);
		globe.style.setProperty("--tilt", `${tilt.toFixed(1)}deg`);
		held = {
			pointer: event.pointerId,
			x: event.clientX,
			y: event.clientY,
			time: event.timeStamp,
		};
	});
	const release = (event: PointerEvent) => {
		if (event.pointerId !== held?.pointer) return;
		// The globe stops if the hand stopped first.
		if (still() || event.timeStamp - held.time > 80) speed = 0;
		held = null;
	};
	stage.addEventListener("pointerup", release);
	stage.addEventListener("pointercancel", release);
	view.addEventListener(
		"scroll",
		() => {
			const change = view.scrollY - scrolled;
			scrolled = view.scrollY;
			if (held || still() || stage.getBoundingClientRect().bottom < 0) return;
			speed = limit(speed + change * 0.3, topSpeed / 3);
			wake();
		},
		{ passive: true },
	);
}

/** Each group of parts comes into view one after the other. */
function showGroups(view: View, still: () => boolean) {
	const groups = new Map<Element, { parts: Element[]; wait: number }>();
	for (const group of view.document.querySelectorAll(
		".section-heading, .release-summary, .section .cell, .nodes, .core, .start",
	)) {
		const column = [...(group.parentElement as Element).children].indexOf(
			group,
		);
		groups.set(group, {
			parts: group.matches(".core") ? [group] : [...group.children],
			wait: group.matches(".cell") ? column * 90 : 0,
		});
	}
	const observer = new view.IntersectionObserver((entries) => {
		for (const { isIntersecting, target } of entries) {
			if (!isIntersecting) continue;
			observer.unobserve(target);
			if (still()) continue;
			const { parts, wait } = groups.get(target) as {
				parts: Element[];
				wait: number;
			};
			const show = (part: Element, delay: number, from: Keyframe) =>
				part.animate([from, {}], {
					duration: 800,
					delay,
					easing: "cubic-bezier(0.2, 0.8, 0.2, 1)",
					fill: "backwards",
				});
			parts.forEach((part, index) => {
				show(part, wait + index * 60, {
					opacity: 0,
					transform: "translateY(36px)",
				});
			});
			target.querySelectorAll(".art-counts i").forEach((dot, index) => {
				show(dot, wait + index * 14, { transform: "scale(0)" });
			});
		}
	});
	for (const group of groups.keys()) observer.observe(group);
}

/** A light goes with the pointer. site.css draws it at `--x` and `--y`. */
function lightCells(view: View) {
	view.document.addEventListener(
		"pointermove",
		(event) => {
			const cell = (event.target as Element).closest<HTMLElement>(".cell");
			if (!cell) return;
			const box = cell.getBoundingClientRect();
			cell.style.setProperty("--x", `${event.clientX - box.left}px`);
			cell.style.setProperty("--y", `${event.clientY - box.top}px`);
		},
		{ passive: true },
	);
}

export function startMotion(view: View) {
	const less = view.matchMedia("(prefers-reduced-motion: reduce)");
	const pause = view.document.querySelector(
		"#pause-motion",
	) as HTMLInputElement;
	const still = () => less.matches || pause.checked;
	turnGlobe(view, still);
	showGroups(view, still);
	lightCells(view);
}
