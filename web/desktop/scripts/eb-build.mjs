import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

/**
 * Stages the desktop renderer: builds web/app, bundles the Electrobun relay,
 * and injects it into a copy of the app's index.html (before the app module,
 * so window.bitchordDesktop exists when the page reads it). Hutch then copies
 * .eb-stage/mainview to views/mainview (see electrobun.config.ts).
 *
 * Needs what web/app's build needs (VITE_PARTY_SERVER_URL for production).
 */

const here = dirname(new URL(import.meta.url).pathname);
const desktop = resolve(here, "..");
const appDir = resolve(desktop, "..", "app");
const stageDir = join(desktop, ".eb-stage", "mainview");
const devkit = join(desktop, ".hutch", "devkit");

function sh(cmd, args, opts = {}) {
	const result = spawnSync(cmd, args, { stdio: "inherit", ...opts });
	if (result.status !== 0) process.exit(result.status ?? 1);
}

async function main() {
	if (!existsSync(join(devkit, "package.json"))) {
		console.error("BitChord: missing .hutch/devkit — run `hutch electrobun prepare` in web/desktop first.");
		process.exit(1);
	}

	console.log("BitChord: building web/app…");
	sh(process.execPath, [join(appDir, "node_modules", "vite", "bin", "vite.js"), "build"], { cwd: appDir });

	console.log("BitChord: staging the renderer…");
	rmSync(join(desktop, ".eb-stage"), { recursive: true, force: true });
	mkdirSync(stageDir, { recursive: true });
	cpSync(join(appDir, "dist"), stageDir, { recursive: true });

	console.log("BitChord: bundling the relay…");
	const require = createRequire(join(desktop, "package.json"));
	const { buildSync } = require("esbuild");
	try {
		buildSync({
			entryPoints: [join(desktop, "src", "view", "relay.ts")],
			outfile: join(stageDir, "relay.js"),
			bundle: true,
			format: "esm",
			platform: "browser",
			minify: true,
			define: { __BITCHORD_PLATFORM__: JSON.stringify(process.platform) },
			alias: { "electrobun/view": join(devkit, "api", "browser", "index.ts") },
			logLevel: "warning",
		});
	} catch {
		process.exit(1);
	}

	console.log("BitChord: injecting the relay…");
	const index = join(stageDir, "index.html");
	const html = readFileSync(index, "utf8");
	const marker = '<script type="module"';
	const at = html.indexOf(marker);
	if (at < 0) {
		console.error("BitChord: no module script in the app's index.html; refusing to guess.");
		process.exit(1);
	}
	writeFileSync(index, `${html.slice(0, at)}<script type="module" src="./relay.js"></script>\n${html.slice(at)}`);
	console.log(`BitChord: staged ${stageDir}`);
}

await main();
