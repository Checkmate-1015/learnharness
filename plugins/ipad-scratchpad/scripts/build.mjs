import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = path.join(root, "dist");
// Same guards as the official plugins: never build through a symlink or over data.
try {
	if (fs.lstatSync(output).isSymbolicLink()) throw new Error("Refusing to build into a symlinked dist directory.");
	try { fs.lstatSync(path.join(output, "data")); throw new Error("Refusing to build over dist/data."); }
	catch (error) { if (error.code !== "ENOENT") throw error; }
} catch (error) { if (error.code !== "ENOENT") throw error; }
fs.rmSync(output, { recursive: true, force: true });
fs.mkdirSync(path.join(output, "pad", "katex"), { recursive: true });

const common = { absWorkingDir: root, bundle: true, minify: true, legalComments: "eof", metafile: true, logLevel: "warning" };
const results = await Promise.all([
	build({ ...common, entryPoints: ["src/main.ts"], outfile: path.join(output, "main.js"), format: "esm", platform: "browser", target: "es2022" }),
	build({ ...common, entryPoints: ["src/backend.ts"], outfile: path.join(output, "backend.cjs"), format: "cjs", platform: "node", target: "node22" }),
	// iPadOS 16+ Safari.
	build({ ...common, entryPoints: ["pad/pad.ts"], outfile: path.join(output, "pad", "pad.js"), format: "iife", platform: "browser", target: "safari16" }),
]);
for (const result of results) for (const input of Object.keys(result.metafile.inputs)) {
	if (!/^(src|pad|node_modules)\//.test(input)) throw new Error(`Unexpected runtime input: ${input}`);
}

fs.copyFileSync(path.join(root, "manifest.json"), path.join(output, "manifest.json"));
fs.copyFileSync(path.join(root, "src", "styles.css"), path.join(output, "styles.css"));
for (const file of ["index.html", "pad.css"]) fs.copyFileSync(path.join(root, "pad", file), path.join(output, "pad", file));
const katex = path.join(root, "node_modules", "katex", "dist");
fs.copyFileSync(path.join(katex, "katex.min.css"), path.join(output, "pad", "katex", "katex.min.css"));
fs.cpSync(path.join(katex, "fonts"), path.join(output, "pad", "katex", "fonts"), { recursive: true });
fs.copyFileSync(path.join(root, "node_modules", "katex", "LICENSE"), path.join(output, "pad", "katex", "LICENSE"));
// Notices for the bundled open-source code (all MIT), so the folder can be shared.
fs.writeFileSync(path.join(output, "THIRD-PARTY.md"), [
	"# Third-party software in iPad Scratchpad", "",
	"- KaTeX (MIT) — see pad/katex/LICENSE.",
	"- qrcode-generator (MIT) — Copyright (c) 2009 Kazuhiko Arase.",
	"- perfect-freehand (MIT):", "",
	"```", fs.readFileSync(path.join(root, "node_modules", "perfect-freehand", "LICENSE"), "utf8").trim(), "```", "",
].join("\n"));

// Home Screen icon: a dark tile with a pen stroke, encoded as PNG without dependencies.
function png(width, height, pixel) {
	const raw = Buffer.alloc((width * 4 + 1) * height);
	for (let y = 0; y < height; y++) {
		raw[y * (width * 4 + 1)] = 0;
		for (let x = 0; x < width; x++) raw.set(pixel(x, y), y * (width * 4 + 1) + 1 + x * 4);
	}
	const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
	const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
	const chunk = (type, data) => {
		const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
		out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), body.length + 4); return out;
	};
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
	return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const size = 180;
fs.writeFileSync(path.join(output, "pad", "icon.png"), png(size, size, (x, y) => {
	const u = x / size, v = y / size;
	const wave = 0.55 + 0.12 * Math.sin((u - 0.18) * Math.PI * 2.4);
	const onStroke = u > 0.18 && u < 0.82 && Math.abs(v - wave) < 0.035 + 0.02 * Math.sin(u * Math.PI);
	return onStroke ? [230, 230, 230, 255] : [20, 20, 20, 255];
}));
console.log(`Built iPad Scratchpad: ${output}`);
