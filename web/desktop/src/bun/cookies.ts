import { Session } from "electrobun/main";

/**
 * The Bun main process's cookie jar. Sign-in windows are Electrobun webviews
 * sharing the default session, so the cookies a sign-in leaves behind are
 * readable here — the same arrangement as the Electron build's shared
 * defaultSession, minus the change events (polled instead, below).
 */

export interface JarCookie {
	name: string;
	value: string;
	domain: string;
	path: string;
	secure?: boolean;
	httpOnly?: boolean;
}

type Listener = (cookie: JarCookie, removed: boolean) => void;

const listeners = new Set<Listener>();
let pollTimer: ReturnType<typeof setInterval> | undefined;
const seen = new Map<string, string>();

const WATCHED = new Set(["SAPISID", "sp_dc", "sp_key"]);

function keyOf(c: { name: string; domain: string; path: string }): string {
	return `${c.domain}\t${c.path}\t${c.name}`;
}

function snapshot(): Map<string, string> {
	const out = new Map<string, string>();
	for (const partition of ["persist:default"]) {
		let cookies: JarCookie[] = [];
		try {
			cookies = Session.fromPartition(partition).cookies.get({}) as JarCookie[];
		} catch {
			continue;
		}
		for (const c of cookies) {
			if (!WATCHED.has(c.name)) continue;
			out.set(keyOf(c), c.value);
		}
	}
	return out;
}

function poll(): void {
	let current: Map<string, string>;
	try {
		current = snapshot();
	} catch {
		return;
	}
	for (const [key, value] of current) {
		const before = seen.get(key);
		if (before === undefined) {
			seen.set(key, value);
			const [domain = "", path = "/", name = ""] = key.split("\t");
			for (const listener of listeners) {
				try {
					listener({ name, value, domain, path }, false);
				} catch (error) {
					console.error("BitChord: cookie listener", error);
				}
			}
		} else if (before !== value) {
			seen.set(key, value);
		}
	}
	for (const key of seen.keys()) {
		if (!current.has(key)) {
			seen.delete(key);
			const [domain = "", path = "/", name = ""] = key.split("\t");
			for (const listener of listeners) {
				try {
					listener({ name, value: "", domain, path }, true);
				} catch (error) {
					console.error("BitChord: cookie listener", error);
				}
			}
		}
	}
}

function ensurePolling(): void {
	if (pollTimer !== undefined) return;
	try {
		seen.clear();
		for (const [key, value] of snapshot()) seen.set(key, value);
	} catch {
		// The session may not exist yet; the first poll recovers.
	}
	// SAPISID rotates hourly; Spotify's sp_dc changes on sign-in/out.
	// Fifteen seconds keeps presence and sign-in state fresh.
	pollTimer = setInterval(poll, 15_000);
}

/** Cookie changes the lib code watches (SAPISID rotation, Spotify sign-in). */
export function onCookieChanged(listener: Listener): () => void {
	ensurePolling();
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

/** Cookies for [url], for the lib code's own fetches. */
export function cookiesForUrl(url: string): JarCookie[] {
	const { hostname, pathname } = new URL(url);
	const secure = url.startsWith("https:");
	const out: JarCookie[] = [];
	let all: JarCookie[] = [];
	try {
		all = Session.fromPartition("persist:default").cookies.get({}) as JarCookie[];
	} catch {
		return out;
	}
	for (const c of all) {
		const domain = (c.domain || "").replace(/^\./, "");
		if (!(hostname === domain || hostname.endsWith(`.${domain}`))) continue;
		if (!pathname.startsWith(c.path || "/")) continue;
		if (c.secure && !secure) continue;
		out.push(c);
	}
	return out;
}

/** Stops the watcher, for quitting. */
export function stopCookieWatcher(): void {
	clearInterval(pollTimer);
	pollTimer = undefined;
}
