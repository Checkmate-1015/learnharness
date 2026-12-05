/**
 * "Attach & Submit" from the iPad presses the laptop's own visible Submit
 * control, so every native rule still applies (readiness, the reveal, the
 * dictation flush, acceptance). Nothing is submitted that the learner could
 * not have submitted by clicking. Returns a learner-facing reason otherwise.
 */
const CONTROLS: readonly { selector: string; dock: string; notReady: string }[] = [
	{ selector: '[data-testid="question-dock"] form button[type="submit"]', dock: '[data-testid="question-dock"]',
		notReady: "Pick your answer on the laptop, then press Return there. Your pages are attached." },
	{ selector: '[data-testid="plugin-question-dock"] button[type="submit"]', dock: '[data-testid="plugin-question-dock"]',
		notReady: "Finish your answer on the laptop, then submit there. Your pages are attached." },
	{ selector: '[data-testid="practice-send"]', dock: '[data-testid="practice-dock"]',
		notReady: "The laptop isn't ready to submit yet. Your pages are attached." },
	{ selector: '[data-testid="plugin-problem-dock"] button[type="submit"]', dock: '[data-testid="plugin-problem-dock"]',
		notReady: "Finish the problem input on the laptop, then submit there. Your pages are attached." },
	{ selector: '[data-testid="composer"] button[type="submit"][aria-label="Send"]', dock: '[data-testid="composer"]',
		notReady: "The laptop can't send right now. Your pages are attached." },
];

export function visible(element: Element): boolean {
	if (!(element instanceof HTMLElement) || element.getClientRects().length === 0) return false;
	if (element.closest(".invisible, [hidden], [aria-hidden='true']")) return false;
	const style = getComputedStyle(element);
	return style.visibility !== "hidden" && style.display !== "none";
}

export function findSubmitControl(root: ParentNode = document): { button: HTMLButtonElement } | { reason: string } {
	for (const control of CONTROLS) {
		const dock = root.querySelector(control.dock);
		if (!dock) continue;
		const button = root.querySelector<HTMLButtonElement>(control.selector);
		if (!button || !visible(button)) {
			if (control.dock === '[data-testid="question-dock"]')
				return { reason: "Open the question on the laptop first (it's still folded). Your pages are attached." };
			continue;
		}
		if (button.disabled) return { reason: control.notReady };
		return { button };
	}
	return { reason: "There's nothing to submit on the laptop right now. Your pages are attached." };
}
