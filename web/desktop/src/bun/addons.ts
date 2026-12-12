import crypto, { type KeyObject } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import pkg from "../../package.json";
import {
	errorResponse,
	okResponse,
	type AddonAuthState,
	type AddonFetchParams,
	type AddonFetchResult,
	type BridgeErrorCode,
	type BridgeRequest,
	type BridgeResponse,
} from "@bitchord/shared/bridge";
import { dataFile } from "./paths";
import { sessionFetch } from "./net";
import { seal as sealText, unseal as unsealText } from "./keychain";

/**
 * The desktop's addon client (a port of web/desktop/src/addons.ts). The page
 * decides what to ask an addon; the requests themselves are made here, for the
 * same three reasons: CORS, credentials that never reach the page, and media
 * hosts that refuse an Origin. Only the platform seams move:
 * - OS keychain → keychain.ts (install-ID AES-GCM sealing; see its note).
 * - `bitchord-media://` serving → the loopback proxy (proxy.ts); the page's
 *   `proxied()` already routes addon audio through the desktop and learns the
 *   loopback shape alongside the custom scheme.
 * - Electron's `net.fetch`/`protocol`/`app` → Bun fetch, folders, version.
 */

// ---- Auth service ----------------------------------------------------------------

// Kept out of source like the Electron build (its esbuild define): set
// BITCHORD_ADDON_AUTH_URL in the environment. Empty disables addon auth.
const AUTH_URL = (process.env.BITCHORD_ADDON_AUTH_URL ?? "").trim().replace(/\/+$/u, "");
if (!AUTH_URL) console.warn("BitChord: BITCHORD_ADDON_AUTH_URL is not set: addons that ask for BitChord auth won’t work in this run.");
const VERSION = (pkg as { version: string }).version;

const TOKEN_HEADER = "X-BitChord-Token";
const PROOF_HEADER = "X-BitChord-Proof";
const PROOF_CONTEXT = "bitchord-addon-proof/v1";
const DESKTOP_CONTEXT = "bitchord-desktop-attest/v1";

/** Refreshed this long before expiry, so a request never carries a token about to lapse. */
const REFRESH_BEFORE_MS = 5 * 60_000;
/** One proof covers a burst of requests to the same host; addons accept one for 120 s. */
const PROOF_REUSE_MS = 30_000;
/** After the service says no. Asking sooner gets the same answer. */
const REFUSED_BACKOFF_MS = 15 * 60_000;
/** After a network failure or a busy service. */
const TRANSIENT_BACKOFF_MS = 30_000;

/** A refusal the page shows as a broken addon (`unauthenticated`) or an outage (`network`). */
class AddonError extends Error {
	constructor(
		message: string,
		readonly code: BridgeErrorCode,
	) {
		super(message);
	}
}

class AttestRefused extends Error {
	constructor(
		message: string,
		readonly backoffMs = REFUSED_BACKOFF_MS,
	) {
		super(message);
	}
}

interface Session {
	token: string;
	expiresAtMs: number;
	key: KeyObject;
	tokenHash: string;
}

interface Refusal {
	message: string;
	untilMs: number;
	transient: boolean;
}

const b64url = (bytes: Buffer | Uint8Array) => Buffer.from(bytes).toString("base64url");
const sha256 = (text: string) => crypto.createHash("sha256").update(text).digest();

// ---- What's kept on disk ------------------------------------------------------------

/** A string sealed with the install key when one exists (keychain.ts), else as is. */
interface Sealed {
	sealed: boolean;
	data: string;
}

interface Stored {
	sources?: Sealed;
	session?: { token: string; expiresAt: number; key: Sealed };
	clockOffset?: number;
}

function seal(text: string): Sealed {
	const envelope = sealText(text);
	if (!(JSON.parse(envelope) as { sealed: boolean }).sealed) return { sealed: false, data: text };
	// Keep the whole envelope: unseal needs its IV and tag, not just the body.
	return { sealed: true, data: envelope };
}

function unseal(value: Sealed | undefined): string | null {
	if (!value) return null;
	try {
		if (!value.sealed) return value.data;
		return unsealText(value.data);
	} catch {
		return null;
	}
}

let stored: Stored | null = null;
const storeFile = () => dataFile("bitchord-addons.json");

function readStore(): Stored {
	if (stored) return stored;
	try {
		stored = JSON.parse(readFileSync(storeFile(), "utf8")) as Stored;
	} catch {
		stored = {};
	}
	return stored;
}

function writeStore(change: Partial<Stored>): void {
	stored = { ...readStore(), ...change };
	for (const key of Object.keys(change) as (keyof Stored)[]) if (change[key] === undefined) delete stored[key];
	const file = storeFile();
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(`${file}.tmp`, JSON.stringify(stored), { mode: 0o600 });
	renameSync(`${file}.tmp`, file);
}

// ---- Addon auth ------------------------------------------------------------------

let session: Session | null = null;
let refusal: Refusal | null = null;
let clockOffsetMs = 0;
let attesting: Promise<Session> | null = null;
const proofs = new Map<string, { madeAt: number; header: string }>();

/** Restores the last token, so a restart doesn't cost a fresh check-in. */
function restoreSession(): void {
	const saved = readStore();
	clockOffsetMs = saved.clockOffset ?? 0;
	const pem = unseal(saved.session?.key);
	if (!saved.session || !pem || saved.session.expiresAt <= Date.now()) return;
	try {
		session = {
			token: saved.session.token,
			expiresAtMs: saved.session.expiresAt,
			key: crypto.createPrivateKey(pem),
			tokenHash: b64url(sha256(saved.session.token)),
		};
	} catch {
		session = null;
	}
}

function usable(s: Session | null, rejectedToken: string | null): Session | null {
	return s && s.token !== rejectedToken && s.expiresAtMs - REFRESH_BEFORE_MS > Date.now() ? s : null;
}

function standingRefusal(): Refusal | null {
	return refusal && refusal.untilMs > Date.now() ? refusal : null;
}

function raise(r: Refusal): never {
	throw new AddonError(r.message, r.transient ? "network" : "unauthenticated");
}

async function currentSession(rejectedToken: string | null): Promise<Session> {
	const held = usable(session, rejectedToken);
	if (held) return held;
	// One check-in at a time: a burst of requests waits for the same one.
	attesting ??= (async () => {
		try {
			const again = usable(session, rejectedToken);
			if (again) return again;
			const standing = standingRefusal();
			if (standing) raise(standing);
			let fresh: Session;
			try {
				fresh = await attest();
			} catch (error) {
				if (error instanceof AttestRefused) {
					console.warn(`BitChord: addon auth: ${error.message}`);
					refusal = { message: error.message, untilMs: Date.now() + error.backoffMs, transient: false };
				} else {
					console.warn("BitChord: addon auth: the verification service didn’t answer", error);
					refusal = {
						message: "Couldn’t reach BitChord’s addon verification service",
						untilMs: Date.now() + TRANSIENT_BACKOFF_MS,
						transient: true,
					};
				}
				raise(refusal);
			}
			refusal = null;
			session = fresh;
			proofs.clear();
			writeStore({
				session: { token: fresh.token, expiresAt: fresh.expiresAtMs, key: seal(fresh.key.export({ type: "pkcs8", format: "pem" }) as string) },
				clockOffset: clockOffsetMs,
			});
			return fresh;
		} finally {
			attesting = null;
		}
	})();
	return attesting;
}

/** One call to the auth service. Its refusals are AttestRefused; anything else is transient. */
async function service(path: string, init?: RequestInit): Promise<unknown> {
	if (!AUTH_URL) throw new AttestRefused("This build of BitChord has no addon verification service configured");
	const response = await sessionFetch(`${AUTH_URL}${path}`, {
		...init,
		headers: { Accept: "application/json", ...(init?.body ? { "Content-Type": "application/json" } : {}) },
		credentials: "omit",
		signal: AbortSignal.timeout(20_000),
	});
	const text = await response.text();
	if (response.ok) return JSON.parse(text) as unknown;
	if (response.status === 429 || response.status >= 500) throw new Error(`auth service HTTP ${response.status}`);
	let error: { error?: string; message?: string } = {};
	try {
		error = JSON.parse(text) as typeof error;
	} catch {
		// Not JSON: the status says enough.
	}
	if (response.status === 404) {
		throw new AttestRefused("BitChord’s addon verification service doesn’t support the desktop app yet");
	}
	throw new AttestRefused(
		`BitChord couldn’t verify this computer: ${error.message || `HTTP ${response.status}`}`,
		error.error === "outdated_app" ? TRANSIENT_BACKOFF_MS : REFUSED_BACKOFF_MS,
	);
}

/**
 * The desktop check-in (POST /v1/attest-desktop): a fresh P-256 key, the
 * service's challenge signed with it. A desktop has no hardware attestation,
 * so the service admits any desktop and marks its token `sl: "desktop"`; the
 * key binds the token to this install, and the proofs below are made with it,
 * as on the phone.
 */
async function attest(): Promise<Session> {
	const started = Date.now();
	const challenge = (await service("/v1/challenge")) as { challenge: string; serverTime: number };
	// NTP-style midpoint: proofs are timed against the addon's clock, and PCs drift too.
	clockOffsetMs = challenge.serverTime - (started + Date.now()) / 2;

	const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
	const { kty, crv, x, y } = publicKey.export({ format: "jwk" });
	const signature = crypto.sign("sha256", Buffer.from(`${DESKTOP_CONTEXT}\n${challenge.challenge}`), {
		key: privateKey,
		dsaEncoding: "ieee-p1363",
	});
	const answer = (await service("/v1/attest-desktop", {
		method: "POST",
		body: JSON.stringify({
			challenge: challenge.challenge,
			publicKey: { kty, crv, x, y },
			signature: b64url(signature),
			platform: process.platform,
			version: VERSION,
		}),
	})) as { token: string; expiresAt: number };
	console.info(`BitChord: addon auth: verified until ${new Date(answer.expiresAt).toISOString()}`);
	return { token: answer.token, expiresAtMs: answer.expiresAt, key: privateKey, tokenHash: b64url(sha256(answer.token)) };
}

/** Lowercase, no port, no brackets, no trailing dot: what the addon-side verifiers compare. */
function normalizeHost(host: string): string {
	return host.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
}

function proof(s: Session, host: string): string {
	const cacheKey = `${host}|${s.tokenHash}`;
	const now = Date.now();
	const cached = proofs.get(cacheKey);
	if (cached && now - cached.madeAt < PROOF_REUSE_MS) return cached.header;
	const timestamp = Math.round(now + clockOffsetMs);
	const message = `${PROOF_CONTEXT}\n${host}\n${timestamp}\n${s.tokenHash}`;
	const signature = crypto.sign("sha256", Buffer.from(message), { key: s.key, dsaEncoding: "ieee-p1363" });
	const header = `v1.${timestamp}.${b64url(signature)}`;
	if (proofs.size > 64) proofs.clear();
	proofs.set(cacheKey, { madeAt: now, header });
	return header;
}

/**
 * The two headers for one request to [url]'s host. HTTPS only: over plain HTTP
 * anyone on the network could lift the token and a proof and replay them
 * within the proof's lifetime. Loopback is the exception, for addon developers.
 */
async function authHeaders(url: URL, rejectedToken: string | null): Promise<Record<string, string>> {
	const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
	if (url.protocol !== "https:" && !loopback) {
		throw new AddonError("This addon asks for BitChord verification but isn’t using HTTPS", "unauthenticated");
	}
	const s = await currentSession(rejectedToken);
	return { [TOKEN_HEADER]: s.token, [PROOF_HEADER]: proof(s, normalizeHost(url.hostname)) };
}

function rejectionMessage(code: string | null): string {
	if (code === "stale_proof") return "This addon rejected the request because its clock, or this computer’s, is wrong";
	if (code === "unavailable") return "This addon couldn’t check BitChord’s verification right now";
	return `This addon didn’t accept BitChord’s verification${code ? ` (${code})` : ""}`;
}

export function authState(): AddonAuthState {
	const held = usable(session, null);
	return {
		verified: !!held,
		expiresAt: held?.expiresAtMs ?? null,
		problem: standingRefusal()?.message ?? null,
	};
}

// ---- Addon requests --------------------------------------------------------------

const USER_AGENT = () => `BitChord/v${VERSION} (desktop; ${process.platform})`;

/**
 * One addon GET. A `401` carrying `WWW-Authenticate: BitChord` is the addon
 * asking for auth: sent again at once with credentials. `expired` or
 * `invalid_token` gets one fresh token and one more try; any other refusal is
 * final and says why. Everything else (404, 429, 5xx) goes back to the page,
 * whose client reads them (addons/client.ts).
 */
async function addonFetch(params: AddonFetchParams): Promise<AddonFetchResult> {
	let url: URL;
	try {
		url = new URL(params.url);
	} catch {
		throw new AddonError("That is not a usable address", "forbidden");
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") throw new AddonError("Addons are reached over HTTP(S)", "forbidden");

	let auth = params.auth === true;
	let authRetries = 0;
	let rejected: string | null = null;
	for (;;) {
		const headers: Record<string, string> = { Accept: "application/json", "User-Agent": USER_AGENT(), ...(params.headers ?? {}) };
		let sentToken: string | null = null;
		if (auth) {
			Object.assign(headers, await authHeaders(url, rejected));
			sentToken = headers[TOKEN_HEADER] ?? null;
		}
		let response: Response;
		try {
			response = await sessionFetch(url.toString(), {
				method: params.method ?? "GET",
				headers,
				credentials: "omit",
				// A cold-caching addon can take half a minute before it answers at all (AddonClient.kt).
				signal: AbortSignal.timeout(45_000),
			});
		} catch (error) {
			const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
			throw new AddonError(timedOut ? "The addon didn’t answer in time" : `Couldn’t reach the addon: ${String(error)}`, "network");
		}
		const challenge = response.status === 401 ? response.headers.get("www-authenticate") : null;
		if (challenge && /^\s*BitChord/i.test(challenge)) {
			const code = /error="([^"]*)"/.exec(challenge)?.[1] ?? null;
			await response.body?.cancel().catch(() => {});
			if (authRetries >= 2) throw new AddonError(rejectionMessage(code), "unauthenticated");
			if (!auth) auth = true;
			else if (code === "expired" || code === "invalid_token") rejected = sentToken;
			else throw new AddonError(rejectionMessage(code), "unauthenticated");
			authRetries++;
			continue;
		}
		const out: Record<string, string> = {};
		response.headers.forEach((value, key) => (out[key] = value));
		return { status: response.status, headers: out, body: await response.text(), bodyEncoding: "text", url: response.url || url.toString(), authed: auth };
	}
}

// ---- The bridge's addon.* methods ------------------------------------------------------

export function isAddonRequest(request: BridgeRequest): boolean {
	return request.method.startsWith("addon.");
}

export async function handleAddonRequest(request: BridgeRequest): Promise<BridgeResponse> {
	try {
		switch (request.method) {
			case "addon.fetch":
				return okResponse<"addon.fetch">(request.id, await addonFetch((request as BridgeRequest<"addon.fetch">).params));
			case "addon.checkAuth":
				await authHeaders(new URL((request as BridgeRequest<"addon.checkAuth">).params.url), null);
				return okResponse<"addon.checkAuth">(request.id, authState());
			case "addon.loadSources": {
				const text = unseal(readStore().sources);
				let sources: unknown[] | null = null;
				try {
					sources = text ? (JSON.parse(text) as unknown[]) : null;
				} catch {
					sources = null;
				}
				return okResponse<"addon.loadSources">(request.id, { sources });
			}
			case "addon.saveSources": {
				const { sources } = (request as BridgeRequest<"addon.saveSources">).params;
				if (!Array.isArray(sources)) return errorResponse(request.id, "internal", "sources must be a list");
				writeStore({ sources: seal(JSON.stringify(sources)) });
				return okResponse<"addon.saveSources">(request.id, {});
			}
			default:
				return errorResponse(request.id, "unsupported", `${request.method} isn't available in this version of the app.`);
		}
	} catch (error) {
		const code: BridgeErrorCode = error instanceof AddonError ? error.code : "internal";
		return errorResponse(request.id, code, error instanceof Error ? error.message : String(error));
	}
}

// ---- Addon audio ---------------------------------------------------------------------

/**
 * `bitchord-media://host/path?query` is `https://host/path?query`, fetched
 * without an Origin. Under Electrobun there is no custom-scheme handler, so
 * the page's `proxied()` rewrites these to the loopback proxy's `/media/`
 * shape (proxy.ts), which preserves the URL shape — a DASH manifest's
 * relative segment URLs resolve to the same prefix.
 */
export const MEDIA_SCHEME = "bitchord-media";

/** Addon media through the desktop: `bitchord-media://host/path?query`. */
export function toMediaUrl(url: string): string {
	const parsed = new URL(url);
	return `${MEDIA_SCHEME}://${parsed.hostname}${parsed.pathname}${parsed.search}`;
}

/** Restores the last session; call once at startup. */
export function setUpAddons(): void {
	restoreSession();
}
