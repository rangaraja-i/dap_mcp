import { describe, expect, test } from "vitest";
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
  private readonly exitListeners = new Set<(exit: DapExit) => void>();

  onExit(listener: (exit: DapExit) => void): () => void {
    this.exitListeners.add(listener);
    return () => this.exitListeners.delete(listener);
  }

  async dispose(): Promise<void> {}
}

function createManager(): DebugSessionManager {
  let nextId = 1;
  return new DebugSessionManager({
    createId: () => `session-${nextId++}`,
    now: () => 123,
  });
}

function createStrategy(): LaunchStrategy<{ cwd: string }> {
  return {
    id: "fake",
    async start() {
      return { adapter: new FakeAdapter() };
    },
  };
}

describe("debug session MCP tool handlers", () => {
  test("start_session returns a session id and initial snapshot", async () => {
    const handlers = createDebugSessionToolHandlers({
      manager: createManager(),
      strategies: { fake: createStrategy() },
    });

    const result = await handlers.start_session({
      strategyId: "fake",
      config: { cwd: "/workspace/app" },
    });

    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({
      sessionId: "session-1",
      session: {
        id: "session-1",
        strategyId: "fake",
        state: "active",
      },
    });
  });

  test("stop_session stops the selected session", async () => {
    const handlers = createDebugSessionToolHandlers({
      manager: createManager(),
      strategies: { fake: createStrategy() },
    });

    await handlers.start_session({ strategyId: "fake", config: {} });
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

    await handlers.start_session({ strategyId: "fake", config: {} });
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

  test("get_debug_snapshot returns current state without extra traversal", async () => {
    const handlers = createDebugSessionToolHandlers({
      manager: createManager(),
      strategies: { fake: createStrategy() },
    });

    await handlers.start_session({ strategyId: "fake", config: {} });
    const result = await handlers.get_debug_snapshot({ sessionId: "session-1" });

    expect(result.structuredContent).toMatchObject({
      session: {
        id: "session-1",
        state: "active",
      },
    });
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
  test("registers the Phase 4 MCP tool names", () => {
    const registered: string[] = [];
    const server = {
      registerTool(name: string) {
        registered.push(name);
      },
    };

    registerDebugSessionTools(server, {} as ReturnType<typeof createDebugSessionToolHandlers>);

    expect(registered).toEqual([
      "start_session",
      "stop_session",
      "list_debug_sessions",
      "get_debug_snapshot",
    ]);
  });
});
