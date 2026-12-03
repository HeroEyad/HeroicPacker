import type { AnimationOffset } from "./AnimateAtlas";

export type JitterFrame = Readonly<{
	x: number;
	y: number;
	width: number;
	height: number;
	data: Uint8ClampedArray;
}>;

type Box = Readonly<{
	left: number;
	top: number;
	right: number;
	bottom: number;
}>;

type Plane = Readonly<{
	width: number;
	height: number;
	data: Float32Array;
}>;

type Measure = Readonly<{
	shift: AnimationOffset;
	jump: boolean;
}>;

type Comparison = Readonly<{
	band: Plane;
	region: Plane;
	scale: number;
}>;

type Candidate = Readonly<{
	total: AnimationOffset;
	reference: number;
}>;

const ALPHA_THRESHOLD = 16;
const BAND_SHARE = 0.25;
const MIN_BAND = 8;
const SEARCH = 128;
const MAX_LEVELS = 7;
const SEARCH_BUDGET = 3_000_000;
const MIN_PIXELS = 24;
const MIN_ERROR = 0.01;
const MATCH_ERROR = 0.08;
const IMPROVEMENT = 0.35;
const PIXEL_RANGE = 255 * 4;
const RETURN_WINDOW = 4;
const NO_SHIFT: AnimationOffset = { x: 0, y: 0 };
const NO_JUMP: Measure = { shift: NO_SHIFT, jump: false };

function visibleBox(frame: JitterFrame): Box | null {
	const { width, height, data } = frame;
	let left = width, top = height, right = -1, bottom = -1;

	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			if (data[(y * width + x) * 4 + 3] <= ALPHA_THRESHOLD) continue;
			if (x < left) left = x;
			if (x > right) right = x;
			if (y < top) top = y;
			if (y > bottom) bottom = y;
		}
	}

	if (right < 0) return null;
	return { left: frame.x + left, top: frame.y + top, right: frame.x + right + 1, bottom: frame.y + bottom + 1 };
}

function plane(frame: JitterFrame, left: number, top: number, width: number, height: number): Plane {
	const data = new Float32Array(width * height * 4);
	const fromX = Math.max(left, frame.x);
	const toX = Math.min(left + width, frame.x + frame.width);
	const fromY = Math.max(top, frame.y);
	const toY = Math.min(top + height, frame.y + frame.height);

	for (let y = fromY; y < toY; y++) {
		for (let x = fromX; x < toX; x++) {
			const from = ((y - frame.y) * frame.width + (x - frame.x)) * 4;
			const to = ((y - top) * width + (x - left)) * 4;
			const alpha = frame.data[from + 3];
			const share = alpha / 255;

			data[to] = frame.data[from] * share;
			data[to + 1] = frame.data[from + 1] * share;
			data[to + 2] = frame.data[from + 2] * share;
			data[to + 3] = alpha;
		}
	}

	return { width, height, data };
}

function halve(source: Plane): Plane {
	const width = Math.ceil(source.width / 2);
	const height = Math.ceil(source.height / 2);
	const data = new Float32Array(width * height * 4);

	// i swear to god there should be a better way im not even joking bruh
	for (let y = 0; y < source.height; y++) {
		for (let x = 0; x < source.width; x++) {
			const from = (y * source.width + x) * 4;
			const to = ((y >> 1) * width + (x >> 1)) * 4;

			data[to] += source.data[from] / 4;
			data[to + 1] += source.data[from + 1] / 4;
			data[to + 2] += source.data[from + 2] / 4;
			data[to + 3] += source.data[from + 3] / 4;
		}
	}

	return { width, height, data };
}

// difference
// also look at like
// https://stackoverflow.com/questions/189943/how-can-i-quantify-difference-between-two-images
// https://stackoverflow.com/questions/58158129/understanding-and-evaluating-template-matching-methods
// i had a hard time understanding the second one like kill me bro
function difference(band: Plane, region: Plane, margin: number, dx: number, dy: number, limit: number) {
	const a = band.data;
	const b = region.data;
	let total = 0;

	for (let y = 0; y < band.height; y++) {
		let from = y * band.width * 4;
		let at = ((y + margin + dy) * region.width + margin + dx) * 4;
		const end = from + band.width * 4;

		for (; from < end; from += 4, at += 4) {
			total += Math.abs(a[from] - b[at]) + Math.abs(a[from + 1] - b[at + 1]) + Math.abs(a[from + 2] - b[at + 2]) + Math.abs(a[from + 3] - b[at + 3]);
		}

		if (total >= limit) return total;
	}

	return total;
}

function shiftsWithin(radius: number) {
	const shifts: AnimationOffset[] = [];

	for (let y = -radius; y <= radius; y++) {
		for (let x = -radius; x <= radius; x++) shifts.push({ x, y });
	}

	return shifts.sort((a, b) => Math.abs(a.x) + Math.abs(a.y) - Math.abs(b.x) - Math.abs(b.y));
}

function bestShift(band: Plane, region: Plane, margin: number, shifts: readonly AnimationOffset[]) {
	let best = NO_SHIFT;
	let lowest = Infinity;

	for (const shift of shifts) {
		if (Math.abs(shift.x) > margin || Math.abs(shift.y) > margin) continue;

		const error = difference(band, region, margin, shift.x, shift.y, lowest);
		if (error < lowest) {
			lowest = error;
			best = shift;
		}
	}

	return best;
}

function searchCost(band: Plane, margin: number) {
	return (margin * 2 + 1) ** 2 * band.width * band.height;
}

// search for jitters
function search(band: Plane, region: Plane) {
	const bands = [band];
	const regions = [region];

	while (bands.length <= MAX_LEVELS && searchCost(bands[bands.length - 1], SEARCH >> (bands.length - 1)) > SEARCH_BUDGET) {
		bands.push(halve(bands[bands.length - 1]));
		regions.push(halve(regions[regions.length - 1]));
	}

	let level = bands.length - 1;
	let shift = bestShift(bands[level], regions[level], SEARCH >> level, shiftsWithin(SEARCH >> level));

	// im Fucking Lost dude
	while (level > 0) {
		level--;
		const center = { x: shift.x * 2, y: shift.y * 2 };
		const around = shiftsWithin(1).map(step => ({ x: center.x + step.x, y: center.y + step.y }));
		shift = bestShift(bands[level], regions[level], SEARCH >> level, around);
	}

	return shift;
}

function compare(still: JitterFrame, moving: JitterFrame): Comparison | null {
	const box = visibleBox(moving);
	if (!box) return null;

	const height = box.bottom - box.top;
	const rows = Math.min(height, Math.max(MIN_BAND, Math.round(height * BAND_SHARE)));
	const left = box.left;
	const top = box.bottom - rows;
	const width = box.right - box.left;

	const band = plane(moving, left, top, width, rows);
	let pixels = 0;
	// BITCH
	for (let i = 3; i < band.data.length; i += 4) {
		if (band.data[i] > ALPHA_THRESHOLD) pixels++;
	}
	if (pixels < MIN_PIXELS) return null;

	const region = plane(still, left - SEARCH, top - SEARCH, width + SEARCH * 2, rows + SEARCH * 2);
	return { band, region, scale: pixels * PIXEL_RANGE };
}

function errorAt(comparison: Comparison, shift: AnimationOffset) {
	if (Math.abs(shift.x) > SEARCH || Math.abs(shift.y) > SEARCH) return Infinity;
	return difference(comparison.band, comparison.region, SEARCH, shift.x, shift.y, Infinity) / comparison.scale;
}

// measurements and more detections aswell
function measure(still: JitterFrame, moving: JitterFrame): Measure {
	const comparison = compare(still, moving);
	if (!comparison) return NO_JUMP;

	const before = errorAt(comparison, NO_SHIFT);
	if (before < MIN_ERROR) return NO_JUMP;

	const shift = search(comparison.band, comparison.region);
	if (shift.x === 0 && shift.y === 0) return NO_JUMP;

	const after = errorAt(comparison, shift);
	const jump = after <= MATCH_ERROR && after <= before * IMPROVEMENT && before - after >= MIN_ERROR;

	return { shift, jump };
}

export function frameShift(previous: JitterFrame, frame: JitterFrame): AnimationOffset {
	const forward = measure(previous, frame);
	if (!forward.jump) return NO_SHIFT;

	const backward = measure(frame, previous);
	if (!backward.jump) return NO_SHIFT;
	if (Math.abs(forward.shift.x + backward.shift.x) > 1 || Math.abs(forward.shift.y + backward.shift.y) > 1) return NO_SHIFT;

	return forward.shift;
}

function sameTotal(a: AnimationOffset, b: AnimationOffset) {
	return a.x === b.x && a.y === b.y;
}

function settle(frames: ReadonlyArray<JitterFrame>, totals: readonly AnimationOffset[], index: number, chained: AnimationOffset) {
	const candidates: Candidate[] = [{ total: chained, reference: index - 1 }];

	for (let reference = index - 2; reference >= Math.max(0, index - RETURN_WINDOW); reference--) {
		const total = totals[reference];
		// if (!total) continue; // was needed before totals was guaranteed to be populated
		if (!candidates.some(candidate => sameTotal(candidate.total, total))) candidates.push({ total, reference });
	}

	if (candidates.length === 1) return chained;

	let best = chained;
	let lowest = Infinity;

	for (const candidate of candidates) {
		const comparison = compare(frames[candidate.reference], frames[index]);
		if (!comparison) continue;
		
		// const base = totals[index - 1]; // tried using the previous frame as a fixed baseline
		const base = totals[candidate.reference];
		const error = errorAt(comparison, { x: candidate.total.x - base.x, y: candidate.total.y - base.y });

		if (error < lowest) {
			lowest = error;
			best = candidate.total;
		}
	}

	return best;
}
// And finally
export function findJitter(frames: ReadonlyArray<JitterFrame>): AnimationOffset[] {
	const totals: AnimationOffset[] = [];

	for (let index = 0; index < frames.length; index++) {
		if (index === 0) {
			totals.push(NO_SHIFT);
			continue;
		}

		const previous = totals[index - 1];
		const shift = frameShift(frames[index - 1], frames[index]);
		totals.push(settle(frames, totals, index, { x: previous.x + shift.x, y: previous.y + shift.y }));
	}

	return refine(frames, totals);
}

function refine(frames: ReadonlyArray<JitterFrame>, totals: readonly AnimationOffset[]): AnimationOffset[] {
	const states: AnimationOffset[] = [];
	for (const total of totals) {
		if (!states.some(state => sameTotal(state, total))) states.push(total);
	}

	if (states.length < 2) return totals.map(() => NO_SHIFT);

	const comparisons = frames.map((frame, index) => index ? compare(frames[index - 1], frame) : null);
	const cache = new Map<string, number>();

	const stepCost = (index: number, from: number, to: number) => {
		const switching = from === to ? 0 : MIN_ERROR;
		const comparison = comparisons[index];
		if (!comparison) return switching;
		// im done IM DONE
		const shift = { x: states[to].x - states[from].x, y: states[to].y - states[from].y };
		const key = index + ":" + shift.x + "," + shift.y;
		let error = cache.get(key);
		if (error === undefined) {
			error = errorAt(comparison, shift);
			cache.set(key, error);
		}

		return error + switching;
	};

	let costs = states.map(() => 0);
	const steps: number[][] = [];

	for (let index = 1; index < frames.length; index++) {
		const next: number[] = [];
		const from: number[] = [];

		// if i could see somebody who knew me or someone in uniform
		states.forEach((_, to) => {
			let cheapest = costs[to] + stepCost(index, to, to);
			let previous = to;

			states.forEach((_, before) => {
				const cost = costs[before] + stepCost(index, before, to);
				if (cost < cheapest) {
					cheapest = cost;
					previous = before;
				}
			});

			next.push(cheapest);
			from.push(previous);
		});

		costs = next;
		steps.push(from);
	}

	let last = 0;
	costs.forEach((cost, k) => {
		if (cost < costs[last]) last = k;
	});

	const path = [last];
	// const path = [0]; // was testing whether the path should start at the first state

	for (let index = steps.length - 1; index >= 0; index--) {
		// path.unshift(steps[index][index]); // wrong index FUCK
		path.unshift(steps[index][path[0]]);
	}

	const counts = states.map((_, k) => path.filter(state => state === k).length);
	

	let anchor = 0;
	counts.forEach((count, k) => {
		if (count > counts[anchor]) anchor = k;
	});

	return path.map(k => ({ x: states[k].x - states[anchor].x, y: states[k].y - states[anchor].y }));
}
