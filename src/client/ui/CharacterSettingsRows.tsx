import * as React from 'react';
import I18 from '../locale/I18';
import { DEFAULT_HEALTH_COLOR, defaultSingDuration, hasHealthColor, hasPlayerFlag, normalizeColor, type CharacterFileFormat, type CharacterSettings } from 'api/utils/Character';

interface Props {
	readonly visible: boolean;
	readonly format: CharacterFileFormat | "none";
	readonly settings: Readonly<CharacterSettings>;
	readonly version: number;
	readonly canMirror: boolean;
	readonly iconPlaceholder: string;
	readonly onChange: (settings: CharacterSettings) => void;
	readonly onMirror: () => void;
}

interface State {
	open: boolean;
}

function readNumber(value: string) {
	if (value.trim() === "") return undefined;
	const number = Number(value);
	return isFinite(number) ? number : undefined;
}

class CharacterSettingsRows extends React.Component<Props, State> {
	private readonly cameraXRef: React.RefObject<HTMLInputElement> = React.createRef();
	private readonly cameraYRef: React.RefObject<HTMLInputElement> = React.createRef();

	override state: State = { open: false };

	toggle = () => {
		this.setState({ open: !this.state.open });
	}

	onIconChange = (e: React.ChangeEvent<HTMLInputElement>) => {
		this.props.onChange({ icon: e.target.value || undefined });
	}

	onColorChange = (e: React.ChangeEvent<HTMLInputElement>) => {
		this.props.onChange({ color: normalizeColor(e.target.value) });
	}

	onCameraChange = () => {
		const x = readNumber(this.cameraXRef.current.value);
		const y = readNumber(this.cameraYRef.current.value);
		this.props.onChange({ camera: x === undefined && y === undefined ? undefined : { x: x ?? 0, y: y ?? 0 } });
	}

	onFlipChange = (e: React.ChangeEvent<HTMLInputElement>) => {
		this.props.onChange({ flipX: e.target.checked });
	}

	onPlayerChange = (e: React.ChangeEvent<HTMLInputElement>) => {
		this.props.onChange({ player: e.target.checked });
	}

	onPixelChange = (e: React.ChangeEvent<HTMLInputElement>) => {
		this.props.onChange({ pixel: e.target.checked });
	}

	onSingDurationChange = (e: React.ChangeEvent<HTMLInputElement>) => {
		const value = readNumber(e.target.value);
		this.props.onChange({ singDuration: value === undefined ? undefined : Math.max(0, value) });
	}

	mirrorLabel() {
		if (!hasPlayerFlag(this.props.format)) return "CHARACTER_MIRROR_SIDE";
		return this.props.settings.player ? "CHARACTER_MAKE_OPPONENT" : "CHARACTER_MAKE_PLAYABLE";
	}

	override render() {
		if (!this.props.visible) return null;

		const { format, settings, version } = this.props;
		const open = this.state.open;

		return (
			<>
				<tr title={I18.f("CHARACTER_SETTINGS_TITLE")}>
					<td colSpan={3}>
						<div className="player-section" onClick={this.toggle}>{I18.f("CHARACTER_SETTINGS")} {open ? "▾" : "▸"}</div>
					</td>
				</tr>
				{open ? <>
					<tr title={I18.f("CHARACTER_ICON_TITLE")}>
						<td>{I18.f("CHARACTER_ICON")}</td>
						<td><input type="text" className="border-color-gray" value={settings.icon ?? ""} placeholder={this.props.iconPlaceholder} onChange={this.onIconChange}/></td>
						<td></td>
					</tr>
					{hasHealthColor(format) ? <tr title={I18.f("CHARACTER_COLOR_TITLE")}>
						<td>{I18.f("CHARACTER_COLOR")}</td>
						<td><input type="color" className="border-color-gray player-color" value={settings.color ?? DEFAULT_HEALTH_COLOR} onChange={this.onColorChange}/></td>
						<td></td>
					</tr> : null}
					<tr title={I18.f("CHARACTER_CAMERA_TITLE")}>
						<td>{I18.f("CHARACTER_CAMERA")}</td>
						<td>
							<input key={"camera-x-" + version} ref={this.cameraXRef} type="number" className="border-color-gray player-offset" title="X" placeholder="0" defaultValue={settings.camera ? String(settings.camera.x) : ""} onChange={this.onCameraChange}/>
							<input key={"camera-y-" + version} ref={this.cameraYRef} type="number" className="border-color-gray player-offset" title="Y" placeholder="0" defaultValue={settings.camera ? String(settings.camera.y) : ""} onChange={this.onCameraChange}/>
						</td>
						<td></td>
					</tr>
					<tr title={I18.f("CHARACTER_FLIP_TITLE")}>
						<td>{I18.f("CHARACTER_FLIP")}</td>
						<td><input type="checkbox" className="border-color-gray" checked={settings.flipX ?? false} onChange={this.onFlipChange}/></td>
						<td></td>
					</tr>
					{hasPlayerFlag(format) ? <tr title={I18.f("CHARACTER_PLAYER_TITLE")}>
						<td>{I18.f("CHARACTER_PLAYER")}</td>
						<td><input type="checkbox" className="border-color-gray" checked={settings.player ?? false} onChange={this.onPlayerChange}/></td>
						<td></td>
					</tr> : null}
					<tr title={I18.f("CHARACTER_PIXEL_TITLE")}>
						<td>{I18.f("CHARACTER_PIXEL")}</td>
						<td><input type="checkbox" className="border-color-gray" checked={settings.pixel ?? false} onChange={this.onPixelChange}/></td>
						<td></td>
					</tr>
					<tr title={I18.f("CHARACTER_SING_DURATION_TITLE")}>
						<td>{I18.f("CHARACTER_SING_DURATION")}</td>
						<td><input key={"sing-" + version + "-" + format} type="number" min="0" step="0.1" className="border-color-gray player-offset" placeholder={String(defaultSingDuration(format))} defaultValue={settings.singDuration === undefined ? "" : String(settings.singDuration)} onChange={this.onSingDurationChange}/></td>
						<td></td>
					</tr>
					{this.props.canMirror ? <tr title={I18.f("CHARACTER_MAKE_PLAYABLE_TITLE")}>
						<td></td>
						<td><div className="btn back-800 border-color-gray color-white" onClick={this.props.onMirror}>{I18.f(this.mirrorLabel())}</div></td>
						<td></td>
					</tr> : null}
				</> : null}
			</>
		);
	}
}

export default CharacterSettingsRows;
