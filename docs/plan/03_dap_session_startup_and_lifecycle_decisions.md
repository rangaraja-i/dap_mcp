# Step 3: DAP Session Startup & Lifecycle Decisions

---

## 🎯 Goal

Define the foundational architecture for:

* DAP session startup
* Runtime ownership
* Adapter orchestration
* Session lifecycle
* Failure handling

This step focuses only on:

```text
How a debug session starts and lives
```

Not:

* runtime inspection
* snapshots
* semantic debugger APIs
* AI-facing abstractions
* event systems

---

# 🧠 Core Direction

The MCP server acts as a:

```text
Stateful debug orchestration layer
```

The AI:

* requests debug sessions
* requests breakpoints/actions explicitly
* does not directly manage runtimes or adapters

---

# 🏗 High-Level Architecture

```text
AI
 ↓
MCP Session Layer
 ├─ RuntimeController
 ├─ AdapterController
 ├─ DAPClient
 └─ SessionStateMachine
```

---

# 🔑 Foundational Decisions

---

## 1. Session Ownership

### Decision

For launch-based debugging:

```text
MCP owns the runtime lifecycle
```

Meaning MCP:

* launches runtime
* launches adapter
* manages DAP connection
* performs cleanup

---

## Future Support

Attach-based debugging may later support:

```text
external runtime ownership
```

In that case MCP only owns:

* adapter
* DAP connection
* session state

---

# 🚀 Launch Strategy System

---

## Core Idea

The startup/orchestration model is determined by:

```text
LaunchStrategy
```

Not by the core session manager.

---

## Initial Strategy

Start with:

```text
spring-boot
```

---

## Future Examples

```text
java-main
gradle-test
maven-test
attach-existing-jvm
```

---

## Responsibilities

A LaunchStrategy defines:

* runtime startup model
* adapter startup model
* attach logic
* debug arguments
* readiness conditions
* cleanup behavior
* capability support

---

## Example Capability Model

```ts
{
  supportsAttach: true,
  supportsLaunch: true,
  ownsRuntime: false
}
```

---

# 🔌 Adapter Ownership

---

## Decision

MCP owns:

* adapter lifecycle
* adapter startup
* adapter shutdown
* DAP communication

---

# 🔄 Startup Models

---

## Model A — Attach To Existing Runtime

```text
existing runtime
    ↑
adapter attaches
```

Used for:

```text
attach-existing-jvm
```

---

## Model B — Adapter Launches Runtime

```text
adapter launches runtime
```

Chosen for MVP.

Used for:

```text
spring-boot
```

---

## Decision

The startup model is:

```text
strategy-specific
```

The core session system remains generic.

---

# 🧭 Initial Session Flow

```text
AI requests debug session
↓
MCP validates launch strategy
↓
MCP launches adapter/runtime
↓
DAP initialize succeeds
↓
Session becomes active
```

Breakpoints and debugger actions are requested explicitly by AI.

---

# 📍 Port Ownership

---

## Decision

MCP allocates and owns debug ports.

Avoid:

* runtime discovery
* port scanning
* implicit attach behavior

---

# 🧹 Failure Handling & Cleanup

---

## MVP Rule

Any major failure terminates the session.

---

## Session Death Conditions

Session is terminated when:

* runtime exits
* adapter exits
* startup fails
* attach fails
* DAP initialize fails
* MCP explicitly stops session

---

## Cleanup Rule

On failure or termination:

* cleanup runtime
* cleanup adapter
* cleanup session state
* inform AI

---

# 🪪 Session Identity

---

## Proposed Model

```ts
{
  sessionId,
  workspaceId,
  launchStrategy,
  runtimePid?,
  adapterPid?,
  state
}
```

---

# 🔄 Session States

---

## Initial State Model

```text
CREATED
STARTING
ATTACHING
INITIALIZING
RUNNING
PAUSED
STOPPED
FAILED
TERMINATED
```

---

## Important Constraint

These are:

```text
semantic MCP session states
```

Not raw DAP internal states.

---

# 🧩 Modularity Direction

---

## Important Constraint

The system should remain:

```text
language-agnostic
```

Avoid:

* language-specific SDK coupling
* runtime-specific assumptions in core session layer

---

## Internal Separation

Even though MCP owns everything:

```text
RuntimeController
AdapterController
DAPClient
```

should remain independent internally.

This preserves future support for:

* attach mode
* remote runtimes
* containers
* multiple languages
* multiple adapters

---

# ⚠️ Known Open Problems

---

## 1. Runtime Readiness Detection

How does MCP know:

```text
runtime/adapter are ready for attach?
```

This will likely require:

* strategy-specific readiness logic
* retry behavior
* startup timeouts

---

## 2. DAP Exposure Boundary

Still undecided:

```text
How much raw DAP should leak into MCP?
```

This affects:

* debugger APIs
* events
* snapshots
* AI reasoning model
* adapter compatibility

This will be the next major design discussion.

---

