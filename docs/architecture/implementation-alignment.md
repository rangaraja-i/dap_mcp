# Current Implementation vs Target Architecture

This is a short reference comparing the current code with the target DAP architecture in [`dap-hld.md`](./dap-hld.md). It is not a bug list, migration plan, or implementation backlog.

## Where the current system matches

- **Existing tooling is reused.** The system uses JDT LS, the Microsoft Java debug bundle, and DAP instead of implementing a debugger (`src/lsp`, `src/strategies/spring-boot.ts`, `src/dap`).
- **The MCP surface is curated.** It exposes common debugger concepts and AI-oriented composite operations without exposing arbitrary raw DAP requests (`src/mcp`).
- **Core layers already exist.** MCP registration, session management, DAP transport, Java tooling, and the Spring Boot integration are in separate modules.
- **Sessions are concurrent and in memory.** The session manager holds multiple isolated sessions and does not attempt persistence or restart recovery.
- **Current state and recent events are both retained.** Session execution state is projected from DAP events, while bounded event and output buffers support waiting and diagnostics.
- **Failures are session-scoped.** Adapter failure marks and cleans up the affected session rather than failing every session.
- **Server shutdown cleans up active work.** Transport closure and process shutdown stop the server's sessions.
- **The initial environment boundary matches.** The server runs locally over stdio, uses manually supplied Java-tool paths, and has no remote, sandbox, multi-tenant, or dynamic-plugin system.

## Where it partially matches

- **A strategy registry exists, but discovery is static.** The AI can list registered strategies and inspect their configuration, but the server does not inspect a project and return applicable candidates with evidence.
- **The strategy is precomposed, but internally monolithic.** The current Spring Boot strategy represents a complete usable path, but it combines runtime preparation, JDT LS startup, adapter startup, DAP initialization, and application launch.
- **The session manager is mostly generic.** It is not Spring Boot-specific, but its session model does not yet include runtime ownership or a debugger capability profile.
- **Project context is session-local.** A session records a workspace root for source resolution, but there is not yet a clearly defined, validated project-context boundary shared by strategy discovery and execution.
- **AI guidance exists.** Current server instructions explain the debugging workflow, but they do not yet establish collaborative behavior, user transparency, or autonomy boundaries from the target design.
- **The tool surface follows the intended hybrid model.** Common DAP wrappers and AI-oriented composite tools coexist, but their availability is not derived from the selected debugger connector's declared capabilities.

## What is missing from the target design

- **Runtime source and debugger connector separation.** There are no independent managed-launcher, external-runtime, and debugger-connector abstractions.
- **The target Maven Spring Boot flow.** The current strategy uses JDT LS to resolve the classpath and asks the Java adapter to launch the application. The target design has Maven launch Spring Boot and the Java connector attach to that runtime.
- **External JVM attachment.** No precomposed strategy currently represents a user-launched local JVM with external ownership.
- **Ownership-aware lifecycle.** Sessions do not record whether the runtime is MCP-managed or external, and cleanup assumes that stopping a session may terminate the debuggee.
- **Language integration registration.** Java support and the Spring Boot strategy are wired directly into the server rather than contributed through an internal language-integration registry.
- **Capability-driven MCP exposure.** The Java connector does not publish a capability profile, composite operations do not declare capability requirements, and integration-specific operations are not registered through an integration boundary.
- **Project-aware strategy candidates.** The server has supported-strategy metadata, but no separate discovery result representing applicability, supporting evidence, missing prerequisites, or user/AI selection context.
- **Target transparency metadata.** Session results do not yet consistently expose the selected runtime source, ownership model, connector, and significant orchestration decisions described by the HLD.

## Intentional deferrals, not current gaps

- Remote attachment and remote execution.
- Persistent session recovery.
- Sandboxing and multi-tenant isolation.
- Dynamic third-party plugins.
- Automatic debugger-component installation; the initial design intentionally uses user-installed components and environment paths.
