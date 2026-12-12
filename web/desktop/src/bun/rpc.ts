import type { BrowserWindow } from "electrobun/main";
import type { BridgeEvent, BridgeRequest, BridgeResponse } from "@bitchord/shared/bridge";
import { configGet, configSet, playbackGet, playbackSet } from "./stores";
import { revealDownload, saveDownload } from "./downloads";
import { settingsNow } from "./tray";

/**
 * The page→main handlers, mirroring the Electron `ipcMain` table
 * (desktop/src/main.ts). No sender check: this RPC transport only exists in
 * the app's own bundled view (src/view/relay.ts), which is the only script
 * that speaks it. main.ts passes this object to
 * `BrowserView.defineRPC<BitChordRPC>`, which checks it against the schema.
 */
export interface RpcDeps {
	dispatch: (request: BridgeRequest) => Promise<BridgeResponse>;
	broadcast: (event: BridgeEvent) => void;
	getMainWindow: () => BrowserWindow | null;
	windowState: () => { maximized: boolean; fullscreen: boolean };
	minimize: () => void;
	toggleMaximize: () => void;
	requestClose: () => void;
	setDesktopSettings: (change: { closeToTray?: boolean }) => Promise<{ closeToTray: boolean }>;
	appRoot: string;
}

export function rpcHandlers(deps: RpcDeps) {
	return {
		handlers: {
		requests: {
			"bridge:call": async ({ message }: { message: BridgeRequest }) => deps.dispatch(message),
			"desktop:settings:get": async () => settingsNow(),
			"desktop:settings:set": async ({ change }: { change: { closeToTray?: boolean } }) => deps.setDesktopSettings(change),
			"app:get-root": async () => deps.appRoot,
			"downloads:save": async ({ name, extension, bytesB64 }: { name: unknown; extension: unknown; bytesB64: string }) => {
				let bytes: Uint8Array | null = null;
				try {
					bytes = new Uint8Array(Buffer.from(bytesB64, "base64"));
				} catch {
					return null;
				}
				return saveDownload(name, extension, bytes);
			},
			"downloads:reveal": async ({ path }: { path: unknown }) => revealDownload(path),
			"config:get": async () => configGet(),
			"config:set": async ({ patch }: { patch: Record<string, unknown> }) => {
				configSet(patch);
				return configGet();
			},
			"playback:get": async () => playbackGet(),
			"playback:set": async ({ state }: { state: unknown }) => {
				playbackSet(state);
				return null;
			},
			"window:state": async () => ({ maximized: deps.windowState().maximized }),

		},
		messages: {
			"playback:save-now": async (state: unknown) => {
				playbackSet(state);
			},
			"window:minimize": () => deps.minimize(),
			"window:maximize": () => deps.toggleMaximize(),
			"window:close": () => deps.requestClose(),
		},
		},
	};
}
