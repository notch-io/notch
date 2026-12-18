# Changelog

All notable changes to Notch are documented in this file.

## [1.1.0] - 2026-12-18

### Added
- `notch workflow init` and `notch workflow stop` subcommands for managing the local daemon.
- Automatic `bun install` during `notch nodes install` / `notch nodes update` for custom nodes (with `package.json`) and the official `notch-io/nodes` pack.
- `@data/...` and `@workflow/...` log path resolution in `WorkflowExecutor` and `notch logs`.
- `commander@15.1.0` CLI parsing and modular command handlers under `packages/cli/src/commands/`.
- Automated release notes generation with `greg` in `.github/workflows/ci.yml` on `v*` tag pushes.

### Changed & Fixed
- `NodeRegistry` skips `node_modules` directories when scanning and garbage-collecting node folders.
- `notch nodes uninstall` cleans up `nodes.lock.json` entries for uninstalled official/custom nodes.
- `notch workflow status` and `notch workflow info` display failed workflow status and error messages.
- Split CLI tests into `Daemon.test.ts`, `Registry.test.ts`, and `NodesInstall.test.ts`.
- Updated `README.md`, `CONTRIBUTING.md`, `packages/cli/README.md`, `skills/notch/SKILL.md`, and README SVGs.

### Compatibility & Deprecations
- **Deprecated commands**: Top-level `notch serve` and `notch stop` remain functional for backward compatibility and emit deprecation warnings.
- **Runtime dependencies**: `@notch/cli` now uses `commander@15.1.0`; `@notch/node-api`, `@notch/workflow`, and `@notch/core` remain zero-dependency.

### TODO
- Remove deprecated top-level `notch serve` and `notch stop` commands in an upcoming release (migrate scripts to `notch workflow init` and `notch workflow stop`).

## [1.0.1] - 2026-12-17

- Initial v1.0.1 release.
