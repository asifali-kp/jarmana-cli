# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- Claude no longer writes code inside Jarmana. The orchestrator prompt now enforces a fixed loop: Claude plans, Gemini agents write the code (`accept-edits`), a separate Gemini reviewer agent checks it, Claude confirms with `git diff` and tests, and fixes go back to Gemini until it passes.
- Jarmana's launch settings deny Claude's `Edit`, `Write` and `NotebookEdit` tools. If no Gemini capacity is available, Claude stops and tells the user instead of coding.

## [0.3.0] - 2026-12-02

Initial public release.

### Added

- `jarmana` command that runs the real, interactive Claude Code inside a pseudo-terminal with a pinned header; `--plain` disables the header, and other arguments pass through to `claude`.
- Local MCP server exposing `run_agents`, `gemini_capacity` and `get_job`, so Claude can dispatch Gemini subagents through the Antigravity CLI (`agy`).
- Pool of the user's own Google accounts (`jarmana accounts add|set`), with per-account "agents at once" limits, even spreading of agents across accounts, queuing when all slots are busy, and slot locks shared across Jarmana windows.
- Status line showing accounts, remaining usage and running Gemini tasks.
- Orchestrator prompt that keeps Claude in charge of decisions while Gemini agents execute.
- `jarmana setup` and installers (`install.sh`, `install.ps1`, `install.cmd`) that install Claude Code and `agy` when missing.
- Windows, macOS and Linux support on Node.js 20 or newer.
