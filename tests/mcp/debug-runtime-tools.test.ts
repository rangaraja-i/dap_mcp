import { describe, expect, test } from "vitest";
import type { DebugProtocol } from "@vscode/debugprotocol";
import type { DapExit } from "../../src/dap/client.js";
import type {
  DebugAdapterConnection,
  LaunchStrategy,
} from "../../src/debug/session-manager.js";
import { DebugSessionManager } from "../../src/debug/session-manager.js";
import {
  createDebugRuntimeToolHandlers,
  registerDebugRuntimeTools,
} from "../../src/mcp/debug-runtime-tools.js";

class FakeRuntimeAdapter implements DebugAdapterConnection {
  readonly requests: Array<{ command: string; args: unknown }> = [];
  private readonly eventListeners = new Set<(event: DebugProtocol.Event) => void>();
  private readonly exitListeners = new Set<(exit: DapExit) => void>();

  constructor(
    private readonly responses: Record<string, Record<string, unknown>> = {},
  ) {}

  async sendRequest<TArgs = unknown, TBody = unknown>(
    command: string,
    args?: TArgs,
  ): Promise<{ body?: TBody }> {
    this.requests.push({ command, args });
    return { body: (this.responses[command] ?? {}) as TBody };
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

async function createStartedRuntime(responses = {}) {
  let nextId = 1;
  const manager = new DebugSessionManager({
    createId: () => `session-${nextId++}`,
    now: () => 123,
  });
  const adapter = new FakeRuntimeAdapter(responses);
  const strategy: LaunchStrategy = {
    id: "fake",
    async start() {
      return { adapter };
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
  test("sets, lists, and removes source breakpoints through DAP", async () => {
    const { handlers, adapter } = await createStartedRuntime({
      setBreakpoints: {
        breakpoints: [{ id: 7, verified: true, line: 12 }],
      },
    });

    const setResult = await handlers.set_breakpoints({
      sessionId: "session-1",
      sourcePath: "/workspace/app/src/App.java",
      breakpoints: [{ line: 12 }],
    });
    const listResult = await handlers.list_breakpoints({ sessionId: "session-1" });
    const removeResult = await handlers.remove_breakpoints({
      sessionId: "session-1",
      sourcePath: "/workspace/app/src/App.java",
    });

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
    expect(setResult.structuredContent).toEqual({
      breakpoints: [{ id: 7, verified: true, line: 12 }],
    });
    expect(listResult.structuredContent).toEqual({
      breakpoints: [
        {
          sourcePath: "/workspace/app/src/App.java",
          breakpoints: [{ id: 7, verified: true, line: 12 }],
        },
      ],
    });
    expect(removeResult.structuredContent).toEqual({
      breakpoints: [],
    });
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
      handlers.get_variables({
        sessionId: "session-1",
        variablesReference: 100,
        start: 0,
        count: 10,
      }),
    ).resolves.toMatchObject({
      structuredContent: {
        variables: [{ name: "value", value: "42", variablesReference: 0 }],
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
      "remove_breakpoints",
      "list_breakpoints",
      "continue",
      "pause",
      "step_over",
      "step_into",
      "step_out",
      "get_threads",
      "get_stack_trace",
      "get_scopes",
      "get_variables",
      "get_exception_info",
    ]);
  });
});
