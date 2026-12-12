import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { BrowserWindow, BrowserView } from "electrobun/main";
import { createDispatcher } from "../../../extension/lib/dispatch";
import { setUpAddons, handleAddonRequest, isAddonRequest } from "./addons";
import { installBrowserGlobals } from "./browserShim";
import { closeBrowserWindow, onNewWindowOpen, openExternally } from "./windows";
import { setUpTray, trayActive, isQuitting, onSessionEnd, closeToTray } from "./tray";
import { flushAllStores } from "./stores";
import { ensureAppFolders, userDataDir } from "./paths";
import { startProxy } from "./proxy";
import { rpcHandlers } from "./rpc";
import type { BitChordRPC } from "../rpcSchema";
import type { BridgeEvent, BridgeRequest, BridgeResponse } from "@bitchord/shared/bridge";
import pkg from "../../package.json";

/**
 * BitChord for Electrobun: the Bun main process. The Electron main process
 * (desktop/src/main.ts) does the same job through Chromium; this does it
 * through Electrobun's windows, views and tray, with the extension's work
 * running in Bun and the page's direct traffic going through the loopback
 * proxy (proxy.ts).
 */

const LOCK = { held: false, path: `${userDataDir()}/bitchord-desktop.lock` };

/** One app at a time: a second launch exits after handing off nothing. */
function takeLock(): boolean {
	try {
		const pid = Number(readFileSync(LOCK.path, "utf8"));
		if (Number.isInteger(pid) && pid > 0) {
			try {
				process.kill(pid, 0);
				return false;
			} catch {
				// Stale lock: the owner is gone.
			}
		}
	} catch {
		// No lock file: first launch.
	}
	try {
		mkdirSync(userDataDir(), { recursive: true });
		writeFileSync(LOCK.path, String(process.pid));
	} catch {
		return false;
	}
	LOCK.held = true;
	return true;
}

const DEV = process.argv.includes("--dev");

async function main(): Promise<void> {
	if (!takeLock()) {
		console.error("BitChord is already running.");
		process.exit(0);
	}

	const appRoot = ensureAppFolders();
	const partyServer = (process.env.BITCHORD_PARTY_SERVER_URL || process.env.VITE_PARTY_SERVER_URL || "").trim().replace(/\/+$/, "");
	const proxy = startProxy({ partyServer });

	// The page's window.postMessage bridge and `window.bitchordDesktop`.
	installBrowserGlobals(
		{
			openExtensionPage: async (path: string) => {
				if (path === "/discord.html" || path.startsWith("/discord.html")) {
					throw new Error("Discord sign-in isn't available in this desktop build (it needs to read a discord.com tab, which this runtime doesn't allow). Spotify, YouTube Music and Listen Together are unaffected.");
				}
				console.warn(`BitChord: no desktop page for ${path}`);
			},
			closeTab: async (id: number) => closeBrowserWindow(id),
		},
		"electrobun://bitchord.desktop",
	);

	const dispatch = createDispatcher({
		version: (pkg as { version: string }).version,
		browser: "chromium",
		capabilities: ["yt", "yt.auth", "yt.stats", "addon", "lyrics", "spotify"],
		broadcast: (event: BridgeEvent) => {
			try {
				rpc.send["bridge:event"](event);
			} catch {
				// No window yet; the event is dropped like an unheard IPC send.
			}
		},
	});

	const handleBridge = async (request: BridgeRequest): Promise<BridgeResponse> => {
		if (isAddonRequest(request)) return handleAddonRequest(request);
		return dispatch(request);
	};

	let mainWindow: BrowserWindow | null = null;

	const windowState = () => ({ maximized: mainWindow?.isMaximized() ?? false, fullscreen: false });

	const setDesktopSettings = await setUpTray(
		() => mainWindow,
		() => createMainWindow(),
		() => quit(),
	);

	const rpc = BrowserView.defineRPC<BitChordRPC>(
		rpcHandlers({
			dispatch: handleBridge,
			broadcast: (event: BridgeEvent) => {
				try {
					rpc.send["bridge:event"](event);
				} catch {
					// No window yet.
				}
			},
			getMainWindow: () => mainWindow,
			windowState,
			minimize: () => mainWindow?.minimize(),
			toggleMaximize: () => {
				if (!mainWindow) return;
				if (mainWindow.isMaximized()) mainWindow.unmaximize();
				else mainWindow.maximize();
			},
			requestClose: () => {
				if (!mainWindow) return;
				if (!closeToTray(() => mainWindow)) mainWindow.close();
			},
			setDesktopSettings,
			appRoot,
		}),
	);

	function createMainWindow(): void {
		if (mainWindow) {
			if (mainWindow.isMinimized()) mainWindow.unminimize();
			mainWindow.show();
			mainWindow.activate();
			return;
		}
		mainWindow = new BrowserWindow({
			title: "BitChord",
			url: DEV ? "http://127.0.0.1:5173" : "views://mainview/index.html",
			frame: { width: 1240, height: 800 },
			titleBarStyle: "hidden",
			rpc,
		});
		let wasMaximized = false;
		const pollState = setInterval(() => {
			if (!mainWindow) {
				clearInterval(pollState);
				return;
			}
			const maximized = mainWindow.isMaximized();
			if (maximized !== wasMaximized) {
				wasMaximized = maximized;
				try {
					rpc.send["desktop:window-state"]({ maximized, fullscreen: false });
				} catch {
					// Window gone; the close handler stops the poll.
				}
			}
		}, 1000);
		onNewWindowOpen(mainWindow.webview, (event: unknown) => {
			const detail = (event as { data?: unknown })?.data;
			const url = typeof detail === "string" ? detail : (detail as { detail?: unknown })?.detail;
			const next = typeof url === "string" ? url : null;
			if (next) openExternally(next);
		});
		mainWindow.on("close", () => {
			clearInterval(pollState);
			mainWindow = null;
			flushAllStores();
			if (!isQuitting() && !trayActive()) quit();
			// With the tray up the app stays: reopening restores the session,
			// like quitting and relaunching (close can't be vetoed).
		});
	}

	function quit(): void {
		if (isQuitting()) return;
		onSessionEnd();
		flushAllStores();
		try {
			proxy.stop();
		} catch {
			// Already down.
		}
		if (LOCK.held) {
			try {
				unlinkSync(LOCK.path);
			} catch {
				// Best effort on the way out.
			}
		}
		process.exit(0);
	}

	setUpAddons();
	process.on("SIGINT", () => quit());
	process.on("SIGTERM", () => quit());
	process.on("uncaughtException", (error) => console.error("BitChord: uncaught", error));

	createMainWindow();
}

void main();
