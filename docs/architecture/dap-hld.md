# AI Debugging MCP — Java-First DAP Architecture

## TL;DR

- This project is a stateful MCP server that lets AI clients debug applications using existing DAP-compatible tooling. Java is the first supported language.
- A debug strategy is a known-compatible combination of a **runtime source** and a **debugger connector**. The runtime is either launched and owned by the MCP or supplied as an externally owned local process.
- Integrations discover applicable strategies, the AI selects one, and a language-independent session orchestrator manages startup, state, failures, concurrent sessions, and ownership-aware cleanup.
- The first managed strategy uses Maven to launch a local Spring Boot application. JDT LS bootstraps the Microsoft Java debug adapter, which connects to the JVM. The same Java connector also supports an externally launched local JVM.
- MCP exposes compact AI-oriented debugging operations plus selected common DAP concepts as fallbacks. Available operations depend on connector capabilities; raw DAP transport and arbitrary adapter requests are not exposed.
- The initial system is a local, single-user tool with in-memory sessions and manually configured Java tooling. Remote debugging, persistence, sandboxing, and dynamic third-party plugins are deferred.

---

## 1. Purpose

This document defines the target high-level architecture for exposing debugging capabilities to AI clients through MCP.

This document covers the DAP architecture. Java is the first supported language, but the core architecture should avoid Java-specific assumptions so that additional debugger integrations can be added later.

The document is an architectural reference for implementation and future design reviews. It intentionally avoids protocol payloads, concrete MCP APIs, class structures, and migration details.

---

## 2. Goals

The system should:

- allow an AI to debug applications through a structured MCP interface,
- reuse existing debuggers and debug adapters rather than implement a debugger,
- support applications launched by the system and applications launched externally by the user,
- keep runtime launching separate from debugger connection and session orchestration,
- expose useful debugger concepts without leaking transport mechanics,
- support multiple isolated debug sessions concurrently,
- make significant debugging actions and conclusions transparent to the user,
- and allow new language and debugger integrations without redesigning the core session system.

---

## 3. Scope and Constraints

### Initial scope

- Java debugging only.
- Local applications only.
- MCP-managed application launch and externally launched application attachment.
- Maven Spring Boot as the first managed launch integration.
- JDT LS and the Microsoft Java debug bundle as the initial Java debug-adapter infrastructure.
- In-memory sessions with no restart recovery.
- A local, single-user developer-tool trust model.

### Out of scope

- Remote application launch or remote debugger attachment.
- Container, cluster, or cloud execution providers.
- Persistent or recoverable debug sessions.
- Multi-user or multi-tenant operation.
- Process sandboxing.
- A dynamically loaded third-party plugin system.
- Implementing a debugger or a replacement for DAP.

---

## 4. Architectural Principles

### Reuse existing tooling

The MCP server is an orchestration layer. It coordinates existing application launchers, language tooling, debug adapters, and DAP sessions. It does not implement runtime debugging itself.

### Separate responsibilities

Application launch, debugger connection, DAP communication, session lifecycle, and MCP exposure are separate responsibilities. Language- or tool-specific behavior must not leak into the generic session orchestrator.

### Prefer explicit composition

The system exposes known-compatible debug strategies. The AI selects a complete strategy rather than independently combining arbitrary launchers and debugger connectors.

### Keep the AI-facing surface practical

The normal path should use compact, task-oriented debugging operations. Common DAP concepts remain available when deeper inspection or recovery is needed. Raw DAP transport and arbitrary adapter requests are not part of the public surface.

### Keep user control outside the debug core

Collaborative and autonomous debugging use the same server capabilities. The MCP client and AI instructions determine how much control the user delegates. The server remains deterministic and enforces fixed validation and safety boundaries in either mode.

---

## 5. High-Level Architecture

```text
AI Client
    |
    | MCP
    v
MCP Interface Layer
    |
    v
Debug Session Orchestrator
    |-- Strategy Discovery and Registry
    |-- Runtime Source
    |     |-- Managed Launcher
    |     `-- External Runtime
    |-- Debugger Connector
    |-- DAP Client
    `-- In-Memory Session State and Recent Events
             |
             v
       Debug Adapter
             |
             v
       Application Runtime
```

Language integration modules contribute strategies, launchers, debugger connectors, capability profiles, setup requirements, and any integration-specific MCP operations.

---

## 6. Major Components

### 6.1 MCP Interface Layer

The MCP interface is the boundary presented to AI clients. It is responsible for:

- exposing strategy discovery and debug-session operations,
- exposing AI-oriented debugging workflows,
- exposing selected common DAP concepts as fallback operations,
- returning structured session state, events, and failures,
- and providing instructions that make collaborative debugging the default behavior.

It does not contain runtime, adapter, or language-specific orchestration logic.

### 6.2 Language Integration Registry

Language integrations are internal, plugin-like modules compiled and released with the server. Each integration registers its supported architecture elements with the server.

An integration may contribute:

- strategy discovery,
- precomposed debug strategies,
- managed runtime launchers,
- debugger connectors,
- debugger capability profiles,
- setup requirements,
- and language- or adapter-specific MCP operations.

The initial architecture uses explicit in-code registration. It does not define manifests, dynamic loading, sandboxing, independent version negotiation, or a third-party plugin SDK.

### 6.3 Strategy Discovery

Strategy discovery identifies which registered debug strategies are applicable to a project. Discovery is separate from starting a debug session.

Discovery should:

- inspect project signals without launching the application,
- return applicable strategy candidates with supporting context,
- identify missing information or prerequisites,
- and avoid automatically executing a selected candidate.

The AI selects from the applicable strategies. It may involve the user according to the MCP client's collaboration policy. The server validates the selection before execution.

### 6.4 Debug Strategy

A debug strategy is a precomposed, known-compatible combination of:

1. a runtime source, and
2. a debugger connector.

The strategy defines how a particular kind of application becomes a debuggable session. It does not own generic session state, failure handling, or cleanup sequencing.

#### Runtime source

The runtime source represents how the application becomes available for debugging.

- A **managed launcher** starts the application and returns an owned runtime handle.
- An **external runtime** represents an application already started by the user and returns a validated, externally owned target.

A missing launcher is therefore not an implicit special case. It is an explicit external-runtime mode with different ownership semantics.

#### Debugger connector

The debugger connector is responsible for making an appropriate debug adapter available and connecting it to the application runtime.

It hides adapter-specific startup and connection mechanics from the session orchestrator. It also declares the debugger capabilities supported by the resulting session.

### 6.5 Debug Session Orchestrator

The orchestrator owns the generic debug-session lifecycle. It is responsible for:

- selecting the requested registered strategy,
- coordinating the runtime source and debugger connector,
- creating and identifying the session,
- maintaining session and execution state,
- routing debugger operations to the correct session,
- applying ownership-aware cleanup,
- handling startup and runtime failures,
- and isolating concurrent sessions from one another.

The orchestrator operates on generic runtime handles, debugger connections, and capability profiles. It must not contain Maven, Spring Boot, Java, or adapter-specific behavior.

### 6.6 DAP Client

The DAP client owns protocol communication with a debug adapter. It is responsible for:

- transport framing,
- request and response correlation,
- debugger initialization,
- event delivery,
- timeouts and protocol errors,
- and connection disposal.

The DAP client exposes protocol capabilities to the orchestrator and integration layers, but transport details are not exposed through MCP.

### 6.7 Session State and Recent Events

The current session state is the authoritative view of a debug session. It includes lifecycle state, execution state, runtime ownership, selected strategy, debugger capabilities, and other information needed to route and explain debugging operations.

Significant recent debugger events are retained in a bounded in-memory buffer. This buffer exists to:

- preserve event ordering,
- avoid races between event arrival and AI inspection,
- allow clients to consume events that occurred between tool calls,
- and support short-term diagnostics.

It is not persistent history, analytics, or session replay. State and buffered events are discarded when their session is removed or the server exits.

---

## 7. Java Integration

The initial Java integration provides two debug strategies that reuse the same Java debugger connector.

### Maven Spring Boot managed strategy

This strategy combines:

- a Maven Spring Boot managed launcher, and
- the Java debugger connector.

Maven and the Spring Boot plugin remain responsible for resolving and starting the application. The MCP does not reproduce Maven's project model or guess the application's classpath. The launcher is responsible for making the application locally attachable and returning an owned runtime handle.

### External JVM strategy

This strategy combines:

- a validated externally launched local JVM target, and
- the Java debugger connector.

The user or another local process owns the application runtime. The MCP owns only its adapter, DAP connection, and debug-session state.

### Java debugger connector

The first Java debugger connector uses JDT LS only to bootstrap the Microsoft Java debug adapter.

The Java connector is shared by managed and external-runtime strategies. Launching the application is not one of its responsibilities.

Future Java strategies, such as Maven Exec, Gradle, or direct Java execution, should reuse the connector where compatible and add only their runtime-specific launch behavior.

---

## 8. AI-Facing Debugging Surface

The AI-facing surface has four conceptual layers.

### Core session operations

These cover strategy discovery, session creation, session inspection, session termination, and capability discovery. They are independent of language-specific debugger behavior.

### Common DAP wrappers

These expose selected stable debugger concepts such as breakpoints, execution control, threads, stack frames, scopes, variables, and exceptions. They normalize transport-level behavior without attempting to reinterpret program semantics.

### AI-oriented composite operations

These combine common debugger operations into compact workflows useful to an AI, such as inspecting the important state at a pause. A composite operation declares the debugger capabilities it requires.

### Integration-specific operations

Language integrations may contribute operations that cannot be expressed cleanly through the common surface. These remain exceptional and must not duplicate core operations unnecessarily.

The selected debugger connector determines the session's capability profile. Once a strategy is selected, the server can communicate which common, composite, and integration-specific capabilities are available. Unsupported behavior must be explicit rather than guessed or silently emulated.

---

## 9. Session Ownership and Lifecycle

The server supports multiple concurrent, isolated sessions. Sessions exist only for the lifetime of the MCP server process.

### Managed runtime

For a managed runtime, the MCP owns:

- the launcher process,
- the application runtime,
- the debug adapter,
- the DAP connection,
- and the session state.

Stopping the session or shutting down the server cleans up all owned resources.

### External runtime

For an external runtime, the MCP owns:

- the debug adapter,
- the DAP connection,
- and the session state.

Stopping the session detaches and cleans up MCP-owned resources but does not terminate the external application.

### Failures

A failure in a required runtime, adapter, connection, or protocol component fails only the affected session. The orchestrator cleans up resources according to ownership and reports the failure through the MCP interface. Automatic session recovery and reconnection are outside the initial design.

---

## 10. User Collaboration and Transparency

The same architecture supports collaborative and fully AI-driven debugging.

Collaborative behavior is the default policy communicated to the AI through MCP instructions. The AI should explain significant actions, request user input when intent is ambiguous, and keep conclusions tied to observed debugger state. A user may explicitly grant greater autonomy through the client experience.

The debug core does not store a conversational autonomy mode or implement approval dialogue. The MCP client controls approvals and delegation. The server always:

- validates strategy and session inputs,
- exposes what strategy and ownership model are in use,
- reports significant session state and failures,
- and enforces fixed safety and project-context boundaries.

AI instructions guide collaboration but are not treated as a security mechanism.

---

## 11. Initialization and Configuration

Initialization has one responsibility: provision the debugger components required by installed language integrations into a managed location.

Initialization is not responsible for:

- project analysis,
- strategy discovery,
- launch configuration,
- project modification,
- or debug-session validation.

Those occur during the normal debugging workflow.

For the initial Java implementation, provisioning is manual. The user installs JDT LS and the Java debug bundle and supplies their locations through environment configuration. The server validates those prerequisites but does not download them implicitly.

The target architecture may later add an explicit initialization operation that installs pinned components. Debug-session startup must not silently perform installation or downloads.

---

## 12. Architectural Invariants

Implementation should be evaluated against these invariants:

1. The core session orchestrator contains no language-, framework-, build-tool-, or adapter-specific behavior.
2. Application launching and debugger connection remain separate responsibilities.
3. Every session has an explicit runtime ownership model.
4. Debug strategies are precomposed from known-compatible components.
5. Strategy discovery does not launch applications or create sessions.
6. The AI selects a strategy; the server validates and orchestrates it.
7. MCP exposes curated debugger concepts, not raw DAP transport or arbitrary adapter requests.
8. AI-oriented composite operations depend on declared debugger capabilities.
9. Concurrent sessions remain isolated and failures are contained to the affected session.
10. External runtimes are never terminated as though they were MCP-owned.
11. Sessions and event buffers are in memory only.
12. Remote execution, persistence, sandboxing, and dynamic third-party plugins remain outside the DAP-first design.

---

## 13. Architectural Position

The project is a stateful, AI-facing debugging orchestrator built on MCP and DAP.

Its core value is not a new debugger. Its value is the controlled composition of project-aware strategy discovery, runtime management, debugger adapters, structured session state, and AI-appropriate debugging operations.

Java and Maven Spring Boot provide the first concrete integration. The architecture remains extensible by keeping language and launch behavior in internal integration modules while preserving a small, generic session core.
