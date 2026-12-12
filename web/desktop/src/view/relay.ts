import Electrobun, { Electroview } from "electrobun/view";
import type { BridgeEvent, BridgeRequest, BridgeResponse } from "@bitchord/shared/bridge";
import type { BitChordRPC } from "../rpcSchema";

/**
 * The page's half of the desktop bridge. Injected as a classic script before
 * the app bundle (scripts/eb-build.mjs), so it runs before any page module
 * reads `window.bitchordDesktop` (app/src/config.ts, desktop.ts). It does
 * three things, mirroring desktop/src/preload.ts:
 * - exposes `window.bitchordDesktop` (platform, proxy base, settings, paths,
 *   downloads, config, playback, window controls, window state),
 * - relays the page's bridge `window.postMessage` requests to main over RPC,
 * - forwards main's bridge events and window-state messages to the page.
 *
 * The page detects Electrobun by `proxyBase`: when set, YouTube/media/party
 * traffic goes through the loopback proxy (see proxy.ts) instead of direct.
 */

// Set by eb-build.mjs / eb-dev.mjs when bundling: the OS (the page's macOS
// checks read `platform`, as with Electron).
declare const __BITCHORD_PLATFORM__: string;

/**
 * Finds the main process's loopback proxy (proxy.ts). The port is dynamic —
 * the single instance takes the first free one — so the relay probes the
 * candidates with synchronous loopback requests before any page module runs.
 * Refused loopback connections fail in ~a millisecond, so the scan is instant
 * in practice (the first port nearly always answers).
 */
function findProxyBase(): string {
	for (let port = 48151; port < 48161; port++) {
		try {
			const probe = new XMLHttpRequest();
			probe.open("GET", `http://127.0.0.1:${port}/__bitchord-ping`, false);
			probe.timeout = 500;
			probe.send();
			if (probe.status === 200 && probe.responseText === "bitchord") return `http://127.0.0.1:${port}`;
		} catch {
			// Nothing there; try the next port.
		}
	}
	return "";
}

/** The proxy base the page reads: the sync probe first, then a background re-probe. */
let probedBase = findProxyBase();

/**
 * The window can load before the main process's proxy is listening; without
 * a second chance every request would go direct and fail CORS for the whole
 * session. Re-probe in the background until it answers.
 */
async function reProbeProxy(): Promise<void> {
	if (probedBase) return;
	for (let attempt = 0; attempt < 60 && !probedBase; attempt++) {
		await new Promise((resolve) => setTimeout(resolve, 500));
		for (let port = 48151; port < 48161; port++) {
			try {
				const controller = new AbortController();
				const timer = setTimeout(() => controller.abort(), 1000);
				const response = await fetch(`http://127.0.0.1:${port}/__bitchord-ping`, {
					signal: controller.signal,
					credentials: "omit",
				});
				clearTimeout(timer);
				if (response.ok && (await response.text()) === "bitchord") {
					probedBase = `http://127.0.0.1:${port}`;
					return;
				}
			} catch {
				// Nothing there yet; keep scanning.
			}
		}
	}
	if (!probedBase) console.error("BitChord: the desktop proxy isn't answering; YouTube, addons and Listen Together will fail.");
}
void reProbeProxy();

const rpc = Electroview.defineRPC<BitChordRPC>({ handlers: {} });
const electrobun = new Electrobun.Electroview({ rpc });

const BRIDGE_CHANNEL = "bitchord-bridge";

function isBridgeRequest(data: unknown): data is BridgeRequest & { channel?: string } {
	return !!data && typeof data === "object" && (data as { channel?: unknown }).channel === BRIDGE_CHANNEL;
}

const stateListeners = new Set<(state: { maximized: boolean; fullscreen: boolean }) => void>();
let lastMaximized = false;

/** Pushes the combined maximized/DOM-fullscreen state to page listeners. */
async function fireState(): Promise<void> {
	try {
		const main = await call<{ maximized: boolean } | null>("window:state");
		if (main) lastMaximized = main.maximized;
	} catch {
		// Main unreachable; the cached value still describes the window.
	}
	const state = { maximized: lastMaximized, fullscreen: document.fullscreenElement !== null };
	for (const listener of [...stateListeners]) {
		try {
			listener(state);
		} catch (error) {
			console.error("BitChord: window state listener", error);
		}
	}
}

document.addEventListener("fullscreenchange", () => {
	void fireState();
});

/** The relay always hands Electroview a live RPC, so these never run unset. */
const viewRpc = electrobun.rpc ?? null;

async function call<T>(method: string, params?: unknown): Promise<T> {
	return (viewRpc?.request as unknown as Record<string, (p?: unknown) => Promise<T>> | undefined)?.[method]?.(params) as Promise<T>;
}

function send(method: string, params?: unknown): void {
	(viewRpc?.send as unknown as Record<string, (p?: unknown) => void> | undefined)?.[method]?.(params);
}

const desktop = {
	platform: __BITCHORD_PLATFORM__,
	electrobun: true as const,
	get proxyBase() {
		return probedBase || undefined;
	},
	settings: {
		get: () => call<{ closeToTray: boolean } | null>("desktop:settings:get"),
		set: (change: unknown) => call<{ closeToTray: boolean }>("desktop:settings:set", { change }),
	},
	paths: {
		root: () => call<string | null>("app:get-root"),
	},
	downloads: {
		save: async (name: string, extension: string, bytes: Uint8Array) => {
			let binary = "";
			const chunk = 0x8000;
			for (let i = 0; i < bytes.length; i += chunk) {
				binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
			}
			return call<string | null>("downloads:save", { name, extension, bytesB64: btoa(binary) });
		},
		reveal: (path: string | null) => call<boolean>("downloads:reveal", { path }),
	},
	config: {
		get: () => call<Record<string, unknown> | null>("config:get"),
		set: (patch: unknown) => call<Record<string, unknown> | null>("config:set", { patch }),
	},
	playback: {
		get: () => call<unknown>("playback:get"),
		set: (state: unknown) => call<null>("playback:set", { state }),
		saveNow: (state: unknown) => send("playback:save-now", state),
	},
	windowControls: {
		minimize: () => send("window:minimize"),
		maximize: () => send("window:maximize"),
		close: () => send("window:close"),
	},
	window: {
		// Maximized comes from the main process; fullscreen is the DOM's —
		// Electrobun has no window-fullscreen call, and element fullscreen
		// works natively in the webview.
		state: async () => {
			const main = await call<{ maximized: boolean } | null>("window:state");
			return { maximized: main?.maximized ?? false, fullscreen: document.fullscreenElement !== null };
		},
		setFullScreen: async (on: boolean) => {
			try {
				if (on && !document.fullscreenElement) await document.documentElement.requestFullscreen();
				if (!on && document.fullscreenElement) await document.exitFullscreen();
			} catch {
				// The webview refused; the state below still reflects reality.
			}
			fireState();
			return null;
		},
		onStateChange: (callback: (state: { maximized: boolean; fullscreen: boolean }) => void) => {
			stateListeners.add(callback);
			return () => {
				stateListeners.delete(callback);
			};
		},
	},
};

(window as unknown as { bitchordDesktop: unknown }).bitchordDesktop = desktop;

window.addEventListener("message", (event: MessageEvent) => {
	if (event.source !== window || event.origin !== location.origin) return;
	if (!isBridgeRequest(event.data)) return;
	const request = event.data as BridgeRequest;
	call<BridgeResponse | null>("bridge:call", { message: request })
		.then((response: BridgeResponse | null) => {
			if (response) window.postMessage(response, location.origin);
		})
		.catch((error: unknown) => {
			const message = { channel: BRIDGE_CHANNEL, direction: "response", id: request.id, ok: false, error: { code: "internal", message: String(error) } };
			window.postMessage(message, location.origin);
		});
});

if (viewRpc) {
	viewRpc.addMessageListener("bridge:event", (payload: BridgeEvent) => {
		const message = { channel: BRIDGE_CHANNEL, direction: "event", payload };
		window.postMessage(message, location.origin);
	});

	viewRpc.addMessageListener("desktop:window-state", (state: { maximized: boolean; fullscreen: boolean }) => {
		for (const listener of [...stateListeners]) {
			try {
				listener(state);
			} catch (error) {
				console.error("BitChord: window state listener", error);
			}
		}
	});
}
