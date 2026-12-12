import { BrowserWindow, Session, Utils } from "electrobun/main";

/**
 * The app's built-in browser: sign-in windows for Google (YouTube Music),
 * Spotify and Discord. They share the default session, so the cookies a
 * sign-in leaves behind are the ones the bridge reads (cookies.ts), and they
 * never reach the page.
 */

/** Hosts a sign-in opens inside the app; every other link goes to the system browser. */
const IN_APP_HOSTS = [
	/(^|\.)google\.com$/,
	/(^|\.)youtube\.com$/,
	/(^|\.)gstatic\.com$/,
	/^accounts\.spotify\.com$/,
	/^open\.spotify\.com$/,
	/^(www\.)?spotify\.com$/,
	/^(www\.)?discord\.com$/,
];

export function opensInApp(url: string): boolean {
	try {
		const { protocol, hostname } = new URL(url);
		return protocol === "https:" && IN_APP_HOSTS.some((host) => host.test(hostname));
	} catch {
		return false;
	}
}

export function openExternally(url: string): void {
	try {
		const { protocol } = new URL(url);
		if (protocol === "https:" || protocol === "http:" || protocol === "mailto:") void Utils.openExternal(url);
	} catch {
		// Not a URL: nothing to open.
	}
}

/**
 * When a sign-in has finished: the window lands back on the service with its
 * session cookie set, and closes itself.
 */
const FINISHED: { start: RegExp; landed: RegExp; cookie: { url: string; name: string } }[] = [
	{
		start: /^https:\/\/accounts\.google\.com\//,
		landed: /^https:\/\/(music|www)\.youtube\.com\//,
		cookie: { url: "https://music.youtube.com/", name: "SAPISID" },
	},
	{
		start: /^https:\/\/accounts\.spotify\.com\//,
		landed: /^https:\/\/open\.spotify\.com\//,
		cookie: { url: "https://open.spotify.com/", name: "sp_dc" },
	},
];

interface TrackedWindow {
	win: BrowserWindow;
	url: string;
	finish: (typeof FINISHED)[number] | null;
	poll: ReturnType<typeof setInterval> | undefined;
}

const windows = new Map<number, TrackedWindow>();

type NewWindowOpenView = { on(name: string, handler: (event: unknown) => void): void };

/**
 * `BrowserView.on` only types the navigation/download events; the
 * `new-window-open` event exists at runtime (it is emitted per-view through
 * the same emitter) and carries the popup URL in its detail.
 */
export function onNewWindowOpen(view: { on: unknown }, handler: (event: unknown) => void): void {
	(view as unknown as NewWindowOpenView).on("new-window-open", handler);
}

/** The navigating/navigated URL out of a webview event, whatever detail shape it carries. */
function eventUrl(event: unknown): string | null {
	const data = (event as { data?: unknown } | null)?.data;
	if (typeof data === "string") return data;
	const detail = (data as { detail?: unknown } | null)?.detail;
	if (typeof detail === "string") {
		try {
			const parsed = JSON.parse(detail) as { url?: unknown };
			if (parsed && typeof parsed.url === "string") return parsed.url;
		} catch {
			// Not JSON: the detail is the URL itself.
		}
		return detail;
	}
	if (detail && typeof detail === "object" && typeof (detail as { url?: unknown }).url === "string") {
		return (detail as { url: string }).url;
	}
	return null;
}

/**
 * Google's sign-in says "This browser or app may not be secure" to a window
 * that claims to be Chrome while its client hints say app. System webviews
 * send their own user agent, which Google accepts, so no override is needed
 * (the Electron build needed Electron's own agent for the same reason).
 */

function stopPolling(tracked: TrackedWindow): void {
	clearInterval(tracked.poll);
	tracked.poll = undefined;
}

/** Watches for the session cookie, then closes the window for the user. */
function watchForCookie(tracked: TrackedWindow): void {
	const { finish } = tracked;
	if (!finish) return;
	tracked.poll = setInterval(() => {
		let cookies: { name: string; value: string }[] = [];
		try {
			cookies = Session.fromPartition("persist:default").cookies.get({ url: finish.cookie.url }) as { name: string; value: string }[];
		} catch {
			return;
		}
		if (cookies.some((c) => c.name === finish.cookie.name && c.value)) {
			stopPolling(tracked);
			try {
				tracked.win.close();
			} catch {
				// Already gone.
			}
		}
	}, 1000);
}

export function openBrowserWindow(url: string): BrowserWindow {
	const win = new BrowserWindow({
		title: "BitChord",
		url,
		frame: { width: 520, height: 760 },
	});
	const id = win.webview.id;
	const tracked: TrackedWindow = { win, url, finish: FINISHED.find((f) => f.start.test(url)) ?? null, poll: undefined };
	windows.set(id, tracked);
	win.on("close", () => {
		stopPolling(tracked);
		windows.delete(id);
	});

	// Popups inside a sign-in (Google's account chooser, "Continue with…")
	// open as sign-in windows of their own; anything else goes to the system
	// browser. There is no navigation veto, so a stray external navigation is
	// bounced back to the last in-app URL instead.
	onNewWindowOpen(win.webview, (event: unknown) => {
		const next = eventUrl(event);
		if (!next) return;
		if (opensInApp(next)) openBrowserWindow(next);
		else openExternally(next);
	});
	const bounced = (landedOn: string) => {
		if (opensInApp(landedOn)) return false;
		openExternally(landedOn);
		try {
			win.webview.loadURL(tracked.url);
		} catch {
			// Gone.
		}
		return true;
	};
	win.webview.on("will-navigate", (event: unknown) => {
		const next = eventUrl(event);
		if (!next) return;
		if (bounced(next)) return;
		tracked.url = next;
	});
	win.webview.on("did-navigate", (event: unknown) => {
		const landedOn = eventUrl(event);
		if (!landedOn) return;
		if (bounced(landedOn)) return;
		tracked.url = landedOn;
		// A finished sign-in lands back on the service; the cookie poll
		// closes the window once the session cookie is readable.
		if (tracked.finish && tracked.finish.landed.test(landedOn)) watchForCookie(tracked);
	});

	return win;
}

export function browserWindows(): { id: number; url: string }[] {
	return [...windows.entries()].map(([id, tracked]) => ({ id, url: tracked.url }));
}

export function closeBrowserWindow(id: number): void {
	const tracked = windows.get(id);
	if (!tracked) return;
	stopPolling(tracked);
	windows.delete(id);
	try {
		tracked.win.close();
	} catch {
		// Already gone.
	}
}
