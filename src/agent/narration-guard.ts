import type { ToolCallHooks } from "@earendil-works/pi-agent-core";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { QUESTION_TOOLS } from "../core/pending.ts";
import { SEND_TO_USER_TOOL, sendToUserText } from "../core/native-messages.ts";
import { rejectedSendToUserReason } from "./claude-code/rejected-output.ts";
import { sendToUserApplies } from "./tools/send-to-user.ts";

export const NARRATION_GUARD_MAX_BLOCKS = 2;

export const NARRATION_BLOCK_REASON =
	"This response contains narration but no delivered learner-facing prose. Write the explanation or commentary the learner needs through `send_to_user`, then retry this question. Deliver learner-facing content, not internal reasoning.";

export const BARE_SEND_TO_USER_BLOCK_REASON =
	"Your `send_to_user` call used the bare tool name, so it was rejected and the learner has not seen that message. Resend it through `send_to_user` (exposed as `mcp__learnharness__send_to_user`), then retry this question.";

export const INVALID_JSON_SEND_TO_USER_BLOCK_REASON =
	"Your `send_to_user` call had invalid JSON input, so the learner has not seen that message. Resend it through `send_to_user` (exposed as `mcp__learnharness__send_to_user`) with valid JSON input, then retry this question.";

export const SEND_TO_USER_DELIVERY_RULE =
	"## Delivering your prose\n\n" +
	"Deliver learner-facing prose through `send_to_user`; ordinary response text may be converted into summarized thinking instead of reaching the learner. " +
	"Send the complete explanation, example, or commentary before calling the accompanying question tool. " +
	"Never send a teaching question alone: after the learner answers or writes, first react to it in prose (resolve the answer, then teach the step), and only then call `quiz`. " +
	"A question whose response contains narration but no delivered prose may be rejected so you can deliver the missing explanation and retry.";

export function narrationGuardApplies(
	kind: string,
	model: { provider: string; id: string },
	toolsOverridden: boolean,
): boolean {
	return kind === "teacher" && sendToUserApplies(kind, model, toolsOverridden);
}

export function isNarrationBlock(block: { type: string; thinkingSignature?: string }): boolean {
	if (block.type !== "thinking" || typeof block.thinkingSignature !== "string") return false;
	try {
		return Buffer.from(block.thinkingSignature, "base64").subarray(0, 60).includes("narration");
	} catch {
		return false;
	}
}

/** Local patch (cli-replay-guard): the Claude Code CLI path carries no
 *  thinking signatures, so isNarrationBlock never fires there. Its thinking
 *  can still hold learner-facing feedback ("Your σ₁ … is correct") that never
 *  reached the learner. An UNSIGNED thinking block that addresses the learner
 *  counts as narration too. */
export function isLeakedProse(block: { type: string; thinking?: string; thinkingSignature?: string }): boolean {
	if (block.type !== "thinking" || block.thinkingSignature) return false;
	const text = block.thinking?.trim() ?? "";
	return text.length >= 40 && /\b(you|your|you're)\b/i.test(text);
}

export function questionLacksDeliveredProse(message: AssistantMessage, toolName: string, delivered = false): boolean {
	if (!(QUESTION_TOOLS as readonly string[]).includes(toolName)) return false;
	if (!message.content.some(isNarrationBlock as (b: AssistantMessage["content"][number]) => boolean) && !message.content.some(isLeakedProse as (b: AssistantMessage["content"][number]) => boolean)) return false;
	return !delivered && !message.content.some((b) => b.type === "text" && b.text.trim().length > 0);
}

/** Local patch (no-bare-questions): the teacher sometimes answers a learner's
 *  reply with nothing but the next quiz (no reaction, no teaching), so a check
 *  lands about teaching that never happened. Teach-phase questions must follow
 *  learner-facing prose written since the learner last spoke or answered. */
export const BARE_QUESTION_TOOLS = ["quiz", "explain", "recall"] as const;

export const BARE_QUESTION_BLOCK_REASON =
	"Not shown: this question arrived with no learner-facing prose since his last answer or message, so he would see the question alone. " +
	"First write, as ordinary text or `send_to_user`, what belongs before it: resolve his last answer (what he picked, what is true, why), " +
	"then the teaching, example or diagram this question is about. Then call this same question again.";

type LooseBlock = { type: string; text?: string; name?: string; id?: string };
type LooseMessage = { role?: string; content?: unknown; toolName?: string; toolCallId?: string; isError?: boolean };

function hasProse(content: unknown, okSends: (id: string | undefined) => boolean): boolean {
	if (!Array.isArray(content)) return false;
	return (content as LooseBlock[]).some((b) =>
		(b.type === "text" && typeof b.text === "string" && b.text.trim().length > 0) ||
		(b.type === "toolCall" && b.name === SEND_TO_USER_TOOL && okSends(b.id)));
}

/** True when nothing learner-facing was written since the last boundary: a
 *  user message or a resolved (non-error) question result. Blocked/failed
 *  question attempts are skipped, so a retry still needs the missing prose. */
export function questionIsBare(
	messages: readonly unknown[],
	current: AssistantMessage,
	toolName: string,
	deliveredNow: boolean,
): boolean {
	if (!(BARE_QUESTION_TOOLS as readonly string[]).includes(toolName)) return false;
	if (deliveredNow || hasProse(current.content, () => false)) return false;
	const list = messages as LooseMessage[];
	const failedSends = new Set(list.filter((m) => m.role === "toolResult" && m.toolName === SEND_TO_USER_TOOL && m.isError).map((m) => m.toolCallId));
	const okSend = (id: string | undefined) => !failedSends.has(id);
	for (let i = list.length - 1; i >= 0; i--) {
		const m = list[i]!;
		if (m === (current as unknown)) continue;
		if (m.role === "user") return true;
		if (m.role === "toolResult" && (QUESTION_TOOLS as readonly string[]).includes(m.toolName ?? "") && !m.isError) return true;
		if (m.role === "assistant" && hasProse(m.content, okSend)) return false;
	}
	return true;
}

/** A question in a response whose learner-facing output was rejected by the CLI. */
function rejectedOutputBlockReason(message: AssistantMessage, toolName: string, delivered: boolean): string | undefined {
	if (delivered || !(QUESTION_TOOLS as readonly string[]).includes(toolName)) return undefined;
	switch (rejectedSendToUserReason(message)) {
		case "bare-name": return BARE_SEND_TO_USER_BLOCK_REASON;
		case "invalid-json": return INVALID_JSON_SEND_TO_USER_BLOCK_REASON;
		default: return undefined;
	}
}

export function makeNarrationGuard(): ToolCallHooks {
	let blocked = 0;
	// The sequential output/question tools run in call order. Credit only a
	// successful output already executed for THIS response, never a later
	// call, an older lesson, or a failed/aborted output. State is run-local.
	const delivered = new WeakSet<AssistantMessage>();
	return {
		beforeToolCall: async ({ assistantMessage, toolCall, context }) => {
			if (blocked >= NARRATION_GUARD_MAX_BLOCKS) return undefined;
			const wasDelivered = delivered.has(assistantMessage);
			const reason = rejectedOutputBlockReason(assistantMessage, toolCall.name, wasDelivered)
				?? (questionLacksDeliveredProse(assistantMessage, toolCall.name, wasDelivered) ? NARRATION_BLOCK_REASON : undefined)
				?? (context?.messages && questionIsBare(context.messages, assistantMessage, toolCall.name, wasDelivered) ? BARE_QUESTION_BLOCK_REASON : undefined);
			if (!reason) return undefined;
			blocked++;
			return { block: true, reason };
		},
		afterToolCall: async ({ assistantMessage, toolCall, result, isError }) => {
			if (toolCall.name === SEND_TO_USER_TOOL && !isError && !result.isError && sendToUserText(toolCall) !== undefined) {
				delivered.add(assistantMessage);
			}
			return undefined;
		},
	};
}
