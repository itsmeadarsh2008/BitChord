import { expect, test } from "bun:test";
import { cookiesForUrl } from "./cookies";

const control = () => {
	const tools = globalThis.__ebTest;
	if (!tools) throw new Error("test setup did not install __ebTest");
	return tools;
};

test("cookies match by domain suffix and path, and stay on https", () => {
	control().setCookies([
		{ name: "SAPISID", value: "abc", domain: ".youtube.com", path: "/" },
		{ name: "narrow", value: "x", domain: "music.youtube.com", path: "/watch" },
		{ name: "other", value: "y", domain: "example.com", path: "/" },
	]);

	const names = (url: string) => cookiesForUrl(url).map((c) => c.name).sort();
	expect(names("https://music.youtube.com/")).toEqual(["SAPISID"]);
	expect(names("https://music.youtube.com/watch?v=1")).toEqual(["SAPISID", "narrow"]);
	expect(names("https://example.com/")).toEqual(["other"]);

	control().setCookies([{ name: "s", value: "v", domain: "music.youtube.com", path: "/", secure: true }]);
	expect(names("http://music.youtube.com/")).toEqual([]);
	expect(names("https://music.youtube.com/")).toEqual(["s"]);
});
