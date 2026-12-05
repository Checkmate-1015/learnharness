/**
 * Install the built plugin into LearnHarness's community plugins folder,
 * replacing only `dist/` and never touching the sibling `data/` (pairing code,
 * settings). Usage: npm run install:local [-- <plugins-directory>]
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const built = path.join(root, "dist");
const manifest = JSON.parse(fs.readFileSync(path.join(built, "manifest.json"), "utf8"));
const pluginsDir = process.argv[2] ?? path.join(os.homedir(), "Library", "Application Support", "LearnHarness", "data", "plugins");
if (!fs.existsSync(pluginsDir)) throw new Error(`Plugins directory not found: ${pluginsDir}`);
const target = path.join(pluginsDir, manifest.id);
fs.mkdirSync(target, { recursive: true });
for (const entry of [target, path.join(target, "dist")]) {
	try { if (fs.lstatSync(entry).isSymbolicLink()) throw new Error(`Refusing symlinked ${entry}`); }
	catch (error) { if (error.code !== "ENOENT") throw error; }
}
const staging = path.join(target, `.dist-staging-${process.pid}`);
const previous = path.join(target, `.dist-previous-${process.pid}`);
fs.rmSync(staging, { recursive: true, force: true });
fs.cpSync(built, staging, { recursive: true });
const hadDist = fs.existsSync(path.join(target, "dist"));
if (hadDist) fs.renameSync(path.join(target, "dist"), previous);
try { fs.renameSync(staging, path.join(target, "dist")); }
catch (error) { if (hadDist) fs.renameSync(previous, path.join(target, "dist")); throw error; }
fs.rmSync(previous, { recursive: true, force: true });
console.log(`Installed ${manifest.name} ${manifest.version} into ${path.join(target, "dist")}`);
console.log("New install: LearnHarness → Settings → Community plugins → Refresh → enable it.");
console.log("Update: restart LearnHarness to load the new code.");
