import { sessionFetch } from "./net";
import { onCookieChanged, cookiesForUrl } from "./cookies";
import { updateRules, type Rule } from "./dnrRules";
import { sharedStorage } from "./stores";
import { browserWindows, openBrowserWindow, opensInApp, openExternally } from "./windows";

/**
 * The `browser` namespace the extension's lib code runs against
 * (web/extension/lib). Same shape as the Electron preload's shim; the
 * transports underneath are Electrobun's (Session cookies, Bun fetch, the
 * loopback proxy) instead of Chromium's.
 *
 * Delta: `scripting.executeScript` cannot read page JavaScript under
 * Electrobun (no eval-with-result), so reading a Discord token out of a
 * discord.com tab — and therefore linking Discord in this build — is
 * unsupported. `tabs` and `openExtensionPage` fail that flow fast with a
 * clear error instead of polling for two minutes.
 */

export interface TabsHost {
	openExtensionPage(path: string): Promise<void>;
	closeTab(id: number): Promise<void>;
}

const DISCORD_UNSUPPORTED = "Discord sign-in isn't available in this desktop build (it needs to read a discord.com tab, which this runtime doesn't allow). Spotify, YouTube Music and Listen Together are unaffected.";



function queryTabs(url: string): { id: number; url: string }[] {
	// `url` matches by host (the lib passes patterns like
	// 'https://discord.com/*' after a PATTERN_PREFIX_RE strip).
	const host = url.replace(/^https?:\/\//, "").split("/")[0] ?? "";
	const hostRe = new RegExp(`^${host.replace(/\./g, "\\.").replace(/\*/g, ".*")}$`);
	return browserWindows()
		.filter((w) => {
			try {
				return hostRe.test(new URL(w.url).hostname);
			} catch {
				return false;
			}
		})
		.map((w) => ({ id: w.id, url: w.url }));
}

function runTime(browserOrigin: string) {
	const extension = {
		getURL: (path: string) => `${browserOrigin.replace(/\/+$/, "")}${path.startsWith("/") ? path : `/${path}`}`,
	};
	return {
		getURL: extension.getURL,
		getManifest: () => ({ version: "1.10.0", manifest_version: 3, name: "BitChord" }),
	};
}

export function makeBrowser(tabsHost: TabsHost, browserOrigin: string) {
	const runtime = runTime(browserOrigin);
	const storage = sharedStorage();
	return {
		runtime: {
			...runtime,
			onMessage: {
				addListener() {
					// Dispatch-only: nothing in the main process listens.
				},
			},
			sendMessage() {
				return Promise.reject(new Error("browser.runtime.sendMessage is page-only"));
			},
		},
		storage: {
			local: {
				get: (keys?: unknown) => storage.get(keys as string | string[] | Record<string, unknown> | null | undefined),
				set: (items: Record<string, unknown>) => storage.set(items),
				remove: (keys: string | string[]) => storage.remove(keys),
			},
			onChanged: {
				addListener: (listener: (changes: Record<string, unknown>, area: string) => void) =>
					storage.onChanged(listener as (changes: Record<string, unknown>, area: "local") => void),
			},
		},
		permissions: {
			contains: () => Promise.resolve(false),
			request: () => Promise.resolve(true),
		},
		declarativeNetRequest: {
			updateDynamicRules: (options: { removeRuleIds?: number[]; addRules?: Rule[] }) => Promise.resolve(updateRules("dynamic", options)),
			updateSessionRules: (options: { removeRuleIds?: number[]; addRules?: Rule[] }) => Promise.resolve(updateRules("session", options)),
		},
		cookies: {
			get: async ({ url, name }: { url: string; name: string }) => {
				const found = cookiesForUrl(url).find((c) => c.name === name && c.value !== "");
				return found ? { ...found, session: true, hostOnly: false, storeId: "0" } : null;
			},
			getAll: async (details: { url?: string }) => {
				if (!details.url) return [];
				return cookiesForUrl(details.url).map((c) => ({ ...c, session: true, hostOnly: false, storeId: "0" }));
			},
			onChanged: {
				addListener: (listener: (change: { cookie: unknown; removed: boolean }) => void) =>
					onCookieChanged((cookie, removed) => listener({ cookie, removed })),
			},
		},
		tabs: {
			create: async ({ url }: { url: string }) => {
				if (url.startsWith(browserOrigin)) {
					const path = url.slice(browserOrigin.length);
					await tabsHost.openExtensionPage(path);
					return { id: -1, url };
				}
				if (opensInApp(url)) return { id: openBrowserWindow(url).webview.id, url };
				openExternally(url);
				return { id: -1, url };
			},
			query: async ({ url }: { url: string }) => queryTabs(url),
			remove: async (id: number | number[]) => {
				for (const tabId of Array.isArray(id) ? id : [id]) await tabsHost.closeTab(tabId);
			},
		},
		scripting: {
			executeScript: async () => {
				throw new Error(DISCORD_UNSUPPORTED);
			},
		},
	};
}

export type ShimmedBrowser = ReturnType<typeof makeBrowser>;

/**
 * Installs `browser`, `chrome` (the lib's manifest check reads it), a
 * Chromium-ish `navigator`, and the cookie-carrying `fetch`. Import this
 * module for its side effect, before the lib code runs.
 *
 * The lib code fetches through the global; net.ts captured the native fetch
 * at module load, so the override below never loops back into itself.
 */
export function installBrowserGlobals(tabsHost: TabsHost, browserOrigin: string): ShimmedBrowser {
	const shimmed = makeBrowser(tabsHost, browserOrigin);
	const globalScope = globalThis as Record<string, unknown>;
	globalScope.browser = shimmed;
	globalScope.chrome = { runtime: { id: "bitchord-desktop" } };
	Object.defineProperty(globalThis, "navigator", {
		value: { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36" },
		configurable: true,
	});
	globalScope.fetch = sessionFetch;
	return shimmed;
}
