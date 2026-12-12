import { expect, test } from "bun:test";
import { saveDownload } from "./downloads";

test("downloads allowlist extensions, clean names, and write bytes", async () => {
	const refused = await saveDownload("track", ".exe", new Uint8Array([1, 2, 3]));
	expect(refused).toBeNull();

	const saved = await saveDownload("AC/DC: Back in Black?", ".mp3", new TextEncoder().encode("audio-bytes"));
	expect(typeof saved).toBe("string");
	if (typeof saved !== "string") throw new Error("expected a saved path");
	expect(saved.endsWith(".mp3")).toBe(true);
	expect(saved.includes(":") || saved.includes("?")).toBe(false);
	expect(await Bun.file(saved).text()).toBe("audio-bytes");
});
