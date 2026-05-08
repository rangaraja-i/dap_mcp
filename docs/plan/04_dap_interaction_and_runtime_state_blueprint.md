# Step 4: DAP Interaction & Runtime State Blueprint

---

## 🎯 Goal

Define how the MCP server interacts with DAP and what is exposed to AI during the initial implementation phase.

This step focuses on:

* DAP interaction model
* debugger API exposure
* abstraction boundaries
* runtime state exposure
* debugger events
* variable traversal
* adapter strategy coupling

---

# 🧠 Core Direction

For MVP:

```text
Keep MCP interaction model close to DAP
```

Avoid introducing:

* semantic AI debugger abstractions
* runtime interpretation layers
* language-specific debugger behavior

The system should remain:

```text
DAP-oriented
```

not:

```text
AI-semantic
```

---

# 🔌 DAP Exposure Philosophy

---

## Decision

Expose:

```text
common DAP debugger concepts
```

to AI.

Do NOT expose:

* raw transport protocol messages
* adapter-specific internals
* low-level transport mechanics

---

# ✅ Common Concepts Exposed

Examples:

```text
threads
stack frames
scopes
variables
breakpoints
execution controls
exceptions
```

These are stable/common debugger concepts across DAP implementations.

---

# ❌ Delayed Abstractions

Avoid for now:

```text
runtime summaries
semantic runtime interpretation
AI-generated debugger reasoning
high-level inspection APIs
```

Reason:

Debugger/runtime behavior is still being understood.

Premature abstraction may:

* lock architecture incorrectly
* reduce portability
* increase complexity
* hide debugger realities

---

# 🧩 Initial MCP APIs

---

## Session

```text
start_session
stop_session
```

---

## Breakpoints

```text
set_breakpoints
remove_breakpoints
list_breakpoints
```

---

## Execution Control

```text
continue
pause
step_over
step_into
step_out
```

---

## Runtime State

```text
get_threads
get_stack_trace
get_scopes
get_variables
```

---

## Exceptions

```text
get_exception_info
```

---

# 🔄 Variable Traversal Model

---

## DAP Reality

DAP exposes variables lazily using:

```text
variablesReference
```

Example flow:

```text
stackFrame
 ↓
scope
 ↓
variablesReference
 ↓
variables request
```

---

# ⚠️ Initial Decision

For MVP:

```text
Expose DAP-shaped handles directly
```

Examples:

```text
stackFrameId
scopeReference
variablesReference
```

Reason:

Additional abstraction layers are currently unnecessary complexity.

---

# 📌 Constraint

These identifiers should be treated as:

```text
opaque session-local handles
```

AI should:

* pass them back when needed
* not infer semantic meaning from them

---

# 🧱 Current Abstraction Boundary

---

## MCP Should Normalize

* naming
* session handling
* lifecycle handling
* API consistency

---

## MCP Should NOT Yet Normalize

* runtime semantics
* language semantics
* debugger reasoning
* variable meaning
* async/concurrency models

---

# 📡 Initial Event Model

---

## Decision

Expose:

```text
high-level common debugger events
```

Do NOT expose:

* raw DAP transport events
* adapter-specific protocol noise

---

# ✅ Initial Event Set

```text
session_started
session_failed
session_terminated
program_paused
program_resumed
breakpoint_hit
exception_thrown
```

---

# 📌 Constraint

These are:

```text
semantic MCP debugger events
```

implemented on top of DAP.

---

# 📦 Runtime State Exposure Model

---

## Decision

Use a:

```text
snapshot-oriented debugger state model
```

---

# 🧠 Core Idea

MCP sends:

```text
current debugger state snapshot
```

to AI.

AI then decides:

* what runtime information to inspect
* what debugger actions to perform

---

# 📦 Snapshot Contents

Initial snapshot may include:

```text
session state
pause/running state
active thread
active frame
pause reason
breakpoint info
exception info
```

---

# 🔍 Follow-Up Inspection

AI explicitly requests:

```text
threads
stack frames
scopes
variables
```

only when needed.

---

# 🎯 Why This Direction

Benefits:

* avoids unnecessary runtime traversal
* keeps variable loading lazy
* keeps debugger interaction explicit
* reduces protocol noise
* improves AI control flow

---

# ⚠️ Important Constraint

Snapshots are:

```text
context summaries
```

NOT:

```text
full runtime dumps
```

---

# 🔌 Adapter Strategy Coupling

---

## Decision

Adapter selection is coupled to:

```text
LaunchStrategy
```

---

# 🧠 LaunchStrategy Responsibilities

Each strategy defines:

* required DAP adapter
* installation instructions
* startup model
* runtime orchestration
* adapter orchestration
* attach behavior
* readiness logic
* capability support

---

# 📘 Installation Documentation Model

The project maintains:

```text
strategy-specific installation documentation
```

Example:

```text
spring-boot
  → install Java debug adapter X
  → run command Y
```

---

# ⚠️ Important Constraint

The MCP core should NOT:

* auto-install adapters
* manage package managers
* assume editor integrations

At least during MVP.

---

# 🚫 What We Are Avoiding

---

## No Semantic Runtime APIs

Avoid APIs like:

```text
summarize_runtime
find_important_variables
explain_failure_state
```

These require:

* runtime-specific reasoning
* heuristics
* unstable abstractions

---

## No Full Variable Materialization

Avoid:

```text
loading entire runtime object graphs automatically
```

Variable traversal should remain:

```text
lazy and explicit
```

---

# 🧠 Architectural Position

DAP is currently treated as:

```text
the primary debugger interaction model
```

Future abstraction layers may later:

* unify runtime semantics
* provide AI-oriented snapshots
* introduce semantic debugger reasoning
* simplify runtime inspection

But not during MVP.

---

# 📌 Remaining Open Problems

---

## 1. Snapshot Structure Design

Still undecided:

* exact snapshot schema
* active thread/frame rules
* snapshot invalidation rules
* stale state handling

---

## 2. DAP Request/Response Flow Design

Still undecided:

* sync vs async MCP APIs
* request correlation
* event ordering guarantees
* timeout behavior

---

## 3. Multi-thread / Multi-process Model

Still intentionally postponed.

---

## 4. Persistence & Recovery

Still undecided:

* reconnect behavior
* session persistence
* crash recovery
* orphan process handling

---

