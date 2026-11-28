# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] — 2026-11-28

### Added

- Native iTerm2 **Session Status** for Pi: state word, dot color, subtitle color
  and a detail line, matching iTerm2's Claude Code integration palette
  (`working #3b82f6`, `waiting #f59e0b`, `idle #6b7280`).
- Three status layers, selected automatically: `it2 handle-agent-hook` (probed at
  startup), the documented `OSC 21337` control sequence, and
  `it2 session set-status`. A failing layer is dropped for the session rather
  than retried on every event.
- Tab **progress ring** via `OSC 9;4`, emitted only when Pi's own
  `terminal.showTerminalProgress` is off, so exactly one writer owns it.
- Detail summaries shaped like Claude's hooks (`Bash:`, `Read:`, `Edit:`,
  `Search:`, `Web:`, `Fetch:`) plus the last assistant line as the idle detail.
- Zero configuration. `PI_ITERM2_STATUS`, `PI_ITERM2_STATUS_TRANSPORT` and
  `PI_ITERM2_STATUS_DEBUG` exist only to narrow behaviour while debugging.
- `/pi-iterm2-status` (doctor output) and `/pi-iterm2-status test` (cycle the
  three states through the live layer).
- 39 unit tests, a live verification harness, and a CI workflow.
