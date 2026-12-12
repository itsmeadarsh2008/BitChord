import { expect, test } from "bun:test";
import { configFlush, configGet, configSet, flushAllStores, playbackGet, playbackSet } from "./stores";

test("config store round-trips through its file", () => {
	configSet({ closeToTray: true, volume: 0.5 });
	expect(configGet()).toEqual({ closeToTray: true, volume: 0.5 });
	configFlush();
});

test("playback store keeps valid state and refuses junk", () => {
	playbackSet({ track: { videoId: "vid1", title: "Song" }, positionSec: 72 });
	expect(playbackGet()?.track.videoId).toBe("vid1");
	expect(playbackGet()?.positionSec).toBe(72);
	playbackSet({ bogus: true });
	expect(playbackGet()).toBeNull();
	flushAllStores();
});
