import { expect, test } from "bun:test";
import { seal, unseal } from "./keychain";

const control = () => {
	const tools = globalThis.__ebTest;
	if (!tools) throw new Error("test setup did not install __ebTest");
	return tools;
};

test("sealed envelopes round-trip, and tampering or another install refuses", () => {
	const envelope = seal("addon-secret");
	expect(envelope).not.toBe("addon-secret");
	expect(unseal(envelope)).toBe("addon-secret");
	expect(unseal(`${envelope.slice(0, -4)}AAAA`)).toBeNull();

	control().setInstallId("other-install");
	expect(unseal(envelope)).toBeNull();
	control().setInstallId("test-install-id");
});
