/** Shared between the backend, the laptop frontend and the iPad page. */

export const PLUGIN_ID = "ipad-scratchpad";
export const DEFAULT_PORT = 47950;
/** Pages per attach, and the host's per-image pixel cap. */
export const MAX_PAGES = 12;
export const MAX_IMAGE_SIDE = 2000;
/** Base64 characters per page image (~4.5 MiB decoded, the host's limit). */
export const MAX_IMAGE_BASE64 = 6_000_000;

/** What the iPad shows about the laptop's current question. Answer keys,
 *  explanations and model solutions are never included. */
export interface PadQuestion {
	/** The native tool call id: stable per posed question/problem. */
	id: string;
	kind: "question" | "problem";
	/** "Check", "Prediction", "Probe", "Recall", "Explain", "Question", "Practice problem". */
	label: string;
	text: string;
	details?: string;
	options: string[];
	multiSelect: boolean;
	/** A teaching check that the laptop keeps folded until the learner opens it. */
	gated: boolean;
}

export interface PadPage {
	id: string;
	mimeType: "image/png";
	/** Base64 PNG bytes. */
	data: string;
	width: number;
	height: number;
}

/** One question of an exam paper sent to the iPad (never its solution). */
export interface PadPaperQuestion { n: number; text: string; marks: number | null }
/** An exam paper the Exam Practice Orchestrator opened for iPad mode. */
export interface PadPaper {
	/** `${folderId}/${paperId}`: stable per paper. */
	key: string;
	title: string;
	course: string | null;
	durationMinutes: number | null;
	instructions: string | null;
	questions: PadPaperQuestion[];
	/** Set once the iPad has handed in this paper. */
	submittedAt: string | null;
	/** The Mac typeset the cover and questions with LaTeX: GET /api/paper/image?n=cover|<n>. */
	images: boolean;
	/** LOCAL PATCH (mc-pages): multiple-choice questions printed several to a
	 *  page (GET /api/paper/image?n=<id>), written on like a real paper. */
	sheets?: PadSheet[];
}
/** One MC page: its questions' bands down the page (page units, PAGE_H
 *  tall), top to bottom; writing in a band counts for that question. */
export interface PadSheet { id: string; slots: { n: number; top: number; bottom: number }[] }
/** Paper submission limits. */
export const MAX_PAPER_PAGES = 60;
export const MAX_PAPER_STROKES = 20_000;

/** Live state pushed to the iPad. */
export interface PadState {
	laptop: { online: boolean; sessionId: string | null; title: string | null };
	question: PadQuestion | null;
	/** Pages from this iPad waiting on the laptop's next submission. */
	attached: { count: number; attachId: string | null };
	/** An exam paper waiting for (or being written in) iPad mode. */
	paper: PadPaper | null;
}

export type PadEvent =
	| { type: "state"; state: PadState }
	| { type: "accepted"; attachId: string }
	| { type: "submit-result"; requestId: string; ok: boolean; message: string };
