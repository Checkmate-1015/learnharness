import type { PadQuestion } from "./shared.ts";

/** Native record shapes, read loosely: the plugin never imports host modules. */
interface Part { type?: unknown; id?: unknown; name?: unknown; arguments?: unknown }
interface Message { role?: unknown; content?: unknown; toolCallId?: unknown }

const QUESTION_TOOLS = new Set(["quiz", "probe", "explain", "recall", "ask_user_question"]);

const str = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value : undefined);

function calls(message: Message): Part[] {
	return Array.isArray(message.content)
		? (message.content as Part[]).filter((p) => p && typeof p === "object" && p.type === "toolCall" && typeof p.id === "string" && typeof p.name === "string")
		: [];
}

function label(tool: string, type: unknown): string {
	if (tool === "probe") return "Probe";
	if (tool === "recall") return "Recall";
	if (tool === "ask_user_question") return "Question";
	if (type === "predict") return "Prediction";
	if (tool === "explain") return type === "check" ? "Check" : "Explain";
	return "Check";
}

/** Only learner-facing fields: never correctAnswer, explanation or modelSolution. */
function fromCall(call: Part): PadQuestion | null {
	const tool = call.name as string;
	const args = (call.arguments && typeof call.arguments === "object" ? call.arguments : {}) as Record<string, unknown>;
	if (tool === "problem") {
		const text = str(args.statement);
		return text ? { id: call.id as string, kind: "problem", label: "Practice problem", text, options: [], multiSelect: false, gated: false } : null;
	}
	const text = str(args.question);
	if (!text) return null;
	const options = Array.isArray(args.options)
		? args.options.flatMap((o) => (o && typeof o === "object" && str((o as { label?: unknown }).label) ? [(o as { label: string }).label] : []))
		: [];
	const details = str(args.details) ?? str(args.context);
	return {
		id: call.id as string,
		kind: "question",
		label: label(tool, args.type),
		text,
		...(details ? { details } : {}),
		options,
		multiSelect: args.multiSelect === true,
		// Teaching checks wait behind the laptop's reveal: the iPad hides them
		// until the learner chooses to look (the reading-first design).
		gated: (tool === "quiz" || tool === "explain") && args.type === "check",
	};
}

/**
 * The question or practice problem the laptop's dock is currently waiting on:
 * the first unanswered question call in the LATEST assistant message (sibling
 * questions are answered in order), else the active practice problem (the last
 * `problem` with no later `conclude`). Null when the session waits on nothing.
 */
export function currentQuestion(messages: readonly unknown[]): PadQuestion | null {
	const list = messages.filter((m): m is Message => !!m && typeof m === "object");
	const answered = new Set(list.filter((m) => m.role === "toolResult" && typeof m.toolCallId === "string").map((m) => m.toolCallId as string));
	let lastAssistant = -1;
	for (let i = list.length - 1; i >= 0; i--) if (list[i]!.role === "assistant") { lastAssistant = i; break; }
	if (lastAssistant >= 0) {
		for (const call of calls(list[lastAssistant]!)) {
			if (QUESTION_TOOLS.has(call.name as string) && !answered.has(call.id as string)) {
				const question = fromCall(call);
				if (question) return question;
			}
		}
	}
	let problem: Part | undefined;
	for (const message of list) {
		if (message.role !== "assistant") continue;
		for (const call of calls(message)) {
			if (call.name === "problem") problem = call;
			else if (call.name === "conclude") problem = undefined;
		}
	}
	return problem ? fromCall(problem) : null;
}
