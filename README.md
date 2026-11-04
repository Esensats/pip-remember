# pip-remember

A file-based memory adapter for Pi Pocket. It replaces the built-in `memory` store (`pocket.memory`) with the plain-file
store of [`agents-remember`](https://github.com/Esensats/agents-remember) (`@seangle/remember-core`), and keeps
the asynchronous owner approval.

Status: **phase 1, design only**. No adapter code yet.

- Design: [docs/design.md](docs/design.md)
- Store paths: global `~/.pi/agent/memory`, project `<workspace>/.agents/memory`
- Rollback: the built-in `memory` extension stays on until the owner turns it off; `pocket.memory` is never changed.
