import type { DebugProtocol } from "@vscode/debugprotocol";
import { describe, expect, test } from "vitest";
import type { DapExit } from "../../src/dap/client.js";
import {
  createSpringBootLaunchStrategy,
  SpringBootLaunchConfigError,
  type DapRequestClient,
  type JdtlsDebugServer,
  type JdtlsDebugServerOptions,
  type TcpDebugAdapterFactoryOptions,
} from "../../src/strategies/spring-boot.js";

const testAdapterConfig = {
  jdtlsCommand: "/opt/jdtls/bin/jdtls",
  javaExecutable: "/opt/jdk-21/bin/java",
  javaDebugBundlePath: "/opt/java-debug/plugin.jar",
  debugServerHost: "127.0.0.1",
};

class FakeDapClient implements DapRequestClient {
  readonly requests: Array<{ command: string; args: unknown }> = [];
  disposeCount = 0;
  private readonly eventListeners = new Set<(event: DebugProtocol.Event) => void>();
  private readonly exitListeners = new Set<(exit: DapExit) => void>();

  async sendRequest<TArgs = unknown, TBody = unknown>(
    command: string,
    args?: TArgs,
  ): Promise<{ body?: TBody }> {
    this.requests.push({ command, args });
    if (command === "launch") {
      this.emitEvent({ seq: 1, type: "event", event: "initialized" });
    }

    return { body: {} as TBody };
  }

  onEvent(listener: (event: DebugProtocol.Event) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  onExit(listener: (exit: DapExit) => void): () => void {
    this.exitListeners.add(listener);
    return () => this.exitListeners.delete(listener);
  }

  async dispose(): Promise<void> {
    this.disposeCount += 1;
  }

  protected emitEvent(event: DebugProtocol.Event): void {
    for (const listener of this.eventListeners) {
      listener(event);
    }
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

class ConfigurationDoneGatedDapClient extends FakeDapClient {
  private launchResponse:
    | {
        resolve: (response: { body?: unknown }) => void;
        reject: (error: Error) => void;
      }
    | undefined;

  override async sendRequest<TArgs = unknown, TBody = unknown>(
    command: string,
    args?: TArgs,
  ): Promise<{ body?: TBody }> {
    this.requests.push({ command, args });
    if (command === "launch") {
      this.emitEvent({ seq: 1, type: "event", event: "initialized" });
      return new Promise((resolve, reject) => {
        this.launchResponse = {
          resolve: resolve as (response: { body?: unknown }) => void,
          reject,
        };
      });
    }

    if (command === "configurationDone") {
      this.launchResponse?.resolve({ body: {} });
    }

    return { body: {} as TBody };
  }
}

function createStrategyHarness() {
  const startedDebugServers: JdtlsDebugServerOptions[] = [];
  const connectedAdapters: TcpDebugAdapterFactoryOptions[] = [];
  const disposedDebugServers: JdtlsDebugServer[] = [];
  const client = new FakeDapClient();
  const strategy = createSpringBootLaunchStrategy({
    adapterConfig: testAdapterConfig,
    startDebugServer: async (options) => {
      startedDebugServers.push(options);
      return {
        port: 4711,
        modulePaths: ["/workspace/app/target/modules"],
        classPaths: ["/workspace/app/target/classes", "/workspace/app/dependency.jar"],
        dispose: async () => {
          disposedDebugServers.push({
            port: 4711,
            modulePaths: [],
            classPaths: [],
            dispose: async () => undefined,
          });
        },
      };
    },
    createAdapter: async (options) => {
      connectedAdapters.push(options);
      return client;
    },
  });

  return {
    strategy,
    client,
    startedDebugServers,
    connectedAdapters,
    disposedDebugServers,
  };
}

describe("spring-boot launch strategy", () => {
  test("exposes a discoverable launch contract for AI clients", () => {
    const { strategy } = createStrategyHarness();

    expect(strategy.metadata).toMatchObject({
      title: "Spring Boot",
      description: expect.stringContaining("JDT LS"),
      requiredConfig: ["cwd", "mainClass"],
      optionalConfig: [
        "projectName",
        "args",
        "vmArgs",
        "env",
      ],
      configSchema: {
        type: "object",
        required: ["cwd", "mainClass"],
      },
      prerequisites: [
        "JDT LS is installed under AI_EDITOR_HOME or AI_EDITOR_JDTLS_COMMAND overrides its location.",
        "Java is available on PATH or AI_EDITOR_JAVA_EXECUTABLE overrides its location.",
        "The Microsoft Java debug bundle is installed under AI_EDITOR_HOME or AI_EDITOR_JAVA_DEBUG_BUNDLE_PATH overrides its location.",
        "The Spring Boot project builds and runs locally.",
      ],
    });
    expect(strategy.metadata.examples[0]).toMatchObject({
      name: "Launch a Spring Boot app",
      config: {
        cwd: "/absolute/path/to/spring-boot-project",
        mainClass: "com.example.Application",
      },
    });
  });

  test("validates launch config without starting an adapter", () => {
    const { strategy, startedDebugServers } = createStrategyHarness();

    strategy.validateConfig({
      cwd: "/workspace/app",
      mainClass: "com.example.Application",
    });

    expect(startedDebugServers).toHaveLength(0);
  });

  test("rejects user-provided adapter config before starting jdtls", async () => {
    const { strategy, startedDebugServers } = createStrategyHarness();

    await expect(
      strategy.start(
        {
          adapter: { command: "" },
          cwd: "/workspace/app",
          mainClass: "com.example.Application",
        } as never,
        { sessionId: "debug-session-1" },
      ),
    ).rejects.toThrow(SpringBootLaunchConfigError);
    expect(startedDebugServers).toHaveLength(0);
  });

  test("rejects missing workspace before starting an adapter", async () => {
    const { strategy, startedDebugServers } = createStrategyHarness();

    await expect(
      strategy.start(
        {
          cwd: "",
          mainClass: "com.example.Application",
        },
        { sessionId: "debug-session-1" },
      ),
    ).rejects.toThrow("Spring Boot launch config requires cwd");
    expect(startedDebugServers).toHaveLength(0);
  });

  test("rejects missing launch target before starting an adapter", async () => {
    const { strategy, startedDebugServers } = createStrategyHarness();

    await expect(
      strategy.start(
        {
          cwd: "/workspace/app",
          mainClass: " ",
        },
        { sessionId: "debug-session-1" },
      ),
    ).rejects.toThrow("Spring Boot launch config requires mainClass");
    expect(startedDebugServers).toHaveLength(0);
  });

  test("reads managed adapter env only when starting a session", async () => {
    const strategy = createSpringBootLaunchStrategy({
      readAdapterConfig: () => {
        throw new Error("missing managed adapter env");
      },
      startDebugServer: async () => {
        throw new Error("should not start jdtls");
      },
      createAdapter: async () => {
        throw new Error("should not connect adapter");
      },
    });

    expect(strategy.metadata.title).toBe("Spring Boot");

    await expect(
      strategy.start(
        {
          cwd: "/workspace/app",
          mainClass: "com.example.Application",
        },
        { sessionId: "debug-session-1" },
      ),
    ).rejects.toThrow("missing managed adapter env");
  });

  test("starts managed jdtls debug server, connects to DAP, and sends startup requests", async () => {
    const { strategy, client, startedDebugServers, connectedAdapters } =
      createStrategyHarness();

    const launched = await strategy.start(
      {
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
    expect(launched.workspaceRoot).toBe("/workspace/app");
    expect(startedDebugServers).toEqual([
      {
        cwd: "/workspace/app",
        jdtlsCommand: testAdapterConfig.jdtlsCommand,
        javaDebugBundlePath: testAdapterConfig.javaDebugBundlePath,
        javaExecutable: testAdapterConfig.javaExecutable,
        mainClass: "com.example.Application",
        projectName: "demo-api",
      },
    ]);
    expect(connectedAdapters).toEqual([
      {
        host: "127.0.0.1",
        port: 4711,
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
          modulePaths: ["/workspace/app/target/modules"],
          classPaths: ["/workspace/app/target/classes", "/workspace/app/dependency.jar"],
          args: "--server.port=8081",
          vmArgs: "-Dspring.profiles.active=local",
          env: { SPRING_OUTPUT_ANSI_ENABLED: "always" },
        },
      },
      {
        command: "configurationDone",
        args: undefined,
      },
    ]);
  });

  test("sends configurationDone before waiting for launch response", async () => {
    const client = new ConfigurationDoneGatedDapClient();
    const strategy = createSpringBootLaunchStrategy({
      adapterConfig: testAdapterConfig,
      startDebugServer: async () => ({
        port: 4711,
        modulePaths: [],
        classPaths: ["/workspace/app/target/classes"],
        dispose: async () => undefined,
      }),
      createAdapter: async () => client,
    });

    await expect(
      withTimeout(
        strategy.start(
          {
            cwd: "/workspace/app",
            mainClass: "com.example.Application",
          },
          { sessionId: "debug-session-1" },
        ),
        50,
      ),
    ).resolves.toBeDefined();
    expect(client.requests.map((request) => request.command)).toEqual([
      "initialize",
      "launch",
      "configurationDone",
    ]);
  });

  test("disposes the adapter if startup requests fail", async () => {
    const client = new FailingLaunchDapClient();
    let debugServerDisposeCount = 0;
    const strategy = createSpringBootLaunchStrategy({
      adapterConfig: testAdapterConfig,
      startDebugServer: async () => ({
        port: 4711,
        modulePaths: [],
        classPaths: ["/workspace/app/target/classes"],
        dispose: async () => {
          debugServerDisposeCount += 1;
        },
      }),
      createAdapter: async () => client,
    });

    await expect(
      strategy.start(
        {
          cwd: "/workspace/app",
          mainClass: "com.example.Application",
        },
        { sessionId: "debug-session-1" },
      ),
    ).rejects.toThrow("launch failed");

    expect(client.disposeCount).toBe(1);
    expect(debugServerDisposeCount).toBe(1);
  });
});

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error(`timed out after ${timeoutMs}ms`)),
      timeoutMs,
    );
    promise.then(
      (value) => {
        clearTimeout(timeout);
        resolve(value);
      },
      (error) => {
        clearTimeout(timeout);
        reject(error);
      },
    );
  });
}
