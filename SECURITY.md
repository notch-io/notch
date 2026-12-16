# Security Policy & Guarantees

## Reporting a Vulnerability

If you discover a security vulnerability in **Notch** (such as expression sandbox escapes, path traversal, or secret leakage in logs), please report it privately via GitHub Security Advisories on `notch-io/notch` instead of opening a public issue.

We will acknowledge reports promptly and coordinate a fix before public disclosure.

## Trust Boundaries & Guarantees

- **Workflow expressions (`={{ ... }}`):** Evaluated by a deterministic AST evaluator over JSON data only (no `eval`, no `node:vm`, no function values, `Object.hasOwn` property access, syntax-driven method dispatch).
- **Compiled binaries:** Built with `--no-compile-autoload-dotenv --no-compile-autoload-bunfig` so untrusted working-directory `.env` or `bunfig.toml` files are never loaded.
- **Installed nodes (non-guarantee):** Installed official and custom nodes run as **fully trusted in-process code**; Notch does not claim a JavaScript/OS sandbox around nodes (the `code` node provides process-level crash/timeout isolation, not a security sandbox).
- **Secrets:** Stored in plaintext `~/.notch/secrets.yaml` (`0600` on POSIX, user-profile ACL on Windows; run `notch doctor` to verify). Redacted (including URL and base64 variants) across console, JSONL logs, journal, and HTTP error responses; pattern-based redaction cannot guarantee transformed secrets never appear in user-emitted payloads.
- **Execution semantics (non-guarantee):** At-most-once per accepted trigger/webhook event with no durable replay or resume; interrupted runs are recorded in the journal, and `state` commits atomically only on run success (use `ctx.idempotencyKey(itemIndex)` for external side effects).
