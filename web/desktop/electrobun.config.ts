import type { ElectrobunConfig } from "electrobun";
import pkg from "./package.json";

// BitChord for Windows, macOS and Linux (web/desktop): the web player in an
// Electrobun window, with the extension's work done in the Bun main process.
// The version rides package.json, so the release workflow's `npm pkg set`
// versions this build the same way it versions the Electron one.
export default {
	app: {
		name: "BitChord",
		identifier: "in.bitchord.desktop",
		version: (pkg as { version: string }).version,
	},
	runtime: {
		// The tray keeps BitChord running with its window hidden; closing the
		// last window must not quit the process (the tray menu quits instead).
		exitOnLastWindowClosed: false,
	},
	release: {
		// Where `hutch electrobun publish` uploads artifacts and where
		// installed apps look for updates. Empty keeps today's behavior:
		// full local builds with no delta patches and no update checks.
		baseUrl: process.env.BITCHORD_RELEASE_BASE_URL?.trim() ?? "",
	},
	build: {
		mainProcess: "bun",
		bun: {
			entrypoint: "src/bun/main.ts",
		},
		// scripts/eb-build.mjs fills .eb-stage/mainview from web/app's
		// build (index.html with the relay injected, then its assets).
		copy: {
			// No trailing slash on the dest: hutch rejects directory dests.
			".eb-stage/mainview/**/*": "views/mainview",
			"build/icon.png": "assets/icon.png",
			"build/tray.png": "assets/tray.png",
		},
		buildFolder: "eb-build",
		artifactFolder: "eb-release",
		mac: {
			bundleCEF: false,
		},
		linux: {
			// Chromium renderer: WebKitGTK's web process SIGABRTs on this
			// system (missing GStreamer audio sink among others), and CEF is
			// the documented Linux recommendation anyway.
			bundleCEF: true,
			defaultRenderer: "cef",
		},
		win: {
			bundleCEF: false,
		},
	},
} satisfies ElectrobunConfig;
