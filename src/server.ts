import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  DebugSessionManager,
  type LaunchStrategyRegistry,
} from "./debug/session-manager.js";
import {
  createDebugRuntimeToolHandlers,
  registerDebugRuntimeTools,
} from "./mcp/debug-runtime-tools.js";
import {
  registerDebugGuidancePrompts,
  registerDebugGuidanceResources,
  type McpPromptRegistrar,
  type McpResourceRegistrar,
} from "./mcp/debug-guidance.js";
import {
  createDebugSessionToolHandlers,
  registerDebugSessionTools,
  type McpToolRegistrar,
} from "./mcp/debug-session-tools.js";
import { springBootLaunchStrategy } from "./strategies/spring-boot.js";

export const aiEditorMcpInstructions = [
  "Interaction behavior:",
  "Proceed through routine debugging operations without asking the user for conversational approval at every step. Respect approvals enforced by the MCP client.",
  "Keep the user informed of significant actions, the current hypothesis about where the problem is, observed evidence, and changes in direction.",
  "Clearly distinguish hypotheses from confirmed observations and explain the evidence behind conclusions.",
  "Ask the user only when required input, an external action, or a materially ambiguous decision blocks progress.",
  "Debugging workflow:",
  "1. Discover launch options with list_launch_strategies, then inspect the selected JSON config contract with get_launch_config_schema.",
  "2. Start the session with start_session; it validates the selected strategy config before creating a debug session.",
  "3. After start_session, set source breakpoints before triggering the application path. For set_breakpoints, inspect each source's verified flag and breakpoints[].verified; source path keys only confirm path resolution.",
  "4. Prefer wait_for_debug_event -> inspect_paused_state for normal breakpoint-hit inspection; inspect_paused_state returns compact output by default.",
  "5. Debug events are also emitted as MCP logging notifications when the client supports notifications; use wait_for_debug_event as the reliable fallback.",
  "6. Use get_debug_events and get_debug_output for event and adapter output diagnostics.",
  "7. Use get_variables_batch when expanding multiple variablesReference handles.",
  "8. Use evaluate_at_pause for one or more targeted computed values at the active paused frame, but prefer side-effect-free expressions because getters or methods may execute.",
  "9. Treat frameId and variablesReference values as opaque session-local handles discovered from prior responses.",
  "10. Use get_variables_batch start/count only for array pagination; omit them when expanding object references.",
  "11. Use continue, step_over, step_into, and step_out with threadId values from get_threads or get_debug_snapshot.",
  "12. Always call stop_session when done. Server disconnect also stops active sessions.",
].join("\n");

export interface AiEditorServices {
  manager: DebugSessionManager;
  strategies: LaunchStrategyRegistry;
}

export interface AiEditorMcpRuntime {
  server: McpServer;
  services: AiEditorServices;
  cleanup(): Promise<void>;
  close(): Promise<void>;
}

export interface StartAiEditorMcpServerOptions {
  services?: AiEditorServices;
  transport: Transport;
}

export function createAiEditorServices(): AiEditorServices {
  return {
    manager: new DebugSessionManager(),
    strategies: {
      "spring-boot": springBootLaunchStrategy,
    },
  };
}

export function registerAiEditorTools(
  server: McpToolRegistrar,
  services: AiEditorServices,
): void {
  const sessionHandlers = createDebugSessionToolHandlers({
    manager: services.manager,
    strategies: services.strategies,
  });
  const runtimeHandlers = createDebugRuntimeToolHandlers({
    manager: services.manager,
  });

  registerDebugSessionTools(server, sessionHandlers);
  registerDebugRuntimeTools(server, runtimeHandlers);
}

export function registerAiEditorGuidance(
  server: McpPromptRegistrar & McpResourceRegistrar,
  services: AiEditorServices,
): void {
  registerDebugGuidancePrompts(server);
  registerDebugGuidanceResources(server, { manager: services.manager });
}

export function createAiEditorMcpServer(): McpServer {
  const server = createConfiguredMcpServer();
  const services = createAiEditorServices();

  registerAiEditorTools(server, services);
  registerAiEditorGuidance(server, services);
  registerDebugEventNotifications(server, services);
  return server;
}

export async function startAiEditorMcpServer(
  options: StartAiEditorMcpServerOptions,
): Promise<AiEditorMcpRuntime> {
  const services = options.services ?? createAiEditorServices();
  const server = createConfiguredMcpServer();
  let cleanupPromise: Promise<void> | undefined;
  let unsubscribeDebugNotifications: (() => void) | undefined;

  function cleanup(): Promise<void> {
    cleanupPromise ??= services.manager.stopAllSessions().then(() => {
      unsubscribeDebugNotifications?.();
      unsubscribeDebugNotifications = undefined;
    });
    return cleanupPromise;
  }

  const previousOnClose = options.transport.onclose;
  options.transport.onclose = () => {
    previousOnClose?.();
    void cleanup();
  };

  registerAiEditorTools(server, services);
  registerAiEditorGuidance(server, services);
  unsubscribeDebugNotifications = registerDebugEventNotifications(
    server,
    services,
  );
  await server.connect(options.transport);

  return {
    server,
    services,
    cleanup,
    async close() {
      await cleanup();
      await server.close();
    },
  };
}

function registerDebugEventNotifications(
  server: McpServer,
  services: AiEditorServices,
): () => void {
  return services.manager.onDebugEvent((notification) => {
    void server
      .sendLoggingMessage({
        level: "info",
        logger: "ai-editor.debug",
        data: {
          type: "debug_event",
          sessionId: notification.sessionId,
          event: notification.event,
        },
      })
      .catch(() => undefined);
  });
}

function createConfiguredMcpServer(): McpServer {
  return new McpServer(
    {
      name: "ai-editor",
      version: "0.1.0",
    },
    {
      capabilities: {
        logging: {},
      },
      instructions: aiEditorMcpInstructions,
    },
  );
}
