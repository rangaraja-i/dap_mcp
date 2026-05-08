# Step 3 + 4: Testable DAP Implementation Phases

## Goal

Build Step 3 and Step 4 as executable, testable feature slices.

Each phase must produce behavior that can be verified directly. A phase that only creates interfaces, placeholder files, or architecture shapes is not useful on its own.

## Scope

This plan covers:

- DAP session startup and lifecycle
- Spring Boot as the first launch strategy
- DAP-oriented debugger interaction APIs
- Runtime state snapshots
- MCP tool exposure for debugger operations

This plan does not cover:

- LSP implementation
- Semantic AI debugger abstractions
- Automatic adapter installation
- Full runtime object graph traversal
- Multi-process or multi-thread policy beyond DAP-supported basics

## Phase 1: DAP Client Core

### Feature Set

- Spawn or connect to a DAP adapter process
- Send DAP requests with monotonically increasing sequence IDs
- Correlate responses to requests
- Receive DAP events
- Handle request timeouts
- Detect adapter process exit

### Testability

Use a fake DAP adapter process.

Tests should prove:

- `initialize` request/response works
- request/response correlation works
- events are captured
- request timeout is reported cleanly
- adapter exit is surfaced to the caller

### Done When

The protocol layer can communicate with a fake adapter without MCP, Spring Boot, or session-manager dependencies.

## Phase 2: Debug Session Lifecycle

### Feature Set

- Add `DebugSessionManager`
- Track session states:

```text
starting
active
stopped
failed
```

- Start sessions through a launch strategy
- Stop sessions and clean up adapter/runtime ownership
- Move sessions to `failed` on startup failure or adapter crash

### Testability

Use a fake launch strategy and fake adapter.

Tests should prove:

- successful start transitions to `active`
- failed start transitions to `failed`
- explicit stop transitions to `stopped`
- adapter crash transitions to `failed`
- cleanup runs once

### Done When

The session manager can own a complete fake debug session lifecycle without Spring Boot-specific behavior.

## Phase 3: Spring Boot Launch Strategy

### Feature Set

- Add a config-driven `spring-boot` launch strategy
- Validate required launch configuration
- Start the configured Java debug adapter command
- Send DAP startup requests:

```text
initialize
launch
configurationDone
```

- Keep adapter installation and paths external to MCP configuration

### Testability

Use unit tests for config validation and DAP request payloads.

Tests should prove:

- missing adapter command is rejected
- missing workspace or launch target is rejected
- valid config produces the expected DAP `launch` request shape
- adapter command and args are passed through without hardcoding editor-specific paths

### Done When

Spring Boot launch behavior is represented by a real strategy with verifiable request payloads, even before a full real-app smoke test.

## Phase 4: MCP Session Tools

### Feature Set

Expose MCP tools for:

```text
start_session
stop_session
list_debug_sessions
get_debug_snapshot
```

### Testability

Test tool handlers against fake sessions.

Tests should prove:

- `start_session` returns a session ID and initial snapshot
- `stop_session` stops the correct session
- `list_debug_sessions` returns stable structured session state
- `get_debug_snapshot` returns current state without forcing variable traversal
- invalid session IDs return clear tool errors

### Done When

AI-facing session operations work through MCP without requiring a real Java adapter.

## Phase 5: Runtime Inspection And Controls

### Feature Set

Expose DAP-oriented tools for:

```text
set_breakpoints
remove_breakpoints
list_breakpoints
continue
pause
step_over
step_into
step_out
get_threads
get_stack_trace
get_scopes
get_variables
get_exception_info
```

### Testability

Use a fake adapter with scripted responses and events.

Tests should prove:

- each MCP tool maps to the correct DAP request
- pause/resume events update the session snapshot
- breakpoint and exception events are represented in the snapshot
- variables are loaded lazily through `variablesReference`
- DAP handles remain opaque session-local values

### Done When

Runtime inspection and execution controls work through MCP against a fake DAP adapter.

## Phase 6: Real Spring Boot Smoke Path

### Feature Set

- Add documented local setup for the Java debug adapter
- Provide an example Spring Boot debug configuration
- Verify a real debug session manually

### Testability

Manual smoke test against a real Spring Boot project.

The smoke test should prove:

- session starts
- breakpoint is hit
- stack trace is readable
- scopes and variables are readable
- continue/step operations work
- session stops cleanly

### Done When

A real Spring Boot app can be debugged through the MCP tools using documented configuration.

## Development Rule

Do not start a later phase until the current phase has executable verification.

If a phase cannot be tested directly, merge it into the nearest phase that can prove the behavior.
