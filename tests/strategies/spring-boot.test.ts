import { describe, expect, test } from "vitest";
import type { DapExit } from "../../src/dap/client.js";
import {
  createSpringBootLaunchStrategy,
  SpringBootLaunchConfigError,
  type DapRequestClient,
  type DebugAdapterFactoryOptions,
} from "../../src/strategies/spring-boot.js";

class FakeDapClient implements DapRequestClient {
  readonly requests: Array<{ command: string; args: unknown }> = [];
  disposeCount = 0;
  private readonly exitListeners = new Set<(exit: DapExit) => void>();

  async sendRequest<TArgs = unknown, TBody = unknown>(
    command: string,
    args?: TArgs,
  ): Promise<{ body?: TBody }> {
    this.requests.push({ command, args });
    return { body: {} as TBody };
  }

  onExit(listener: (exit: DapExit) => void): () => void {
    this.exitListeners.add(listener);
    return () => this.exitListeners.delete(listener);
  }

  async dispose(): Promise<void> {
    this.disposeCount += 1;
  }
}

class FailingLaunchDapClient extends FakeDapClient {
  override async sendRequest<TArgs = unknown, TBody = unknown>(
    command: string,
    args?: TArgs,
  ): Promise<{ body?: TBody }> {
    this.requests.push({ command, args });
    if (command === "launch") {
      throw new Error("launch failed");
    }

    return { body: {} as TBody };
  }
}

function createStrategyHarness() {
  const startedAdapters: DebugAdapterFactoryOptions[] = [];
  const client = new FakeDapClient();
  const strategy = createSpringBootLaunchStrategy({
    createAdapter: (options) => {
      startedAdapters.push(options);
      return client;
    },
  });

  return { strategy, client, startedAdapters };
}

describe("spring-boot launch strategy", () => {
  test("rejects missing adapter command before starting an adapter", async () => {
    const { strategy, startedAdapters } = createStrategyHarness();

    await expect(
      strategy.start(
        {
          adapter: { command: "" },
          cwd: "/workspace/app",
          mainClass: "com.example.Application",
        },
        { sessionId: "debug-session-1" },
      ),
    ).rejects.toThrow(SpringBootLaunchConfigError);
    expect(startedAdapters).toHaveLength(0);
  });

  test("rejects missing workspace before starting an adapter", async () => {
    const { strategy, startedAdapters } = createStrategyHarness();

    await expect(
      strategy.start(
        {
          adapter: { command: "java", args: ["-jar", "adapter.jar"] },
          cwd: "",
          mainClass: "com.example.Application",
        },
        { sessionId: "debug-session-1" },
      ),
    ).rejects.toThrow("Spring Boot launch config requires cwd");
    expect(startedAdapters).toHaveLength(0);
  });

  test("rejects missing launch target before starting an adapter", async () => {
    const { strategy, startedAdapters } = createStrategyHarness();

    await expect(
      strategy.start(
        {
          adapter: { command: "java", args: ["-jar", "adapter.jar"] },
          cwd: "/workspace/app",
          mainClass: " ",
        },
        { sessionId: "debug-session-1" },
      ),
    ).rejects.toThrow("Spring Boot launch config requires mainClass");
    expect(startedAdapters).toHaveLength(0);
  });

  test("starts the configured adapter and sends DAP startup requests", async () => {
    const { strategy, client, startedAdapters } = createStrategyHarness();

    const launched = await strategy.start(
      {
        adapter: {
          command: "java",
          args: ["-jar", "/debug-adapters/java-debug.jar"],
          env: { JAVA_HOME: "/jdk" },
        },
        cwd: "/workspace/app",
        mainClass: "com.example.Application",
        projectName: "demo-api",
        args: ["--server.port=8081"],
        vmArgs: ["-Dspring.profiles.active=local"],
        env: { SPRING_OUTPUT_ANSI_ENABLED: "always" },
      },
      { sessionId: "debug-session-1" },
    );

    expect(launched.adapter).toBe(client);
    expect(startedAdapters).toEqual([
      {
        command: "java",
        args: ["-jar", "/debug-adapters/java-debug.jar"],
        cwd: "/workspace/app",
        env: { JAVA_HOME: "/jdk" },
      },
    ]);
    expect(client.requests).toEqual([
      {
        command: "initialize",
        args: expect.objectContaining({
          adapterID: "java",
          clientID: "ai-editor",
          pathFormat: "path",
          linesStartAt1: true,
          columnsStartAt1: true,
        }),
      },
      {
        command: "launch",
        args: {
          type: "java",
          request: "launch",
          name: "Spring Boot: com.example.Application",
          cwd: "/workspace/app",
          mainClass: "com.example.Application",
          projectName: "demo-api",
          args: ["--server.port=8081"],
          vmArgs: ["-Dspring.profiles.active=local"],
          env: { SPRING_OUTPUT_ANSI_ENABLED: "always" },
        },
      },
      {
        command: "configurationDone",
        args: undefined,
      },
    ]);
  });

  test("disposes the adapter if startup requests fail", async () => {
    const client = new FailingLaunchDapClient();
    const strategy = createSpringBootLaunchStrategy({
      createAdapter: () => client,
    });

    await expect(
      strategy.start(
        {
          adapter: { command: "java" },
          cwd: "/workspace/app",
          mainClass: "com.example.Application",
        },
        { sessionId: "debug-session-1" },
      ),
    ).rejects.toThrow("launch failed");

    expect(client.disposeCount).toBe(1);
  });
});
