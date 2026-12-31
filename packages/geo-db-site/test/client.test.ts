import { expect, it } from "vitest";
import { startMotion } from "../src/client.js";

/** One turn of the globe takes 1000 ms here, thus 1 ms is 0.36 degrees. */
const turnMs = 1000;

/** Only the parts of the browser that the script uses. e2e/site.spec.ts uses a real browser. */
class Part extends EventTarget {
	children: Part[] = [];
	parentElement: Part | null = null;
	styles = new Map<string, string>();
	style = {
		setProperty: (name: string, value: string) => this.styles.set(name, value),
	};
	shown: { delay: number; from: Keyframe }[] = [];
	bottom = 800;
	offsetWidth = 1000;
	constructor(
		readonly name: string,
		readonly turns: { currentTime: number }[] = [],
		readonly found: Record<string, Part[]> = {},
	) {
		super();
	}
	add(...parts: Part[]) {
		this.children.push(...parts);
		for (const part of parts) part.parentElement = this;
		return this;
	}
	matches(selector: string) {
		return selector === this.name;
	}
	closest(selector: string) {
		return this.matches(selector) ? this : null;
	}
	querySelectorAll(selector: string) {
		return this.found[selector] ?? [];
	}
	querySelector(selector: string) {
		return this.querySelectorAll(selector)[0] ?? null;
	}
	getAnimations() {
		return this.turns;
	}
	setPointerCapture() {}
	getBoundingClientRect() {
		return { left: 100, top: 50, bottom: this.bottom };
	}
	animate([from]: Keyframe[], { delay }: { delay: number }) {
		this.shown.push({ delay, from: from as Keyframe });
	}
}

function open({ less = false } = {}) {
	const turn = () => ({
		currentTime: 0,
		effect: { getComputedTiming: () => ({ duration: turnMs }) },
	});
	const turns = [turn(), turn()];
	const globe = new Part(".globe");
	const stage = new Part(".stage", [], {
		".globe": [globe],
		".globe-body": [new Part(".globe-body")],
		".globe-turn, .globe-arcs span": turns.map((item) => new Part("", [item])),
	});
	const dots = [new Part("i"), new Part("i")];
	const cells = [0, 1].map((index) =>
		new Part(".cell", [], index ? { ".art-counts i": dots } : {}).add(
			new Part("h3"),
			new Part("p"),
		),
	) as [Part, Part];
	const core = new Part(".core").add(new Part("strong"));
	new Part(".cells").add(...cells);
	new Part(".pipeline").add(core);
	const pause = { checked: false };
	const document = new Part("document", [], {
		".stage": [stage],
		"#pause-motion": [pause as unknown as Part],
		".section-heading, .release-summary, .section .cell, .nodes, .core, .start":
			[...cells, core],
	});
	const frames: ((now: number) => void)[] = [];
	const observed = new Set<Part>();
	let look: (entries: { target: Part; isIntersecting: boolean }[]) => void =
		() => {};
	let now = 0;
	const view = Object.assign(new EventTarget(), {
		document,
		scrollY: 0,
		performance: { now: () => now },
		matchMedia: () => ({ matches: less }),
		requestAnimationFrame: (frame: (now: number) => void) => frames.push(frame),
		IntersectionObserver: class {
			constructor(callback: typeof look) {
				look = callback;
			}
			observe = (part: Part) => observed.add(part);
			unobserve = (part: Part) => observed.delete(part);
		},
	});
	startMotion(view as unknown as Parameters<typeof startMotion>[0]);
	return {
		cells,
		core,
		document,
		dots,
		frames,
		globe,
		observed,
		pause,
		stage,
		look: (target: Part, isIntersecting = true) =>
			look([{ target, isIntersecting }]),
		angle: () => {
			expect(turns[0]?.currentTime).toBe(turns[1]?.currentTime);
			return ((turns[0]?.currentTime as number) / turnMs) * 360;
		},
		/** Show frames until no more come, or until the number of frames. */
		run: (count = 1000) => {
			for (let index = 0; index < count && frames.length; index++) {
				now += 16;
				frames.shift()?.(now);
			}
		},
		point: (type: string, x: number, y = 0, time = 0, more = {}) =>
			stage.dispatchEvent(
				Object.defineProperties(new Event(type), {
					pointerId: { value: 1 },
					button: { value: 0 },
					clientX: { value: x },
					clientY: { value: y },
					timeStamp: { value: time },
					...Object.fromEntries(
						Object.entries(more).map(([key, value]) => [key, { value }]),
					),
				}),
			),
		scroll: (y: number) => {
			view.scrollY = y;
			view.dispatchEvent(new Event("scroll"));
		},
	};
}

it("turns with the hand, keeps some speed, and then stops", () => {
	const page = open();
	page.point("pointerdown", 0);
	page.point("pointermove", 100, 0, 16);
	page.run(1);
	// The globe is 1000 pixels wide. Its center moves with the hand.
	expect(page.angle()).toBeCloseTo((100 / 500) * (180 / Math.PI), 5);
	const held = page.angle();
	page.point("pointerup", 100, 0, 20);
	page.run();
	expect(page.angle()).toBeGreaterThan(held + 5);
	expect(page.angle()).toBeLessThan(held + 130);
	expect(page.frames).toHaveLength(0);
});

it("stays in the position where the hand stopped", () => {
	const page = open();
	page.point("pointerdown", 0);
	page.point("pointermove", -100, 0, 16);
	page.run(1);
	// To the left of zero, the angle starts again from 360.
	const held = page.angle();
	expect(held).toBeGreaterThan(300);
	page.point("pointerup", -100, 0, 500);
	page.run();
	expect(page.angle()).toBeCloseTo(held, 5);
});

it("tips to a limit, and ignores a different finger or button", () => {
	const page = open();
	page.point("pointerdown", 0, 0, 0, { button: 2 });
	page.point("pointermove", 100, 0, 16);
	expect(page.frames).toHaveLength(0);
	page.point("pointerdown", 0);
	page.point("pointermove", 500, 0, 16, { pointerId: 2 });
	page.point("pointerup", 500, 0, 16, { pointerId: 2 });
	expect(page.globe.styles.size).toBe(0);
	page.point("pointermove", 0, -5000, 32);
	expect(page.globe.styles.get("--tilt")).toBe("28.0deg");
	page.run(1);
	expect(page.angle()).toBe(0);
});

it("turns faster with a scroll while the globe is in view", () => {
	const page = open();
	page.scroll(200);
	page.scroll(300);
	page.run();
	const turned = page.angle();
	expect(turned).toBeGreaterThan(5);
	page.stage.bottom = -1;
	page.scroll(900);
	expect(page.frames).toHaveLength(0);
});

it.each([
	["the system setting", { less: true }],
	["the pause control", { less: false }],
])("adds no motion of its own after %s", (_, { less }) => {
	const page = open({ less });
	page.pause.checked = !less;
	page.scroll(400);
	page.look(page.cells[1]);
	expect(page.frames).toHaveLength(0);
	expect(
		[...page.cells[1].children, ...page.dots].flatMap((p) => p.shown),
	).toEqual([]);
	// A visitor can still turn the globe, but it does not continue.
	page.point("pointerdown", 0);
	page.point("pointermove", 100, 0, 16);
	page.run(1);
	const held = page.angle();
	expect(held).toBeGreaterThan(5);
	page.point("pointerup", 100, 0, 17);
	page.run();
	expect(page.angle()).toBeCloseTo(held, 5);
});

it("shows each group one time, and its parts one after the other", () => {
	const page = open();
	const [first, second] = page.cells;
	page.look(second, false);
	expect(page.observed.has(second)).toBe(true);
	for (const group of [first, second, page.core]) page.look(group);
	expect(page.observed.size).toBe(0);
	const delays = (part: Part) =>
		part.children.map((child) => child.shown.map(({ delay }) => delay));
	expect(delays(first)).toEqual([[0], [60]]);
	expect(delays(second)).toEqual([[90], [150]]);
	expect(page.dots.map((dot) => dot.shown.length)).toEqual([1, 1]);
	expect(page.core.shown).toHaveLength(1);
});

it("puts the light of a cell at the pointer", () => {
	const page = open();
	const move = (target: Part) =>
		page.document.dispatchEvent(
			Object.defineProperties(new Event("pointermove"), {
				target: { value: target },
				clientX: { value: 130 },
				clientY: { value: 70 },
			}),
		);
	move(page.core);
	move(page.cells[0]);
	expect(Object.fromEntries(page.cells[0].styles)).toEqual({
		"--x": "30px",
		"--y": "20px",
	});
	expect(page.core.styles.size).toBe(0);
});
