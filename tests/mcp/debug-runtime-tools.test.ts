import { describe, expect, test } from "vitest";
import type { DebugProtocol } from "@vscode/debugprotocol";
import type { DapExit } from "../../src/dap/client.js";
import type {
  DebugAdapterConnection,
  LaunchedDebugSession,
  LaunchStrategy,
} from "../../src/debug/session-manager.js";
import { DebugSessionManager } from "../../src/debug/session-manager.js";
import {
  createDebugRuntimeToolHandlers,
  registerDebugRuntimeTools,
} from "../../src/mcp/debug-runtime-tools.js";

type FakeResponse =
  | Record<string, unknown>
  | Error
  | ((args: unknown, count: number) => Record<string, unknown> | Error);
type FakeResponses = Record<string, FakeResponse>;

class FakeRuntimeAdapter implements DebugAdapterConnection {
  readonly requests: Array<{ command: string; args: unknown }> = [];
  private readonly eventListeners = new Set<(event: DebugProtocol.Event) => void>();
  private readonly exitListeners = new Set<(exit: DapExit) => void>();
  private readonly requestCounts = new Map<string, number>();

  constructor(
    private readonly responses: FakeResponses = {},
  ) {}

  async sendRequest<TArgs = unknown, TBody = unknown>(
    command: string,
    args?: TArgs,
  ): Promise<{ body?: TBody }> {
    this.requests.push({ command, args });
    const count = (this.requestCounts.get(command) ?? 0) + 1;
    this.requestCounts.set(command, count);
    const response = this.responses[command];
    const body = typeof response === "function" ? response(args, count) : response;
    if (body instanceof Error) {
      throw body;
    }

    return { body: (body ?? {}) as TBody };
  }

  onEvent(listener: (event: DebugProtocol.Event) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  onExit(listener: (exit: DapExit) => void): () => void {
    this.exitListeners.add(listener);
    return () => this.exitListeners.delete(listener);
  }

  async dispose(): Promise<void> {}

  emitEvent(event: DebugProtocol.Event): void {
    for (const listener of this.eventListeners) {
      listener(event);
    }
  }
}

async function createStartedRuntime(
  responses: FakeResponses = {},
  launchedSession: Partial<LaunchedDebugSession> = {},
) {
  let nextId = 1;
  const manager = new DebugSessionManager({
    createId: () => `session-${nextId++}`,
    now: () => 123,
  });
  const adapter = new FakeRuntimeAdapter(responses);
  const strategy: LaunchStrategy = {
    id: "fake",
    metadata: {
      title: "Fake Strategy",
      description: "Fake strategy for runtime tool tests.",
      requiredConfig: [],
      optionalConfig: [],
      configSchema: { type: "object" },
      examples: [],
    },
    validateConfig(config: unknown): unknown {
      return config;
    },
    async start() {
      return { adapter, ...launchedSession };
    },
  };

  await manager.startSession(strategy, {});
  return {
    manager,
    adapter,
    handlers: createDebugRuntimeToolHandlers({ manager }),
  };
}

describe("debug runtime MCP tool handlers", () => {
  test("sets, lists, and clears source breakpoints through batch DAP requests", async () => {
    const { handlers, adapter } = await createStartedRuntime({
      setBreakpoints: (args) => {
        const sourcePath = (args as DebugProtocol.SetBreakpointsArguments).source.path;
        return {
          breakpoints: sourcePath?.endsWith("App.java")
            ? [{ id: 7, verified: true, line: 12 }]
            : [],
        };
      },
    });

    const setResult = await handlers.set_breakpoints({
      sessionId: "session-1",
      sources: [
        {
          sourcePath: "/workspace/app/src/App.java",
          breakpoints: [{ line: 12 }],
        },
        {
          sourcePath: "/workspace/app/src/Other.java",
          breakpoints: [],
        },
      ],
    });
    const listResult = await handlers.list_breakpoints({ sessionId: "session-1" });

    expect(adapter.requests).toEqual([
      {
        command: "setBreakpoints",
        args: {
          source: { path: "/workspace/app/src/App.java" },
          breakpoints: [{ line: 12 }],
        },
      },
      {
        command: "setBreakpoints",
        args: {
          source: { path: "/workspace/app/src/Other.java" },
          breakpoints: [],
        },
      },
    ]);
    expect(setResult.structuredContent).toEqual({
      sources: {
        "/workspace/app/src/App.java": {
          requested: [12],
          breakpoints: [{ id: 7, verified: true, line: 12 }],
          verified: true,
        },
        "/workspace/app/src/Other.java": {
          requested: [],
          breakpoints: [],
          verified: true,
        },
      },
    });
    expect(listResult.structuredContent).toEqual({
      breakpoints: [
        {
          sourcePath: "/workspace/app/src/App.java",
          breakpoints: [{ id: 7, verified: true, line: 12 }],
        },
      ],
    });
  });

  test("returns raw breakpoint payloads when full detail is requested", async () => {
    const { handlers } = await createStartedRuntime({
      setBreakpoints: {
        breakpoints: [
          {
            id: 7,
            verified: false,
            line: 12,
            message: "No executable code found",
          },
        ],
      },
    });

    const result = await handlers.set_breakpoints({
      sessionId: "session-1",
      detail: "full",
      sources: [
        {
          sourcePath: "/workspace/app/src/App.java",
          breakpoints: [{ line: 12 }],
        },
      ],
    });

    expect(result.structuredContent).toEqual({
      sources: [
        {
          sourcePath: "/workspace/app/src/App.java",
          breakpoints: [
            {
              id: 7,
              verified: false,
              line: 12,
              message: "No executable code found",
            },
          ],
          verified: false,
        },
      ],
    });
  });

  test("passes DAP conditional breakpoints, hit counts, and logpoints through unchanged", async () => {
    const { handlers, adapter } = await createStartedRuntime({
      setBreakpoints: {
        breakpoints: [{ id: 7, verified: true, line: 12 }],
      },
    });

    await handlers.set_breakpoints({
      sessionId: "session-1",
      sources: [
        {
          sourcePath: "/workspace/app/src/App.java",
          breakpoints: [
            {
              line: 12,
              condition: "user != null",
              hitCondition: "3",
              logMessage: "user={user.id}",
            },
          ],
        },
      ],
    });

    expect(adapter.requests).toEqual([
      {
        command: "setBreakpoints",
        args: {
          source: { path: "/workspace/app/src/App.java" },
          breakpoints: [
            {
              line: 12,
              condition: "user != null",
              hitCondition: "3",
              logMessage: "user={user.id}",
            },
          ],
        },
      },
    ]);
  });

  test("normalizes breakpoint source paths against the session workspace", async () => {
    const { handlers, adapter } = await createStartedRuntime(
      {
        setBreakpoints: (args) => {
          const breakpoints = (args as DebugProtocol.SetBreakpointsArguments)
            .breakpoints;
          return {
            breakpoints:
              breakpoints !== undefined && breakpoints.length > 0
                ? [{ id: 7, verified: true, line: 12 }]
                : [],
          };
        },
      },
      { workspaceRoot: "/workspace/app" },
    );

    await handlers.set_breakpoints({
      sessionId: "session-1",
      sources: [
        {
          sourcePath: "/workspace/app/src/App.java",
          breakpoints: [{ line: 12 }],
        },
        {
          sourcePath: "src/App.java",
          breakpoints: [],
        },
      ],
    });
    const listResult = await handlers.list_breakpoints({ sessionId: "session-1" });

    expect(adapter.requests).toEqual([
      {
        command: "setBreakpoints",
        args: {
          source: { path: "/workspace/app/src/App.java" },
          breakpoints: [{ line: 12 }],
        },
      },
      {
        command: "setBreakpoints",
        args: {
          source: { path: "/workspace/app/src/App.java" },
          breakpoints: [],
        },
      },
    ]);
    expect(listResult.structuredContent).toEqual({ breakpoints: [] });
  });

  test("returns per-source breakpoint errors without failing the whole batch", async () => {
    const { handlers, adapter } = await createStartedRuntime({
      setBreakpoints: (args) => {
        const sourcePath = (args as DebugProtocol.SetBreakpointsArguments).source.path;
        if (sourcePath?.endsWith("Broken.java")) {
          return new Error("adapter rejected source");
        }

        return { breakpoints: [{ id: 7, verified: true, line: 12 }] };
      },
    });

    const result = await handlers.set_breakpoints({
      sessionId: "session-1",
      sources: [
        {
          sourcePath: "/workspace/app/src/App.java",
          breakpoints: [{ line: 12 }],
        },
        {
          sourcePath: "/workspace/app/src/Broken.java",
          breakpoints: [{ line: 20 }],
        },
      ],
    });
    const listResult = await handlers.list_breakpoints({ sessionId: "session-1" });

    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toEqual({
      sources: {
        "/workspace/app/src/App.java": {
          requested: [12],
          breakpoints: [{ id: 7, verified: true, line: 12 }],
          verified: true,
        },
        "/workspace/app/src/Broken.java": {
          requested: [20],
          breakpoints: [],
          verified: false,
          error: "adapter rejected source",
        },
      },
    });
    expect(listResult.structuredContent).toEqual({
      breakpoints: [
        {
          sourcePath: "/workspace/app/src/App.java",
          breakpoints: [{ id: 7, verified: true, line: 12 }],
        },
      ],
    });
    expect(adapter.requests).toHaveLength(2);
  });

  test("maps execution controls to their DAP requests", async () => {
    const { handlers, adapter } = await createStartedRuntime();

    await handlers.continue({ sessionId: "session-1", threadId: 1 });
    await handlers.pause({ sessionId: "session-1", threadId: 1 });
    await handlers.step_over({ sessionId: "session-1", threadId: 1 });
    await handlers.step_into({ sessionId: "session-1", threadId: 1 });
    await handlers.step_out({ sessionId: "session-1", threadId: 1 });

    expect(adapter.requests).toEqual([
      { command: "continue", args: { threadId: 1 } },
      { command: "pause", args: { threadId: 1 } },
      { command: "next", args: { threadId: 1 } },
      { command: "stepIn", args: { threadId: 1 } },
      { command: "stepOut", args: { threadId: 1 } },
    ]);
  });

  test("maps runtime inspection tools to DAP and returns adapter bodies", async () => {
    const { handlers, adapter } = await createStartedRuntime({
      threads: { threads: [{ id: 1, name: "main" }] },
      stackTrace: { stackFrames: [{ id: 11, name: "run", line: 20 }] },
      scopes: { scopes: [{ name: "Local", variablesReference: 100 }] },
      variables: { variables: [{ name: "value", value: "42", variablesReference: 0 }] },
      exceptionInfo: { exceptionId: "java.lang.IllegalStateException" },
    });

    await expect(handlers.get_threads({ sessionId: "session-1" })).resolves.toMatchObject({
      structuredContent: { threads: [{ id: 1, name: "main" }] },
    });
    await expect(
      handlers.get_stack_trace({
        sessionId: "session-1",
        threadId: 1,
        startFrame: 0,
        levels: 20,
      }),
    ).resolves.toMatchObject({
      structuredContent: { stackFrames: [{ id: 11, name: "run", line: 20 }] },
    });
    await expect(
      handlers.get_scopes({ sessionId: "session-1", frameId: 11 }),
    ).resolves.toMatchObject({
      structuredContent: { scopes: [{ name: "Local", variablesReference: 100 }] },
    });
    await expect(
      handlers.get_variables_batch({
        sessionId: "session-1",
        references: [
          {
            variablesReference: 100,
            start: 0,
            count: 10,
          },
        ],
      }),
    ).resolves.toMatchObject({
      structuredContent: {
        references: {
          "100": {
            range: { start: 0, count: 10 },
            variables: [{ name: "value", value: "42" }],
          },
        },
      },
    });
    await expect(
      handlers.get_exception_info({ sessionId: "session-1", threadId: 1 }),
    ).resolves.toMatchObject({
      structuredContent: { exceptionId: "java.lang.IllegalStateException" },
    });

    expect(adapter.requests).toEqual([
      { command: "threads", args: undefined },
      {
        command: "stackTrace",
        args: { threadId: 1, startFrame: 0, levels: 20 },
      },
      { command: "scopes", args: { frameId: 11 } },
      {
        command: "variables",
        args: { variablesReference: 100, start: 0, count: 10 },
      },
      { command: "exceptionInfo", args: { threadId: 1 } },
    ]);
  });

  test("retries object variable expansion without paging when Java DAP rejects ranged variables", async () => {
    const { handlers, adapter } = await createStartedRuntime({
      variables: (_args, count) =>
        count === 1
          ? new Error("Only Array type is supported")
          : {
              variables: [
                { name: "id", value: "42", variablesReference: 0 },
                { name: "username", value: "ranga", variablesReference: 0 },
              ],
            },
    });

    const result = await handlers.get_variables_batch({
      sessionId: "session-1",
      references: [
        {
          variablesReference: 100,
          start: 0,
          count: 10,
        },
      ],
    });

    expect(adapter.requests).toEqual([
      {
        command: "variables",
        args: { variablesReference: 100, start: 0, count: 10 },
      },
      {
        command: "variables",
        args: { variablesReference: 100 },
      },
    ]);
    expect(result.structuredContent).toEqual({
      references: {
        "100": {
          range: { start: 0, count: 10 },
          variables: [
            { name: "id", value: "42" },
            { name: "username", value: "ranga" },
          ],
        },
      },
    });
  });

  test("updates debug snapshots from pause and resume events", async () => {
    const { manager, adapter } = await createStartedRuntime();

    adapter.emitEvent({
      seq: 1,
      type: "event",
      event: "stopped",
      body: {
        reason: "breakpoint",
        threadId: 3,
        hitBreakpointIds: [9],
      },
    } satisfies DebugProtocol.StoppedEvent);

    expect(manager.getSession("session-1")).toMatchObject({
      runtime: {
        executionState: "paused",
        activeThreadId: 3,
        pauseReason: "breakpoint",
        hitBreakpointIds: [9],
      },
    });

    adapter.emitEvent({
      seq: 2,
      type: "event",
      event: "continued",
      body: {
        threadId: 3,
        allThreadsContinued: true,
      },
    } satisfies DebugProtocol.ContinuedEvent);

    expect(manager.getSession("session-1")).toMatchObject({
      runtime: {
        executionState: "running",
        activeThreadId: 3,
      },
    });
  });

  test("captures exception details in the snapshot from stopped events", async () => {
    const { manager, adapter } = await createStartedRuntime();

    adapter.emitEvent({
      seq: 1,
      type: "event",
      event: "stopped",
      body: {
        reason: "exception",
        threadId: 2,
        text: "java.lang.IllegalStateException",
        description: "bad state",
      },
    } satisfies DebugProtocol.StoppedEvent);

    expect(manager.getSession("session-1")).toMatchObject({
      runtime: {
        executionState: "paused",
        activeThreadId: 2,
        pauseReason: "exception",
        exception: {
          threadId: 2,
          text: "java.lang.IllegalStateException",
          description: "bad state",
        },
      },
    });
  });

  test("returns captured debug events and DAP output events", async () => {
    const { handlers, adapter } = await createStartedRuntime();

    adapter.emitEvent({
      seq: 1,
      type: "event",
      event: "output",
      body: {
        category: "stdout",
        output: "Started application\n",
      },
    } satisfies DebugProtocol.OutputEvent);
    adapter.emitEvent({
      seq: 2,
      type: "event",
      event: "stopped",
      body: {
        reason: "breakpoint",
        threadId: 3,
      },
    } satisfies DebugProtocol.StoppedEvent);

    const events = await handlers.get_debug_events({
      sessionId: "session-1",
    });
    const output = await handlers.get_debug_output({
      sessionId: "session-1",
    });

    expect(events.structuredContent).toEqual({
      events: [
        {
          id: 1,
          timestamp: 123,
          event: "output",
          body: {
            category: "stdout",
            output: "Started application\n",
          },
        },
        {
          id: 2,
          timestamp: 123,
          event: "stopped",
          body: {
            reason: "breakpoint",
            threadId: 3,
          },
        },
      ],
    });
    expect(output.structuredContent).toEqual({
      output: [
        {
          id: 1,
          eventId: 1,
          timestamp: 123,
          category: "stdout",
          output: "Started application\n",
        },
      ],
    });
  });

  test("waits for a matching future debug event without polling snapshots", async () => {
    const { handlers, adapter } = await createStartedRuntime();

    const wait = handlers.wait_for_debug_event({
      sessionId: "session-1",
      eventTypes: ["stopped"],
      timeoutMs: 100,
    });
    setTimeout(() => {
      adapter.emitEvent({
        seq: 1,
        type: "event",
        event: "stopped",
        body: {
          reason: "breakpoint",
          threadId: 3,
        },
      } satisfies DebugProtocol.StoppedEvent);
    }, 0);

    await expect(wait).resolves.toMatchObject({
      structuredContent: {
        event: {
          id: 1,
          timestamp: 123,
          event: "stopped",
          reason: "breakpoint",
          threadId: 3,
        },
      },
    });
  });

  test("compacts output debug events when waiting", async () => {
    const { handlers, adapter } = await createStartedRuntime();

    const wait = handlers.wait_for_debug_event({
      sessionId: "session-1",
      eventTypes: ["output"],
      timeoutMs: 100,
    });
    setTimeout(() => {
      adapter.emitEvent({
        seq: 1,
        type: "event",
        event: "output",
        body: {
          category: "stdout",
          output: "Started application\n",
        },
      } satisfies DebugProtocol.OutputEvent);
    }, 0);

    await expect(wait).resolves.toMatchObject({
      structuredContent: {
        event: {
          id: 1,
          timestamp: 123,
          event: "output",
          category: "stdout",
          output: "Started application\n",
        },
      },
    });
  });

  test("keeps raw debug event body when full detail is requested", async () => {
    const { handlers, adapter } = await createStartedRuntime();

    const wait = handlers.wait_for_debug_event({
      sessionId: "session-1",
      eventTypes: ["stopped"],
      timeoutMs: 100,
      detail: "full",
    });
    setTimeout(() => {
      adapter.emitEvent({
        seq: 1,
        type: "event",
        event: "stopped",
        body: {
          reason: "breakpoint",
          threadId: 3,
        },
      } satisfies DebugProtocol.StoppedEvent);
    }, 0);

    await expect(wait).resolves.toMatchObject({
      structuredContent: {
        event: {
          id: 1,
          timestamp: 123,
          event: "stopped",
          body: {
            reason: "breakpoint",
            threadId: 3,
          },
        },
      },
    });
  });

  test("fetches multiple variable references with isolated errors", async () => {
    const { handlers, adapter } = await createStartedRuntime({
      variables: (args) => {
        const reference = (args as DebugProtocol.VariablesArguments).variablesReference;
        if (reference === 200) {
          throw new Error("bad variables reference");
        }
        return {
          variables: [{ name: "value", value: String(reference), variablesReference: 0 }],
        };
      },
    });

    const result = await handlers.get_variables_batch({
      sessionId: "session-1",
      references: [
        { variablesReference: 100 },
        { variablesReference: 200 },
      ],
    });

    expect(adapter.requests).toEqual([
      { command: "variables", args: { variablesReference: 100 } },
      { command: "variables", args: { variablesReference: 200 } },
    ]);
    expect(result.structuredContent).toEqual({
      references: {
        "100": {
          variables: [{ name: "value", value: "100" }],
        },
        "200": {
          variables: [],
          error: "bad variables reference",
        },
      },
    });
  });

  test("returns raw variable payloads when full detail is requested", async () => {
    const { handlers } = await createStartedRuntime({
      variables: {
        variables: [{ name: "value", value: "42", variablesReference: 0 }],
      },
    });

    const result = await handlers.get_variables_batch({
      sessionId: "session-1",
      detail: "full",
      references: [{ variablesReference: 100 }],
    });

    expect(result.structuredContent).toEqual({
      results: [
        {
          variablesReference: 100,
          variables: [{ name: "value", value: "42", variablesReference: 0 }],
        },
      ],
    });
  });

  test("inspects paused state with compact frame and locals by default", async () => {
    const { handlers, adapter } = await createStartedRuntime({
      threads: { threads: [{ id: 3, name: "main" }] },
      stackTrace: {
        stackFrames: [
          {
            id: 11,
            name: "AuthController.login",
            line: 56,
            source: { path: "/workspace/app/src/AuthController.java" },
          },
        ],
      },
      scopes: {
        scopes: [
          { name: "Local", variablesReference: 100 },
          { name: "Arguments", variablesReference: 200 },
        ],
      },
      variables: (args) => {
        const reference = (args as DebugProtocol.VariablesArguments).variablesReference;
        if (reference === 100) {
          return {
            variables: [
              { name: "user", value: "UserModel", variablesReference: 101 },
              { name: "count", value: "1", variablesReference: 0 },
            ],
          };
        }
        if (reference === 101) {
          return {
            variables: [{ name: "id", value: "42", variablesReference: 0 }],
          };
        }
        return {
          variables: [{ name: "request", value: "LoginRequest", variablesReference: 0 }],
        };
      },
    });
    adapter.emitEvent({
      seq: 1,
      type: "event",
      event: "stopped",
      body: {
        reason: "breakpoint",
        threadId: 3,
      },
    } satisfies DebugProtocol.StoppedEvent);

    const result = await handlers.inspect_paused_state({
      sessionId: "session-1",
      expandDepth: 1,
      maxVariablesPerScope: 10,
    });

    expect(adapter.requests).toEqual([
      { command: "threads", args: undefined },
      { command: "stackTrace", args: { threadId: 3, startFrame: 0, levels: 1 } },
      { command: "scopes", args: { frameId: 11 } },
      { command: "variables", args: { variablesReference: 100, count: 10 } },
      { command: "variables", args: { variablesReference: 101, count: 10 } },
      { command: "variables", args: { variablesReference: 200, count: 10 } },
    ]);
    expect(result.structuredContent).toEqual({
      sessionId: "session-1",
      sessionState: "active",
      executionState: "paused",
      pauseReason: "breakpoint",
      thread: { id: 3, name: "main" },
      frame: {
        id: 11,
        name: "AuthController.login",
        path: "/workspace/app/src/AuthController.java",
        line: 56,
      },
      locals: [
        {
          scope: "Local",
          name: "user",
          value: "UserModel",
          variablesReference: 101,
          variables: [{ name: "id", value: "42" }],
        },
        {
          scope: "Local",
          name: "count",
          value: "1",
        },
        {
          scope: "Arguments",
          name: "request",
          value: "LoginRequest",
        },
      ],
    });
  });

  test("returns the full paused-state payload when requested", async () => {
    const { handlers, adapter } = await createStartedRuntime({
      threads: { threads: [{ id: 3, name: "main" }] },
      stackTrace: {
        stackFrames: [
          {
            id: 11,
            name: "AuthController.login",
            line: 56,
            source: { path: "/workspace/app/src/AuthController.java" },
          },
        ],
      },
      scopes: {
        scopes: [{ name: "Local", variablesReference: 0 }],
      },
    });
    adapter.emitEvent({
      seq: 1,
      type: "event",
      event: "stopped",
      body: {
        reason: "breakpoint",
        threadId: 3,
      },
    } satisfies DebugProtocol.StoppedEvent);

    const result = await handlers.inspect_paused_state({
      sessionId: "session-1",
      detail: "full",
    });

    expect(result.structuredContent).toEqual({
      snapshot: expect.objectContaining({
        id: "session-1",
        runtime: {
          executionState: "paused",
          pauseReason: "breakpoint",
          activeThreadId: 3,
        },
      }),
      thread: { id: 3, name: "main" },
      stackFrames: [
        {
          id: 11,
          name: "AuthController.login",
          line: 56,
          source: { path: "/workspace/app/src/AuthController.java" },
        },
      ],
      frame: {
        id: 11,
        name: "AuthController.login",
        line: 56,
        source: { path: "/workspace/app/src/AuthController.java" },
      },
      scopes: [{ name: "Local", variablesReference: 0, variables: [] }],
    });
  });

  test("evaluates expressions against an explicit stack frame", async () => {
    const { handlers, adapter } = await createStartedRuntime({
      evaluate: {
        result: "ranga",
        type: "java.lang.String",
        variablesReference: 0,
      },
    });

    const result = await handlers.evaluate_at_pause({
      sessionId: "session-1",
      frameId: 11,
      expressions: ["principal.getName()"],
    });

    expect(adapter.requests).toEqual([
      {
        command: "evaluate",
        args: {
          expression: "principal.getName()",
          frameId: 11,
          context: "watch",
        },
      },
    ]);
    expect(result.structuredContent).toEqual({
      results: [
        {
          expression: "principal.getName()",
          result: "ranga",
          type: "java.lang.String",
        },
      ],
    });
  });

  test("keeps expandable evaluate handles", async () => {
    const { handlers } = await createStartedRuntime({
      evaluate: {
        result: "User",
        type: "com.example.User",
        variablesReference: 123,
      },
    });

    const result = await handlers.evaluate_at_pause({
      sessionId: "session-1",
      frameId: 11,
      expressions: ["user"],
    });

    expect(result.structuredContent).toEqual({
      results: [
        {
          expression: "user",
          result: "User",
          type: "com.example.User",
          variablesReference: 123,
        },
      ],
    });
  });

  test("resolves the active paused frame before evaluating expressions", async () => {
    const { handlers, adapter } = await createStartedRuntime({
      stackTrace: {
        stackFrames: [{ id: 11, name: "login", line: 56 }],
      },
      evaluate: {
        result: "42",
        type: "int",
        variablesReference: 0,
      },
    });
    adapter.emitEvent({
      seq: 1,
      type: "event",
      event: "stopped",
      body: {
        reason: "breakpoint",
        threadId: 3,
      },
    } satisfies DebugProtocol.StoppedEvent);

    const result = await handlers.evaluate_at_pause({
      sessionId: "session-1",
      expressions: ["user.id"],
    });

    expect(adapter.requests).toEqual([
      { command: "stackTrace", args: { threadId: 3, startFrame: 0, levels: 1 } },
      {
        command: "evaluate",
        args: {
          expression: "user.id",
          frameId: 11,
          context: "watch",
        },
      },
    ]);
    expect(result.structuredContent).toEqual({
      results: [
        {
          expression: "user.id",
          result: "42",
          type: "int",
        },
      ],
    });
  });

  test("evaluates paused-frame expressions with isolated errors", async () => {
    const { handlers, adapter } = await createStartedRuntime({
      evaluate: (args) => {
        const expression = (args as DebugProtocol.EvaluateArguments).expression;
        if (expression === "bad.call()") {
          throw new Error("evaluation failed");
        }
        return {
          result: expression === "user.id" ? "42" : "ranga",
          variablesReference: 0,
        };
      },
    });

    const result = await handlers.evaluate_at_pause({
      sessionId: "session-1",
      frameId: 11,
      expressions: ["user.id", "bad.call()", "principal.getName()"],
    });

    expect(adapter.requests).toEqual([
      {
        command: "evaluate",
        args: { expression: "user.id", frameId: 11, context: "watch" },
      },
      {
        command: "evaluate",
        args: { expression: "bad.call()", frameId: 11, context: "watch" },
      },
      {
        command: "evaluate",
        args: {
          expression: "principal.getName()",
          frameId: 11,
          context: "watch",
        },
      },
    ]);
    expect(result.structuredContent).toEqual({
      results: [
        {
          expression: "user.id",
          result: "42",
        },
        {
          expression: "bad.call()",
          error: "evaluation failed",
        },
        {
          expression: "principal.getName()",
          result: "ranga",
        },
      ],
    });
  });

  test("invalid sessions return clear tool errors", async () => {
    const { handlers } = await createStartedRuntime();

    await expect(
      handlers.get_threads({ sessionId: "missing" }),
    ).resolves.toMatchObject({
      isError: true,
      structuredContent: { error: "Debug session not found: missing" },
    });
  });
});

describe("registerDebugRuntimeTools", () => {
  test("registers the Phase 5 MCP tool names", () => {
    const registered: string[] = [];
    const server = {
      registerTool(name: string) {
        registered.push(name);
      },
    };

    registerDebugRuntimeTools(server, {} as ReturnType<typeof createDebugRuntimeToolHandlers>);

    expect(registered).toEqual([
      "set_breakpoints",
      "list_breakpoints",
      "get_debug_events",
      "get_debug_output",
      "wait_for_debug_event",
      "continue",
      "pause",
      "step_over",
      "step_into",
      "step_out",
      "get_threads",
      "get_stack_trace",
      "get_scopes",
      "get_variables_batch",
      "inspect_paused_state",
      "evaluate_at_pause",
      "get_exception_info",
    ]);
  });

  test("registers AI-facing runtime tool metadata", () => {
    const registered: Array<{ name: string; config: any }> = [];
    const server = {
      registerTool(name: string, config: any) {
        registered.push({ name, config });
      },
    };

    registerDebugRuntimeTools(
      server,
      {} as ReturnType<typeof createDebugRuntimeToolHandlers>,
    );

    const tools = Object.fromEntries(
      registered.map((tool) => [tool.name, tool.config]),
    );

    expect(tools.set_breakpoints).toMatchObject({
      title: "Set Breakpoints",
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    });
    expect(tools.set_breakpoints.description).toContain("verified");
    expect(tools.set_breakpoints.description).toContain("multiple");
    expect(tools.set_breakpoints.description).toContain("compact");
    expect(tools.set_breakpoints.inputSchema.sources.description).toContain(
      "one or more source files",
    );
    expect(tools.set_breakpoints.inputSchema.detail.description).toContain(
      "full",
    );
    const sourceEntry = tools.set_breakpoints.inputSchema.sources._def.type;
    expect(sourceEntry.shape.sourcePath.description).toContain(
      "relative to the debug session workspace",
    );
    expect(sourceEntry.shape.breakpoints.description).toContain(
      "replaces all breakpoints",
    );
    expect(sourceEntry.shape.breakpoints.description).toContain(
      "condition",
    );
    expect(sourceEntry.shape.breakpoints.description).toContain(
      "logMessage",
    );

    expect(tools.get_variables).toBeUndefined();
    expect(tools.inspect_paused_state.description).toContain("one call");
    expect(tools.inspect_paused_state.description).toContain("compact");
    expect(tools.inspect_paused_state.inputSchema.detail.description).toContain(
      "compact",
    );
    expect(tools.get_variables_batch.description).toContain("one or more");
    expect(tools.get_variables_batch.description).toContain("compact");
    expect(tools.get_variables_batch.inputSchema.detail.description).toContain(
      "full",
    );
    const variableReference =
      tools.get_variables_batch.inputSchema.references._def.type;
    expect(variableReference.shape.variablesReference.description).toContain(
      "get_scopes",
    );
    expect(variableReference.shape.start.description).toContain("arrays");
    expect(variableReference.shape.count.description).toContain("arrays");
    expect(tools.evaluate_expression).toBeUndefined();
    expect(tools.evaluate_expressions_batch).toBeUndefined();
    expect(tools.evaluate_at_pause.description).toContain("active paused frame");
    expect(tools.evaluate_at_pause.description).toContain("side effects");
    expect(tools.evaluate_at_pause.inputSchema.expressions.description).toContain(
      "one or more",
    );
    expect(tools.evaluate_at_pause.inputSchema.frameId.description).toContain(
      "override",
    );
    expect(tools.wait_for_debug_event.description).toContain("without polling");
    expect(tools.wait_for_debug_event.description).toContain("compact");
    expect(tools.wait_for_debug_event.inputSchema.detail.description).toContain(
      "full",
    );
    expect(tools.get_debug_events.description).toContain("event log");
    expect(tools.get_debug_output.description).toContain("output");
    expect(tools.get_threads.annotations).toMatchObject({
      readOnlyHint: true,
      openWorldHint: false,
    });
    expect(tools.continue.description).toContain("threadId");
    expect(tools.remove_breakpoints).toBeUndefined();
  });
});
