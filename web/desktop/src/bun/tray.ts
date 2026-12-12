import { join } from "node:path";
import { BuildConfig, PATHS, Tray } from "electrobun/main";
import { FileStorage, configSet } from "./stores";
import { dataFile } from "./paths";

/**
 * Closing the window can keep BitChord running in the system tray (the menu
 * bar on macOS), still playing; the tray icon brings it back or quits. On by
 * default; the site's Settings page turns it off (web/app/src/desktop.ts).
 *
 * Delta from Electron: the OS close button cannot be vetoed, so with the tray
 * on, closing from the in-app chrome hides the window while closing from the
 * OS quits playback state but leaves the tray (reopen restores the session).
 * The in-app close button hides, which is the path users take.
 */

export interface DesktopSettings {
	closeToTray: boolean;
}

const DEFAULTS: DesktopSettings = { closeToTray: true };

let store: FileStorage | null = null;
function settingsStore(): FileStorage {
	store ??= new FileStorage(dataFile("bitchord-desktop.json"));
	return store;
}

export async function desktopSettings(): Promise<DesktopSettings> {
	const stored = (await settingsStore().get("settings")).settings as Partial<DesktopSettings> | undefined;
	return { ...DEFAULTS, ...stored };
}

let current: DesktopSettings = { ...DEFAULTS };
/** The settings as last read, for the window's close handler (which can't wait). */
export const settingsNow = () => current;

export function flushDesktopSettings(): void {
	store?.flush();
}

// ---- The tray icon -----------------------------------------------------------

let tray: Tray | null = null;
let quitting = false;

/** A main-window handle: the calls the tray needs, nothing more. */
interface MainHandle {
	show(): unknown;
	activate(): unknown;
	isMinimized(): boolean;
	unminimize(): unknown;
	hide(): unknown;
}

/** Set once the app is really quitting, so the close handler lets the window go. */
export const isQuitting = () => quitting;
export const onSessionEnd = () => {
	quitting = true;
};

/** The tray icon: the bundled asset when packaged, desktop/build in development. */
function trayImage(): string {
	if (BuildConfig.getSync().isPackaged) return join(PATHS.VIEWS_FOLDER, "..", "assets", "tray.png");
	return join(process.cwd(), "build", "tray.png");
}

function showWindow(getWindow: () => MainHandle | null, create: () => void): void {
	const window = getWindow();
	if (!window) return create();
	if (window.isMinimized()) window.unminimize();
	window.show();
	window.activate();
}

function buildTray(getWindow: () => MainHandle | null, create: () => void, quit: () => void): Tray {
	const icon = new Tray({ title: "BitChord", image: trayImage() });
	icon.setMenu([
		{ type: "normal", label: "Show BitChord", action: "show" },
		{ type: "divider" },
		{ type: "normal", label: "Quit BitChord", action: "quit" },
	]);
	icon.on("tray-clicked", (event: unknown) => {
		const action = (event as { data?: { action?: string } })?.data?.action;
		if (action === "quit") return quit();
		showWindow(getWindow, create);
	});
	return icon;
}

function syncTray(
	getWindow: () => MainHandle | null,
	create: () => void,
	quit: () => void,
): void {
	if (current.closeToTray && !tray) tray = buildTray(getWindow, create, quit);
	if (!current.closeToTray && tray) {
		tray.remove();
		tray = null;
	}
}

/**
 * Reads the settings, puts up the tray icon if they ask for it, and returns
 * the setter the page's Settings toggle calls.
 */
export async function setUpTray(
	getWindow: () => MainHandle | null,
	create: () => void,
	quit: () => void,
): Promise<(change: Partial<DesktopSettings>) => Promise<DesktopSettings>> {
	current = await desktopSettings();
	syncTray(getWindow, create, quit);
	return async (change) => {
		current = { ...current, ...(typeof change.closeToTray === "boolean" && { closeToTray: change.closeToTray }) };
		await settingsStore().set({ settings: current });
		configSet({ desktop: current });
		syncTray(getWindow, create, quit);
		return current;
	};
}

/** Whether the tray is up and keeping the app around. */
export function trayActive(): boolean {
	return tray !== null;
}

/** The in-app close: hidden instead when the tray keeps the app running. */
export function closeToTray(getWindow: () => MainHandle | null): boolean {
	if (quitting || !current.closeToTray || !tray) return false;
	getWindow()?.hide();
	return true;
}
