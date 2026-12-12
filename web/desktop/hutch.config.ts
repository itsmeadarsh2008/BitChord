export default {
	scripts: {
		install: ["hutch", "install", "--frozen-lockfile"],
		// The site, the relay, and the window: builds web/app, injects the
		// Electrobun relay into its index.html, and stages views/mainview.
		// Needs VITE_PARTY_SERVER_URL, as web/app's build does.
		build: "node scripts/eb-build.mjs",
		// Typechecks the Bun main process and the view relay against the
		// projected devkit (run `hutch electrobun prepare` first).
		typecheck: "hutch pm exec -- tsc -p tsconfig.electrobun.json",
		// The app against the dev site (web/app dev on :5173), with DevTools.
		dev: "node scripts/eb-dev.mjs",
		// The staged app, as `hutch electrobun run` ships it.
		run: "hutch electrobun run",
		// The installer for this OS (run `build` first).
		dist: "hutch electrobun build",
	},
};
