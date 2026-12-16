/**
 * Structured diagnostic errors (`at <location>`, `hint: <suggestion>`) for
 * compile-time validation and static collision checks.
 *
 * @module @notch/workflow/diagnostics
 */

/** Options used to construct a `NotchDiagnosticError`. */
export interface IDiagnosticOptions {
  /** Primary human-readable error message. */
  message: string;
  /** Location pointer (e.g. `"nodes.Fetch.params.url"`). */
  location?: string;
  /** Actionable fix suggestion for humans and AI agents. */
  hint?: string;
}

/**
 * Structured compile/validation error with location and actionable hints.
 */
export class NotchDiagnosticError extends Error {
  readonly location: string | undefined;
  readonly hint: string | undefined;

  constructor(options: IDiagnosticOptions) {
    super(formatDiagnostic(options));
    this.name = "NotchDiagnosticError";
    this.location = options.location;
    this.hint = options.hint;
  }
}

/**
 * Formats a diagnostic into `message\n  at location\n  hint: ...`.
 *
 * @param options - Diagnostic fields.
 * @returns Multi-line formatted diagnostic string.
 */
export function formatDiagnostic(options: IDiagnosticOptions): string {
  const lines = [options.message];
  if (options.location) {
    lines.push(`  at ${options.location}`);
  }
  if (options.hint) {
    lines.push(`  hint: ${options.hint}`);
  }
  return lines.join("\n");
}

/**
 * Finds the closest matching candidate string using Levenshtein edit distance.
 *
 * @param input - Misspelled identifier.
 * @param candidates - Valid candidate identifiers.
 * @param maxDistance - Maximum allowed edit distance (defaults to `3`).
 * @returns Best matching candidate, or `undefined` if none is close enough.
 */
export function didYouMean(
  input: string,
  candidates: readonly string[],
  maxDistance = 3,
): string | undefined {
  let best: string | undefined;
  let bestDist = maxDistance + 1;

  for (const candidate of candidates) {
    const dist = levenshtein(input.toLowerCase(), candidate.toLowerCase());
    if (dist < bestDist) {
      bestDist = dist;
      best = candidate;
    }
  }

  return best;
}

function levenshtein(a: string, b: string): number {
  const rows = a.length + 1;
  const cols = b.length + 1;
  const dp: number[] = Array.from({ length: rows * cols }, () => 0);

  for (let i = 0; i < rows; i++) dp[i * cols] = i;
  for (let j = 0; j < cols; j++) dp[j] = j;

  for (let i = 1; i < rows; i++) {
    for (let j = 1; j < cols; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const del = dp[(i - 1) * cols + j]! + 1;
      const ins = dp[i * cols + (j - 1)]! + 1;
      const sub = dp[(i - 1) * cols + (j - 1)]! + cost;
      dp[i * cols + j] = Math.min(del, ins, sub);
    }
  }

  return dp[rows * cols - 1]!;
}
