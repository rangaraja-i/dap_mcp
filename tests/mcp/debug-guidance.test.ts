import { describe, expect, test } from "vitest";
import type { DapExit } from "../../src/dap/client.js";
import type {
  DebugAdapterConnection,
  LaunchStrategy,
} from "../../src/debug/session-manager.js";
import { DebugSessionManager } from "../../src/debug/session-manager.js";
import {
  registerDebugGuidancePrompts,
  registerDebugGuidanceResources,
} from "../../src/mcp/debug-guidance.js";

class FakeAdapter implements DebugAdapterConnection {
  private readonly exitListeners = new Set<(exit: DapExit) => void>();

  onExit(listener: (exit: DapExit) => void): () => void {
    this.exitListeners.add(listener);
    return () => this.exitListeners.delete(listener);
  }

  async dispose(): Promise<void> {}
}

function createStrategy(): LaunchStrategy {
  return {
    id: "fake",
    metadata: {
      title: "Fake Strategy",
      description: "Fake strategy for guidance resource tests.",
      requiredConfig: [],
      optionalConfig: [],
      configSchema: { type: "object" },
      examples: [],
    },
    validateConfig(config: unknown): unknown {
      return config;
    },
    async start() {
      return { adapter: new FakeAdapter(), workspaceRoot: "/workspace/app" };
    },
  };
}

function createManager(): DebugSessionManager {
  let nextId = 1;
  return new DebugSessionManager({
    createId: () => `session-${nextId++}`,
    now: () => 123,
  });
}

describe("debug guidance prompts", () => {
  test("registers AI workflow prompts with actionable descriptions", async () => {
    const registered: Array<{
      name: string;
      config: any;
      callback: (args: any) => unknown;
    }> = [];
    const server = {
      registerPrompt(name: string, config: any, callback: (args: any) => unknown) {
        registered.push({ name, config, callback });
      },
    };

    registerDebugGuidancePrompts(server);

    expect(registered.map((prompt) => prompt.name)).toEqual([
      "debug_spring_boot_request",
      "inspect_paused_session",
      "diagnose_breakpoint_not_hit",
    ]);
    expect(registered[0]?.config).toMatchObject({
      title: "Debug Spring Boot Request",
      description: expect.stringContaining("start a Spring Boot debug session"),
    });
    expect(registered[0]?.config.argsSchema.endpoint.description).toContain(
      "HTTP endpoint",
    );

    const prompt = await registered[0]?.callback({
      endpoint: "POST /auth/login",
      sourcePath: "src/main/java/com/example/AuthController.java",
    });

    expect(prompt).toMatchObject({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: expect.stringContaining("set_breakpoints"),
          },
        },
      ],
    });
    expect(JSON.stringify(prompt)).toContain("POST /auth/login");
    expect(JSON.stringify(prompt)).toContain("src/main/java/com/example/AuthController.java");
    expect(JSON.stringify(prompt)).toContain("Keep the user informed");

    const inspectPrompt = await registered[1]?.callback({
      sessionId: "session-1",
    });
    expect(JSON.stringify(inspectPrompt)).toContain("array pagination");
    expect(JSON.stringify(inspectPrompt)).toContain("evaluate_at_pause");
    expect(JSON.stringify(inspectPrompt)).not.toContain("evaluate_expression");
  });
});

describe("debug guidance resources", () => {
  test("registers read-only debugger docs and session state resources", async () => {
    const manager = createManager();
    await manager.startSession(createStrategy(), {});
    const registered: Array<{
      name: string;
      uri: string;
      config: any;
      callback: (uri: URL) => unknown;
    }> = [];
    const server = {
      registerResource(
        name: string,
        uri: string,
        config: any,
        callback: (uri: URL) => unknown,
      ) {
        registered.push({ name, uri, config, callback });
      },
    };

    registerDebugGuidanceResources(server, { manager });

    expect(registered.map((resource) => resource.uri)).toEqual([
      "debug://docs/workflow",
      "debug://docs/breakpoints",
      "debug://docs/spring-boot",
      "debug://sessions",
    ]);
    expect(registered[0]?.config).toMatchObject({
      title: "Debugger Workflow",
      mimeType: "text/markdown",
    });

    const workflow = await registered[0]?.callback(new URL("debug://docs/workflow"));
    const springBoot = await registered[2]?.callback(
      new URL("debug://docs/spring-boot"),
    );
    const sessions = await registered[3]?.callback(new URL("debug://sessions"));

    expect(workflow).toMatchObject({
      contents: [
        {
          uri: "debug://docs/workflow",
          mimeType: "text/markdown",
          text: expect.stringContaining("wait_for_debug_event"),
        },
      ],
    });
    expect(JSON.stringify(workflow)).toContain("array pagination");
    expect(JSON.stringify(workflow)).toContain("notifications/message");
    expect(JSON.stringify(workflow)).toContain("side-effect-free");
    expect(JSON.stringify(workflow)).toContain("Keep the user informed");
    expect(JSON.stringify(springBoot)).toContain("javaVersion");
    expect(JSON.stringify(springBoot)).toContain("Java 21+");
    expect(JSON.stringify(springBoot)).toContain("javaVersion: 14");
    expect(JSON.stringify(springBoot)).toContain("SDKMAN");
    expect(sessions).toMatchObject({
      contents: [
        {
          uri: "debug://sessions",
          mimeType: "application/json",
          text: expect.stringContaining('"id": "session-1"'),
        },
      ],
    });
  });
});
