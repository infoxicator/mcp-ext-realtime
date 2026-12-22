const REPLACEMENT = "[typed by the user]";
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Remembers what the user typed, only to keep it out of everything the model can read. Pages repeat it in
 * their text, title and address. It cannot recognize text that a page has changed, such as a translation.
 */
export class TypedText {
  private readonly values = new Map<string, boolean>();
  /** The field being edited: what the keys add up to, and what the field really contains. */
  private editing: Partial<Record<"keys" | "field", { text: string; secret: boolean; shrinking: boolean }>> = {};
  private pattern?: RegExp;

  private keep({ text, secret }: { text: string; secret: boolean }) {
    this.values.set(text, secret || this.values.get(text) === true);
  }

  /** Call with the whole value on every key. Only the longest versions are kept, not each step to them. */
  edit(source: "keys" | "field", text: string, secret: boolean) {
    const last = this.editing[source];
    const shrinking = !!last && last.text !== text && last.text.startsWith(text);
    if (last && !text.startsWith(last.text) && !(shrinking && last.shrinking)) this.keep(last);
    this.editing[source] = { text, secret, shrinking };
    this.pattern = undefined;
  }

  /** The user moved to another field, or submitted this one. */
  finish() {
    for (const value of Object.values(this.editing)) this.keep(value);
    this.editing = {};
  }

  private build() {
    const parts = new Map<string, string>();
    const word = (text: string) => {
      if (!parts.has(text)) parts.set(text, `(?<![\\p{L}\\p{N}])${escape(text)}(?![\\p{L}\\p{N}])`);
    };
    for (const [text, secret] of [...this.values, ...Object.values(this.editing).map(({ text, secret }) => [text, secret] as const)]) {
      const value = text.trim();
      if (!value) continue;
      if (value.length >= 4) parts.set(value, escape(value));
      else if (secret || value.length > 1) word(value);
      // Pages also show parts of a name or an email address.
      const pieces = value.split(/[\s@]+/);
      if (pieces.length > 1 && pieces.length <= 3) for (const piece of pieces) if (piece.length > 2) word(piece);
    }
    // The longest first, so that a whole address goes before its parts. Matches nothing when there is nothing to hide.
    const patterns = [...parts].sort(([a], [b]) => b.length - a.length).map(([, pattern]) => pattern);
    return new RegExp(patterns.join("|") || "(?!)", "giu");
  }

  redact(text: string): string {
    this.pattern ??= this.build();
    return text.replace(this.pattern, REPLACEMENT);
  }
}

/** An address without its query and fragment, where forms and sites put what was typed. */
export function describeUrl(url: string): string {
  if (!URL.canParse(url)) return url;
  const { origin, protocol, pathname, search, hash } = new URL(url);
  if (!/^https?:$/.test(protocol)) return protocol;
  let path = pathname;
  try { path = decodeURIComponent(pathname); } catch {}
  return `${origin}${path}${search || hash ? " (query hidden)" : ""}`;
}
