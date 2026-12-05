/**
 * LOCAL PATCH (kept-drafts): unsent text in a message box survives switching
 * chats and quitting the app, like the main chat box (`lh.draft.<chatId>`).
 * Saved in this window's localStorage under `lh.draft.<…>` on each change
 * (short text, so cheap); an empty value removes the entry. Storage errors
 * are ignored.
 */
export const KEPT_DRAFT_PREFIX = "lh.draft.";

function storage(): Storage | null {
	try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; }
}

/** `lh.draft.<part>.<part>…` */
export function keptDraftKey(...parts: string[]): string {
	return KEPT_DRAFT_PREFIX + parts.join(".");
}

function isEmpty(value: unknown): boolean {
	if (value === undefined || value === null) return true;
	if (typeof value === "string") return value.trim() === "";
	return false;
}

function write(key: string, value: unknown): void {
	const s = storage();
	if (!s) return;
	try {
		if (isEmpty(value)) s.removeItem(key);
		else s.setItem(key, JSON.stringify(value));
	} catch { /* storage unavailable or full */ }
}

/** Saves `value` under `key` (an empty value removes it). */
export function keepDraft(key: string, value: unknown): void {
	write(key, value);
}

/** The saved value, or undefined. */
export function readKeptDraft<T>(key: string): T | undefined {
	const s = storage();
	if (!s) return undefined;
	try {
		const raw = s.getItem(key);
		return raw === null ? undefined : JSON.parse(raw) as T;
	} catch { return undefined; }
}

/** Removes the draft. */
export function dropKeptDraft(key: string): void {
	write(key, undefined);
}

/** Removes every draft whose key starts with `prefix` and that `keep` rejects. */
export function dropKeptDrafts(prefix: string, keep: (key: string) => boolean = () => false): void {
	const s = storage();
	const keys = new Set<string>();
	if (s) {
		try { for (let i = 0; i < s.length; i++) { const k = s.key(i); if (k?.startsWith(prefix)) keys.add(k); } } catch { /* storage unavailable */ }
	}
	for (const k of keys) if (!keep(k)) dropKeptDraft(k);
}

/** A string field on `target` that is saved under `key` whenever it is set,
 *  starting from the saved value. For draft objects that components mutate. */
export function keptTextField<T extends object>(target: T, field: keyof T & string, key: string): T {
	let value = readKeptDraft<string>(key) ?? (target[field] as unknown as string) ?? "";
	Object.defineProperty(target, field, {
		enumerable: true, configurable: true,
		get: () => value,
		set: (next: string) => { value = next; keepDraft(key, next); },
	});
	return target;
}
