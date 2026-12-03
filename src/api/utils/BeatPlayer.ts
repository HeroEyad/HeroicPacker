export type BeatAnimation = Readonly<{
	frames: number;
	fps: number;
	loop: boolean;
}>;

export type BeatOptions = Readonly<{
	bpm: number;
	danceEvery: number;
	holdSteps: number;
	missHoldScale: number;
}>;

export type BeatFrame = Readonly<{
	anim: string | null;
	frame: number;
	beat: number;
}>;

export const BEAT_DIRECTIONS = ["LEFT", "DOWN", "UP", "RIGHT"] as const;

const MAX_CATCH_UP = 8;

export class BeatPlayer {
	private readonly animations: ReadonlyMap<string, BeatAnimation>;
	private options: BeatOptions;
	private origin = 0;
	private lastBeat = -1;
	private current: string | null = null;
	private startedAt = 0;
	private singing = false;
	private missing = false;
	private lastHit = 0;
	private danced = false;
	private readonly held = new Set<number>();

	constructor(animations: ReadonlyMap<string, BeatAnimation>, options: BeatOptions) {
		this.animations = animations;
		this.options = options;
	}

	static canDance(animations: ReadonlyMap<string, BeatAnimation>) {
		return animations.has("idle") || (animations.has("danceLeft") && animations.has("danceRight"));
	}

	setOptions(options: BeatOptions, now: number) {
		const beat = Math.max(0, this.lastBeat);
		this.options = options;
		this.origin = now - beat * this.beatLength();
	}

	start(now: number) {
		this.origin = now;
		this.lastBeat = -1;
		this.current = null;
		this.singing = false;
		this.held.clear();
	}

	press(direction: number, miss: boolean, now: number) {
		const side = BEAT_DIRECTIONS[direction];
		if (!side) return;

		const missName = "sing" + side + "miss";
		const name = miss && this.animations.has(missName) ? missName : "sing" + side;
		if (!this.animations.has(name)) return;

		this.held.add(direction);
		this.play(name, now, true);
		this.singing = true;
		this.missing = name === missName;
		this.lastHit = now;
	}

	release(direction: number, now: number) {
		if (!this.held.delete(direction)) return;
		this.lastHit = now;
	}

	frame(now: number): BeatFrame {
		const beatLength = this.beatLength();
		const beat = Math.floor((now - this.origin) / beatLength);

		if (beat - this.lastBeat > MAX_CATCH_UP) this.lastBeat = beat - 1;
		while (this.lastBeat < beat) {
			this.lastBeat++;
			if (!this.singing && this.lastBeat % this.options.danceEvery === 0) this.dance(now);
		}

		if (this.singing && !this.held.size) {
			const hold = this.options.holdSteps * (beatLength / 4) * (this.missing ? this.options.missHoldScale : 1);
			if (now - this.lastHit >= hold) {
				this.singing = false;
				this.dance(now);
			}
		}

		if (this.current === null) this.dance(now);

		return { anim: this.current, frame: this.frameIndex(now), beat: this.lastBeat };
	}

	private beatLength() {
		return 60000 / Math.max(1, this.options.bpm);
	}

	private dance(now: number) {
		if (this.animations.has("danceLeft") && this.animations.has("danceRight")) {
			this.danced = !this.danced;
			this.play(this.danced ? "danceRight" : "danceLeft", now, false);
		}
		else if (this.animations.has("idle")) {
			this.play("idle", now, false);
		}
	}

	private play(name: string, now: number, force: boolean) {
		if (!force && name === this.current && !this.finished(now)) return;

		this.current = name;
		this.startedAt = now;
	}

	private finished(now: number) {
		const animation = this.current === null ? undefined : this.animations.get(this.current);
		if (!animation || animation.loop) return false;

		return (now - this.startedAt) * animation.fps / 1000 >= animation.frames;
	}

	private frameIndex(now: number) {
		const animation = this.current === null ? undefined : this.animations.get(this.current);
		if (!animation || animation.frames < 1) return 0;

		const index = Math.floor(Math.max(0, now - this.startedAt) * animation.fps / 1000);
		return animation.loop ? index % animation.frames : Math.min(index, animation.frames - 1);
	}
}
