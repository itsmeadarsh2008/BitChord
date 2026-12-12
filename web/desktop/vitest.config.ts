import { defineConfig } from "vitest/config";

// The Electrobun devkit (.hutch/) ships its own bun:test suites, which can
// never run under vitest. Only the app's own src/ tests run here.
export default defineConfig({
	test: {
		include: ["src/**/*.test.ts"],
		exclude: ["node_modules/**", ".hutch/**", ".eb-stage/**", "renderer/**", "out/**", "release/**", "**/*.bun.test.ts"],
	},
});
