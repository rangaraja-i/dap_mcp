import { describe, expect, test } from "vitest";
import {
  DebugSessionManager,
  type DebugAdapterConnection,
  type LaunchStrategy,
} from "../../src/debug/session-manager.js";
import type { DapExit } from "../../src/dap/client.js";
import type { DebugProtocol } from "@vscode/debugprotocol";

class FakeAdapter implements DebugAdapterConnection {
  disposeCount = 0;
  readonly requests: Array<{
    command: string;
    args: unknown;
    timeoutMs: number | undefined;
  }> = [];
  private readonly exitListeners = new Set<(exit: DapExit) => void>();
  private readonly eventListeners = new Set<(event: DebugProtocol.Event) => void>();

  onExit(listener: (exit: DapExit) => void): () => void {
    this.exitListeners.add(listener);
    return () => this.exitListeners.delete(listener);
  }

  onEvent(listener: (event: DebugProtocol.Event) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  async sendRequest<TArgs = unknown, TBody = unknown>(
    command: string,
    args?: TArgs,
    timeoutMs?: number,
  ): Promise<{ body?: TBody }> {
    this.requests.push({ command, args, timeoutMs });
    return {};
  }

  async dispose(): Promise<void> {
    this.disposeCount += 1;
  }

  emitExit(exit: DapExit): void {
    for (const listener of this.exitListeners) {
      listener(exit);
    }
  }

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
  });
}

function createStrategy<TConfig>(
  start: LaunchStrategy<TConfig>["start"],
): LaunchStrategy<TConfig> {
  return {
    id: "fake",
    metadata: {
      title: "Fake Strategy",
      description: "Fake strategy for session manager tests.",
      requiredConfig: [],
      optionalConfig: [],
      configSchema: { type: "object" },
      examples: [],
    },
    validateConfig(config: unknown): TConfig {
      return config as TConfig;
    },
    start,
  };
}

describe("DebugSessionManager", () => {
  test("starts a session through a launch strategy and marks it active", async () => {
    const manager = createManager();
    const adapter = new FakeAdapter();
    const strategy = createStrategy<{ cwd: string }>(async (config, context) => {
      expect(config).toEqual({ cwd: "/workspace/app" });
      expect(context).toEqual({ sessionId: "session-1" });
      return { adapter };
    });

    const snapshot = await manager.startSession(strategy, { cwd: "/workspace/app" });

    expect(snapshot).toMatchObject({
      id: "session-1",
      strategyId: "fake",
      state: "active",
    });
    expect(manager.getSession("session-1")).toMatchObject({
      id: "session-1",
      state: "active",
    });
    expect(manager.listSessions()).toHaveLength(1);
  });

  test("keeps a failed session snapshot when strategy startup fails", async () => {
    const manager = createManager();
    const strategy = createStrategy(async () => {
      throw new Error("adapter missing");
    });

    await expect(manager.startSession(strategy, {})).rejects.toThrow("adapter missing");

    expect(manager.getSession("session-1")).toMatchObject({
      id: "session-1",
      strategyId: "fake",
      state: "failed",
      failureReason: "adapter missing",
    });
  });

  test("stops an active session and runs cleanup once", async () => {
    const manager = createManager();
    const adapter = new FakeAdapter();
    let cleanupCount = 0;
    const strategy = createStrategy(async () => ({
      adapter,
      cleanup: async () => {
        cleanupCount += 1;
      },
    }));

    await manager.startSession(strategy, {});
    const stopped = await manager.stopSession("session-1");
    const stoppedAgain = await manager.stopSession("session-1");

    expect(stopped.state).toBe("stopped");
    expect(stoppedAgain.state).toBe("stopped");
    expect(adapter.requests).toEqual([
      {
        command: "disconnect",
        args: { terminateDebuggee: true },
        timeoutMs: 2_000,
      },
    ]);
    expect(adapter.disposeCount).toBe(1);
    expect(cleanupCount).toBe(1);
  });

  test("stops all active sessions on server shutdown", async () => {
    const manager = createManager();
    const firstAdapter = new FakeAdapter();
    const secondAdapter = new FakeAdapter();
    let cleanupCount = 0;

    await manager.startSession(
      createStrategy(async () => ({
        adapter: firstAdapter,
        cleanup: () => {
          cleanupCount += 1;
        },
      })),
      {},
    );
    await manager.startSession(
      createStrategy(async () => ({
        adapter: secondAdapter,
        cleanup: () => {
          cleanupCount += 1;
        },
      })),
      {},
    );

    const stopped = await manager.stopAllSessions();
    const stoppedAgain = await manager.stopAllSessions();

    expect(stopped).toEqual([
      expect.objectContaining({ id: "session-1", state: "stopped" }),
      expect.objectContaining({ id: "session-2", state: "stopped" }),
    ]);
    expect(stoppedAgain).toEqual([
      expect.objectContaining({ id: "session-1", state: "stopped" }),
      expect.objectContaining({ id: "session-2", state: "stopped" }),
    ]);
    expect(firstAdapter.disposeCount).toBe(1);
    expect(secondAdapter.disposeCount).toBe(1);
    expect(cleanupCount).toBe(2);
  });

  test("marks an active session failed when the adapter exits", async () => {
    const manager = createManager();
    const adapter = new FakeAdapter();
    const strategy = createStrategy(async () => ({ adapter }));

    await manager.startSession(strategy, {});
    adapter.emitExit({ code: 42, signal: null });

    expect(manager.getSession("session-1")).toMatchObject({
      id: "session-1",
      state: "failed",
      failureReason: "DAP adapter exited with code 42 and signal null",
    });
  });

  test("runs crash cleanup once even if stop is called after failure", async () => {
    const manager = createManager();
    const adapter = new FakeAdapter();
    let cleanupCount = 0;
    const strategy = createStrategy(async () => ({
      adapter,
      cleanup: async () => {
        cleanupCount += 1;
      },
    }));

    await manager.startSession(strategy, {});
    adapter.emitExit({ code: 1, signal: null });
    await manager.stopSession("session-1");

    expect(adapter.disposeCount).toBe(1);
    expect(cleanupCount).toBe(1);
  });

  test("clears stale paused runtime metadata when a session is stopped", async () => {
    const manager = createManager();
    const adapter = new FakeAdapter();
    const strategy = createStrategy(async () => ({ adapter }));

    await manager.startSession(strategy, {});
    adapter.emitEvent({
      seq: 1,
      type: "event",
      event: "stopped",
      body: {
        reason: "breakpoint",
        threadId: 3,
      },
    } satisfies DebugProtocol.StoppedEvent);

    expect(manager.getSession("session-1")).toMatchObject({
      runtime: {
        executionState: "paused",
        activeThreadId: 3,
      },
    });

    const stopped = await manager.stopSession("session-1");

    expect(stopped).toMatchObject({ state: "stopped" });
    expect(stopped).not.toHaveProperty("runtime");
  });
});
