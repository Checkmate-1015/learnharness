import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { it } from "node:test";
import { isHeicPath, swapHeicPaths } from "../lib/heic-path.ts";
import { HEIC_MAX_SIDE, heicToJpeg } from "../src/server/heic.ts";

// LOCAL PATCH (heic-attachments) tests.
it("recognises HEIC/HEIF photo paths in any case", () => {
	assert.ok(isHeicPath("/a/IMG_0001.HEIC"));
	assert.ok(isHeicPath("/a/board.heif"));
	assert.ok(!isHeicPath("/a/board.jpg"));
	assert.ok(!isHeicPath("/a/heic.pdf"));
});

it("swaps only HEIC paths, keeps order, and keeps the original when conversion fails", async () => {
	const errors: string[] = [];
	const out = await swapHeicPaths(
		["/a.pdf", "/b.heic", "/c.HEIF", "/d.png"],
		async (f) => { if (f === "/c.HEIF") throw new Error("boom"); return f.replace(/\.heic$/i, ".jpg"); },
		(f, m) => errors.push(`${f}: ${m}`),
	);
	assert.deepEqual(out, ["/a.pdf", "/b.jpg", "/c.HEIF", "/d.png"]);
	assert.deepEqual(errors, ["/c.HEIF: boom"]);
});

it("refuses files that are not HEIC or do not exist", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-heic-"));
	try {
		await assert.rejects(heicToJpeg(path.join(dir, "x.png"), dir), /Not a HEIC/);
		await assert.rejects(heicToJpeg(path.join(dir, "missing.heic"), dir), /No such file/);
	} finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

it("converts a real HEIC photo to a JPEG under <out>/<day>/, capped in size, original untouched", { skip: process.platform !== "darwin" }, async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-heic-"));
	try {
		const png = path.join(dir, "src.png");
		// A 3000×2000 PNG made by sips itself from a tiny seed image.
		fs.writeFileSync(png, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==", "base64"));
		execFileSync("/usr/bin/sips", ["-z", "2000", "3000", png], { stdio: "ignore" });
		const heic = path.join(dir, "Whiteboard 1.heic");
		execFileSync("/usr/bin/sips", ["-s", "format", "heic", png, "--out", heic], { stdio: "ignore" });
		const before = fs.readFileSync(heic);
		const out = await heicToJpeg(heic, path.join(dir, "pasted"), new Date(2026, 11, 5));
		assert.equal(out, path.join(dir, "pasted", "2026-12-05", "Whiteboard 1.jpg"));
		const jpg = fs.readFileSync(out);
		assert.deepEqual([...jpg.subarray(0, 3)], [0xff, 0xd8, 0xff], "a JPEG");
		const dims = execFileSync("/usr/bin/sips", ["-g", "pixelWidth", "-g", "pixelHeight", out], { encoding: "utf8" });
		assert.match(dims, new RegExp(`pixelWidth: ${HEIC_MAX_SIDE}\\b`));
		assert.ok(fs.readFileSync(heic).equals(before), "original unchanged");
		const second = await heicToJpeg(heic, path.join(dir, "pasted"), new Date(2026, 11, 5));
		assert.equal(path.basename(second), "Whiteboard 1 2.jpg", "never overwrites an earlier copy");
	} finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
