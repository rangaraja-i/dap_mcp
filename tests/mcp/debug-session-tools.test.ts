import { describe, expect, test } from "vitest";
import type { DebugProtocol } from "@vscode/debugprotocol";
import type { DapExit } from "../../src/dap/client.js";
import type {
  DebugAdapterConnection,
  LaunchStrategy,
} from "../../src/debug/session-manager.js";
import { DebugSessionManager } from "../../src/debug/session-manager.js";
import {
  createDebugSessionToolHandlers,
  registerDebugSessionTools,
} from "../../src/mcp/debug-session-tools.js";

class FakeAdapter implements DebugAdapterConnection {
  private readonly eventListeners = new Set<(event: DebugProtocol.Event) => void>();
  private readonly exitListeners = new Set<(exit: DapExit) => void>();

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

function createManager(): DebugSessionManager {
  let nextId = 1;
  return new DebugSessionManager({
    createId: () => `session-${nextId++}`,
    now: () => 123,
  });
}

function createStrategy(
  adapter: DebugAdapterConnection = new FakeAdapter(),
): LaunchStrategy<{ cwd: string }> {
  return {
    id: "fake",
    metadata: {
      title: "Fake Strategy",
      description: "Starts a fake debug adapter for MCP tool tests.",
      requiredConfig: ["cwd"],
      optionalConfig: [],
      configSchema: {
        type: "object",
        required: ["cwd"],
        properties: {
          cwd: { type: "string" },
        },
      },
      examples: [
        {
          name: "Minimal fake config",
          config: { cwd: "/workspace/app" },
        },
      ],
    },
    validateConfig(config: unknown): { cwd: string } {
      if (
        !config ||
        typeof config !== "object" ||
        typeof (config as { cwd?: unknown }).cwd !== "string"
      ) {
        throw new Error("Fake launch config requires cwd");
      }
      return config as { cwd: string };
    },
    async start() {
      return { adapter };
    },
  };
}

describe("debug session MCP tool handlers", () => {
  test("list_launch_strategies returns lightweight strategy discovery", async () => {
    const handlers = createDebugSessionToolHandlers({
      manager: createManager(),
      strategies: { fake: createStrategy() },
    });

    const result = await handlers.list_launch_strategies();

    expect(result.structuredContent).toEqual({
      strategies: [
        {
          id: "fake",
          title: "Fake Strategy",
          description: "Starts a fake debug adapter for MCP tool tests.",
          configFormat: "json",
          configSchemaTool: "get_launch_config_schema",
        },
      ],
    });
  });

  test("get_launch_config_schema returns detailed JSON config contract", async () => {
    const handlers = createDebugSessionToolHandlers({
      manager: createManager(),
      strategies: { fake: createStrategy() },
    });

    const result = await handlers.get_launch_config_schema({
      strategyId: "fake",
    });

    expect(result.structuredContent).toEqual({
      strategyId: "fake",
      configFormat: "json",
      schema: {
        type: "object",
        required: ["cwd"],
        properties: {
          cwd: { type: "string" },
        },
      },
      requiredConfig: ["cwd"],
      optionalConfig: [],
      examples: [
        {
          name: "Minimal fake config",
          config: { cwd: "/workspace/app" },
        },
      ],
    });
  });

  test("get_launch_config_schema returns clear errors for unknown strategies", async () => {
    const handlers = createDebugSessionToolHandlers({
      manager: createManager(),
      strategies: { fake: createStrategy() },
    });

    const result = await handlers.get_launch_config_schema({
      strategyId: "missing",
    });

    expect(result).toMatchObject({
      isError: true,
      structuredContent: {
        error: "Unknown debug launch strategy: missing",
      },
    });
  });

  test("registered start_session schema describes config as a JSON object", () => {
    const registered: Array<{ name: string; config: any }> = [];
    const server = {
      registerTool(name: string, config: any) {
        registered.push({ name, config });
      },
    };

    registerDebugSessionTools(
      server,
      {} as ReturnType<typeof createDebugSessionToolHandlers>,
    );

    expect(registered).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "start_session",
          config: expect.objectContaining({
            description: expect.stringContaining("JSON object"),
            annotations: expect.objectContaining({
              readOnlyHint: false,
              destructiveHint: false,
              idempotentHint: false,
            }),
          }),
        }),
      ]),
    );
    expect(registered.map((tool) => tool.name)).not.toContain(
      "validate_launch_config",
    );
  });

  test("registered session tool metadata guides discovery and cleanup", () => {
    const registered: Array<{ name: string; config: any }> = [];
    const server = {
      registerTool(name: string, config: any) {
        registered.push({ name, config });
      },
    };

    registerDebugSessionTools(
      server,
      {} as ReturnType<typeof createDebugSessionToolHandlers>,
    );

    const tools = Object.fromEntries(
      registered.map((tool) => [tool.name, tool.config]),
    );

    expect(tools.list_launch_strategies.annotations).toMatchObject({
      readOnlyHint: true,
      openWorldHint: false,
    });
    expect(tools.get_launch_config_schema.description).toContain(
      "Call this before start_session",
    );
    expect(tools.start_session.inputSchema.strategyId.description).toContain(
      "list_launch_strategies",
    );
    expect(tools.start_session.inputSchema.config.description).toContain(
      "get_launch_config_schema",
    );
    expect(tools.start_session.description).toContain("compact");
    expect(tools.start_session.inputSchema.detail.description).toContain("full");
    expect(tools.stop_session.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
    });
    expect(tools.get_debug_snapshot.description).toContain("paused");
    expect(tools.get_debug_snapshot.inputSchema.detail.description).toContain(
      "full",
    );
  });

  test("get_launch_config_schema includes prerequisites when provided", async () => {
    const strategy = createStrategy();
    strategy.metadata = {
      ...strategy.metadata,
      prerequisites: ["A fake adapter is available."],
    };
    const handlers = createDebugSessionToolHandlers({
      manager: createManager(),
      strategies: { fake: strategy },
    });

    const result = await handlers.get_launch_config_schema({
      strategyId: "fake",
    });

    expect(result.structuredContent).toEqual({
      strategyId: "fake",
      configFormat: "json",
      schema: {
        type: "object",
        required: ["cwd"],
        properties: {
          cwd: { type: "string" },
        },
      },
      requiredConfig: ["cwd"],
      optionalConfig: [],
      examples: [
        {
          name: "Minimal fake config",
          config: { cwd: "/workspace/app" },
        },
      ],
      prerequisites: ["A fake adapter is available."],
    });
  });

  test("start_session validates config before creating a session", async () => {
    const handlers = createDebugSessionToolHandlers({
      manager: createManager(),
      strategies: { fake: createStrategy() },
    });

    const result = await handlers.start_session({
      strategyId: "fake",
      config: {},
    });

    expect(result).toMatchObject({
      isError: true,
      structuredContent: {
        error: "Fake launch config requires cwd",
      },
    });
    expect(await handlers.list_debug_sessions()).toMatchObject({
      structuredContent: { sessions: [] },
    });
  });

  test("start_session returns compact session state by default", async () => {
    const handlers = createDebugSessionToolHandlers({
      manager: createManager(),
      strategies: { fake: createStrategy() },
    });

    const result = await handlers.start_session({
      strategyId: "fake",
      config: { cwd: "/workspace/app" },
    });

    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toEqual({
      sessionId: "session-1",
      strategyId: "fake",
      state: "active",
    });
  });

  test("start_session returns the full session snapshot when requested", async () => {
    const handlers = createDebugSessionToolHandlers({
      manager: createManager(),
      strategies: { fake: createStrategy() },
    });

    const result = await handlers.start_session({
      strategyId: "fake",
      config: { cwd: "/workspace/app" },
      detail: "full",
    });

    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({
      session: {
        id: "session-1",
        strategyId: "fake",
        state: "active",
        createdAt: 123,
        updatedAt: 123,
      },
    });
    expect(result.structuredContent).not.toHaveProperty("sessionId");
  });

  test("stop_session stops the selected session", async () => {
    const handlers = createDebugSessionToolHandlers({
      manager: createManager(),
      strategies: { fake: createStrategy() },
    });

    await handlers.start_session({
      strategyId: "fake",
      config: { cwd: "/workspace/app" },
    });
    const result = await handlers.stop_session({ sessionId: "session-1" });

    expect(result.structuredContent).toMatchObject({
      session: {
        id: "session-1",
        state: "stopped",
      },
    });
  });

  test("list_debug_sessions returns stable structured session state", async () => {
    const handlers = createDebugSessionToolHandlers({
      manager: createManager(),
      strategies: { fake: createStrategy() },
    });

    await handlers.start_session({
      strategyId: "fake",
      config: { cwd: "/workspace/app" },
    });
    const result = await handlers.list_debug_sessions();

    expect(result.structuredContent).toEqual({
      sessions: [
        {
          id: "session-1",
          strategyId: "fake",
          state: "active",
          createdAt: 123,
          updatedAt: 123,
        },
      ],
    });
  });

  test("get_debug_snapshot returns compact runtime state and breakpoint counts by default", async () => {
    const manager = createManager();
    const adapter = new FakeAdapter();
    const handlers = createDebugSessionToolHandlers({
      manager,
      strategies: { fake: createStrategy(adapter) },
    });

    await handlers.start_session({
      strategyId: "fake",
      config: { cwd: "/workspace/app" },
    });
    adapter.emitEvent({
      seq: 1,
      type: "event",
      event: "stopped",
      body: {
        reason: "breakpoint",
        threadId: 3,
        hitBreakpointIds: [7],
      },
    } satisfies DebugProtocol.StoppedEvent);
    manager.recordBreakpoints("session-1", "/workspace/app/src/AuthController.java", [
      { id: 7, verified: true, line: 56 },
      { id: 8, verified: false, line: 80 },
    ]);

    const result = await handlers.get_debug_snapshot({
      sessionId: "session-1",
    });

    expect(result.structuredContent).toEqual({
      sessionId: "session-1",
      strategyId: "fake",
      state: "active",
      executionState: "paused",
      activeThreadId: 3,
      pauseReason: "breakpoint",
      hitBreakpointIds: [7],
      breakpoints: {
        sources: 1,
        total: 2,
        verified: 1,
        unverified: 1,
      },
    });
  });

  test("get_debug_snapshot returns full session state when requested", async () => {
    const handlers = createDebugSessionToolHandlers({
      manager: createManager(),
      strategies: { fake: createStrategy() },
    });

    await handlers.start_session({
      strategyId: "fake",
      config: { cwd: "/workspace/app" },
    });

    const result = await handlers.get_debug_snapshot({
      sessionId: "session-1",
      detail: "full",
    });

    expect(result.structuredContent).toMatchObject({
      session: {
        id: "session-1",
        strategyId: "fake",
        state: "active",
        createdAt: 123,
        updatedAt: 123,
      },
    });
    expect(result.structuredContent).not.toHaveProperty("sessionId");
  });

  test("invalid session ids return clear tool errors", async () => {
    const handlers = createDebugSessionToolHandlers({
      manager: createManager(),
      strategies: { fake: createStrategy() },
    });

    const result = await handlers.stop_session({ sessionId: "missing" });

    expect(result).toMatchObject({
      isError: true,
      structuredContent: {
        error: "Debug session not found: missing",
      },
    });
  });

  test("unknown strategies return clear tool errors", async () => {
    const handlers = createDebugSessionToolHandlers({
      manager: createManager(),
      strategies: { fake: createStrategy() },
    });

    const result = await handlers.start_session({
      strategyId: "missing",
      config: {},
    });

    expect(result).toMatchObject({
      isError: true,
      structuredContent: {
        error: "Unknown debug launch strategy: missing",
      },
    });
  });
});

describe("registerDebugSessionTools", () => {
  test("registers the session MCP tool names", () => {
    const registered: string[] = [];
    const server = {
      registerTool(name: string) {
        registered.push(name);
      },
    };

    registerDebugSessionTools(
      server,
      {} as ReturnType<typeof createDebugSessionToolHandlers>,
    );

    expect(registered).toEqual([
      "list_launch_strategies",
      "get_launch_config_schema",
      "start_session",
      "stop_session",
      "list_debug_sessions",
      "get_debug_snapshot",
    ]);
  });
});
