import { describe, expect, test } from "vitest";
import { readFile } from "node:fs/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  LoggingMessageNotificationSchema,
  type JSONRPCMessage,
} from "@modelcontextprotocol/sdk/types.js";
import type { DapExit } from "../src/dap/client.js";
import type { DebugProtocol } from "@vscode/debugprotocol";
import { DebugSessionManager } from "../src/debug/session-manager.js";
import type {
  DebugAdapterConnection,
  LaunchStrategy,
} from "../src/debug/session-manager.js";
import {
  type AiEditorServices,
  createAiEditorMcpServer,
  createAiEditorServices,
  registerAiEditorTools,
  startAiEditorMcpServer,
} from "../src/server.js";

class FakeTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;

  async start(): Promise<void> {}

  async send(_message: JSONRPCMessage): Promise<void> {}

  async close(): Promise<void> {
    this.onclose?.();
  }

  closeFromClient(): void {
    this.onclose?.();
  }
}

class FakeAdapter implements DebugAdapterConnection {
  disposeCount = 0;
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

  async dispose(): Promise<void> {
    this.disposeCount += 1;
  }

  emitEvent(event: DebugProtocol.Event): void {
    for (const listener of this.eventListeners) {
      listener(event);
    }
  }
}

function createRuntimeServices(adapter: FakeAdapter): AiEditorServices {
  const strategy: LaunchStrategy = {
    id: "fake",
    metadata: {
      title: "Fake",
      description: "Fake strategy",
      requiredConfig: [],
      optionalConfig: [],
      configSchema: { type: "object" },
      examples: [],
    },
    validateConfig(config: unknown): unknown {
      return config;
    },
    async start() {
      return { adapter };
    },
  };

  return {
    manager: new DebugSessionManager({
      createId: () => "session-1",
    }),
    strategies: { fake: strategy },
  };
}

describe("AI editor MCP server wiring", () => {
  test("registers session and runtime debug tools", () => {
    const registered: string[] = [];
    const server = {
      registerTool(name: string) {
        registered.push(name);
      },
    };

    registerAiEditorTools(server, createAiEditorServices());

    expect(registered).toEqual([
      "list_launch_strategies",
      "get_launch_config_schema",
      "start_session",
      "stop_session",
      "list_debug_sessions",
      "get_debug_snapshot",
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

  test("package start script launches the compiled MCP entrypoint", async () => {
    const packageJson = JSON.parse(await readFile("package.json", "utf8"));

    expect(packageJson.scripts).toMatchObject({
      compile: "tsc -p tsconfig.runtime.json",
      start: "npm run compile && node dist/index.js",
    });
  });

  test("transport close stops active debug sessions", async () => {
    const adapter = new FakeAdapter();
    const services = createRuntimeServices(adapter);
    const transport = new FakeTransport();
    const runtime = await startAiEditorMcpServer({ services, transport });

    await services.manager.startSession(services.strategies.fake!, {});
    transport.closeFromClient();
    await runtime.cleanup();

    expect(services.manager.getSession("session-1")).toMatchObject({
      state: "stopped",
    });
    expect(adapter.disposeCount).toBe(1);
  });

  test("server instructions describe the debugging workflow", async () => {
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    const server = createAiEditorMcpServer();
    const client = new Client({ name: "test-client", version: "0.0.0" });

    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);

      expect(client.getInstructions()).not.toContain("validate_launch_config");
      expect(client.getInstructions()).toContain(
        "wait_for_debug_event -> inspect_paused_state",
      );
      expect(client.getInstructions()).toContain("evaluate_at_pause");
      expect(client.getInstructions()).not.toContain("evaluate_expression");
      expect(client.getInstructions()).toContain("logging notifications");
      expect(client.getInstructions()).toContain("breakpoints[].verified");
      expect(client.getInstructions()).toContain("array pagination");
      expect(client.getInstructions()).toContain(
        "without asking the user for conversational approval",
      );
      expect(client.getInstructions()).toContain("observed evidence");
    } finally {
      await client.close().catch(() => undefined);
      await server.close().catch(() => undefined);
    }
  });

  test("server exposes guidance prompts and resources", async () => {
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    const server = createAiEditorMcpServer();
    const client = new Client({ name: "test-client", version: "0.0.0" });

    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);

      const prompts = await client.listPrompts();
      const resources = await client.listResources();
      const prompt = await client.getPrompt({
        name: "diagnose_breakpoint_not_hit",
        arguments: {
          sessionId: "debug-session-1",
          sourcePath: "src/main/java/App.java",
        },
      });
      const workflow = await client.readResource({
        uri: "debug://docs/workflow",
      });

      expect(prompts.prompts.map((item) => item.name)).toEqual([
        "debug_spring_boot_request",
        "inspect_paused_session",
        "diagnose_breakpoint_not_hit",
      ]);
      expect(resources.resources.map((item) => item.uri)).toEqual([
        "debug://docs/workflow",
        "debug://docs/breakpoints",
        "debug://docs/spring-boot",
        "debug://sessions",
      ]);
      expect(prompt.messages[0]?.content).toMatchObject({
        type: "text",
        text: expect.stringContaining("list_breakpoints"),
      });
      expect(workflow.contents[0]).toMatchObject({
        uri: "debug://docs/workflow",
        text: expect.stringContaining("wait_for_debug_event"),
      });
    } finally {
      await client.close().catch(() => undefined);
      await server.close().catch(() => undefined);
    }
  });

  test("server emits logging notifications for debug events", async () => {
    const adapter = new FakeAdapter();
    const services = createRuntimeServices(adapter);
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    const runtime = await startAiEditorMcpServer({
      services,
      transport: serverTransport,
    });
    const client = new Client({ name: "test-client", version: "0.0.0" });

    const notification = new Promise((resolve) => {
      client.setNotificationHandler(
        LoggingMessageNotificationSchema,
        (message) => resolve(message.params),
      );
    });

    try {
      await client.connect(clientTransport);
      await services.manager.startSession(services.strategies.fake!, {});
      adapter.emitEvent({
        seq: 1,
        type: "event",
        event: "stopped",
        body: {
          reason: "breakpoint",
          threadId: 3,
        },
      } satisfies DebugProtocol.StoppedEvent);

      await expect(notification).resolves.toEqual({
        level: "info",
        logger: "ai-editor.debug",
        data: {
          type: "debug_event",
          sessionId: "session-1",
          event: {
            id: 1,
            event: "stopped",
            body: {
              reason: "breakpoint",
              threadId: 3,
            },
            timestamp: expect.any(Number),
          },
        },
      });
    } finally {
      await client.close().catch(() => undefined);
      await runtime.close().catch(() => undefined);
    }
  });
});
