export type GifFrame = Readonly<{
	pixels: Uint8ClampedArray;
	delay: number;
}>;

export type GifOptions = Readonly<{
	transparent: boolean;
}>;

const ALPHA_CUTOFF = 128;
const MIN_DELAY = 2;
const MAX_CODE_BITS = 12;
const HASH_SIZE = 5003;
const PACKET_SIZE = 255;
const COLOR_BITS = 5;
const COLOR_LEVELS = 1 << COLOR_BITS;
const COLOR_KEYS = COLOR_LEVELS * COLOR_LEVELS * COLOR_LEVELS;
const HISTOGRAM_SAMPLES = 4000000;

class ByteWriter {
	private buffer = new Uint8Array(1 << 16);
	length = 0;

	private reserve(count: number) {
		if (this.length + count <= this.buffer.length) return;

		let size = this.buffer.length * 2;
		while (size < this.length + count) size *= 2;

		const next = new Uint8Array(size);
		next.set(this.buffer.subarray(0, this.length));
		this.buffer = next;
	}

	byte(value: number) {
		this.reserve(1);
		this.buffer[this.length++] = value & 255;
	}

	short(value: number) {
		this.byte(value);
		this.byte(value >> 8);
	}

	bytes(values: ArrayLike<number>) {
		this.reserve(values.length);
		this.buffer.set(values, this.length);
		this.length += values.length;
	}

	text(value: string) {
		for (let i = 0; i < value.length; i++) this.byte(value.charCodeAt(i));
	}

	result() {
		return this.buffer.slice(0, this.length);
	}
}

function colorKey(r: number, g: number, b: number) {
	const shift = 8 - COLOR_BITS;
	return ((r >> shift) << (COLOR_BITS * 2)) | ((g >> shift) << COLOR_BITS) | (b >> shift);
}

function keyChannel(key: number, channel: number) {
	const value = (key >> (COLOR_BITS * (2 - channel))) & (COLOR_LEVELS - 1);
	return (value << (8 - COLOR_BITS)) | (value >> (2 * COLOR_BITS - 8));
}

type ColorBox = {
	keys: number[];
	count: number;
};

function boxRange(box: ColorBox, channel: number) {
	let min = 255, max = 0;
	for (const key of box.keys) {
		const value = keyChannel(key, channel);
		if (value < min) min = value;
		if (value > max) max = value;
	}
	return max - min;
}

function buildPalette(histogram: Uint32Array, maxColors: number) {
	const keys: number[] = [];
	let total = 0;
	for (let key = 0; key < COLOR_KEYS; key++) {
		if (!histogram[key]) continue;
		keys.push(key);
		total += histogram[key];
	}

	const boxes: ColorBox[] = keys.length ? [{ keys, count: total }] : [];

	while (boxes.length < maxColors) {
		let best = -1, bestScore = 0, bestChannel = 0;

		boxes.forEach((box, index) => {
			if (box.keys.length < 2) return;

			for (let channel = 0; channel < 3; channel++) {
				const score = boxRange(box, channel) * Math.sqrt(box.count);
				if (score > bestScore) {
					bestScore = score;
					best = index;
					bestChannel = channel;
				}
			}
		});

		if (best < 0) break;

		const box = boxes[best];
		box.keys.sort((a, b) => keyChannel(a, bestChannel) - keyChannel(b, bestChannel));

		let seen = 0;
		let split = 1;
		for (let i = 0; i < box.keys.length - 1; i++) {
			seen += histogram[box.keys[i]];
			split = i + 1;
			if (seen * 2 >= box.count) break;
		}

		const low = box.keys.slice(0, split);
		const high = box.keys.slice(split);
		const lowCount = low.reduce((sum, key) => sum + histogram[key], 0);

		boxes.splice(best, 1, { keys: low, count: lowCount }, { keys: high, count: box.count - lowCount });
	}

	return boxes.map(box => {
		let r = 0, g = 0, b = 0;
		for (const key of box.keys) {
			const weight = histogram[key];
			r += keyChannel(key, 0) * weight;
			g += keyChannel(key, 1) * weight;
			b += keyChannel(key, 2) * weight;
		}
		return [Math.round(r / box.count), Math.round(g / box.count), Math.round(b / box.count)] as const;
	});
}

class ColorMap {
	private readonly lookup = new Int16Array(COLOR_KEYS).fill(-1);

	constructor(private readonly palette: ReadonlyArray<readonly [number, number, number]>) {}

	index(key: number) {
		const known = this.lookup[key];
		if (known >= 0) return known;

		const r = keyChannel(key, 0), g = keyChannel(key, 1), b = keyChannel(key, 2);
		let best = 0, bestDistance = Infinity;

		this.palette.forEach(([pr, pg, pb], index) => {
			const distance = (pr - r) * (pr - r) + (pg - g) * (pg - g) + (pb - b) * (pb - b);
			if (distance < bestDistance) {
				bestDistance = distance;
				best = index;
			}
		});

		this.lookup[key] = best;
		return best;
	}
}

function writeLzw(out: ByteWriter, indices: Uint8Array, minCodeSize: number) {
	const initBits = minCodeSize + 1;
	const clearCode = 1 << minCodeSize;
	const endCode = clearCode + 1;
	const maxMaxCode = 1 << MAX_CODE_BITS;
	const hashCodes = new Int32Array(HASH_SIZE);
	const hashValues = new Int32Array(HASH_SIZE);
	const packet = new Uint8Array(PACKET_SIZE);

	let bits = initBits;
	let maxCode = (1 << bits) - 1;
	let freeEntry = clearCode + 2;
	let clearFlag = false;
	let accumulator = 0;
	let accumulatorBits = 0;
	let packetLength = 0;

	const flushPacket = () => {
		if (!packetLength) return;
		out.byte(packetLength);
		out.bytes(packet.subarray(0, packetLength));
		packetLength = 0;
	};

	const writeByte = (value: number) => {
		packet[packetLength++] = value;
		if (packetLength >= PACKET_SIZE) flushPacket();
	};

	const output = (code: number) => {
		accumulator &= (1 << accumulatorBits) - 1;
		accumulator = accumulatorBits > 0 ? accumulator | (code << accumulatorBits) : code;
		accumulatorBits += bits;

		while (accumulatorBits >= 8) {
			writeByte(accumulator & 255);
			accumulator >>= 8;
			accumulatorBits -= 8;
		}

		if (freeEntry > maxCode || clearFlag) {
			if (clearFlag) {
				bits = initBits;
				maxCode = (1 << bits) - 1;
				clearFlag = false;
			}
			else {
				bits++;
				maxCode = bits === MAX_CODE_BITS ? maxMaxCode : (1 << bits) - 1;
			}
		}

		if (code === endCode) {
			while (accumulatorBits > 0) {
				writeByte(accumulator & 255);
				accumulator >>= 8;
				accumulatorBits -= 8;
			}
			flushPacket();
		}
	};

	let hashShift = 0;
	for (let code = HASH_SIZE; code < 65536; code *= 2) hashShift++;
	hashShift = 8 - hashShift;

	hashCodes.fill(-1);
	output(clearCode);

	let entry = indices.length ? indices[0] : 0;

	outer: for (let position = 1; position < indices.length; position++) {
		const pixel = indices[position];
		const code = (pixel << MAX_CODE_BITS) + entry;
		let slot = (pixel << hashShift) ^ entry;

		if (hashCodes[slot] === code) {
			entry = hashValues[slot];
			continue;
		}

		if (hashCodes[slot] >= 0) {
			const step = slot === 0 ? 1 : HASH_SIZE - slot;
			do {
				slot -= step;
				if (slot < 0) slot += HASH_SIZE;
				if (hashCodes[slot] === code) {
					entry = hashValues[slot];
					continue outer;
				}
			} while (hashCodes[slot] >= 0);
		}

		output(entry);
		entry = pixel;

		if (freeEntry < maxMaxCode) {
			hashValues[slot] = freeEntry++;
			hashCodes[slot] = code;
		}
		else {
			hashCodes.fill(-1);
			freeEntry = clearCode + 2;
			clearFlag = true;
			output(clearCode);
		}
	}

	output(entry);
	output(endCode);
	out.byte(0);
}

function histogramOf(frames: readonly GifFrame[]) {
	const histogram = new Uint32Array(COLOR_KEYS);
	const pixels = frames.reduce((sum, frame) => sum + frame.pixels.length / 4, 0);
	const step = Math.max(1, Math.floor(pixels / HISTOGRAM_SAMPLES));

	for (const frame of frames) {
		const data = frame.pixels;
		for (let i = 0; i < data.length; i += 4 * step) {
			if (data[i + 3] < ALPHA_CUTOFF) continue;
			histogram[colorKey(data[i], data[i + 1], data[i + 2])]++;
		}
	}

	return histogram;
}

export function encodeGif(width: number, height: number, frames: readonly GifFrame[], options: GifOptions): Uint8Array {
	const transparentIndex = 255;
	const palette = buildPalette(histogramOf(frames), options.transparent ? 255 : 256);
	if (!palette.length) palette.push([0, 0, 0]);

	const map = new ColorMap(palette);
	const out = new ByteWriter();

	out.text("GIF89a");
	out.short(width);
	out.short(height);
	out.byte(0xf7);
	out.byte(0);
	out.byte(0);

	for (let i = 0; i < 256; i++) {
		const color = palette[i] ?? [0, 0, 0];
		out.byte(color[0]);
		out.byte(color[1]);
		out.byte(color[2]);
	}

	out.bytes([0x21, 0xff, 0x0b]);
	out.text("NETSCAPE2.0");
	out.bytes([0x03, 0x01, 0x00, 0x00, 0x00]);

	const indices = new Uint8Array(width * height);
	let elapsed = 0;
	let written = 0;

	for (const frame of frames) {
		elapsed += frame.delay;
		const end = Math.round(elapsed / 10);
		const delay = Math.max(MIN_DELAY, end - written);
		written += delay;

		const data = frame.pixels;
		for (let i = 0, p = 0; p < indices.length; i += 4, p++) {
			indices[p] = options.transparent && data[i + 3] < ALPHA_CUTOFF ? transparentIndex : map.index(colorKey(data[i], data[i + 1], data[i + 2]));
		}

		out.bytes([0x21, 0xf9, 0x04, options.transparent ? (2 << 2) | 1 : 1 << 2]);
		out.short(delay);
		out.byte(options.transparent ? transparentIndex : 0);
		out.byte(0);

		out.byte(0x2c);
		out.short(0);
		out.short(0);
		out.short(width);
		out.short(height);
		out.byte(0);

		out.byte(8);
		writeLzw(out, indices, 8);
	}

	out.byte(0x3b);
	return out.result();
}
