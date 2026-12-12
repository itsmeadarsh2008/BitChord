import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { app } from "electrobun/main";

/**
 * Sealed storage for addon sources and the addon-auth private key. The
 * Electron build uses the OS keychain (safeStorage: DPAPI, Keychain,
 * libsecret); Electrobun exposes no keychain, so values are sealed with
 * AES-256-GCM under a key derived from this install's stable ID
 * (Installation.getId(), persisted per install). The threat model changes:
 * another process running as this user on this machine can derive the key,
 * while anyone without the install's identity files cannot. Plain (unsealed)
 * values from older builds keep working, and stay plain unless rewritten.
 */

const ALG = "aes-256-gcm";
const SALT = "bitchord-addon-seal/v1";

function installKey(): Buffer | null {
	let id: string | null = null;
	try {
		id = app.getInstallationId();
	} catch {
		id = null;
	}
	if (!id) return null;
	return scryptSync(id, SALT, 32);
}

/** AES-GCM sealed envelope, base64. */
export function seal(text: string): string {
	const key = installKey();
	if (!key) return JSON.stringify({ sealed: false, data: text });
	const iv = randomBytes(12);
	const cipher = createCipheriv(ALG, key, iv);
	const body = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
	const tag = cipher.getAuthTag();
	return JSON.stringify({ sealed: true, iv: iv.toString("base64"), tag: tag.toString("base64"), data: body.toString("base64") });
}

type Envelope = { sealed?: boolean; iv?: string; tag?: string; data?: string };

/** Returns null when the envelope is broken or from another install. */
export function unseal(envelope: string): string | null {
	let parsed: Envelope | null = null;
	try {
		parsed = JSON.parse(envelope) as Envelope;
	} catch {
		return null;
	}
	if (!parsed || typeof parsed !== "object") return null;
	if (!parsed.sealed) return typeof parsed.data === "string" ? parsed.data : null;
	const key = installKey();
	try {
		if (!key || !parsed.iv || !parsed.tag || !parsed.data) return null;
		const decipher = createDecipheriv(ALG, key, Buffer.from(parsed.iv, "base64"));
		decipher.setAuthTag(Buffer.from(parsed.tag, "base64"));
		return Buffer.concat([decipher.update(Buffer.from(parsed.data, "base64")), decipher.final()]).toString("utf8");
	} catch {
		return null;
	}
}
