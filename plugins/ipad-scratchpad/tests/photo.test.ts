import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { encodeUnderLimit, fitDimensions, getPhotosByIds, prunePhotos, putPhoto, type PhotoItem } from "../pad/photo.ts";

describe("photo sizing and JPEG encoding cap", () => {
	it("scales oversized images proportionally and never upscales smaller ones", () => {
		assert.deepEqual(fitDimensions(4032, 3024, 2000), { width: 2000, height: 1500 });
		assert.deepEqual(fitDimensions(3000, 4000, 2000), { width: 1500, height: 2000 });
		assert.deepEqual(fitDimensions(1200, 1600, 2000), { width: 1200, height: 1600 });
		assert.throws(() => fitDimensions(0, 100, 2000), /dimensions/i);
		assert.throws(() => fitDimensions(100, -5, 2000), /dimensions/i);
	});

	it("returns immediately when first quality fits, else steps quality down then scales dimensions", () => {
		const calls: Array<{ w: number; h: number; q: number }> = [];
		const immediate = encodeUnderLimit(1600, 1200, (w, h, q) => {
			calls.push({ w, h, q });
			return "a".repeat(100);
		}, 1000);
		assert.deepEqual(immediate, { data: "a".repeat(100), width: 1600, height: 1200 });
		assert.equal(calls.length, 1);
		assert.equal(calls[0]!.q, 0.86);

		const stepCalls: Array<{ w: number; h: number; q: number }> = [];
		const stepped = encodeUnderLimit(2000, 1500, (w, h, q) => {
			stepCalls.push({ w, h, q });
			// Only fits once quality reaches 0.62
			return "b".repeat(q <= 0.62 ? 500 : 1200);
		}, 1000);
		assert.equal(stepped.width, 2000);
		assert.equal(stepped.height, 1500);
		assert.deepEqual(stepCalls.map((c) => c.q), [0.86, 0.74, 0.62]);

		const shrinkCalls: Array<{ w: number; h: number; q: number }> = [];
		const shrunk = encodeUnderLimit(2000, 1600, (w, h, q) => {
			shrinkCalls.push({ w, h, q });
			// Only fits after scaling down from 2000 -> 1500
			return "c".repeat(w <= 1500 && q <= 0.74 ? 400 : 1200);
		}, 1000);
		assert.equal(shrunk.width, 1500);
		assert.equal(shrunk.height, 1200);
		assert.ok(shrinkCalls.some((c) => c.w === 2000 && c.q === 0.5));

		assert.throws(() => encodeUnderLimit(2000, 1500, () => "x".repeat(2000), 1000), /too large/i);
	});
});

describe("photo IndexedDB fallback", () => {
	it("degrades gracefully when indexedDB is unavailable", async () => {
		const sample: PhotoItem = { id: "p1", mimeType: "image/jpeg", data: "AAAA", width: 100, height: 100, addedAt: 1 };
		await putPhoto(sample);
		const map = await getPhotosByIds(["p1"]);
		assert.equal(map.size, 0);
		await prunePhotos(new Set(["p1"]));
	});
});
