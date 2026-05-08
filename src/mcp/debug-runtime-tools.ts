import type { DebugProtocol } from "@vscode/debugprotocol";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { DebugSessionManager } from "../debug/session-manager.js";
import type { McpToolRegistrar } from "./debug-session-tools.js";

export interface CreateDebugRuntimeToolHandlersOptions {
  manager: DebugSessionManager;
}

export interface SessionIdInput {
  sessionId: string;
}

export interface ThreadInput extends SessionIdInput {
  threadId: number;
}

export interface SetBreakpointsInput extends SessionIdInput {
  sourcePath: string;
  breakpoints: DebugProtocol.SourceBreakpoint[];
}

export interface RemoveBreakpointsInput extends SessionIdInput {
  sourcePath: string;
}

export interface StackTraceInput extends ThreadInput {
  startFrame?: number;
  levels?: number;
}

export interface ScopesInput extends SessionIdInput {
  frameId: number;
}

export interface VariablesInput extends SessionIdInput {
  variablesReference: number;
  start?: number;
  count?: number;
}

export interface DebugRuntimeToolHandlers {
  set_breakpoints(input: SetBreakpointsInput): Promise<CallToolResult>;
  remove_breakpoints(input: RemoveBreakpointsInput): Promise<CallToolResult>;
  list_breakpoints(input: SessionIdInput): Promise<CallToolResult>;
  continue(input: ThreadInput): Promise<CallToolResult>;
  pause(input: ThreadInput): Promise<CallToolResult>;
  step_over(input: ThreadInput): Promise<CallToolResult>;
  step_into(input: ThreadInput): Promise<CallToolResult>;
  step_out(input: ThreadInput): Promise<CallToolResult>;
  get_threads(input: SessionIdInput): Promise<CallToolResult>;
  get_stack_trace(input: StackTraceInput): Promise<CallToolResult>;
  get_scopes(input: ScopesInput): Promise<CallToolResult>;
  get_variables(input: VariablesInput): Promise<CallToolResult>;
  get_exception_info(input: ThreadInput): Promise<CallToolResult>;
}

export function createDebugRuntimeToolHandlers(
  options: CreateDebugRuntimeToolHandlersOptions,
): DebugRuntimeToolHandlers {
  return {
    async set_breakpoints(input) {
      return runTool(async () => {
        const body = await options.manager.sendAdapterRequest<
          DebugProtocol.SetBreakpointsArguments,
          DebugProtocol.SetBreakpointsResponse["body"]
        >(input.sessionId, "setBreakpoints", {
          source: { path: input.sourcePath },
          breakpoints: input.breakpoints,
        });
        const breakpoints = body?.breakpoints ?? [];
        options.manager.recordBreakpoints(
          input.sessionId,
          input.sourcePath,
          breakpoints,
        );
        return { breakpoints };
      });
    },

    async remove_breakpoints(input) {
      return runTool(async () => {
        await options.manager.sendAdapterRequest<
          DebugProtocol.SetBreakpointsArguments,
          DebugProtocol.SetBreakpointsResponse["body"]
        >(input.sessionId, "setBreakpoints", {
          source: { path: input.sourcePath },
          breakpoints: [],
        });
        options.manager.recordBreakpoints(input.sessionId, input.sourcePath, []);
        return { breakpoints: [] };
      });
    },

    async list_breakpoints(input) {
      return runTool(async () => ({
        breakpoints: options.manager.listBreakpoints(input.sessionId),
      }));
    },

    async continue(input) {
      return sendThreadRequest(options.manager, input, "continue");
    },

    async pause(input) {
      return sendThreadRequest(options.manager, input, "pause");
    },

    async step_over(input) {
      return sendThreadRequest(options.manager, input, "next");
    },

    async step_into(input) {
      return sendThreadRequest(options.manager, input, "stepIn");
    },

    async step_out(input) {
      return sendThreadRequest(options.manager, input, "stepOut");
    },

    async get_threads(input) {
      return runTool(async () => {
        const body = await options.manager.sendAdapterRequest<
          undefined,
          DebugProtocol.ThreadsResponse["body"]
        >(input.sessionId, "threads");
        return body ?? {};
      });
    },

    async get_stack_trace(input) {
      return runTool(async () => {
        const args: DebugProtocol.StackTraceArguments = {
          threadId: input.threadId,
        };
        if (input.startFrame !== undefined) {
          args.startFrame = input.startFrame;
        }
        if (input.levels !== undefined) {
          args.levels = input.levels;
        }

        const body = await options.manager.sendAdapterRequest<
          DebugProtocol.StackTraceArguments,
          DebugProtocol.StackTraceResponse["body"]
        >(input.sessionId, "stackTrace", args);
        return body ?? {};
      });
    },

    async get_scopes(input) {
      return runTool(async () => {
        const body = await options.manager.sendAdapterRequest<
          DebugProtocol.ScopesArguments,
          DebugProtocol.ScopesResponse["body"]
        >(input.sessionId, "scopes", {
          frameId: input.frameId,
        });
        return body ?? {};
      });
    },

    async get_variables(input) {
      return runTool(async () => {
        const args: DebugProtocol.VariablesArguments = {
          variablesReference: input.variablesReference,
        };
        if (input.start !== undefined) {
          args.start = input.start;
        }
        if (input.count !== undefined) {
          args.count = input.count;
        }

        const body = await options.manager.sendAdapterRequest<
          DebugProtocol.VariablesArguments,
          DebugProtocol.VariablesResponse["body"]
        >(input.sessionId, "variables", args);
        return body ?? {};
      });
    },

    async get_exception_info(input) {
      return runTool(async () => {
        const body = await options.manager.sendAdapterRequest<
          DebugProtocol.ExceptionInfoArguments,
          DebugProtocol.ExceptionInfoResponse["body"]
        >(input.sessionId, "exceptionInfo", {
          threadId: input.threadId,
        });
        return body ?? {};
      });
    },
  };
}

export function registerDebugRuntimeTools(
  server: McpToolRegistrar,
  handlers: DebugRuntimeToolHandlers,
): void {
  register(server, "set_breakpoints", handlers.set_breakpoints, {
    sessionId: z.string(),
    sourcePath: z.string(),
    breakpoints: z.array(z.object({ line: z.number() }).passthrough()),
  });
  register(server, "remove_breakpoints", handlers.remove_breakpoints, {
    sessionId: z.string(),
    sourcePath: z.string(),
  });
  register(server, "list_breakpoints", handlers.list_breakpoints, {
    sessionId: z.string(),
  });
  register(server, "continue", handlers.continue, threadSchema);
  register(server, "pause", handlers.pause, threadSchema);
  register(server, "step_over", handlers.step_over, threadSchema);
  register(server, "step_into", handlers.step_into, threadSchema);
  register(server, "step_out", handlers.step_out, threadSchema);
  register(server, "get_threads", handlers.get_threads, { sessionId: z.string() });
  register(server, "get_stack_trace", handlers.get_stack_trace, {
    sessionId: z.string(),
    threadId: z.number(),
    startFrame: z.number().optional(),
    levels: z.number().optional(),
  });
  register(server, "get_scopes", handlers.get_scopes, {
    sessionId: z.string(),
    frameId: z.number(),
  });
  register(server, "get_variables", handlers.get_variables, {
    sessionId: z.string(),
    variablesReference: z.number(),
    start: z.number().optional(),
    count: z.number().optional(),
  });
  register(server, "get_exception_info", handlers.get_exception_info, threadSchema);
}

const threadSchema = {
  sessionId: z.string(),
  threadId: z.number(),
};

function register<TInput>(
  server: McpToolRegistrar,
  name: keyof DebugRuntimeToolHandlers & string,
  handler: (input: TInput) => Promise<CallToolResult>,
  inputSchema: Record<string, unknown>,
): void {
  server.registerTool(
    name,
    {
      title: name,
      description: `Run debugger operation ${name}.`,
      inputSchema,
    },
    handler,
  );
}

function sendThreadRequest(
  manager: DebugSessionManager,
  input: ThreadInput,
  command: string,
): Promise<CallToolResult> {
  return runTool(async () => {
    const body = await manager.sendAdapterRequest<
      DebugProtocol.ContinueArguments,
      Record<string, unknown>
    >(input.sessionId, command, {
      threadId: input.threadId,
    });
    return body ?? {};
  });
}

async function runTool(
  operation: () => Promise<Record<string, unknown>>,
): Promise<CallToolResult> {
  try {
    return toolSuccess(await operation());
  } catch (error) {
    return toolError(errorMessage(error));
  }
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
