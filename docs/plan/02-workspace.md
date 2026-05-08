# Step 2: Workspace & Project Management (MCP Server)

---

## 🎯 Goal

Define a **robust workspace system** that:

* Ensures correct LSP behavior
* Supports multiple projects simultaneously
* Maintains bounded file state
* Works consistently across headless and editor modes

---

# 🧠 Core Concept

> **Workspace = smallest isolated unit where LSP + file state + diagnostics remain correct**

---

# 🧱 Workspace Model

```ts
workspace = {
  id: string,
  rootPath: string,
  lspInstances: Map<language, LSP>,
  trackedFiles: Map<path, FileState>,
  diagnosticsCache: Map<path, Diagnostics>,
  lastActivity: timestamp
}
```

---

## Properties

* Each workspace is **isolated**
* Each workspace has:

  * its own LSP instances
  * its own file state
  * its own diagnostics cache

---

# 📂 Workspace Creation & Root Detection

---

## Trigger

* First `openFile(path)` where no workspace exists

---

## Root Detection Rules (priority order)

1. Closest **language-specific config**

   * `tsconfig.json`
   * `package.json`
   * `pyproject.toml`
   * etc.

2. Fallback:

   * `.git`

3. Final fallback:

   * nearest parent directory

---

## Nested Workspace Rule

> Always choose the **closest valid root**

---

## Parent Inheritance

If no closer root exists:

* file joins **existing parent workspace**

---

## Monorepo Handling

```text
repo/
  frontend/   → workspace A
  backend/    → workspace B
```

* Split based on detected roots
* Not based on `.git` alone

---

# 🔁 File → Workspace Mapping

---

## Deterministic Mapping

```ts
getWorkspaceForFile(path)
```

### Logic:

1. If file belongs to existing workspace → use it
2. Else:

   * detect root
   * create new workspace

---

## File Movement

If file root changes:

```text
remove from old workspace
→ closeFile(old LSP)

detect new workspace
→ openFile(new LSP)
```

---

## Constraint

> A file belongs to **exactly one workspace**

---

# 🔌 LSP Management

---

## Instance Model

* One LSP per language per workspace

---

## Startup

* Trigger: first file of that language

---

## Shutdown

* Trigger: workspace idle timeout (~5 min)

---

## Constraints

* No cross-workspace sharing
* No multi-root LSP (v1)

---

# 📂 File Tracking System

---

## Entry Conditions

Files are tracked when:

* AI reads a file
* AI writes/edits a file
* File watcher detects change

---

## Tracking Tiers

```text
ACTIVE   → explicitly read/written
PASSIVE  → auto-added (watcher / expansion)
```

---

## Tracking Limit

```text
maxTrackedFiles = configurable (~100 default)
```

---

## Eviction Policy (LRU-based)

When limit exceeded:

```text
1. Remove oldest PASSIVE files (LRU)
2. If needed, remove oldest ACTIVE files
```

---

## Goal

* Prevent full repo loading
* Preserve active working set

---

# 🔄 File State Synchronization

---

## Internal Representation

```ts
file = {
  path,
  content,
  version,
  lastUpdated
}
```

---

## Sync Flow

```text
openFile   → LSP didOpen
updateFile → LSP didChange
closeFile  → LSP didClose
```

---

## Constraint

> LSP must always see **consistent file state**

---

# 📊 Diagnostics Handling

---

## Flow

```text
LSP → publishDiagnostics
→ store in workspace cache
```

---

## Access

* MCP tools read from cache
* No direct LSP blocking calls

---

# 🔄 Workspace Lifecycle

---

## States

### Active

* Files tracked
* LSP running

---

### Idle

* No activity for timeout duration

---

## Idle Policy

```text
idleTimeout ≈ 5 minutes
```

On timeout:

* Shutdown LSP
* Optionally retain lightweight metadata

---

# 🔀 Multi-Workspace Management

---

## Support

* Multiple workspaces per MCP server

---

## Isolation

* No shared LSP instances
* No cross-workspace queries (v1)

---

# 🧩 Headless vs Editor Mode

---

## Editor Mode

* Bridge provides:

  * open
  * incremental updates
  * close events

---

## Headless Mode

* AI interacts via:

  * `read_file`
  * `write_file`
  * `apply_edit`

* File watcher:

  * detects external changes
  * updates tracked files

---

## Unified Behavior

> Both modes feed the same workspace system

---

# 🚫 Cross-Workspace Behavior (v1)

* All MCP operations are scoped to a **single workspace**
* No cross-workspace references or search

---

# 🔜 Future Extension

* Optional cross-workspace queries
* Shared indexing for monorepos

---

# ⚠️ Constraints & Invariants

---

## 1. Strict Workspace Isolation

* No shared state across workspaces

---

## 2. Deterministic Mapping

* Same file → same workspace always

---

## 3. Bounded Tracking

* Hard limit enforced

---

## 4. Lazy Expansion

* No full project preload

---

## 5. Bridge-Driven State

* MCP does not control tracking directly

---

# 🔜 Next Step (Step 3)

## DAP Integration

We will define:

* Debug session lifecycle
* Adapter selection per language
* Snapshot-based debug state exposure
* MCP tools for runtime inspection

---

# 🚀 Phase 2 (Workspace Enhancements)

* LRU optimization improvements
* Smarter dependency-aware tracking
* Cross-workspace queries
* Workspace merging/splitting strategies
* Persistent workspace caching

---

# 🧠 Final Summary

* Workspace = **LSP-valid execution boundary**
* Multiple workspaces per server
* Files dynamically tracked with limits
* LSP managed per workspace
* Fully independent of editor or AI

---
