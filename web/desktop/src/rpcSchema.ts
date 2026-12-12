import type {
	BridgeEvent,
	BridgeRequest,
	BridgeResponse,
} from "@bitchord/shared/bridge";
import type { ElectrobunRPCSchema } from "electrobun/main";

/**
 * The main↔page contract, mirroring the Electron preload's channels
 * (desktop/src/preload.ts: `bitchordDesktop` + the bridge message relay).
 * Requests are page→main; messages are fire-and-forget either way.
 *
 * Deliberately absent: the taskbar buttons (`playback:thumbar*`, Windows-only
 * with no Electrobun equivalent — the page guards them with `?.` and skips).
 */
export type BitChordRPC = {
	bun: {
		requests: {
			"bridge:call": {
				params: { message: BridgeRequest };
				response: BridgeResponse | null;
			};
			"desktop:settings:get": {
				params: undefined;
				response: { closeToTray: boolean } | null;
			};
			"desktop:settings:set": {
				params: { change: { closeToTray?: boolean } };
				response: { closeToTray: boolean };
			};
			"app:get-root": {
				params: undefined;
				response: string | null;
			};
			"downloads:save": {
				params: { name: unknown; extension: unknown; bytesB64: string };
				response: string | null;
			};
			"downloads:reveal": {
				params: { path: unknown };
				response: boolean;
			};
			"config:get": {
				params: undefined;
				response: Record<string, unknown> | null;
			};
			"config:set": {
				params: { patch: Record<string, unknown> };
				response: Record<string, unknown> | null;
			};
			"playback:get": {
				params: undefined;
				response: unknown;
			};
			"playback:set": {
				params: { state: unknown };
				response: null;
			};
			"window:state": {
				params: undefined;
				response: { maximized: boolean } | null;
			};
		};
		/* Page → main. The view never sends main→view traffic. */
		messages: {
			"playback:save-now": unknown;
			"window:minimize": undefined;
			"window:maximize": undefined;
			"window:close": undefined;
		};
	};
	webview: {
		requests: {};
		/* Main → view. The main side sends these; the view listens. */
		messages: {
			"bridge:event": BridgeEvent;
			"desktop:window-state": { maximized: boolean; fullscreen: boolean };
		};
	};
};

/** Checked against the SDK's schema where it is used (defineRPC). */
export const _schemaCheck: ElectrobunRPCSchema = null as unknown as BitChordRPC;
