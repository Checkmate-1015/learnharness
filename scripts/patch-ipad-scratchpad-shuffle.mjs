#!/usr/bin/env node
// Patches the community "iPad Scratchpad" plugin (0.5.0, built code only) so the
// iPad lists quiz options in the same order the Mac shows them.
//
// The plugin's backend copies options straight from the tool call (the teacher's
// order). The Mac shuffles quiz/probe options with a shuffle seeded by the tool
// call id (src/core/question-core.ts: seededRandom + shuffleOptions), unless
// Appearance → "Shuffle quiz options" is off. This patch repeats that shuffle in
// the backend and reads the setting from the app's settings.json (read only).
//
// Usage: node scripts/patch-ipad-scratchpad-shuffle.mjs <path to ipad-scratchpad/dist/backend.cjs>
// Saves <file>.backup-YYYY-MM-DD first. Does nothing if already patched.
import { createHash } from "node:crypto";
import fs from "node:fs";
import { pathToFileURL } from "node:url";

export const ORIGINAL_SHA256 = "5f9d2bfece35ed966c86b4a8eb6e97fabb6562c669e51ca055bc4115a2bc114c";
export const PATCH_MARKER = "__lhShuffle";

/** Mirrors seededRandom + shuffleOptions + toolQuestionKind === "quiz" in the app.
 *  `m.default` is the backend bundle's `fs`; `__lhSettings` is set on activation. */
export const SHUFFLE_HELPER =
	"var __lhSettings;" +
	"function __lhShuffle(o,t,id){" +
	'if(t!=="quiz"&&t!=="probe"||o.length<2)return o;' +
	'try{let s=JSON.parse(m.default.readFileSync(__lhSettings,"utf8"));' +
	"if(s&&s.appearance&&s.appearance.shuffleQuizOptions===!1)return o}catch{}" +
	"let h=2166136261;for(let i=0;i<id.length;i++){h^=id.charCodeAt(i);h=Math.imul(h,16777619)}" +
	"let a=h>>>0,R=()=>{a|=0;a=a+0x6d2b79f5|0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296}," +
	"out=[...o];for(let i=out.length-1;i>0;i--){let j=Math.floor(R()*(i+1)),x=out[i];out[i]=out[j];out[j]=x}return out}";

const EDITS = [
	// The helper, just before the function that builds the iPad's question.
	["function ee(n){let r=n.name", SHUFFLE_HELPER + "function ee(n){let r=n.name"],
	// Shuffle the option labels the iPad receives (r = tool name, n.id = tool call id).
	["options:i,multiSelect:a.multiSelect===!0", "options:__lhShuffle(i,r,n.id),multiSelect:a.multiSelect===!0"],
	// plugins/<id>/data → the app data directory's settings.json.
	[
		'function Te(n){let r=y.default.join(n.dataDirectory,"config.json")',
		'function Te(n){__lhSettings=y.default.join(n.dataDirectory,"..","..","..","settings.json");let r=y.default.join(n.dataDirectory,"config.json")',
	],
];

/** Returns the patched text, or null when the text is already patched. */
export function patchBackend(text) {
	if (text.includes(PATCH_MARKER)) return null;
	const sha = createHash("sha256").update(text).digest("hex");
	if (sha !== ORIGINAL_SHA256) throw new Error(`Not the iPad Scratchpad 0.5.0 backend this patch was written for (sha256 ${sha}).`);
	let out = text;
	for (const [find, replace] of EDITS) {
		if (out.split(find).length !== 2) throw new Error(`Expected exactly one "${find}".`);
		out = out.replace(find, () => replace);
	}
	return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const file = process.argv[2];
	if (!file) {
		console.error("Usage: node scripts/patch-ipad-scratchpad-shuffle.mjs <path to ipad-scratchpad/dist/backend.cjs>");
		process.exit(2);
	}
	const original = fs.readFileSync(file, "utf8");
	const patched = patchBackend(original);
	if (patched === null) {
		console.log("Already patched; nothing changed.");
	} else {
		const backup = `${file}.backup-${new Date().toISOString().slice(0, 10)}`;
		fs.writeFileSync(backup, original, { flag: "wx" });
		fs.writeFileSync(file, patched);
		console.log(`Patched ${file}\nBackup: ${backup}`);
	}
}
