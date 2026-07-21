# DAP Architecture Migration Plan

## Status

Implementation audit complete. The plan is ready to drive migration after the documentation is committed and implementation work moves to a safe feature branch.

## Purpose

This document translates the target architecture in [`../architecture/dap-hld.md`](../architecture/dap-hld.md) into a code migration plan.

It records:

- which existing behavior and modules should be retained,
- which responsibilities should move into the new architecture,
- which contracts should be rewritten,
- which legacy paths should be deleted,
- the order in which complete, testable vertical slices should replace the current system,
- and the evidence required before each migration phase is considered complete.

This is not a compatibility plan or a general cleanup backlog.

## Migration Constraints

- There are no current MCP consumers. Backward compatibility is explicitly out of scope.
- Existing MCP tool names, inputs, outputs, strategy identifiers, and internal contracts may be replaced directly, if required.
- The current Spring Boot strategy is a behavioral reference, not the structural template for the replacement.
- New architecture may be built alongside the current path temporarily, but old and new public MCP contracts do not need to coexist.
- The old path should be deleted promptly after the new vertical slices and MCP cutover are verified.
- Refactoring code that will be deleted is not a prerequisite. A preliminary refactor is justified only when the resulting component is retained by the target architecture.
- Each phase must leave an executable, testable checkpoint. Breaking changes are allowed; untraceable big-bang changes are not.
- The target architecture remains defined by the HLD. This document may refine implementation boundaries but must not silently change architectural decisions.

## Audit Method

Every production module is assigned one primary migration disposition:

| Disposition | Meaning                                                                                                                    |
| ----------- | -------------------------------------------------------------------------------------------------------------------------- |
| **Keep**    | The module already has an appropriate responsibility and can be reused with at most localized changes.                     |
| **Move**    | The behavior is required, but it currently belongs to the wrong component or integration boundary.                         |
| **Rewrite** | The responsibility remains necessary, but the existing contract or ownership model conflicts with the target architecture. |
| **Delete**  | The behavior or module is specific to the superseded architecture and should not survive the cutover.                      |

The audit must also identify:

- current callers and dependency direction,
- lifecycle and resource ownership,
- configuration ownership,
- error and cleanup behavior,
- public MCP coupling,
- test coverage that can be retained,
- and missing tests needed to prove the new boundaries.

## Required Architectural Boundaries

The migration must result in these independently testable responsibilities:

1. **Runtime source** — starts an owned application runtime or validates an externally owned runtime.
2. **Runtime handle** — describes how a debugger can reach the runtime and who owns it.
3. **Debugger connector** — provisions/connects the debug adapter to the runtime and reports debugger capabilities.
4. **Debug strategy** — declares a known-compatible runtime-source and debugger-connector composition.
5. **Session orchestrator** — coordinates strategy execution, session state, failures, debugger operations, and ownership-aware cleanup without Java or build-tool logic.
6. **Integration registration and discovery** — registers internal language/build-tool integrations and identifies applicable strategies without starting them.
7. **MCP interface** — exposes the supported workflow and capabilities without depending on transport details or arbitrary DAP requests.

## Initial Vertical Slices

The first two target paths must reuse the same Java debugger connector:

```text
External local JVM
    -> externally owned runtime handle
    -> Java debugger connector
    -> debug session

Maven Spring Boot launcher
    -> MCP-owned runtime handle
    -> Java debugger connector
    -> debug session
```

These paths prove both attach-only and managed-launch behavior, including different cleanup semantics.

## Current Dependency Shape

```text
index.ts
  -> server.ts
       -> debug/session-manager.ts
       -> mcp/debug-session-tools.ts
       -> mcp/debug-runtime-tools.ts
       -> mcp/debug-guidance.ts
       -> strategies/spring-boot.ts

mcp/*
  -> debug/session-manager.ts

strategies/spring-boot.ts
  -> config/debug-adapters.ts
  -> lsp/jdtls-client.ts
  -> dap/client.ts
  -> debug/session-manager.ts contracts

debug/session-manager.ts
  -> dap errors and exit types
```

The DAP transport and JDT LS process client are already isolated. The highest-coupling seam is `debug/session-manager.ts`: it defines strategy contracts, adapter contracts, session state, runtime projections, event storage, breakpoint storage, DAP request routing, and cleanup in one module. The widest public coupling is the MCP layer, which calls that manager directly.

The current `spring-boot` strategy is also named more specifically than its behavior warrants. It does not run Maven or the Spring Boot Maven plugin. It asks JDT LS to resolve the Java classpath, starts the Microsoft Java debug adapter, and sends a DAP `launch` request for a main class. The target Maven Spring Boot strategy must replace this with a Maven-owned runtime followed by DAP attachment.

## Implementation Audit

The table below classifies the live code. File-level classification is not sufficient by itself when a module currently contains responsibilities with different destinations.

| Current area | Current responsibility | Disposition | Target owner | Evidence and required change |
| --- | --- | --- | --- | --- |
| `src/dap/protocol.ts` | DAP framing and stream parsing | **Keep** | DAP core | Already protocol-focused and language-independent. Preserve framing behavior. |
| `src/dap/errors.ts` | Contextual DAP timeout, exit, request, and protocol errors | **Keep** | DAP core | Preserve the error context; map errors at the MCP boundary instead of weakening these types. |
| `src/dap/client.ts` | Child-process/TCP transports, request correlation, events, timeouts, and disposal | **Keep** | DAP core | Reuse the transport and request engine. Adapter-specific `initialize`, `attach`, or `launch` sequencing belongs in connectors, not in this transport class. |
| `src/lsp/jdtls-client.ts` | JDT LS process/JSON-RPC lifecycle, Java debug-server bootstrap, and classpath resolution | **Move** | Java integration | Keep process startup, initialization, `vscode.java.startDebugSession`, failure diagnostics, and disposal. Move the client under the Java integration boundary. `resolveClasspath` exists for the superseded DAP-launch path and should not survive merely for speculative future direct-Java support. |
| `src/config/debug-adapters.ts` | Reads Java debugger component locations and adapter host from environment | **Move** | Java integration composition | JDT LS and Java debug-bundle paths are already environment-driven; there is no hardcoded executable path to fix. Rename the managed-only model, and read/inject this configuration when constructing the Java integration rather than from inside a strategy. |
| `src/strategies/spring-boot.ts` | Validation/metadata, JDT LS bootstrap, classpath resolution, DAP connection, Java DAP launch, and cleanup | **Rewrite**, then **delete** | Maven runtime source plus Java debugger connector | Split required behavior by responsibility. Move JDT LS/DAP connection behavior into the connector. Replace classpath resolution and DAP `launch` with a Maven runtime source and connector `attach`. Rewrite the strategy config around Maven runtime inputs. Delete the monolithic file after cutover. |
| `src/debug/session-manager.ts` strategy and adapter contracts | `LaunchStrategy`, registry, launched-session result, and adapter contract | **Rewrite** | Debug core contracts and integration registry | Replace the one-step `start()` contract with explicit runtime acquisition, connector attachment, ownership, capabilities, and staged cleanup. No compatibility adapter is required. |
| `src/debug/session-manager.ts` session behavior | In-memory sessions, IDs, state projection, events/output, waiters, breakpoints, source resolution, adapter exits, and cleanup | **Rewrite**, preserving behavior | Session orchestrator and session store | Preserve bounded state/event behavior and session isolation. Add strategy/runtime/connector identity, ownership, capabilities, and partial-startup cleanup. Replace unconditional `terminateDebuggee: true` with ownership-aware detach/terminate behavior. |
| `src/mcp/debug-session-tools.ts` | Static strategy listing/config schema and session lifecycle tools | **Rewrite** | MCP interface | Replace static listing with project-aware candidate discovery and new-session contracts. Retain compact structured results where useful, but do not preserve current tool names or schemas for compatibility. |
| `src/mcp/debug-runtime-tools.ts` | Common DAP wrappers, breakpoint state, event/output access, composites, schemas, formatting, and Java-specific variable fallback | **Rewrite**, preserving selected behavior | MCP interface, debug operation service, and Java integration | Keep useful common operations and compact paused-state workflows. Route through capability-checked session operations. Remove direct dependency on the concrete manager. Move the Java-specific ranged-variable workaround out of the generic MCP layer. |
| `src/mcp/debug-guidance.ts` | Current tool instructions, prompts, static docs, and session resource | **Rewrite at cutover** | AI-facing MCP guidance | Current content describes the old Spring Boot-only launch path and fixed tool surface. Replace it with discovery, ownership, capability, attach/managed-launch, collaboration, and cleanup guidance for the new surface. |
| `src/server.ts` | Composition root, hardcoded Spring Boot registration, MCP registration, notifications, and shutdown cleanup | **Rewrite**, preserving lifecycle behavior | Application composition root | Construct registered integrations and the new orchestrator here. Preserve transport-close cleanup and event notifications. Remove the hardcoded strategy object and old service types. |
| `src/index.ts` | Stdio bootstrap and process signal shutdown | **Keep** | Process entry point | Architecture-independent. Only localized signature changes should be needed when server composition changes. |

### Code that should not be refactored first

- Do not polish the current `LaunchStrategy` interface; it will be replaced.
- Do not extract a reusable classpath-launch abstraction from `spring-boot.ts`; the first managed target delegates runtime launch to Maven.
- Do not add compatibility aliases for current strategy or MCP tool names.
- Do not turn every protocol constant or timeout into an environment variable. Configuration should represent deployment/user choices, not ordinary implementation defaults.
- Do not introduce a dynamic plugin framework. The HLD requires explicit in-code integration registration only.

## Test Audit

| Test area | Behavior worth retaining | Target test boundary | Required change |
| --- | --- | --- | --- |
| `tests/dap/client.test.ts` and fake DAP adapter | Framing through the client, request correlation, events, timeout/exit handling, and TCP transport | DAP core tests | Retain. Extend only when connector tests need additional fake adapter behavior. |
| `tests/lsp/jdtls-client.test.ts` and fake JDT LS server | Debug-server bootstrap, stderr diagnostics, and forced disposal | Java connector infrastructure tests | Retain while moving imports. Remove classpath-specific expectations if `resolveClasspath` is removed. |
| `tests/config/debug-adapters.test.ts` | Environment parsing, optional host override, and clear missing-config errors | Java integration configuration tests | Retain with renamed configuration and construction boundary. Add proof that external target host/port is session input, not adapter infrastructure config. |
| `tests/strategies/spring-boot.test.ts` | Validation-before-side-effects, DAP startup ordering, and cleanup on startup failure | Maven runtime-source, Java connector, and composed-strategy tests | Rewrite. Delete assertions for `mainClass`, resolved classpaths, and DAP `launch`; add Maven process/runtime-handle and DAP `attach` assertions. |
| `tests/debug/session-manager.test.ts` | Session creation/failure, idempotent cleanup, shutdown cleanup, adapter-exit failure, and runtime-state clearing | Orchestrator and session-store tests | Rewrite around the new contracts. Add managed-vs-external stop behavior, partial acquisition failure, capabilities, and concurrent-session failure isolation. |
| `tests/mcp/debug-session-tools.test.ts` | Structured discovery/session results and clear errors | New MCP session/discovery contract tests | Rewrite because the public contract may break. Verify candidates include evidence, missing inputs/prerequisites, and ownership. |
| `tests/mcp/debug-runtime-tools.test.ts` | Common DAP command mappings, compact output, isolated batch errors, event waiting, pause inspection, and evaluation | Capability-checked operations and MCP contract tests | Preserve these behavioral cases where the new capability profile supports them. Add unsupported-capability tests. Relocate Java-specific variable behavior to Java integration tests. |
| `tests/mcp/debug-guidance.test.ts` | Prompts/resources are registered and actionable | New AI-facing guidance tests | Rewrite expectations for external attach, managed launch, capabilities, collaboration, and ownership-aware cleanup. |
| `tests/server.test.ts` | Tool/resource wiring, compiled entry point, transport cleanup, instructions, resources, and event notifications | Composition-root integration tests | Retain the lifecycle scenarios but rewrite surface expectations after the intentional MCP break. |
| Real Spring Boot smoke test | Breakpoint, pause inspection, variables, stepping, and cleanup through MCP | End-to-end migration acceptance | Rewrite setup around Maven-managed JDWP plus Java DAP attachment. Add proof that stopping an external session leaves its JVM alive. |

## Migration Sequence

### Phase 1 — Core contracts and orchestration

Create the target runtime-source, runtime-handle, debugger-connector, debug-strategy, capability-profile, and session contracts. Implement the new orchestrator/session store against fakes while the old server remains wired.

The orchestrator must acquire resources in stages so it can clean up a runtime when connector startup fails. Runtime ownership must be explicit data, not inferred from strategy names.

**Exit criteria**

- Fake managed and external runtime sources can create sessions through a fake connector.
- Stopping a managed session terminates its owned runtime.
- Stopping an external session detaches without terminating the runtime.
- Partial-startup failure cleans up only resources already acquired.
- Adapter failure is contained to one session.
- Capabilities and component identities appear in the session snapshot.

### Phase 2 — Java connector and external-JVM strategy

Move the reusable JDT LS bootstrap/configuration behavior into the Java integration. Implement one Java debugger connector that starts the Java debug adapter, connects over DAP, initializes it, and sends an `attach` request for a validated local JVM target.

The externally supplied target and the JDT LS debug-server endpoint are separate concepts. Their host/port values must not share one configuration field.

**Exit criteria**

- The Java connector is independent of Maven and Spring Boot.
- Java tooling paths come from injected environment-derived configuration.
- The external strategy records external ownership.
- Connector failures dispose JDT LS and DAP resources without terminating the target JVM.
- Fake-server integration tests prove DAP initialization/attach ordering.
- A real locally launched JVM can be attached, inspected, detached, and observed still running.

### Phase 3 — Maven Spring Boot runtime source

Implement a Maven Spring Boot runtime source that selects the project wrapper/system Maven according to an explicit rule, starts Spring Boot with a local JDWP endpoint, captures process output/exit, and returns an MCP-owned runtime handle. Compose it with the Java connector from Phase 2.

Do not resolve the application classpath or launch the main class through DAP in this path. Maven and the Spring Boot plugin own application startup; DAP attaches afterward.

**Exit criteria**

- The runtime source validates its project and command before spawning.
- Maven process startup, early exit, readiness, output, and termination are testable independently of DAP.
- The composed strategy uses the same Java connector as external attachment.
- Startup failure cleans up Maven, JDT LS, and DAP resources in ownership order.
- A real Maven Spring Boot app reaches a breakpoint and is terminated when its managed session stops.

### Phase 4 — Integration registration and strategy discovery

Add explicit in-code Java/Maven integration registration. Discovery inspects project signals and returns candidates with evidence, required user/AI inputs, missing prerequisites, ownership, and capabilities without launching or attaching.

The registry is introduced after two concrete strategy paths exist so its contracts are derived from real composition needs rather than a speculative plugin framework.

**Exit criteria**

- Java and Maven behavior enters the server through integration registration rather than direct imports in `server.ts`.
- Discovery is side-effect free.
- Maven Spring Boot and external-JVM candidates are distinguishable before execution.
- Invalid or incomplete candidate selection fails before resource acquisition.

### Phase 5 — MCP cutover and legacy removal

Rewrite the MCP session/runtime surface against the new orchestrator and capability profiles. Update the composition root, notifications, resources, prompts, server instructions, examples, and AI-facing docs in the same cutover.

Once the new server path passes its focused tests, delete the old strategy registry/contracts and monolithic `strategies/spring-boot.ts`. Do not retain a compatibility tool set or compatibility strategy.

**Exit criteria**

- Every exposed operation checks the selected session's capabilities.
- No MCP handler depends on the old concrete manager.
- Current tools/resources/docs describe both external attachment and managed launch accurately.
- The old public and internal launch contracts are absent from production code.
- Server shutdown preserves external runtimes and terminates managed runtimes.

### Phase 6 — End-to-end validation and documentation closure

Run focused unit/integration verification, then execute real external-JVM and Maven Spring Boot smoke tests. Update `implementation-alignment.md` to reflect the post-migration state and retain only genuine remaining gaps.

**Exit criteria**

- Type checking and the complete automated test suite pass.
- Both real vertical slices pass the documented smoke tests.
- No legacy imports, strategy IDs, tool names, or obsolete AI guidance remain unintentionally.
- The HLD, migration record, alignment note, examples, and AI-facing documentation agree with runtime behavior.

## Phase-Specific Decisions Still Required

These are implementation decisions, not reasons to reopen the HLD:

1. The exact external-JVM target input and validation contract, including JDWP host and port.
2. The Maven command-selection rule (`mvnw`/`mvn`) and supported Spring Boot goal/configuration for the first managed strategy.
3. How the managed launcher allocates a JDWP port and determines that the application is ready for attachment.
4. The initial capability vocabulary used by connectors and required by common/composite operations.

Each decision must be resolved before its owning phase is implemented and recorded here when resolved.

## Migration Completion Criteria

Migration is complete only when:

- both external-JVM and Maven Spring Boot strategies use the same Java debugger connector,
- managed and external runtime cleanup obey different explicit ownership rules,
- the session orchestrator contains no Java, Maven, Spring Boot, JDT LS, or adapter-specific behavior,
- strategy discovery does not launch or attach,
- supported debugger operations are derived from an explicit capability profile,
- the MCP surface and AI-facing documentation describe only the new architecture,
- the old launch-strategy contracts and monolithic Spring Boot path are removed,
- focused unit/integration tests pass,
- and real external-JVM and Maven Spring Boot debugging smoke tests have been completed.
