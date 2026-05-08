import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type {
  DebugSessionManager,
  LaunchStrategy,
} from "../debug/session-manager.js";

type StrategyRegistry = Record<string, LaunchStrategy<any>>;

export interface CreateDebugSessionToolHandlersOptions {
  manager: DebugSessionManager;
  strategies: StrategyRegistry;
}

export interface StartSessionInput {
  strategyId: string;
  config?: unknown;
}

export interface SessionIdInput {
  sessionId: string;
}

export interface DebugSessionToolHandlers {
  start_session(input: StartSessionInput): Promise<CallToolResult>;
  stop_session(input: SessionIdInput): Promise<CallToolResult>;
  list_debug_sessions(): Promise<CallToolResult>;
  get_debug_snapshot(input: SessionIdInput): Promise<CallToolResult>;
}

export interface McpToolRegistrar {
  registerTool(
    name: string,
    config: {
      title?: string;
      description?: string;
      inputSchema?: Record<string, unknown>;
    },
    cb: (args: any) => Promise<CallToolResult>,
  ): unknown;
}

export function createDebugSessionToolHandlers(
  options: CreateDebugSessionToolHandlersOptions,
): DebugSessionToolHandlers {
  return {
    async start_session(input) {
      const strategy = options.strategies[input.strategyId];
      if (!strategy) {
        return toolError(`Unknown debug launch strategy: ${input.strategyId}`);
      }

      try {
        const session = await options.manager.startSession(
          strategy,
          input.config ?? {},
        );
        return toolSuccess({ sessionId: session.id, session });
      } catch (error) {
        return toolError(errorMessage(error));
      }
    },

    async stop_session(input) {
      try {
        const session = await options.manager.stopSession(input.sessionId);
        return toolSuccess({ session });
      } catch (error) {
        return toolError(errorMessage(error));
      }
    },

    async list_debug_sessions() {
      return toolSuccess({ sessions: options.manager.listSessions() });
    },

    async get_debug_snapshot(input) {
      const session = options.manager.getSession(input.sessionId);
      if (!session) {
        return toolError(`Debug session not found: ${input.sessionId}`);
      }

      return toolSuccess({ session });
    },
  };
}

// Registers Phase 4 session tools while keeping handlers directly testable.
export function registerDebugSessionTools(
  server: McpToolRegistrar,
  handlers: DebugSessionToolHandlers,
): void {
  server.registerTool(
    "start_session",
    {
      title: "Start Debug Session",
      description: "Start a debug session using a configured launch strategy.",
      inputSchema: {
        strategyId: z.string(),
        config: z.unknown().optional(),
      },
    },
    handlers.start_session,
  );
  server.registerTool(
    "stop_session",
    {
      title: "Stop Debug Session",
      description: "Stop a running debug session.",
      inputSchema: {
        sessionId: z.string(),
      },
    },
    handlers.stop_session,
  );
  server.registerTool(
    "list_debug_sessions",
    {
      title: "List Debug Sessions",
      description: "List known debug sessions and their current states.",
    },
    async () => handlers.list_debug_sessions(),
  );
  server.registerTool(
    "get_debug_snapshot",
    {
      title: "Get Debug Snapshot",
      description: "Return the current snapshot for a debug session.",
      inputSchema: {
        sessionId: z.string(),
      },
    },
    handlers.get_debug_snapshot,
  );
}

function toolSuccess(data: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    structuredContent: data,
  };
}

function toolError(message: string): CallToolResult {
  return {
    isError: true,
    content: [{ type: "text", text: message }],
    structuredContent: { error: message },
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
