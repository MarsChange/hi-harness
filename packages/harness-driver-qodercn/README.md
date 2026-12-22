# Qoder CN driver

The local Runtime launches Qoder CN CLI over ACP stdio with one process per active session. Installation checks verify the CN peer. Model discovery uses an authenticated ACP session and reads its default model. The CLI owns credentials and native session storage.

Model changes restart the process with `--model` and optionally `--reasoning-effort`, then resume the same native ID. The CLI's ACP setters can write global preferences. The driver checks the negotiated selection before sending a prompt. For CLI 1.2.3 the menu includes observed per-model reasoning choices. Other versions show reasoning choices reported for the current default model.

The driver uses the Adapter's loopback HTTP MCP server and cancellation handling. A lost connection leaves the turn outcome unknown. An idle disconnect can resume the same native session before dispatch. If a live connection still holds an unresolved turn, Main Chat starts a separate session from confirmed history for the next explicit input.
