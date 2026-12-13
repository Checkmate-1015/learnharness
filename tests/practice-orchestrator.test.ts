import assert from "node:assert/strict";
import { it } from "node:test";
import { emptyOrchestration, insidePracticeFolder, isCourseFolder, practiceCourseOf, practiceSpawnBlocker } from "../src/core/orchestration.ts";
import { daysUntil, emptyPractice, guessSourceKind, parsePractice, practiceStateText, slug } from "../src/core/practice.ts";
import type { SourceOrganization } from "../src/core/source-organization.ts";

// LOCAL PATCH (practice-orchestrator) tests.
const org: SourceOrganization = {
	version: 1,
	folders: [
		{ id: "math", name: "MATH 2024", parentId: null, createdAt: "x" },
		{ id: "prac", name: "Practice", parentId: "math", createdAt: "x" },
		{ id: "deep", name: "Week 1", parentId: "prac", createdAt: "x" },
		{ id: "papers", name: "Papers", parentId: null, createdAt: "x" },
		{ id: "mot", name: "MOT", parentId: "papers", createdAt: "x" },
		{ id: "rl", name: "Reinforcement learning", parentId: null, createdAt: "x" },
		{ id: "rlsub", name: "Practice", parentId: "rl", createdAt: "x" },
	],
	placements: {},
};

it("recognises course folders by course code unless the learner says otherwise", () => {
	assert.equal(isCourseFolder(undefined, "MATH 2024"), true);
	assert.equal(isCourseFolder(undefined, "COMP2012H"), true);
	assert.equal(isCourseFolder(undefined, "ELEC1100 Circuits"), true);
	assert.equal(isCourseFolder(undefined, "Papers"), false);
	assert.equal(isCourseFolder(undefined, "Reinforcement learning"), false);
	assert.equal(isCourseFolder({ course: true }, "Reinforcement learning"), true);
	assert.equal(isCourseFolder({ course: false }, "MATH 2024"), false);
});

it("allows a practice orchestrator only under a course with a live orchestrator", () => {
	const state = emptyOrchestration();
	// No course orchestrator yet: blocked.
	assert.match(practiceSpawnBlocker(state, org, "prac") ?? "", /only be spawned in a subfolder of a course/);
	state.folders.math = { orchestratorChatId: "o-math" };
	assert.equal(practiceCourseOf(state, org, "prac"), "math");
	assert.equal(practiceSpawnBlocker(state, org, "prac"), null);
	// The course folder itself is never its own practice folder.
	assert.notEqual(practiceSpawnBlocker(state, org, "math"), null);
	// Dead orchestrator chat: blocked.
	assert.notEqual(practiceSpawnBlocker(state, org, "prac", () => false), null);
	// Papers have an orchestrator but are not a course.
	state.folders.papers = { orchestratorChatId: "o-papers" };
	assert.notEqual(practiceSpawnBlocker(state, org, "mot"), null);
	// Self-learning folder with an orchestrator: blocked unless marked a course.
	state.folders.rl = { orchestratorChatId: "o-rl" };
	assert.notEqual(practiceSpawnBlocker(state, org, "rlsub"), null);
	state.folders.rl.course = true;
	assert.equal(practiceSpawnBlocker(state, org, "rlsub"), null);
});

it("never nests practice folders", () => {
	const state = emptyOrchestration();
	state.folders.math = { orchestratorChatId: "o-math" };
	state.folders.prac = { orchestratorChatId: "o-prac", role: "practice" };
	assert.equal(insidePracticeFolder(state, org, "deep"), true);
	assert.notEqual(practiceSpawnBlocker(state, org, "deep"), null);
	// An existing practice orchestrator is not a blocker for itself.
	assert.equal(practiceSpawnBlocker(state, org, "prac"), null);
});

it("guesses what course files are", () => {
	assert.equal(guessSourceKind("/x/MATH 2024/Homeworks/HW3.pdf"), "homework");
	assert.equal(guessSourceKind("/x/MATH 2024/Homeworks/HW3 Solutions.pdf"), "homework-solutions");
	assert.equal(guessSourceKind("/x/MATH 2024/My submitted HW3.pdf"), "submitted-homework");
	assert.equal(guessSourceKind("/x/MATH 2024/Past Papers/Final 2023.pdf"), "past-paper");
	assert.equal(guessSourceKind("/x/MATH 2024/Past Papers/Final 2023 solutions.pdf"), "past-paper-solutions");
	assert.equal(guessSourceKind("/x/MATH 2024/Mock exam 1.pdf"), "mock");
	assert.equal(guessSourceKind("/x/MATH 2024/Midterm Prep/MATH2024 Midterm Study Plan.pdf"), "other");
	assert.equal(guessSourceKind("/x/MATH 2024/MATH2024 Post-Midterm Lecture Notes (L13-L23).pdf"), "lecture-notes");
	assert.equal(guessSourceKind("/x/MATH 2024/Midterm 2023 paper.pdf"), "past-paper");
	assert.equal(guessSourceKind("/x/MATH 2024/MATH2024 Complete Lecture Notes.pdf"), "lecture-notes");
	assert.equal(guessSourceKind("/x/MATH 2024/Lecture Slides/Lecture 05.pdf"), "slides");
});

it("reads and summarises practice state", () => {
	assert.throws(() => parsePractice({ version: 2 }));
	const state = parsePractice({ version: 1, topics: [{ id: "jac", title: "Jacobians", score: 35, evidence: "2/5 checks wrong", history: [{ at: "a", score: 50, why: "" }, { at: "b", score: 35, why: "" }], updatedAt: "x" }] });
	assert.equal(state.plan.length, 0);
	state.exam = { date: "2026-12-18", dailyMinutes: 90 };
	const text = practiceStateText(state, "2026-12-04");
	assert.match(text, /14 days from today/);
	assert.match(text, /35 Jacobians \(id: jac\) ↓/);
	assert.equal(daysUntil("2026-12-05", "2026-12-04"), 1);
	assert.equal(slug("Polar → Gaussian integral!"), "polar-gaussian-integral");
	assert.deepEqual(emptyPractice().bank, []);
});

it("summarises an iPad hand-in's process and stamps times on its pages", async () => {
	const { processSummary, timeOverlay } = await import("../src/server/practice-ipad.ts");
	const paper = { id: "paper_1", title: "Mock", mode: "ipad" as const, createdAt: "x", durationMinutes: 30,
		questions: [{ n: 1, text: "a", marks: 5, topicIds: [], solution: "s" }, { n: 2, text: "b", marks: 5, topicIds: [], solution: "s" }] };
	const t = 1_000_000;
	const page = { file: "q1-p1.png", pageId: "p", width: 1600, height: 1600, scale: 1.6 };
	const timeline = {
		version: 1 as const, key: "f/paper_1", startedAt: t, submittedAt: t + 3_600_000,
		events: [{ t, type: "open", n: 1 }, { t: t + 10_000, type: "erase", n: 1 }],
		questions: [
			{ n: 1, seconds: 1500, firstStrokeAt: t, lastStrokeAt: t + 1_400_000, pages: [page], strokes: [
				{ page: "p", t0: t, t1: t + 2000, x0: 10, x1: 200, y0: 50, y1: 80, erased: false },
				{ page: "p", t0: t + 3000, t1: t + 4000, x0: 10, x1: 200, y0: 100, y1: 120, erased: true },
				{ page: "p", t0: t + 200_000, t1: t + 201_000, x0: 10, x1: 200, y0: 500, y1: 540, erased: false },
			] },
			{ n: 2, seconds: 0, firstStrokeAt: null, lastStrokeAt: null, pages: [], strokes: [] },
		],
	};
	const text = processSummary(paper, timeline);
	assert.match(text, /Q1 \(5 marks\): 25:00 on the clock \(mark-rate budget 15:00, SLOW\)/);
	assert.match(text, /1 later erased \(1 eraser/);
	assert.match(text, /long pauses: 3:16 before writing at 3:20 \(page 1, ~50% down\)/);
	assert.match(text, /Q2 \(5 marks\): not attempted/);
	const svg = timeOverlay({ page, question: timeline.questions[0]! }, t, 1100, 1100);
	assert.match(svg, />0:00</);
	assert.match(svg, />3:20 \(\+3:16\)</);
	assert.match(svg, /stroke-dasharray="4 3"/);
});

it("detects JPEG/PNG MIME for iPad hand-in files and keeps full height for stroke-free photo pages", async () => {
	const { ipadPageMime, usedHeight } = await import("../src/server/practice-bank.ts");
	assert.equal(ipadPageMime("q1-p1.jpg"), "image/jpeg");
	assert.equal(ipadPageMime("/tmp/q1-p1.JPEG"), "image/jpeg");
	assert.equal(ipadPageMime("q1-p1.png"), "image/png");
	const photoPage = { file: "q1-p1.jpg", pageId: "photo_1", width: 1600, height: 1200, scale: 1 };
	const inkPage = { file: "q1-p2.png", pageId: "ink_1", width: 1600, height: 1600, scale: 1.6 };
	const question = {
		n: 1, seconds: 60, firstStrokeAt: 1000, lastStrokeAt: 2000,
		pages: [photoPage, inkPage],
		strokes: [{ page: "ink_1", t0: 1000, t1: 2000, x0: 10, x1: 200, y0: 50, y1: 150, erased: false }],
	};
	assert.equal(usedHeight({ n: 1, index: 1, file: "/x/q1-p1.jpg", page: photoPage, question }, []), 1);
	assert.equal(usedHeight({ n: 1, index: 1, file: "/x/q1-p1.jpg", page: photoPage, question }, [{ page: 1, x: 50, y: 10, kind: "tick" }]), 1);
	const cropped = usedHeight({ n: 1, index: 2, file: "/x/q1-p2.png", page: inkPage, question }, []);
	assert.ok(cropped > 0.1 && cropped < 0.5, `expected stroked page to stay cropped, got ${cropped}`);
});
