import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { appRoot, dataFile } from "./paths";

/** `browser.storage.local`, kept in one JSON file under the user data folder. */
export class FileStorage {
	private data: Record<string, unknown> = {};
	private readonly listeners = new Set<(changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, area: "local") => void>();
	private writing: ReturnType<typeof setTimeout> | undefined;

	constructor(private readonly file: string) {
		try {
			this.data = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
		} catch {
			this.data = {};
		}
	}

	async get(keys?: string | string[] | Record<string, unknown> | null): Promise<Record<string, unknown>> {
		if (keys === undefined || keys === null) return structuredClone(this.data);
		if (typeof keys === "string") keys = [keys];
		if (Array.isArray(keys)) {
			const out: Record<string, unknown> = {};
			for (const key of keys) if (key in this.data) out[key] = structuredClone(this.data[key]);
			return out;
		}
		const out: Record<string, unknown> = {};
		for (const [key, fallback] of Object.entries(keys)) out[key] = key in this.data ? structuredClone(this.data[key]) : fallback;
		return out;
	}

	async set(items: Record<string, unknown>): Promise<void> {
		const changes: Record<string, { oldValue?: unknown; newValue?: unknown }> = {};
		for (const [key, value] of Object.entries(items)) {
			changes[key] = { oldValue: this.data[key], newValue: value };
			this.data[key] = structuredClone(value);
		}
		this.changed(changes);
	}

	async remove(keys: string | string[]): Promise<void> {
		const changes: Record<string, { oldValue?: unknown; newValue?: unknown }> = {};
		for (const key of typeof keys === "string" ? [keys] : keys) {
			if (!(key in this.data)) continue;
			changes[key] = { oldValue: this.data[key] };
			delete this.data[key];
		}
		this.changed(changes);
	}

	onChanged(listener: (changes: Record<string, unknown>, area: "local") => void): void {
		this.listeners.add(listener as (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, area: "local") => void);
	}

	/** Writes now, for quitting. */
	flush(): void {
		clearTimeout(this.writing);
		this.writing = undefined;
		mkdirSync(dirname(this.file), { recursive: true });
		const temp = `${this.file}.tmp`;
		writeFileSync(temp, JSON.stringify(this.data));
		renameSync(temp, this.file);
	}

	private changed(changes: Record<string, { oldValue?: unknown; newValue?: unknown }>): void {
		if (!Object.keys(changes).length) return;
		clearTimeout(this.writing);
		this.writing = setTimeout(() => this.flush(), 250);
		for (const listener of this.listeners) {
			try {
				listener(changes, "local");
			} catch (error) {
				console.error("BitChord: storage listener", error);
			}
		}
	}
}

let extensionStorage: FileStorage | null = null;
/** The extension's storage file, same path the Electron build used. */
export function sharedStorage(): FileStorage {
	extensionStorage ??= new FileStorage(dataFile("bitchord-extension.json"));
	return extensionStorage;
}

// ---- The app's own config (Music/BitChord/config/settings.json) ------------------

let configCache: Record<string, unknown> = {};
let configLoaded = false;
let configWriting: ReturnType<typeof setTimeout> | undefined;

function configFile(): string {
	return join(appRoot(), "config", "settings.json");
}

function loadConfig(): void {
	if (configLoaded) return;
	configLoaded = true;
	try {
		configCache = JSON.parse(readFileSync(configFile(), "utf8")) as Record<string, unknown>;
	} catch {
		configCache = {};
	}
}

/** A snapshot of everything saved so far. */
export function configGet(): Record<string, unknown> {
	loadConfig();
	return structuredClone(configCache);
}

/** Merges [patch] into the saved config and schedules a debounced write. */
export function configSet(patch: Record<string, unknown>): void {
	loadConfig();
	for (const [key, value] of Object.entries(patch)) {
		configCache[key] = structuredClone(value);
	}
	scheduleConfigFlush();
}

/** Writes immediately, for quitting. */
export function configFlush(): void {
	if (configWriting) {
		clearTimeout(configWriting);
		configWriting = undefined;
	}
	const file = configFile();
	mkdirSync(dirname(file), { recursive: true });
	const temp = `${file}.tmp`;
	writeFileSync(temp, JSON.stringify(configCache, null, 2));
	renameSync(temp, file);
}

function scheduleConfigFlush(): void {
	if (configWriting) clearTimeout(configWriting);
	configWriting = setTimeout(() => {
		configWriting = undefined;
		configFlush();
	}, 250);
}

// ---- Last played track (Music/BitChord/config/playback.json) ----------------------

export interface SavedPlaybackTrack {
	videoId: string;
	title: string;
	artists: { name: string; id: string | null }[];
	album: { name: string; id: string | null } | null;
	durationSec: number | null;
	explicit: boolean;
	thumbnail: string | null;
	index: number | null;
	plays: string | null;
}

export interface SavedPlaybackSource {
	title: string;
	type: string;
	id?: string;
}

export interface SavedPlayback {
	accountId: string | null;
	track: SavedPlaybackTrack;
	positionSec: number;
	durationSec: number;
	source: SavedPlaybackSource | null;
	savedAt: number;
}

let playbackCache: SavedPlayback | null = null;
let playbackLoaded = false;
let playbackWriting: ReturnType<typeof setTimeout> | undefined;

function playbackFile(): string {
	return join(appRoot(), "config", "playback.json");
}

function normalizePlayback(raw: unknown): SavedPlayback | null {
	if (!raw || typeof raw !== "object") return null;
	const obj = raw as Partial<SavedPlayback>;
	const t = obj.track as Partial<SavedPlaybackTrack> | undefined;
	if (!t || typeof t !== "object" || typeof t.videoId !== "string" || !t.videoId) return null;
	const pos = Number(obj.positionSec);
	const dur = Number(obj.durationSec);
	return {
		accountId: typeof obj.accountId === "string" ? obj.accountId : null,
		track: {
			videoId: t.videoId,
			title: typeof t.title === "string" ? t.title : "",
			artists: Array.isArray(t.artists)
				? t.artists
					.filter((a): a is SavedPlaybackTrack["artists"][number] => !!a && typeof a.name === "string")
					.map((a) => ({ name: a.name, id: typeof a.id === "string" ? a.id : null }))
				: [],
			album:
				t.album && typeof t.album === "object" && typeof t.album.name === "string"
					? { name: t.album.name, id: typeof t.album.id === "string" ? t.album.id : null }
					: null,
			durationSec: typeof t.durationSec === "number" && Number.isFinite(t.durationSec) && t.durationSec > 0 ? t.durationSec : null,
			explicit: Boolean(t.explicit),
			thumbnail: typeof t.thumbnail === "string" ? t.thumbnail : null,
			index: typeof t.index === "number" && Number.isFinite(t.index) ? t.index : null,
			plays: typeof t.plays === "string" ? t.plays : null,
		},
		positionSec: Number.isFinite(pos) && pos >= 0 ? pos : 0,
		durationSec: Number.isFinite(dur) && dur >= 0 ? dur : 0,
		source:
			obj.source && typeof obj.source === "object" && typeof obj.source.title === "string" && typeof obj.source.type === "string"
				? {
					title: obj.source.title,
					type: obj.source.type,
					...(typeof obj.source.id === "string" && { id: obj.source.id }),
				}
				: null,
		savedAt: Number(obj.savedAt) || Date.now(),
	};
}

function loadPlayback(): void {
	if (playbackLoaded) return;
	playbackLoaded = true;
	try {
		playbackCache = normalizePlayback(JSON.parse(readFileSync(playbackFile(), "utf8")));
	} catch {
		playbackCache = null;
	}
}

export function playbackGet(): SavedPlayback | null {
	loadPlayback();
	return playbackCache ? structuredClone(playbackCache) : null;
}

export function playbackSet(state: unknown): void {
	loadPlayback();
	playbackCache = normalizePlayback(state);
	if (playbackWriting) clearTimeout(playbackWriting);
	playbackWriting = setTimeout(() => {
		playbackWriting = undefined;
		playbackFlush();
	}, 250);
}

/** Debounced by playbackSet; call for quitting. */
export function playbackFlush(): void {
	if (playbackWriting) {
		clearTimeout(playbackWriting);
		playbackWriting = undefined;
	}
	const file = playbackFile();
	mkdirSync(dirname(file), { recursive: true });
	const temp = `${file}.tmp`;
	writeFileSync(temp, JSON.stringify(playbackCache));
	renameSync(temp, file);
}

/** Writes everything pending, for quitting. */
export function flushAllStores(): void {
	try {
		extensionStorage?.flush();
	} catch {
		// Best effort on the way out.
	}
	try {
		configFlush();
	} catch {
		// Best effort on the way out.
	}
	try {
		if (playbackCache !== null) playbackFlush();
	} catch {
		// Best effort on the way out.
	}
}
