# Step 1: LSP Integration + Bridge Design (MCP Server)

---

## 🎯 Goal

Build a **stateful MCP server** that:

* Integrates with LSP reliably
* Maintains correct file state
* Exposes clean, high-level MCP tools for AI
* Works in both **headless (CLI/AI)** and **editor** environments

---

# 🧠 Core Architecture

```
Source (Editor / CLI)
        ↓
      Bridge
        ↓
   File State API
        ↓
   MCP Server (stateful)
     ├── LSP Manager
     ├── File Store (versioned)
     ├── Diagnostics Cache
     └── MCP Tools (query layer)
```

---

# 🔌 Bridge Design

## What is the Bridge?

The **bridge** is a thin layer that:

* Feeds file state into the MCP server
* Acts as the **source of truth for file activity**
* Is environment-specific (editor vs headless)

---

## Responsibilities

* Detect file usage (open/update/close)
* Provide file content
* Notify MCP server of changes

---

## Internal API exposed by MCP server

```ts
openFile(path: string, content: string)
updateFile(path: string, content: string, version?: number)
closeFile(path: string)
listTrackedFiles(): string[]
```

---

## Modes

### 🟢 Editor Mode (Live Sync)

* Source: editor buffer
* Supports unsaved changes
* Uses events:

  * open → `openFile`
  * change → `updateFile`
  * close → `closeFile`

---

### 🟡 Headless Mode (Snapshot + Controlled I/O)

* Source: disk + AI tool usage
* AI interacts via MCP tools (not direct FS access)

#### Read Flow:

```
AI → read_file(A)
→ Bridge reads disk
→ openFile(A)
```

#### Write Flow:

```
AI → apply_edit / write_file
→ MCP updates file
→ updateFile(A)
```

#### Fallback:

* File watcher detects external writes

---

## Key Principle

> Bridge decides **what is tracked**
> MCP server stores and uses that state
> AI only influences via tools

---

# 📂 File State Model

Each file:

```ts
{
  path: string,
  content: string,
  version: number,
  lastUpdated: timestamp
}
```

---

## Rules

* Files are **tracked only via bridge**
* MCP is **read-only for state**
* Version increments on every update

---

# 🧩 LSP Integration

---

## Lifecycle

### 1. Start LSP

* Trigger: first file of a language
* Inputs:

  * workspace root
  * capabilities (controlled)

---

### 2. Sync Files

```
openFile → didOpen
updateFile → didChange
closeFile → didClose
```

---

### 3. Receive Diagnostics (Push)

```
LSP → publishDiagnostics
→ store in cache
```

---

## Diagnostics Cache

```ts
diagnostics[file] = {
  data,
  version,
  timestamp
}
```

---

## Push → Pull Conversion

MCP tools fetch from cache:

* never directly wait for LSP

---

# 🛠 MCP Tools (LSP-backed)

---

## Diagnostics

```ts
get_errors(file)
```

Returns:

* diagnostics
* version
* timestamp

---

## Navigation

```ts
go_to_definition(symbol)
find_references(symbol, options)
get_symbol_info(symbol)
```

---

## Structure

```ts
get_file_structure(file)
```

(based on documentSymbol)

---

## Search

```ts
search_workspace(query, limit?)
```

---

## Formatting (non-mutating)

```ts
format_file(file)
format_range(file, range)
```

Returns edits only (not applied automatically)

---

# ✍️ File Editing API (Headless Mode)

---

## 1. Read

```ts
read_file(path)
```

---

## 2. Full Write

```ts
write_file(path, content)
```

---

## 3. Partial Edit (Primary)

```ts
apply_edit({
  file,
  start: { line, character },
  end: { line, character },
  newText,
  version
})
```

---

## Flow

```
validate version
→ apply edit
→ write to disk
→ updateFile()
→ increment version
```

---

## Constraints

* Reject or re-sync on version mismatch
* No blind edits
* No line-only edits

---

# 🔄 Tracking Model

---

## Tracked Files

* Defined by bridge
* Stored in MCP server
* Exposed as read-only:

```ts
list_tracked_files()
```

---

## Headless Expansion

* AI starts with entry file
* Additional files added when:

  * AI reads them
  * AI writes them
  * file watcher detects change

---

## Safety Rule (v1)

> Any changed file in workspace → sync it

---

# ⚠️ Constraints & Invariants

---

## 1. MCP does NOT mutate state

* No open/close via MCP

---

## 2. LSP must always have correct state

* sync must be consistent

---

## 3. Diagnostics are cached

* never blocking

---

## 4. Workspace isolation

* no cross-project contamination

---

## 5. Bridge is mandatory

* even in headless mode (simulated)

---

# 🚧 What We Are NOT Doing (Yet)

* No diff/patch-based edits
* No advanced dependency tracking
* No streaming progress handling
* No DAP integration yet

---

# 🔜 Next Step (Step 2)

## Workspace & Project Management

We will define:

* Workspace detection (root resolution)
* LSP selection per language
* Multiple workspace handling
* LSP lifecycle (start/stop, timeout)
* File tracking limits
* Cache eviction strategy

---

# 🚀 Phase 2 of LSP (Planned)

* Patch/diff-based edits
* Call hierarchy
* Type hierarchy
* Smarter reference filtering
* Dependency-aware tracking (reduce over-sync)
* Better workspace symbol search (indexed + ranked)

---

# 🧠 Final Summary

* MCP server = **stateful LSP client + query layer**
* Bridge = **state feeder (editor or headless)**
* AI = **consumer of structured tools**
* File edits = **controlled, versioned operations**

---

