import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import vm from "node:vm";
import { questionDisplayOptions } from "../src/core/question-core.ts";
import { patchBackend, PATCH_MARKER, SHUFFLE_HELPER } from "../scripts/patch-ipad-scratchpad-shuffle.mjs";

type Shuffle = (labels: string[], tool: string, id: string) => string[];

/** The helper exactly as it is spliced into the plugin backend, with the
 *  bundle's `m` (fs) and the settings path supplied. */
function helper(settingsPath: string | undefined): Shuffle {
	const context = vm.createContext({ m: { default: fs }, JSON, Math });
	vm.runInContext(`${SHUFFLE_HELPER};__lhSettings=${JSON.stringify(settingsPath)};`, context);
	return (labels, tool, id) => Array.from(vm.runInContext("__lhShuffle", context)(labels, tool, id) as string[]);
}

function settingsFile(content: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-ipad-shuffle-"));
	const file = path.join(dir, "settings.json");
	fs.writeFileSync(file, content);
	return file;
}

const labels = ["Alpha", "Beta", "Gamma", "Delta", "Epsilon"];
const raw = labels.map((label) => ({ label }));
const ids = Array.from({ length: 200 }, (_, i) => `toolu_${i}_${(i * 2654435761 >>> 0).toString(36)}`);

describe("iPad Scratchpad shuffle patch", () => {
	it("gives the Mac's displayed order for quiz and probe questions", () => {
		const shuffle = helper(undefined);
		let moved = 0;
		for (const id of ids) {
			const mac = questionDisplayOptions(raw, "quiz", false, id, true).options.map((o) => o.label);
			assert.deepEqual(shuffle(labels, "quiz", id), mac);
			assert.deepEqual(shuffle(labels, "probe", id), mac);
			if (mac.join() !== labels.join()) moved++;
		}
		assert.ok(moved > 150, "the shuffle actually reorders");
		for (const n of [2, 3, 4, 7]) {
			const some = labels.concat(["Zeta", "Eta"]).slice(0, n);
			const mac = questionDisplayOptions(some.map((label) => ({ label })), "quiz", true, "call-x", true).options.map((o) => o.label);
			assert.deepEqual(shuffle(some, "quiz", "call-x"), mac);
		}
	});

	it("keeps the teacher's order for the other question tools", () => {
		const shuffle = helper(undefined);
		for (const tool of ["explain", "recall", "ask_user_question", "problem"]) {
			assert.deepEqual(shuffle(labels, tool, "call-1"), labels);
		}
	});

	it("follows the Shuffle quiz options setting", () => {
		const off = helper(settingsFile(JSON.stringify({ appearance: { shuffleQuizOptions: false } })));
		for (const id of ids.slice(0, 20)) assert.deepEqual(off(labels, "quiz", id), labels);
		const expected = questionDisplayOptions(raw, "quiz", false, "call-2", true).options.map((o) => o.label);
		for (const content of [JSON.stringify({ appearance: { shuffleQuizOptions: true } }), JSON.stringify({ version: 1 }), "not json"]) {
			assert.deepEqual(helper(settingsFile(content))(labels, "quiz", "call-2"), expected);
		}
		assert.deepEqual(helper("/nonexistent/settings.json")(labels, "quiz", "call-2"), expected);
	});

	it("does not change the caller's list", () => {
		const input = [...labels];
		helper(undefined)(input, "quiz", "call-3");
		assert.deepEqual(input, labels);
	});

	it("refuses a file it was not written for and leaves a patched one alone", () => {
		assert.throws(() => patchBackend("something else"), /0\.5\.0/);
		assert.equal(patchBackend(`anything ${PATCH_MARKER}`), null);
	});
});
