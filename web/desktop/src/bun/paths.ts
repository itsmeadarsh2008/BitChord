import { existsSync, mkdirSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { env } from "node:process";

/**
 * The app's folders. Electrobun's own Utils.paths are identifier-based, which
 * would orphan existing installs, so the Electron-compatible locations are
 * computed here instead: the same folders the Electron build has always used.
 */

const home = homedir();

function configHome(): string {
	return env.XDG_CONFIG_HOME || join(home, ".config");
}

function musicDir(): string {
	if (process.platform === "win32") {
		const profile = env.USERPROFILE || home;
		return join(profile, "Music");
	}
	if (process.platform === "darwin") return join(home, "Music");
	return env.XDG_MUSIC_DIR || join(home, "Music");
}

/** Dev builds keep their own data, so they never clobber a release install. */
export const DEV = process.argv.includes("--dev");

/** The app's own folder in the user's Music directory. */
export function appRoot(): string {
	return join(musicDir(), DEV ? "BitChord-Dev" : "BitChord");
}

/** The user-data folder (settings, cookies, keychain): the Electron one's. */
export function userDataDir(): string {
	if (process.platform === "win32") return join(env.APPDATA || join(home, "AppData", "Roaming"), "BitChord");
	if (process.platform === "darwin") return join(home, "Library", "Application Support", "BitChord");
	const dir = join(configHome(), DEV ? "BitChord-Dev" : "BitChord");
	return dir;
}

export const APP_SUBFOLDERS = ["cache", "config", "thumbnails", "downloads", "lyrics"] as const;

/** Creates the app folder and its subfolders. Returns the root path. */
export function ensureAppFolders(): string {
	const root = appRoot();
	mkdirSync(root, { recursive: true });
	for (const name of APP_SUBFOLDERS) mkdirSync(join(root, name), { recursive: true });
	mkdirSync(userDataDir(), { recursive: true });
	return root;
}

/** A scratch folder for the run (media proxy chunks never touch disk). */
export function tempDir(): string {
	return tmpdir();
}

export function dataFile(name: string): string {
	const dir = userDataDir();
	if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
	return join(dir, name);
}
