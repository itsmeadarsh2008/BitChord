import { existsSync, mkdirSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { extname, join, normalize, relative, sep } from "node:path";
import { Utils } from "electrobun/main";
import { appRoot } from "./paths";

/**
 * Downloads land in the app's own folder (Music/BitChord/downloads). The page
 * sends a name and the bytes; the name is cleaned here, never trusted as a path,
 * and only files inside that folder can be revealed.
 */
const MAX_BYTES = 1024 * 1024 * 1024;
const AUDIO_EXTENSIONS = new Set([".flac", ".m4a", ".mp3", ".opus", ".ogg", ".webm", ".wav", ".aac", ".alac", ".mp4"]);

function downloadsDir(): string {
	const dir = join(appRoot(), "downloads");
	mkdirSync(dir, { recursive: true });
	return dir;
}

/** "AC/DC: Back in Black?" → "AC-DC- Back in Black", trimmed of what Windows refuses. */
function isBadFileChar(ch: string): boolean {
	if (ch.length !== 1) return true;
	const code = ch.codePointAt(0) ?? 0;
	if (code < 32) return true;
	return [60, 62, 58, 34, 47, 92, 124, 63, 42].includes(code);
}

function cleanName(name: string): string {
	const cleaned = [...name]
		.map((ch) => (isBadFileChar(ch) ? "-" : ch))
		.join("")
		.replace(/[. ]+$/g, "")
		.trim()
		.slice(0, 150);
	return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(cleaned) || !cleaned ? "Track" : cleaned;
}

/** Writes [bytes] as [name].[extension] (numbered when taken) and returns the full path, or null if refused. */
export async function saveDownload(name: unknown, extension: unknown, bytes: unknown): Promise<string | null> {
	if (typeof name !== "string" || typeof extension !== "string" || !(bytes instanceof Uint8Array)) return null;
	const ext = `.${extension.toLowerCase().replace(/[^a-z0-9]/g, "")}`;
	if (!AUDIO_EXTENSIONS.has(ext) || bytes.byteLength === 0 || bytes.byteLength > MAX_BYTES) return null;
	const dir = downloadsDir();
	const base = cleanName(name);
	let path = join(dir, base + ext);
	for (let n = 2; existsSync(path); n++) path = join(dir, `${base} (${n})${ext}`);
	await writeFile(path, bytes);
	return path;
}

/** Shows [path] in the file manager, if it's a download; otherwise opens the downloads folder. */
export function revealDownload(path: unknown): boolean {
	const dir = downloadsDir();
	if (typeof path === "string") {
		const target = normalize(path);
		const rel = relative(dir, target);
		if (rel && !rel.startsWith("..") && !rel.includes(`..${sep}`) && AUDIO_EXTENSIONS.has(extname(target).toLowerCase()) && existsSync(target)) {
			Utils.showItemInFolder(target);
			return true;
		}
	}
	void Utils.openPath(dir);
	return false;
}
