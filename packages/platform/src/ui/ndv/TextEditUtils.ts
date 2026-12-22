/**
 * Textarea editing helpers for `@notch/platform` (Tab/Shift+Tab indentation).
 *
 * @module @notch/platform/ui/ndv
 */

/**
 * Handles `Tab` / `Shift+Tab` inside a `<textarea>` to insert or remove
 * 2-space indentation without losing focus or breaking undo/cursor position.
 */
export function handleTextareaTab(
  e: KeyboardEvent,
  onChangeValue: (next: string) => void,
): void {
  if (e.key !== "Tab") return;
  const el = e.currentTarget as HTMLTextAreaElement | null;
  if (!el) return;
  e.preventDefault();

  const start = el.selectionStart ?? 0;
  const end = el.selectionEnd ?? start;
  const val = el.value;

  if (!e.shiftKey && start === end) {
    const next = `${val.slice(0, start)}  ${val.slice(end)}`;
    el.value = next;
    el.selectionStart = el.selectionEnd = start + 2;
    onChangeValue(next);
    return;
  }

  const lineStart = val.lastIndexOf("\n", start - 1) + 1;
  const lineEndIdx = val.indexOf("\n", end);
  const lineEnd = lineEndIdx === -1 ? val.length : lineEndIdx;
  const block = val.slice(lineStart, lineEnd);
  const lines = block.split("\n");

  let deltaFirst = 0;
  let deltaTotal = 0;
  const updated = lines.map((line, idx) => {
    if (e.shiftKey) {
      const match = /^ {1,2}/.exec(line);
      if (!match) return line;
      const cut = match[0].length;
      if (idx === 0) deltaFirst = -cut;
      deltaTotal -= cut;
      return line.slice(cut);
    }
    if (idx === 0) deltaFirst = 2;
    deltaTotal += 2;
    return `  ${line}`;
  });

  const next = `${val.slice(0, lineStart)}${updated.join("\n")}${val.slice(lineEnd)}`;
  el.value = next;
  el.selectionStart = Math.max(lineStart, start + deltaFirst);
  el.selectionEnd = Math.max(el.selectionStart, end + deltaTotal);
  onChangeValue(next);
}
