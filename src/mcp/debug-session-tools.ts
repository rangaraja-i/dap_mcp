import type {
  CallToolResult,
  ToolAnnotations,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type {
  DebugSessionManager,
  DebugSessionSnapshot,
  LaunchStrategy,
  LaunchStrategyRegistry,
} from "../debug/session-manager.js";

export interface CreateDebugSessionToolHandlersOptions {
  manager: DebugSessionManager;
  strategies: LaunchStrategyRegistry;
}

export interface StartSessionInput {
  strategyId: string;
  config?: unknown;
  detail?: "compact" | "full";
}

export interface StrategyIdInput {
  strategyId: string;
}

export interface SessionIdInput {
  sessionId: string;
}

export interface GetDebugSnapshotInput extends SessionIdInput {
  detail?: "compact" | "full";
}

interface LaunchStrategySummary {
  id: string;
  title: string;
  description: string;
  configFormat: "json";
  configSchemaTool: "get_launch_config_schema";
}

export interface DebugSessionToolHandlers {
  list_launch_strategies(): Promise<CallToolResult>;
  get_launch_config_schema(input: StrategyIdInput): Promise<CallToolResult>;
  start_session(input: StartSessionInput): Promise<CallToolResult>;
  stop_session(input: SessionIdInput): Promise<CallToolResult>;
  list_debug_sessions(): Promise<CallToolResult>;
  get_debug_snapshot(input: GetDebugSnapshotInput): Promise<CallToolResult>;
}

export interface McpToolRegistrar {
  registerTool(
    name: string,
    config: {
      title?: string;
      description?: string;
      inputSchema?: any;
      annotations?: ToolAnnotations;
    },
    cb: (args: any, extra?: unknown) => Promise<CallToolResult>,
  ): unknown;
}

const sessionIdSchema = z
  .string()
  .describe("Debug session id returned by start_session.");
const strategyIdSchema = z
  .string()
  .describe("Launch strategy id returned by list_launch_strategies.");
const launchConfigSchema = z
  .record(z.unknown())
  .describe(
    "JSON object matching the selected strategy schema returned by get_launch_config_schema.",
  );

const readOnlyAnnotations: ToolAnnotations = {
  readOnlyHint: true,
  openWorldHint: false,
};

export function createDebugSessionToolHandlers(
  options: CreateDebugSessionToolHandlersOptions,
): DebugSessionToolHandlers {
  return {
    async list_launch_strategies() {
      return toolSuccess({
        strategies: Object.values(options.strategies)
          .map(toStrategyDescriptor)
          .sort((left, right) => left.id.localeCompare(right.id)),
      });
    },

    async get_launch_config_schema(input) {
      const strategy = options.strategies[input.strategyId];
      if (!strategy) {
        return toolError(`Unknown debug launch strategy: ${input.strategyId}`);
      }

      return toolSuccess(toStrategyConfigSchema(strategy));
    },

    async start_session(input) {
      const strategy = options.strategies[input.strategyId];
      if (!strategy) {
        return toolError(`Unknown debug launch strategy: ${input.strategyId}`);
      }

      try {
        const config = strategy.validateConfig(readConfig(input));
        const session = await options.manager.startSession(strategy, config);
        return toolSuccess(
          input.detail === "full"
            ? { session }
            : compactStartedSession(session),
        );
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

      return toolSuccess(
        input.detail === "full" ? { session } : compactDebugSnapshot(session),
      );
    },
  };
}

// Registers session tools while keeping handlers directly testable.
export function registerDebugSessionTools(
  server: McpToolRegistrar,
  handlers: DebugSessionToolHandlers,
): void {
  server.registerTool(
    "list_launch_strategies",
    {
      title: "List Launch Strategies",
      description:
        "List supported debug launch strategies. Use get_launch_config_schema to inspect the selected strategy's JSON config contract.",
      annotations: readOnlyAnnotations,
    },
    async () => handlers.list_launch_strategies(),
  );
  server.registerTool(
    "get_launch_config_schema",
    {
      title: "Get Launch Config Schema",
      description:
        "Return the JSON config schema, examples, and prerequisites for one launch strategy. Call this before start_session.",
      inputSchema: {
        strategyId: strategyIdSchema,
      },
      annotations: readOnlyAnnotations,
    },
    handlers.get_launch_config_schema,
  );
  server.registerTool(
    "start_session",
    {
      title: "Start Debug Session",
      description:
        "Start a debug session using a launch strategy and JSON object config. Returns compact session state by default; use detail=full for the full session snapshot.",
      inputSchema: {
        strategyId: strategyIdSchema,
        config: launchConfigSchema.optional(),
        detail: z
          .enum(["compact", "full"])
          .optional()
          .describe(
            "Output detail level. Defaults to compact; full returns the complete session snapshot.",
          ),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    handlers.start_session,
  );
  server.registerTool(
    "stop_session",
    {
      title: "Stop Debug Session",
      description:
        "Stop a running debug session and clean up adapter/debuggee resources.",
      inputSchema: {
        sessionId: sessionIdSchema,
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    handlers.stop_session,
  );
  server.registerTool(
    "list_debug_sessions",
    {
      title: "List Debug Sessions",
      description: "List known debug sessions and their current states.",
      annotations: readOnlyAnnotations,
    },
    async () => handlers.list_debug_sessions(),
  );
  server.registerTool(
    "get_debug_snapshot",
    {
      title: "Get Debug Snapshot",
      description:
        "Return the current snapshot for a debug session. Defaults to compact session state, paused/running runtime state, and breakpoint counts; use detail=full for the complete session snapshot.",
      inputSchema: {
        sessionId: sessionIdSchema,
        detail: z
          .enum(["compact", "full"])
          .optional()
          .describe(
            "Output detail level. Defaults to compact; full returns the complete session snapshot.",
          ),
      },
      annotations: readOnlyAnnotations,
    },
    handlers.get_debug_snapshot,
  );
}

function readConfig(input: StartSessionInput): unknown {
  return input.config === undefined ? {} : input.config;
}

function toStrategyDescriptor(strategy: LaunchStrategy<any>): LaunchStrategySummary {
  return {
    id: strategy.id,
    title: strategy.metadata.title,
    description: strategy.metadata.description,
    configFormat: "json",
    configSchemaTool: "get_launch_config_schema",
  };
}

function toStrategyConfigSchema(strategy: LaunchStrategy<any>): Record<string, unknown> {
  const schema: Record<string, unknown> = {
    strategyId: strategy.id,
    configFormat: "json",
    schema: strategy.metadata.configSchema,
    requiredConfig: strategy.metadata.requiredConfig,
    optionalConfig: strategy.metadata.optionalConfig,
    examples: strategy.metadata.examples,
  };

  if (strategy.metadata.prerequisites) {
    schema.prerequisites = strategy.metadata.prerequisites;
  }

  return schema;
}

function compactStartedSession(
  session: DebugSessionSnapshot,
): Record<string, unknown> {
  return omitUndefined({
    sessionId: session.id,
    strategyId: session.strategyId,
    state: session.state,
    workspaceRoot: session.workspaceRoot,
  });
}

function compactDebugSnapshot(
  session: DebugSessionSnapshot,
): Record<string, unknown> {
  return omitUndefined({
    ...compactStartedSession(session),
    failureReason: session.failureReason,
    executionState: session.runtime?.executionState,
    activeThreadId: session.runtime?.activeThreadId,
    pauseReason: session.runtime?.pauseReason,
    hitBreakpointIds: session.runtime?.hitBreakpointIds,
    exception: session.runtime?.exception,
    breakpoints: breakpointSummary(session),
  });
}

function breakpointSummary(
  session: DebugSessionSnapshot,
): Record<string, number> | undefined {
  if (session.breakpoints === undefined) {
    return undefined;
  }

  let total = 0;
  let verified = 0;
  for (const source of session.breakpoints) {
    for (const breakpoint of source.breakpoints) {
      total += 1;
      if (breakpoint.verified === true) {
        verified += 1;
      }
    }
  }

  return {
    sources: session.breakpoints.length,
    total,
    verified,
    unverified: total - verified,
  };
}

function omitUndefined(
  input: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined),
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
