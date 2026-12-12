import { expect, test } from "bun:test";
import { startProxy } from "./proxy";

/** The loopback proxy, against a local upstream: no outside network. */
test("proxy answers the relay probe, rejects bad routes, and relays party traffic", async () => {
	const seen: { origin: string | null; url: string; host: string | null }[] = [];
	const upstream = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch(req, server) {
			if (req.headers.get("upgrade")?.toLowerCase() === "websocket") {
				if (server.upgrade(req)) return undefined;
				return new Response(null, { status: 500 });
			}
			seen.push({ origin: req.headers.get("origin"), url: req.url, host: req.headers.get("host") });
			return new Response("upstream-body");
		},
		websocket: {
			message(ws, msg) {
				ws.send(`echo:${msg}`);
			},
		},
	});
	const upPort = upstream.port;

	const proxy = startProxy({ partyServer: "" });
	try {
		const base = proxy.url;

		const ping = await fetch(`${base}/__bitchord-ping`);
		expect(ping.status).toBe(200);
		expect(await ping.text()).toBe("bitchord");

		const missing = await fetch(`${base}/nope`);
		expect(missing.status).toBe(404);

		const traversal = await fetch(`${base}/yt/../evil/x`);
		expect([400, 404]).toContain(traversal.status);

		const wrongMethod = await fetch(`${base}/media/example.com/x.mp3`, { method: "POST" });
		expect(wrongMethod.status).toBe(405);

		const party = await fetch(`${base}/party/127.0.0.1:${upPort}/room/msg?x=1`, {
			headers: { Origin: "http://localhost:5173" },
		});
		expect(party.status).toBe(200);
		expect(await party.text()).toBe("upstream-body");
		expect(party.headers.get("access-control-allow-origin")).toBe("*");
		expect(seen).toHaveLength(1);
		expect(seen[0]?.origin).toBeNull();
		expect(seen[0]?.url).toBe(`http://127.0.0.1:${upPort}/room/msg?x=1`);
		// The loopback Host must not ride upstream: Bun's fetch verifies
		// TLS against an explicit Host header, which broke every forward.
		expect(seen[0]?.host).toBe(`127.0.0.1:${upPort}`);

		const ws = new WebSocket(`${base.replace("http", "ws")}/party/127.0.0.1:${upPort}/socket`);
		const echoed = await new Promise<string>((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error("websocket relay timed out")), 5000);
			ws.onopen = () => ws.send("hello");
			ws.onmessage = (event) => {
				clearTimeout(timer);
				resolve(String(event.data));
			};
			ws.onerror = () => reject(new Error("websocket error"));
		});
		expect(echoed).toBe("echo:hello");
		ws.close();
	} finally {
		proxy.stop();
		upstream.stop();
	}
});

test("proxy forwards even when the global fetch is patched (no self-recursion)", async () => {
	const { sessionFetch } = await import("./net");
	const realFetch = globalThis.fetch;
	globalThis.fetch = sessionFetch as typeof fetch;
	const upstream = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch() {
			return new Response("upstream-body");
		},
	});
	const proxy = startProxy({ partyServer: "" });
	try {
		// main.ts replaces global fetch with sessionFetch; if the proxy (or
		// sessionFetch itself) called back into the patched global, this
		// would die with Maximum call stack size exceeded (502), as the
		// Electron branch avoids by using the session's own stack.
		const response = await fetch(`${proxy.url}/party/127.0.0.1:${upstream.port}/x`);
		expect(response.status).toBe(200);
		expect(await response.text()).toBe("upstream-body");
	} finally {
		globalThis.fetch = realFetch;
		proxy.stop();
		upstream.stop();
	}
});

test("proxy answers CORS preflight without forwarding upstream", async () => {
	const proxy = startProxy({ partyServer: "" });
	try {
		const preflight = await fetch(`${proxy.url}/yt/www.youtube.com/youtubei/v1/browse`, {
			method: "OPTIONS",
			headers: {
				Origin: "http://localhost:5173",
				"Access-Control-Request-Method": "POST",
				"Access-Control-Request-Headers": "content-type",
			},
		});
		expect(preflight.status).toBe(204);
		expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
		expect(preflight.headers.get("access-control-allow-methods")).toContain("POST");
		expect(preflight.headers.get("access-control-allow-headers")).toContain("content-type");
	} finally {
		proxy.stop();
	}
});
