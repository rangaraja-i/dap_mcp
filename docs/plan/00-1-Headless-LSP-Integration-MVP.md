# 00-1: Headless LSP Integration (MVP)

---

## 🥇 Milestone 1 — LSP Process Bootstrapping

### Tasks

- Spawn LSP process (e.g. `typescript-language-server --stdio`)
- Establish JSON-RPC connection
- Send `initialize` request
- Handle `initialized` notification

### Done When

- LSP starts and initializes without errors

---

## 🥈 Milestone 2 — File Open Sync (didOpen)

### Tasks

- Implement `openFile(path, content)`
- Send `textDocument/didOpen`
- Use correct URI, languageId, version = 1

### Done When

- File is accepted by LSP without errors

---

## 🥉 Milestone 3 — Diagnostics Reception

### Tasks

- Listen for `textDocument/publishDiagnostics`
- Store diagnostics in memory

### Done When

- Diagnostics received and stored after opening file

---

## 🏅 Milestone 4 — MCP Tool (`get_errors`)

### Tasks

- Implement `get_errors(file)`
- Ensure file is opened before querying
- Wait briefly for diagnostics (with timeout)
- Return cached diagnostics

### Done When

- `get_errors` returns actual diagnostics

---

## 🏅 Milestone 5 — File Updates (didChange)

### Tasks

- Implement `updateFile(path, content, version)`
- Send `textDocument/didChange` with FULL sync
- Increment version on each update

### Done When

- Diagnostics update correctly after changes

---

## 🏅 Milestone 6 — Version Safety

### Tasks

- Track version per file
- Reject updates if version mismatch

### Done When

- Stale updates are rejected

---

## 🏅 Milestone 7 — File Close (didClose)

### Tasks

- Implement `closeFile(path)`
- Send `textDocument/didClose`

### Done When

- File is cleanly removed from LSP

---

## 🏁 Milestone 8 — Stability

### Tasks

- Handle LSP crashes (basic restart)
- Add logging for requests, responses, errors
- Add basic timeout handling

### Done When

- System runs reliably without silent failures

---

## 🔜 Next Step

Multiple files handling
