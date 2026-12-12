import { cookiesForUrl } from "./cookies";
import { OWN_REQUEST_HEADER, ruledRequestHeaders } from "./dnrRules";

/**
 * The transport underneath everything: captured before installBrowserGlobals
 * replaces the global with sessionFetch (the Electron build uses the
 * session's own Chromium stack, which no patch can loop back into).
 */
const nativeFetch = globalThis.fetch.bind(globalThis);

/**
 * The lib code's `fetch`, made with the app's cookies and header rules. The
 * Electron build runs this through the session's Chromium stack; here it is
 * Bun's fetch with a cookie jar read from the shared session (cookies.ts):
 * sign-in windows write the jar, these reads send it back.
 */

function cookieHeader(url: string): string | null {
	const cookies = cookiesForUrl(url).filter((c) => c.value !== "");
	if (!cookies.length) return null;
	return cookies.map((c) => `${c.name}=${c.value}`).join("; ");
}

function hostOf(url: string): string | null {
	try {
		return new URL(url).hostname || null;
	} catch {
		return null;
	}
}

/**
 * [initiator] is the page hostname the DNR `initiatorDomains` see. The main
 * process's own fetches carry OWN_REQUEST_HEADER (removed before sending),
 * which marks them as the extension's own (`tabIds: [-1]`).
 */
export async function sessionFetch(
	input: string | URL | Request,
	init?: RequestInit,
	initiator: string | null = null,
): Promise<Response> {
	const url = input instanceof Request ? input.url : String(input);
	const headers = ruledRequestHeaders(url, initiator, init?.headers ?? (input instanceof Request ? input.headers : undefined));
	if (!headers.has("cookie")) {
		const jar = cookieHeader(url);
		if (jar) headers.set("cookie", jar);
	}
	const own = headers.has(OWN_REQUEST_HEADER);
	if (own) headers.delete(OWN_REQUEST_HEADER);
	const response = await nativeFetch(input instanceof Request ? input : url, { ...init, headers });
	// Electron leaves Response.url unset; the lib code reports it back to the page.
	if (!response.url) Object.defineProperty(response, "url", { value: url });
	return response;
}

export { OWN_REQUEST_HEADER };
