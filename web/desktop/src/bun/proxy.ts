/**
 * The loopback proxy: Electrobun has no webRequest/DNR layer, so the page's
 * direct traffic that the Electron build rewrote in-flight goes through here
 * instead. The page (innertube.ts, the Shaka request filter, the party
 * client) rewrites hosts to this server when `window.bitchordDesktop` carries
 * a `proxyBase`; nothing leaves the page unless it opts in.
 *
 * Routes (all strip the page's Origin before forwarding):
 * - `/yt/<host>/<path>` — YouTube with the web-client impersonation the old
 *   header rules applied (rules.ts): InnerTube origins per host, plain
 *   forwarding for BotGuard's jnn, no Origin at all for VISIONOS media.
 * - `/media/<host>/<path>` — addon audio with no Origin (the old
 *   `bitchord-media://`, for CDNs that 403 any Origin), Range forwarding.
 * - `/party/*` — Listen Together HTTP and WebSocket with no Origin, as the
 *   old build sent it; the server treats origin-less traffic as native.
 * Every proxied HTTP answer carries `Access-Control-Allow-Origin: *`, the way
 * the old response rules did.
 */

/** Hosts the page talks to through /yt, with the Origin they are served. */
const YT_ORIGIN: Record<string, string> = {
	"music.youtube.com": "https://music.youtube.com",
	"www.youtube.com": "https://www.youtube.com",
	"youtube.com": "https://www.youtube.com",
	"s.youtube.com": "https://music.youtube.com",
	"googlevideo.com": "https://www.youtube.com",
};

const CORS = { "Access-Control-Allow-Origin": "*" };

function stripOrigin(headers: Headers): void {
	headers.delete("origin");
	headers.delete("referer");
	headers.delete("x-origin");
	// Loopback connection details must never ride upstream: Bun's fetch
	// verifies TLS against an explicit Host header, so forwarding it breaks
	// every https upstream with UNABLE_TO_VERIFY_LEAF_SIGNATURE.
	headers.delete("host");
	headers.delete("connection");
	headers.delete("keep-alive");
	headers.delete("proxy-connection");
	headers.delete("transfer-encoding");
	headers.delete("upgrade");
}

function upstreamOf(prefix: string, url: URL): URL | null {
	const rest = url.pathname.slice(prefix.length);
	if (!rest || rest.startsWith("/")) return null;
	const slash = rest.indexOf("/");
	const host = slash < 0 ? rest : rest.slice(0, slash);
	const path = slash < 0 ? "/" : rest.slice(slash);
	if (!host || host.includes("..") || /[\s@]/.test(host)) return null;
	return new URL(`https://${host}${path}${url.search}`);
}

async function passThrough(upstream: string | URL, init: RequestInit, expose = ""): Promise<Response> {
	let response: Response;
	try {
		response = await fetch(upstream.toString(), init);
	} catch (error) {
		console.warn(`BitChord: proxy fetch failed`, error);
		return new Response(null, { status: 502, headers: CORS });
	}
	const headers = new Headers();
	response.headers.forEach((value, key) => {
		if (/^(access-control-|content-encoding$|transfer-encoding$)/i.test(key)) return;
		try {
			headers.set(key, value);
		} catch {
			// A header the runtime refuses; the body still streams.
		}
	});
	headers.set("Access-Control-Allow-Origin", "*");
	if (expose) headers.set("Access-Control-Expose-Headers", expose);
	return new Response(response.body, { status: response.status, headers });
}

/** InnerTube/session/player/segment traffic with YouTube-client headers. */
async function proxyYouTube(req: Request, url: URL): Promise<Response> {
	const upstream = upstreamOf("/yt/", url);
	if (!upstream) return new Response(null, { status: 400, headers: CORS });
	const headers = new Headers(req.headers);
	stripOrigin(headers);
	const host = upstream.hostname;
	// BotGuard's jnn already allows any origin and refuses a rewritten one.
	const jnn = host === "www.youtube.com" && upstream.pathname.startsWith("/api/jnn/");
	// VISIONOS URLs are fetched with no Origin at all, as on Android.
	const visionOS = url.searchParams.has("c", "VISIONOS");
	const origin = YT_ORIGIN[host];
	if (origin && !jnn && !visionOS) {
		headers.set("Origin", origin);
		headers.set("Referer", `${origin}/`);
		headers.set("X-Origin", origin);
	}
	if (upstream.pathname.startsWith("/youtubei/")) headers.set("Content-Type", "text/plain;charset=UTF-8");
	const init: RequestInit = { method: req.method, headers, credentials: "omit" };
	if (req.method !== "GET" && req.method !== "HEAD") init.body = req.body;
	return passThrough(upstream, init);
}

const FORWARDED_MEDIA = new Set(["range", "if-range", "accept"]);

/** Addon audio with no Origin and Range forwarding. */
async function proxyMedia(req: Request, url: URL): Promise<Response> {
	const upstream = upstreamOf("/media/", url);
	if (!upstream) return new Response(null, { status: 400, headers: CORS });
	if (req.method !== "GET" && req.method !== "HEAD") return new Response(null, { status: 405, headers: CORS });
	const headers = new Headers();
	req.headers.forEach((value, key) => {
		if (FORWARDED_MEDIA.has(key.toLowerCase())) headers.set(key, value);
	});
	headers.set("User-Agent", "BitChord/electrobun");
	return passThrough(upstream, { method: req.method, headers, credentials: "omit" }, "Content-Length, Content-Range, Content-Type, Accept-Ranges");
}

export interface ProxyOptions {
	/** The Listen Together server, e.g. https://party.example.com. */
	partyServer: string;
}

export interface StartedProxy {
	/** e.g. http://127.0.0.1:51234 — handed to the page as proxyBase. */
	url: string;
	stop(): void;
}

/**
 * Starts the loopback proxy. The relay (relay.ts) probes ports 48151–48160
 * for `/__bitchord-ping`, so the first free one wins; read it from `url`.
 */
export function startProxy(options: ProxyOptions): StartedProxy {
	const partyBase = options.partyServer.replace(/\/+$/, "");
	const serve = (port: number) =>
		Bun.serve<{ upstream: string; protocols?: string[] }>({
			hostname: "127.0.0.1",
			port,
			async fetch(req, server) {
			const url = new URL(req.url);
			// CORS preflight: the page JSON POSTs (InnerTube, party API) are
			// cross-origin to this loopback server, so the browser asks first.
			// Answer directly; never forward OPTIONS upstream.
			if (req.method === "OPTIONS") {
				return new Response(null, {
					status: 204,
					headers: {
						...CORS,
						"Access-Control-Allow-Methods": "GET, POST, HEAD, OPTIONS",
						"Access-Control-Allow-Headers": req.headers.get("access-control-request-headers") ?? "*",
						"Access-Control-Max-Age": "86400",
					},
				});
			}
			// The view relay startup probe (relay.ts): answers which port this is.
			if (url.pathname === "/__bitchord-ping") return new Response("bitchord", { headers: CORS });
			if (url.pathname === "/yt/" || url.pathname.startsWith("/yt/")) return proxyYouTube(req, url);
			if (url.pathname === "/media/" || url.pathname.startsWith("/media/")) return proxyMedia(req, url);
			if (url.pathname === "/party/" || url.pathname.startsWith("/party/")) {
				// `/party/<host>/<rest>`, mirroring /yt and /media: any party
				// server, with the page's Origin stripped (the server treats
				// origin-less traffic as native, as the Electron build sent).
				const rest = url.pathname.slice("/party/".length);
				const slash = rest.indexOf("/");
				const host = slash < 0 ? rest : rest.slice(0, slash);
				const path = slash < 0 ? "/" : rest.slice(slash);
				if (!host || host.includes("..") || /[\s@]/.test(host)) return new Response(null, { status: 400, headers: CORS });
				if (req.headers.get("upgrade")?.toLowerCase() === "websocket") {
					const loopback = host.startsWith("127.") || host.startsWith("localhost") || host.startsWith("[::1]");
					const upstream = `${loopback ? "ws" : "wss"}://${host}${path}${url.search}`;
					const protocols = req.headers.get("sec-websocket-protocol")?.split(",").map((s) => s.trim()).filter(Boolean);
					if (server.upgrade(req, { data: { upstream, protocols } })) return undefined;
					return new Response("WebSocket upgrade failed", { status: 500 });
				}
				const scheme = host.startsWith("127.") || host.startsWith("localhost") ? "http" : "https";
				const upstream = `${scheme}://${host}${path}${url.search}`;
				const headers = new Headers(req.headers);
				headers.delete("host");
				stripOrigin(headers);
				const init: RequestInit = { method: req.method, headers };
				if (req.method !== "GET" && req.method !== "HEAD") init.body = req.body;
				return passThrough(upstream, init);
			}
			return new Response("Not found", { status: 404, headers: CORS });
		},
		websocket: {
			open(ws) {
				const { upstream, protocols } = ws.data;
				try {
					const upstreamWs = new WebSocket(upstream, protocols);
					(upstreamWs as unknown as { binaryType: string }).binaryType = "arraybuffer";
					(ws as unknown as { __upstream?: unknown }).__upstream = upstreamWs;
					upstreamWs.onopen = () => {
						(((ws as unknown as { __queue?: Array<string | ArrayBuffer> }).__queue ?? []).splice(0).forEach((m) => upstreamWs.send(m as string)));
					};
					upstreamWs.onmessage = (event) => ws.send(event.data);
					upstreamWs.onerror = () => ws.close(1011, "upstream error");
					upstreamWs.onclose = (event) => {
						try {
							ws.close(event.code, event.reason);
						} catch {
							// Already gone.
						}
					};
				} catch {
					ws.close(1011, "upstream dial failed");
				}
			},
			message(ws, message) {
				const upstream = (ws as unknown as { __upstream?: WebSocket }).__upstream;
				if (upstream && upstream.readyState === WebSocket.OPEN) {
					upstream.send(message as string);
				} else {
					const queue = ((ws as unknown as { __queue?: Array<string | ArrayBuffer> }).__queue ??= []);
					queue.push(message as string);
				}
			},
			close(ws) {
				try {
					(ws as unknown as { __upstream?: WebSocket }).__upstream?.close();
				} catch {
					// Already gone.
				}
			},
		},
	});
	let server: ReturnType<typeof serve> | null = null;
	let lastError: unknown = null;
	for (let port = 48151; port < 48161 && !server; port++) {
		try {
			server = serve(port);
		} catch (error) {
			lastError = error;
		}
	}
	if (!server) throw lastError instanceof Error ? lastError : new Error("BitChord: no free loopback port");
	const running = server;
	return { url: `http://127.0.0.1:${running.port}`, stop: () => running.stop() };
}
