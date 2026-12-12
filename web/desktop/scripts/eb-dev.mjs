import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";

/**
 * Development: the site with hot reload (web/app on :5173, relay injected)
 * and the Electrobun app against it (main in dev, opens the dev server).
 * Needs BITCHORD_PARTY_SERVER_URL for Listen Together, as the site does.
 */
const here = dirname(new URL(import.meta.url).pathname);
const desktop = resolve(here, "..");
const appDir = resolve(desktop, "..", "app");

const children = new Set();
function run(cmd, args, opts) {
	const child = spawn(cmd, args, { stdio: "inherit", shell: false, ...opts });
	children.add(child);
	child.on("exit", (code) => {
		children.delete(child);
		if (code !== 0 && code !== null) {
			for (const other of children) other.kill();
			process.exit(code);
		}
	});
	return child;
}

process.on("SIGINT", () => {
	for (const child of children) child.kill("SIGINT");
});
process.on("SIGTERM", () => {
	for (const child of children) child.kill("SIGTERM");
});

run(process.execPath, [resolve(appDir, "node_modules", "vite", "bin", "vite.js"), "--port", "5173", "--strictPort"], {
	cwd: appDir,
	env: { ...process.env, BITCHORD_EB_DEV: "1" },
});
run("hutch", ["electrobun", "dev", "--watch"], { cwd: desktop });
