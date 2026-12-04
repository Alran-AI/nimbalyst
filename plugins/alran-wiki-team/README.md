# Alran Wiki Team

The `alran-team` server for [Alran Wiki](https://github.com/Alran-AI/nimbalyst-wiki): your team project's pages on Alran Teams. It has no skills of its own; the `alran-wiki` plugin's skills use it.

It is a separate plugin so that people who only use a local wiki are never asked to sign in. The `alran-wiki` plugin's `team` skill installs it when you move a wiki to a team or connect to one. To install it yourself:

- Claude Code: `claude plugin install alran-wiki-team@alran-wiki`, start a new session, then run `/mcp`, choose `alran-team` and Authenticate.
- Codex: `codex plugin add alran-wiki-team@alran-wiki`, then `codex mcp login alran-team`.
