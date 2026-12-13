import { Quote } from "lucide-react";
import { CITATION_MAX_TEXT_LENGTH, serializeCitation, serializePlanNodeComment, type ComposerCitation, type PlanNodeComment, type TutorCitation } from "@/src/core";
import { INSERT_CITATION_EVENT, type CitationInsertedRange, type InsertCitationDetail } from "./path-input";
import { nativeSelectionAction, type SelectionAction } from "./selection-action-registry";

/** A citation chip in the composer whose comment is being edited. `fresh`
 *  marks one inserted just now: Cancel removes it with the spaces it added. */
export interface CitationEditTarget {
	citation: ComposerCitation;
	link: string;
	start: number;
	host?: HTMLElement;
	/** Exact editable host: also supports reading/question/practice thinking. */
	input?: HTMLElement;
	fresh?: CitationInsertedRange;
}

/** The toolbar's Cite button: quote the selection into the composer and
 *  open the comment editor on the new chip. With `forward` (the split
 *  screen's conversation window, which has no composer) the link is handed
 *  to it instead, and no editor opens here. */
export function createCiteAction({ chatId, composer, openEditor, forward }: {
	chatId: string;
	/** The intended editable root: composer or the active thinking field. */
	composer: () => HTMLElement | null;
	openEditor: (target: CitationEditTarget) => void;
	forward?: (link: string) => void;
}): SelectionAction {
	return nativeSelectionAction({
		id: "cite",
		name: "Cite",
		ariaLabel: "Cite selection in your input",
		icon: Quote,
		disabledLabel: (capture) => (capture.selector.text.length > CITATION_MAX_TEXT_LENGTH ? "Shorten selection" : null),
		visible: () => forward !== undefined || composer() !== null,
		onSelect: (capture) => {
			const citation: TutorCitation = { version: 1, chatId, messageId: capture.messageId, ...capture.selector };
			const link = serializeCitation(citation);
			if (forward) { forward(link); return true; }
			const root = composer();
			if (!root) return false;
			const detail: InsertCitationDetail = {
				link,
				onInserted: (fresh) => openEditor({ citation, link, start: fresh.start, fresh, input: root }),
			};
			const View = root.ownerDocument.defaultView;
			root.dispatchEvent(new (View?.CustomEvent ?? CustomEvent)(INSERT_CITATION_EVENT, { detail }));
			return true;
		},
	});
}

/** A click on a node of the presented plan map: put a plan-node chip in the
 *  composer and open the comment editor on it. False when no input is there.
 *  With `forward` the link is handed to it instead, as for the Cite button. */
export function commentOnPlanNode({ chatId, messageId, node, composer, openEditor, forward }: {
	chatId: string;
	messageId: string;
	node: { id: string; title: string };
	composer: () => HTMLElement | null;
	openEditor: (target: CitationEditTarget) => void;
	forward?: (link: string) => void;
}): boolean {
	const citation: PlanNodeComment = { version: 1, kind: "plan-node", chatId, messageId, nodeId: node.id, title: node.title };
	const link = serializePlanNodeComment(citation);
	if (forward) { forward(link); return true; }
	const root = composer();
	if (!root) return false;
	const detail: InsertCitationDetail = {
		link,
		onInserted: (fresh) => openEditor({ citation, link, start: fresh.start, fresh, input: root }),
	};
	const View = root.ownerDocument.defaultView;
	root.dispatchEvent(new (View?.CustomEvent ?? CustomEvent)(INSERT_CITATION_EVENT, { detail }));
	return true;
}
