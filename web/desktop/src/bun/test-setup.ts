import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock } from "bun:test";

/**
 * Preload for the Bun-side committed tests (`pnpm test:bun`). The units
 * under test run in the Electrobun shell, so this file stands in the
 * native layer: a fresh temp HOME isolates the user-data folders, and a
 * stub `electrobun/main` serves the session cookies and install identity.
 */

const home = mkdtempSync(join(tmpdir(), "bitchord-eb-test-"));
process.env.HOME = home;
process.env.XDG_CONFIG_HOME = join(home, ".config");
// Bun caches os.homedir() at startup, so HOME alone cannot redirect the
// music folder: point XDG_MUSIC_DIR (read on every call) at the temp dir.
process.env.XDG_MUSIC_DIR = join(home, "Music");

export interface StubCookie {
	name: string;
	value: string;
	domain: string;
	path: string;
	secure?: boolean;
}

let installId = "test-install-id";
const jar: StubCookie[] = [];

mock.module("electrobun/main", () => ({
	app: { getInstallationId: () => installId },
	Utils: {
		showItemInFolder: () => {},
		openPath: () => {},
		openExternal: () => true,
	},
	Session: {
		fromPartition: () => ({
			cookies: {
				get: () => [...jar],
				set: () => {},
				onChanged: () => () => {},
			},
		}),
	},
	BrowserWindow: class {},
}));

declare global {
	var __ebTest:
		| {
				setInstallId(id: string): void;
				setCookies(cookies: StubCookie[]): void;
		  }
		| undefined;
}

globalThis.__ebTest = {
	setInstallId: (id: string) => {
		installId = id;
	},
	setCookies: (cookies: StubCookie[]) => {
		jar.length = 0;
		jar.push(...cookies);
	},
};
