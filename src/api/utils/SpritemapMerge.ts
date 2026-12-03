import { getAnimationInfo, parseAnimationJson } from "./AnimateAtlas";
import { ATLAS_SPLITTER, baseName, classify, folderOf, planJobs, splitSheet, stem, type InputFile, type Job } from "./SheetJobs";

export type MergePlan = Readonly<{
	job: Job;
	counts: number[];
	sprites: number;
	duplicates: string[];
	missing: string[];
	ignored: string[];
}>;

export class MergeError extends Error {
	readonly key: string;

	constructor(key: string) {
		super(key);
		this.key = key;
	}
}

const DEFAULT_NAME = "atlas";

export function duplicateSprites(names: readonly string[]) {
	const seen = new Set<string>();
	const repeated = new Set<string>();

	for (const name of names) {
		if (seen.has(name)) repeated.add(name);
		seen.add(name);
	}

	return [...repeated];
}

export function missingSprites(animation: string, names: readonly string[]) {
	const json = parseAnimationJson(animation);
	if (!json) return [];

	const known = new Set<string>();
	for (const name of names) {
		known.add(name);
		known.add(stem(name));
	}

	return [...getAnimationInfo(json).sprites.keys()].filter(sprite => !known.has(sprite));
}

export function planMerge(files: ReadonlyArray<InputFile>, fallbackName: string | null): MergePlan {
	const sorted = classify(files);
	if (!sorted.animations.length) throw new MergeError("MERGE_NO_ANIMATION");
	if (!sorted.described.some(item => item.splitter.splitterName === ATLAS_SPLITTER)) throw new MergeError("MERGE_NO_SPRITEMAP");

	const { jobs, skipped } = planJobs(sorted, true, DEFAULT_NAME);
	const job = jobs[0];
	const sheets = (job?.sheets ?? [])
		.filter(sheet => sheet.splitter.splitterName === ATLAS_SPLITTER)
		.sort((a, b) => a.picture.name.localeCompare(b.picture.name, undefined, { numeric: true }));

	if (!job || !sheets.length) throw new MergeError("MERGE_NO_SPRITEMAP");

	const ignored = [
		...skipped,
		...job.sheets.filter(sheet => !sheets.includes(sheet)).map(sheet => baseName(sheet.file.name)),
		...job.loose.map(picture => baseName(picture.name))
	];

	const folder = folderOf(job.animation.name);
	const name = folder ? baseName(folder) : fallbackName || DEFAULT_NAME;
	const names = sheets.map(sheet => splitSheet(sheet, 0, 0).map(frame => frame.name));
	const all = names.flat();

	return {
		job: { ...job, name, sheets, loose: [] },
		counts: names.map(list => list.length),
		sprites: all.length,
		duplicates: duplicateSprites(all),
		missing: missingSprites(job.animation.text, all),
		ignored
	};
}
