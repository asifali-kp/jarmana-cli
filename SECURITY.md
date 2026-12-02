# Security Policy

## Supported versions

| Version | Supported |
| ------- | --------- |
| 0.3.x   | Yes       |
| < 0.3   | No        |

## Reporting a vulnerability

Please do not open a public issue for security problems. Report them privately through GitHub's private vulnerability reporting:

https://github.com/nudgeacademy/jarmana-cli/security/advisories/new

Include what you found, steps to reproduce, affected versions and OS, and the impact you expect. We will acknowledge your report as soon as we can and keep you updated while a fix is prepared.

## Scope notes

- **Account tokens.** Each Antigravity account added with `jarmana accounts add` keeps its login in `~/.agent-harness/profiles/<name>/home/.gemini`. These files are credentials; Jarmana stores them locally and never sends them anywhere except to Google through `agy`. Never share them in issues or logs.
- **MCP server.** Jarmana's MCP server runs locally on your machine and is started by Jarmana for the Claude Code session it launches. It is not a network service.
- **Gemini agents.** Agents started through Jarmana are read-only by default.
- Jarmana runs the real `claude` and `agy` programs. Vulnerabilities in those tools should be reported to their vendors.
