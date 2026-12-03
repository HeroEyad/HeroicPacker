import * as FileSaver from 'file-saver';
import { encodeGif } from 'api/utils/GifEncoder';

export type ExportBounds = Readonly<{
	left: number;
	top: number;
	right: number;
	bottom: number;
}>;

export type ExportFrame = Readonly<{
	draw: (ctx: CanvasRenderingContext2D, x: number, y: number) => void;
	delay: number;
}>;

export type ExportRequest = Readonly<{
	name: string;
	frames: readonly ExportFrame[];
	bounds: ExportBounds;
	background: string | null;
	pixel: boolean;
}>;

const MARGIN = 4;
const MAX_SIDE = 4096;
const VIDEO_TYPES = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm", "video/mp4"];

export class AnimationExportError extends Error {}

function prepareCanvas(request: ExportRequest) {
	const { bounds } = request;
	const width = Math.ceil(bounds.right - bounds.left) + MARGIN * 2;
	const height = Math.ceil(bounds.bottom - bounds.top) + MARGIN * 2;
	if (width < 1 || height < 1 || width > MAX_SIDE || height > MAX_SIDE) throw new AnimationExportError(width + "x" + height);

	const canvas = document.createElement("canvas");
	canvas.width = width;
	canvas.height = height;

	const ctx = canvas.getContext("2d", { willReadFrequently: true });
	if (!ctx) throw new AnimationExportError("no 2d context");

	const x = MARGIN - Math.floor(bounds.left);
	const y = MARGIN - Math.floor(bounds.top);

	const render = (frame: ExportFrame, background: string | null) => {
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.globalAlpha = 1;
		ctx.clearRect(0, 0, width, height);
		if (background) {
			ctx.fillStyle = background;
			ctx.fillRect(0, 0, width, height);
		}

		ctx.imageSmoothingEnabled = !request.pixel;
		frame.draw(ctx, x, y);
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.globalAlpha = 1;
	};

	return { canvas, ctx, width, height, render } as const;
}

const nextTask = () => new Promise<void>(resolve => setTimeout(resolve, 0));

export async function saveGif(request: ExportRequest) {
	if (!request.frames.length) throw new AnimationExportError("no frames");

	const { ctx, width, height, render } = prepareCanvas(request);
	const frames = [];

	for (const frame of request.frames) {
		render(frame, request.background);
		frames.push({ pixels: ctx.getImageData(0, 0, width, height).data, delay: frame.delay });
		await nextTask();
	}

	const bytes = encodeGif(width, height, frames, { transparent: request.background === null });
	FileSaver.saveAs(new Blob([bytes], { type: "image/gif" }), request.name + ".gif");
}

export function videoType() {
	if (typeof MediaRecorder === "undefined" || typeof HTMLCanvasElement.prototype.captureStream !== "function") return null;
	return VIDEO_TYPES.find(type => MediaRecorder.isTypeSupported(type)) ?? null;
}

export async function saveVideo(request: ExportRequest) {
	const type = videoType();
	if (!type) throw new AnimationExportError("no video support");
	if (!request.frames.length) throw new AnimationExportError("no frames");

	const { canvas, render } = prepareCanvas(request);
	const background = request.background ?? "#ffffff";
	const stream = canvas.captureStream(0);
	const track = stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack;
	const recorder = new MediaRecorder(stream, { mimeType: type });
	const chunks: Blob[] = [];

	recorder.ondataavailable = e => {
		if (e.data.size) chunks.push(e.data);
	};

	const stopped = new Promise<void>(resolve => {
		recorder.onstop = () => resolve();
	});

	render(request.frames[0], background);
	recorder.start();

	let due = performance.now();
	for (const frame of request.frames) {
		render(frame, background);
		track.requestFrame();

		due += frame.delay;
		await new Promise(resolve => setTimeout(resolve, Math.max(0, due - performance.now())));
	}

	recorder.stop();
	await stopped;
	stream.getTracks().forEach(item => item.stop());

	const extension = type.startsWith("video/mp4") ? "mp4" : "webm";
	FileSaver.saveAs(new Blob(chunks, { type: type.split(";")[0] }), request.name + "." + extension);
}
