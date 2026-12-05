/**
 * LOCAL PATCH (heic-attachments): an attached iPhone HEIC/HEIF photo becomes
 * a JPEG copy the models can read. macOS only (`sips`); the original file is
 * never changed. Long side capped at 2400 px, as for exam-practice scans.
 */
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { isHeicPath } from "../../lib/heic-path.ts";

const run = promisify(execFile);
export const HEIC_MAX_SIDE = 2400;

/** Converts `file` into `<outRoot>/<day>/<name>.jpg` and returns that path. */
export async function heicToJpeg(file: string, outRoot: string, now = new Date()): Promise<string> {
	const abs = path.resolve(file);
	if (!isHeicPath(abs)) throw new Error("Not a HEIC/HEIF photo.");
	if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new Error(`No such file: ${path.basename(abs)}`);
	if (process.platform !== "darwin") throw new Error("HEIC photos can only be converted on a Mac.");
	const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
	const dir = path.join(outRoot, day);
	fs.mkdirSync(dir, { recursive: true });
	const stem = path.parse(abs).name.replace(/[^\w.\- ]+/g, "_").replace(/^[.\s]+/, "").slice(-80).trim() || "Photo";
	let out = path.join(dir, `${stem}.jpg`);
	for (let i = 2; fs.existsSync(out); i++) out = path.join(dir, `${stem} ${i}.jpg`);
	try {
		await run("/usr/bin/sips", ["-s", "format", "jpeg", "-Z", String(HEIC_MAX_SIDE), abs, "--out", out], { timeout: 30_000 });
	} catch {
		fs.rmSync(out, { force: true });
		throw new Error(`Could not convert ${path.basename(abs)} to JPEG.`);
	}
	if (!fs.existsSync(out) || fs.statSync(out).size === 0) {
		fs.rmSync(out, { force: true });
		throw new Error(`Could not convert ${path.basename(abs)} to JPEG.`);
	}
	return out;
}
