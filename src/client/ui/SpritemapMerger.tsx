import * as React from 'react';

import I18 from '../locale/I18';
import APP from '../APP';
import TypedObserver from 'TypedObserver';
import { Observer, GLOBAL_EVENT } from '../Observer';
import Downloader from '../utils/Downloader';
import PackProperties from './PackProperties';
import ImagesList from './ImagesList';
import { expandInputs, optimizeJob, readJobFrames } from '../utils/BulkRepack';
import { readDropped, readPicked } from '../utils/FileInputs';
import { hasUnsavedChanges } from '../Project';
import { ATLAS_SPLITTER, baseName, type InputFile } from 'api/utils/SheetJobs';
import { MergeError, planMerge, type MergePlan } from 'api/utils/SpritemapMerge';

interface Props {}

type Outcome = Readonly<{
	text: string;
	ok: boolean;
}>;

interface State {
	inputs: InputFile[];
	plan: MergePlan | null;
	error: string | null;
	loading: boolean;
	working: boolean;
	outcome: Outcome | null;
	dragging: boolean;
}

const SPRITEMAP_DATA = /(^|\/)spritemap\d*\.json$/i;
const LIST_LIMIT = 12;

function shortList(names: readonly string[]) {
	return names.length > LIST_LIMIT ? names.slice(0, LIST_LIMIT).join(", ") + ", …" : names.join(", ");
}

function errorText(e: unknown) {
	if (e instanceof MergeError) return I18.f(e.key);
	return e instanceof Error ? e.message : String(e);
}

class SpritemapMerger extends React.Component<Props, State> {
	private readonly folderRef: React.RefObject<HTMLInputElement> = React.createRef();
	private closed = false;

	constructor(props: Props) {
		super(props);
		this.state = { inputs: [], plan: null, error: null, loading: false, working: false, outcome: null, dragging: false };
	}

	override componentDidMount = () => {
		this.closed = false;
		this.folderRef.current?.setAttribute("webkitdirectory", "");
	}

	override componentWillUnmount = () => {
		this.closed = true;
	}

	addInputs = async (added: InputFile[]) => {
		if (!added.length || this.state.working) return;
		this.setState({ loading: true, outcome: null });

		const byName = new Map<string, InputFile>();
		for (const file of [...this.state.inputs, ...added]) byName.set(file.name, file);
		const inputs = [...byName.values()];

		try {
			const expanded = await expandInputs(inputs);
			this.setState({ inputs, plan: planMerge(expanded.files, expanded.zipName), error: null });
		}
		catch (e) {
			this.setState({ inputs, plan: null, error: errorText(e) });
		}
		finally {
			this.setState({ loading: false });
		}
	}

	onFilesPicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
		await this.addInputs(await readPicked(e.target));
	}

	onDragOver = (e: React.DragEvent<HTMLDivElement>) => {
		e.preventDefault();
		if (!this.state.dragging) this.setState({ dragging: true });
	}

	onDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
		if (e.currentTarget.contains(e.relatedTarget as Node)) return;
		this.setState({ dragging: false });
	}

	onDrop = async (e: React.DragEvent<HTMLDivElement>) => {
		e.preventDefault();
		this.setState({ dragging: false });
		await this.addInputs(await readDropped(e.dataTransfer));
	}

	clear = () => {
		if (this.state.working) return;
		this.setState({ inputs: [], plan: null, error: null, outcome: null });
	}

	close = () => {
		this.closed = true;
		Observer.emit(GLOBAL_EVENT.HIDE_SPRITEMAP_MERGE);
	}

	ready() {
		const { plan } = this.state;
		return Boolean(plan) && !plan.duplicates.length && !this.state.working && !this.state.loading;
	}

	merge = async () => {
		if (!this.ready()) return;

		const job = this.state.plan.job;
		const options = PackProperties.i.getPackOptions();
		this.setState({ working: true, outcome: null });

		try {
			const output = await optimizeJob(job, options, false);
			if (this.closed) return;

			if (output.result.error) {
				this.setState({ outcome: { text: I18.f("MERGE_ERROR", output.result.error), ok: false } });
				return;
			}

			const written = output.files.filter(file => SPRITEMAP_DATA.test(file.name)).length;
			Downloader.run(output.files, job.name + "-merged");

			this.setState({
				outcome: written > 1
					? { text: I18.f("MERGE_TOO_BIG", String(options.width || 0), String(options.height || 0), String(written)), ok: false }
					: { text: I18.f("MERGE_DONE", String(job.sheets.length), output.result.beforeSize, output.result.afterSize), ok: true }
			});
		}
		finally {
			if (!this.closed) this.setState({ working: false });
		}
	}

	open = () => {
		if (!this.ready()) return;

		if (!hasUnsavedChanges()) {
			this.doOpen();
			return;
		}

		TypedObserver.showMessage.emit(I18.f("MERGE_REPLACE_CONFIRM"), [
			{ name: "yes", caption: I18.f("YES"), callback: this.doOpen },
			{ name: "no", caption: I18.f("NO") }
		]);
	}

	doOpen = async () => {
		const { job } = this.state.plan;
		this.setState({ working: true, outcome: null });

		try {
			const { images, order } = await readJobFrames(job);
			if (this.closed) return;

			const api = APP.i.api;
			api.reset();
			api.setAnimation({ name: baseName(job.animation.name), data: job.animation.text });
			api.setStoredOrder(order);

			TypedObserver.storedOrderChanged.emit(order);
			TypedObserver.repackInfo.emit(null);
			TypedObserver.repackCheck.emit(null);

			PackProperties.i.setOptions({ ...PackProperties.i.packOptions, exporter: ATLAS_SPLITTER, fileName: job.name });
			ImagesList.i.setImages(ImagesList.i.sortImages(images));
			TypedObserver.imagesListSelectedChanged.emit([]);

			this.close();
			TypedObserver.showMessage.emit(I18.f("MERGE_OPENED", String(Object.keys(images).length), String(job.sheets.length)));
		}
		catch (e) {
			console.error(e);
			if (!this.closed) this.setState({ outcome: { text: I18.f("MERGE_ERROR", errorText(e)), ok: false } });
		}
		finally {
			if (!this.closed) this.setState({ working: false });
		}
	}

	renderPlan() {
		const { plan } = this.state;
		if (!plan) return null;

		return (
			<table>
				<tbody>
					<tr>
						<td>{baseName(plan.job.animation.name)}</td>
						<td className="bulk-dim">Animation.json</td>
					</tr>
					{plan.job.sheets.map((sheet, index) => (
						<tr key={"merge-sheet-" + sheet.picture.name}>
							<td>{baseName(sheet.picture.name)} + {baseName(sheet.file.name)}</td>
							<td className="bulk-dim">{I18.f("FRAMES_COUNT", String(plan.counts[index]))}</td>
						</tr>
					))}
					{plan.ignored.map(reason => (
						<tr key={"merge-ignored-" + reason}>
							<td colSpan={2} className="bulk-dim">{I18.f("BULK_SKIPPED_FILE", reason)}</td>
						</tr>
					))}
				</tbody>
			</table>
		);
	}

	renderStatus() {
		const { plan, error, outcome } = this.state;

		if (this.state.loading) return <div className="bulk-status">{I18.f("BULK_READING")}</div>;
		if (this.state.working) return <div className="bulk-status">{I18.f("MERGE_WORKING")}</div>;
		if (error) return <div className="bulk-status bulk-error">{error}</div>;
		if (!plan) return <div className="bulk-status">{I18.f("MERGE_INTRO")}</div>;

		return (
			<>
				{outcome ?
					<div className={"bulk-status " + (outcome.ok ? "bulk-saved" : "bulk-error")}>{outcome.text}</div> :
					<div className="bulk-status">{I18.f(plan.job.sheets.length > 1 ? "MERGE_FOUND" : "MERGE_SINGLE", String(plan.job.sheets.length), String(plan.sprites))}</div>}
				{plan.duplicates.length ? <div className="bulk-status bulk-error">{I18.f("MERGE_DUPLICATES", shortList(plan.duplicates))}</div> : null}
				{plan.missing.length ? <div className="bulk-status bulk-error">{I18.f("MERGE_MISSING", shortList(plan.missing))}</div> : null}
			</>
		);
	}

	override render() {
		const ready = this.ready();
		const disabled = ready ? "" : " bulk-disabled";

		return (
			<div className="bulk-overlay">
				<div className={"bulk-content back-white color-black border-color-gray" + (this.state.dragging ? " bulk-dragging" : "")} onDragOver={this.onDragOver} onDragLeave={this.onDragLeave} onDrop={this.onDrop}>
					<div className="bulk-title">{I18.f("MERGE_SPRITEMAPS")}</div>

					<div className="bulk-buttons">
						<div className="btn back-800 border-color-gray color-white file-upload">
							{I18.f("BULK_ADD_FILES")}
							<input type="file" multiple accept=".png,.json,.zip" onChange={this.onFilesPicked} disabled={this.state.working}/>
						</div>
						<div className="btn back-800 border-color-gray color-white file-upload">
							{I18.f("BULK_ADD_FOLDER")}
							<input type="file" ref={this.folderRef} onChange={this.onFilesPicked} disabled={this.state.working}/>
						</div>
						<div className="btn back-800 border-color-gray color-white" onClick={this.clear}>{I18.f("CLEAR")}</div>
					</div>

					{this.renderStatus()}

					<div className="bulk-list border-color-gray">
						{this.renderPlan()}
					</div>

					<div className="bulk-buttons bulk-footer">
						<div className={"btn back-800 border-color-gray color-white" + disabled} title={I18.f("MERGE_DOWNLOAD_TITLE")} onClick={this.merge}>{I18.f("MERGE_DOWNLOAD")}</div>
						<div className={"btn back-800 border-color-gray color-white" + disabled} title={I18.f("MERGE_OPEN_TITLE")} onClick={this.open}>{I18.f("MERGE_OPEN")}</div>
						<div className="btn back-800 border-color-gray color-white" onClick={this.close}>{I18.f("CLOSE")}</div>
					</div>
				</div>
			</div>
		);
	}
}

export default SpritemapMerger;
