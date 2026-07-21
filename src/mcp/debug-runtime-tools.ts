import type { DebugProtocol } from "@vscode/debugprotocol";
import type {
  CallToolResult,
  ToolAnnotations,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type {
  DebugEventFilter,
  DebugEventRecord,
  DebugOutputFilter,
  DebugSessionManager,
  DebugSessionSnapshot,
  WaitForDebugEventOptions,
} from "../debug/session-manager.js";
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

export interface SourceBreakpointsInput {
  sourcePath: string;
  breakpoints: DebugProtocol.SourceBreakpoint[];
}

export interface SetBreakpointsInput extends SessionIdInput {
  sources: SourceBreakpointsInput[];
  detail?: "compact" | "full";
}

export interface StackTraceInput extends ThreadInput {
  startFrame?: number;
  levels?: number;
}

export interface ScopesInput extends SessionIdInput {
  frameId: number;
}

export interface VariableReferenceInput {
  variablesReference: number;
  start?: number;
  count?: number;
}

export interface DebugEventsInput extends SessionIdInput, DebugEventFilter {}

export interface DebugOutputInput extends SessionIdInput, DebugOutputFilter {}

export interface WaitForDebugEventInput extends SessionIdInput {
  eventTypes?: string[];
  afterEventId?: number;
  timeoutMs?: number;
  detail?: "compact" | "full";
}

export interface VariablesBatchInput extends SessionIdInput {
  references: VariableReferenceInput[];
  detail?: "compact" | "full";
}

export interface InspectPausedStateInput extends SessionIdInput {
  threadId?: number;
  frameIndex?: number;
  stackLevels?: number;
  maxVariablesPerScope?: number;
  expandDepth?: number;
  detail?: "compact" | "full";
}

export interface EvaluateAtPauseInput extends SessionIdInput {
  expressions: string[];
  frameId?: number;
  context?: DebugProtocol.EvaluateArguments["context"];
}

export interface DebugRuntimeToolHandlers {
  set_breakpoints(input: SetBreakpointsInput): Promise<CallToolResult>;
  list_breakpoints(input: SessionIdInput): Promise<CallToolResult>;
  get_debug_events(input: DebugEventsInput): Promise<CallToolResult>;
  get_debug_output(input: DebugOutputInput): Promise<CallToolResult>;
  wait_for_debug_event(input: WaitForDebugEventInput): Promise<CallToolResult>;
  continue(input: ThreadInput): Promise<CallToolResult>;
  pause(input: ThreadInput): Promise<CallToolResult>;
  step_over(input: ThreadInput): Promise<CallToolResult>;
  step_into(input: ThreadInput): Promise<CallToolResult>;
  step_out(input: ThreadInput): Promise<CallToolResult>;
  get_threads(input: SessionIdInput): Promise<CallToolResult>;
  get_stack_trace(input: StackTraceInput): Promise<CallToolResult>;
  get_scopes(input: ScopesInput): Promise<CallToolResult>;
  get_variables_batch(input: VariablesBatchInput): Promise<CallToolResult>;
  inspect_paused_state(input: InspectPausedStateInput): Promise<CallToolResult>;
  evaluate_at_pause(input: EvaluateAtPauseInput): Promise<CallToolResult>;
  get_exception_info(input: ThreadInput): Promise<CallToolResult>;
}

type FullSetBreakpointsSource =
  | {
      sourcePath: string;
      breakpoints: DebugProtocol.Breakpoint[];
      verified: boolean;
    }
  | {
      sourcePath: string;
      error: string;
    };

type CompactSetBreakpointsSources = Record<string, Record<string, unknown>>;

export function createDebugRuntimeToolHandlers(
  options: CreateDebugRuntimeToolHandlersOptions,
): DebugRuntimeToolHandlers {
  return {
    async set_breakpoints(input) {
      return runTool(async () => {
        const sources: FullSetBreakpointsSource[] | CompactSetBreakpointsSources =
          input.detail === "full"
            ? []
            : {};

        for (const source of input.sources) {
          const sourcePath = options.manager.resolveSourcePath(
            input.sessionId,
            source.sourcePath,
          );
          try {
            const body = await options.manager.sendAdapterRequest<
              DebugProtocol.SetBreakpointsArguments,
              DebugProtocol.SetBreakpointsResponse["body"]
            >(input.sessionId, "setBreakpoints", {
              source: { path: sourcePath },
              breakpoints: source.breakpoints,
            });
            const breakpoints = body?.breakpoints ?? [];
            options.manager.recordBreakpoints(
              input.sessionId,
              sourcePath,
              breakpoints,
            );
            const verified = breakpointsVerified(source.breakpoints, breakpoints);
            if (Array.isArray(sources)) {
              sources.push({
                sourcePath,
                breakpoints,
                verified,
              });
            } else {
              sources[sourcePath] = {
                requested: requestedBreakpointLines(source.breakpoints),
                breakpoints: breakpoints.map(compactBreakpoint),
                verified,
              };
            }
          } catch (error) {
            if (Array.isArray(sources)) {
              sources.push({
                sourcePath,
                error: errorMessage(error),
              });
            } else {
              sources[sourcePath] = {
                requested: requestedBreakpointLines(source.breakpoints),
                breakpoints: [],
                verified: false,
                error: errorMessage(error),
              };
            }
          }
        }

        return { sources };
      });
    },

    async list_breakpoints(input) {
      return runTool(async () => ({
        breakpoints: options.manager.listBreakpoints(input.sessionId),
      }));
    },

    async get_debug_events(input) {
      return runTool(async () => ({
        events: options.manager.listDebugEvents(input.sessionId, input),
      }));
    },

    async get_debug_output(input) {
      return runTool(async () => ({
        output: options.manager.listDebugOutput(input.sessionId, input),
      }));
    },

    async wait_for_debug_event(input) {
      return runTool(async () => {
        const waitOptions: WaitForDebugEventOptions = {
          timeoutMs: input.timeoutMs ?? 30000,
        };
        if (input.eventTypes !== undefined) {
          waitOptions.eventTypes = input.eventTypes;
        }
        if (input.afterEventId !== undefined) {
          waitOptions.afterEventId = input.afterEventId;
        }

        const event = await options.manager.waitForDebugEvent(
          input.sessionId,
          waitOptions,
        );
        return { event: input.detail === "full" ? event : compactDebugEvent(event) };
      });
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

    async get_variables_batch(input) {
      return runTool(async () => {
        const results = [];
        const references: Record<string, Record<string, unknown>> = {};
        for (const reference of input.references) {
          const args = variablesArguments(reference);
          try {
            const body = await sendVariablesRequest(
              options.manager,
              input.sessionId,
              args,
            );
            const variables = body?.variables ?? [];
            if (input.detail === "full") {
              results.push({
                variablesReference: reference.variablesReference,
                variables,
              });
            } else {
              references[String(reference.variablesReference)] =
                compactVariablesBatchResult(reference, variables);
            }
          } catch (error) {
            const message = variablesErrorMessage(error, args);
            if (input.detail === "full") {
              results.push({
                variablesReference: reference.variablesReference,
                error: message,
              });
            } else {
              references[String(reference.variablesReference)] =
                compactVariablesBatchError(reference, message);
            }
          }
        }

        return input.detail === "full" ? { results } : { references };
      });
    },

    async inspect_paused_state(input) {
      return runTool(async () => {
        const pausedState = await inspectPausedState(options.manager, input);
        return input.detail === "full"
          ? fullPausedState(pausedState)
          : compactPausedState(pausedState);
      });
    },

    async evaluate_at_pause(input) {
      return runTool(async () => {
        const frameId = await resolveEvaluationFrameId(options.manager, input);
        const results = [];
        for (const expression of input.expressions) {
          try {
            const body = await options.manager.sendAdapterRequest<
              DebugProtocol.EvaluateArguments,
              DebugProtocol.EvaluateResponse["body"]
            >(input.sessionId, "evaluate", {
              expression,
              frameId,
              context: input.context ?? "watch",
            });
            results.push(compactEvaluateResult(expression, body));
          } catch (error) {
            results.push({ expression, error: errorMessage(error) });
          }
        }

        return { results };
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
    title: "Set Breakpoints",
    description:
      "Set or replace all breakpoints for multiple source files. Empty breakpoints clears that source. Returns compact per-source verified breakpoint summaries by default; use detail=full for raw DAP breakpoints.",
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      sessionId: sessionIdSchema,
      sources: sourceBreakpointSetsSchema,
      detail: z
        .enum(["compact", "full"])
        .optional()
        .describe(
          "Output detail level. Defaults to compact; full returns raw DAP breakpoint objects.",
        ),
    },
  });
  register(server, "list_breakpoints", handlers.list_breakpoints, {
    title: "List Breakpoints",
    description:
      "List breakpoints recorded for a debug session. Use this after set_breakpoints to inspect current debugger state.",
    annotations: readOnlyAnnotations,
    inputSchema: {
      sessionId: sessionIdSchema,
    },
  });
  register(server, "get_debug_events", handlers.get_debug_events, {
    title: "Get Debug Events",
    description:
      "Return recent DAP event log entries for a debug session. Use afterEventId to page newly captured events.",
    annotations: readOnlyAnnotations,
    inputSchema: eventLogSchema,
  });
  register(server, "get_debug_output", handlers.get_debug_output, {
    title: "Get Debug Output",
    description:
      "Return DAP output events captured for a debug session, such as stdout, stderr, console, or telemetry output when the adapter emits it.",
    annotations: readOnlyAnnotations,
    inputSchema: outputLogSchema,
  });
  register(server, "wait_for_debug_event", handlers.wait_for_debug_event, {
    title: "Wait For Debug Event",
    description:
      "Wait for a matching DAP event without polling snapshots. Returns compact event output by default; use detail=full for the raw event body.",
    annotations: readOnlyAnnotations,
    inputSchema: waitForDebugEventSchema,
  });
  register(server, "continue", handlers.continue, {
    title: "Continue Thread",
    description:
      "Resume execution for a paused thread. Use a threadId from get_threads or get_debug_snapshot.",
    annotations: executionAnnotations,
    inputSchema: threadSchema,
  });
  register(server, "pause", handlers.pause, {
    title: "Pause Thread",
    description:
      "Pause execution for a running thread. Use a threadId from get_threads.",
    annotations: executionAnnotations,
    inputSchema: threadSchema,
  });
  register(server, "step_over", handlers.step_over, {
    title: "Step Over",
    description:
      "Step over the current source line in a paused thread. Use a threadId from get_threads or get_debug_snapshot.",
    annotations: executionAnnotations,
    inputSchema: threadSchema,
  });
  register(server, "step_into", handlers.step_into, {
    title: "Step Into",
    description:
      "Step into the next call in a paused thread. Use a threadId from get_threads or get_debug_snapshot.",
    annotations: executionAnnotations,
    inputSchema: threadSchema,
  });
  register(server, "step_out", handlers.step_out, {
    title: "Step Out",
    description:
      "Step out of the current stack frame in a paused thread. Use a threadId from get_threads or get_debug_snapshot.",
    annotations: executionAnnotations,
    inputSchema: threadSchema,
  });
  register(server, "get_threads", handlers.get_threads, {
    title: "Get Threads",
    description:
      "Return debugger threads for a session. Call after the app pauses when you need a threadId for stack traces or execution controls.",
    annotations: readOnlyAnnotations,
    inputSchema: { sessionId: sessionIdSchema },
  });
  register(server, "get_stack_trace", handlers.get_stack_trace, {
    title: "Get Stack Trace",
    description:
      "Return stack frames for a paused thread. Use the returned frame id with get_scopes.",
    annotations: readOnlyAnnotations,
    inputSchema: {
      sessionId: sessionIdSchema,
      threadId: threadIdSchema,
      startFrame: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe("Optional zero-based stack frame offset."),
      levels: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("Optional maximum number of stack frames to return."),
    },
  });
  register(server, "get_scopes", handlers.get_scopes, {
    title: "Get Scopes",
    description:
      "Return variable scopes for a stack frame. Use a frameId returned by get_stack_trace; scope variablesReference values are inputs for get_variables_batch.",
    annotations: readOnlyAnnotations,
    inputSchema: {
      sessionId: sessionIdSchema,
      frameId: z
        .number()
        .int()
        .describe("Stack frame id returned by get_stack_trace."),
    },
  });
  register(server, "get_variables_batch", handlers.get_variables_batch, {
    title: "Get Variables Batch",
    description:
      "Return variables for one or more opaque variablesReference values in one call. Returns compact reference-keyed output by default; use detail=full for raw DAP variables.",
    annotations: readOnlyAnnotations,
    inputSchema: {
      sessionId: sessionIdSchema,
      references: z
        .array(variablesReferenceSchema)
        .min(1)
        .describe("One or more variablesReference requests to fetch."),
      detail: z
        .enum(["compact", "full"])
        .optional()
        .describe(
          "Output detail level. Defaults to compact; full returns raw DAP variable objects.",
        ),
    },
  });
  register(server, "inspect_paused_state", handlers.inspect_paused_state, {
    title: "Inspect Paused State",
    description:
      "Inspect the selected paused thread, stack frame, scopes, and local variables in one call. Defaults to compact output; use detail=full only when raw DAP/session detail is needed.",
    annotations: readOnlyAnnotations,
    inputSchema: {
      sessionId: sessionIdSchema,
      threadId: threadIdSchema.optional().describe(
        "Optional DAP thread id. Defaults to the active paused thread, then the first debugger thread.",
      ),
      frameIndex: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe("Zero-based stack frame index to inspect. Defaults to 0."),
      stackLevels: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("Maximum stack frames to request. Defaults to 1."),
      maxVariablesPerScope: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("Maximum variables to request from each scope or child reference."),
      expandDepth: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe(
          "Child variable expansion depth. Use 0 for only scope variables; defaults to 0.",
        ),
      detail: z
        .enum(["compact", "full"])
        .optional()
        .describe(
          "Output detail level. Defaults to compact; full returns the raw snapshot, stack frames, frame, and scopes.",
        ),
    },
  });
  register(server, "evaluate_at_pause", handlers.evaluate_at_pause, {
    title: "Evaluate At Pause",
    description:
      "Evaluate one or more expressions against the active paused frame. Optional frameId can override frame resolution. Expressions may cause side effects if they call getters or methods, so prefer field/property reads.",
    annotations: readOnlyAnnotations,
    inputSchema: evaluateAtPauseSchema,
  });
  register(server, "get_exception_info", handlers.get_exception_info, {
    title: "Get Exception Info",
    description:
      "Return exception details for a thread stopped because of an exception. Use a threadId from get_threads or get_debug_snapshot.",
    annotations: readOnlyAnnotations,
    inputSchema: threadSchema,
  });
}

const sessionIdSchema = z
  .string()
  .describe("Debug session id returned by start_session.");
const sourcePathSchema = z
  .string()
  .describe(
    "Absolute source path, or source path relative to the debug session workspace root.",
  );
const sourceBreakpointsSchema = z
  .array(
    z
      .object({
        line: z.number().int().positive().describe("One-based source line number."),
      })
      .passthrough(),
  )
  .describe(
    "Breakpoints for this source file; set_breakpoints replaces all breakpoints for the sourcePath. Extra DAP fields such as condition, hitCondition, and logMessage are passed through.",
  );
const sourceBreakpointSetsSchema = z
  .array(
    z.object({
      sourcePath: sourcePathSchema,
      breakpoints: sourceBreakpointsSchema,
    }),
  )
  .min(1)
  .describe(
    "Breakpoint sets for one or more source files. Each source replaces all breakpoints for that file; an empty breakpoints array clears that file.",
  );
const threadIdSchema = z
  .number()
  .int()
  .describe("DAP thread id discovered from get_threads or get_debug_snapshot.");
const threadSchema = {
  sessionId: sessionIdSchema,
  threadId: threadIdSchema,
};
const eventFilterSchema = {
  eventTypes: z
    .array(z.string())
    .optional()
    .describe("Optional DAP event names to include, such as stopped or output."),
  afterEventId: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe("Only include events with an id greater than this value."),
  limit: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Maximum number of newest matching events to return."),
};
const eventLogSchema = {
  sessionId: sessionIdSchema,
  ...eventFilterSchema,
};
const outputLogSchema = {
  sessionId: sessionIdSchema,
  categories: z
    .array(z.string())
    .optional()
    .describe("Optional output categories to include, such as stdout or stderr."),
  afterEventId: eventFilterSchema.afterEventId,
  limit: eventFilterSchema.limit,
};
const waitForDebugEventSchema = {
  sessionId: sessionIdSchema,
  eventTypes: eventFilterSchema.eventTypes,
  afterEventId: eventFilterSchema.afterEventId,
  timeoutMs: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Maximum wait in milliseconds. Defaults to 30000."),
  detail: z
    .enum(["compact", "full"])
    .optional()
    .describe(
      "Output detail level. Defaults to compact; full returns the raw event body.",
    ),
};
const evaluateContextSchema = z
  .enum(["watch", "repl", "hover", "clipboard", "variables"])
  .optional()
  .describe("DAP evaluate context. Defaults to watch.");
const evaluateAtPauseSchema = {
  sessionId: sessionIdSchema,
  expressions: z
    .array(z.string().min(1))
    .min(1)
    .describe("one or more expressions to evaluate at the active paused frame."),
  frameId: z
    .number()
    .int()
    .optional()
    .describe(
      "Optional stack frame id to override active paused frame resolution.",
    ),
  context: evaluateContextSchema,
};
const variablesReferenceSchema = z.object({
  variablesReference: z
    .number()
    .int()
    .describe(
      "Opaque variablesReference returned by get_scopes, inspect_paused_state, or a previous variable response.",
    ),
  start: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe(
      "Optional zero-based variable offset. Only use for arrays; omit when expanding objects.",
    ),
  count: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      "Optional maximum number of variables to return. Only use for arrays; omit when expanding objects.",
    ),
});
const readOnlyAnnotations: ToolAnnotations = {
  readOnlyHint: true,
  openWorldHint: false,
};
const executionAnnotations: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};

function register<TInput>(
  server: McpToolRegistrar,
  name: keyof DebugRuntimeToolHandlers & string,
  handler: (input: TInput) => Promise<CallToolResult>,
  config: {
    title: string;
    description: string;
    inputSchema: Record<string, unknown>;
    annotations: ToolAnnotations;
  },
): void {
  server.registerTool(name, config, handler);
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

function breakpointsVerified(
  requested: DebugProtocol.SourceBreakpoint[],
  breakpoints: DebugProtocol.Breakpoint[],
): boolean {
  if (requested.length === 0) {
    return breakpoints.length === 0;
  }

  return (
    breakpoints.length > 0 &&
    breakpoints.every((breakpoint) => breakpoint.verified)
  );
}

function requestedBreakpointLines(
  breakpoints: DebugProtocol.SourceBreakpoint[],
): number[] {
  return breakpoints.map((breakpoint) => breakpoint.line);
}

function compactBreakpoint(
  breakpoint: DebugProtocol.Breakpoint,
): Record<string, unknown> {
  return omitUndefined({
    id: breakpoint.id,
    verified: breakpoint.verified,
    message: breakpoint.message,
    line: breakpoint.line,
    column: breakpoint.column,
    endLine: breakpoint.endLine,
    endColumn: breakpoint.endColumn,
    sourcePath: breakpoint.source?.path,
    sourceName: breakpoint.source?.name,
  });
}

function compactDebugEvent(event: DebugEventRecord): Record<string, unknown> {
  const compact = omitUndefined({
    id: event.id,
    timestamp: event.timestamp,
    event: event.event,
  });
  if (!isRecord(event.body)) {
    return compact;
  }

  if (event.event === "stopped") {
    return {
      ...compact,
      ...pickDefined(event.body, [
        "reason",
        "threadId",
        "hitBreakpointIds",
        "text",
        "description",
        "allThreadsStopped",
      ]),
    };
  }

  if (event.event === "output") {
    return {
      ...compact,
      ...pickDefined(event.body, [
        "category",
        "output",
        "source",
        "line",
        "column",
      ]),
    };
  }

  if (event.event === "continued") {
    return {
      ...compact,
      ...pickDefined(event.body, ["threadId", "allThreadsContinued"]),
    };
  }

  if (event.event === "thread") {
    return {
      ...compact,
      ...pickDefined(event.body, ["reason", "threadId"]),
    };
  }

  return compact;
}

async function sendVariablesRequest(
  manager: DebugSessionManager,
  sessionId: string,
  args: DebugProtocol.VariablesArguments,
): Promise<DebugProtocol.VariablesResponse["body"] | undefined> {
  try {
    return await manager.sendAdapterRequest<
      DebugProtocol.VariablesArguments,
      DebugProtocol.VariablesResponse["body"]
    >(sessionId, "variables", args);
  } catch (error) {
    if (hasVariableRange(args) && isArrayRangeUnsupportedError(error)) {
      return manager.sendAdapterRequest<
        DebugProtocol.VariablesArguments,
        DebugProtocol.VariablesResponse["body"]
      >(sessionId, "variables", {
        variablesReference: args.variablesReference,
      });
    }

    throw error;
  }
}

interface PausedScope extends DebugProtocol.Scope {
  variables: Array<Record<string, unknown>>;
  error?: string;
}

interface PausedStatePayload {
  snapshot: DebugSessionSnapshot;
  thread: { id: number; name?: string };
  stackFrames: DebugProtocol.StackFrame[];
  frame: DebugProtocol.StackFrame;
  scopes: PausedScope[];
}

async function inspectPausedState(
  manager: DebugSessionManager,
  input: InspectPausedStateInput,
): Promise<PausedStatePayload> {
  const snapshot = manager.getSession(input.sessionId);
  if (snapshot === undefined) {
    throw new Error(`Debug session not found: ${input.sessionId}`);
  }

  const threadsBody = await manager.sendAdapterRequest<
    undefined,
    DebugProtocol.ThreadsResponse["body"]
  >(input.sessionId, "threads");
  const threads = threadsBody?.threads ?? [];
  const threadId =
    input.threadId ?? snapshot.runtime?.activeThreadId ?? threads[0]?.id;
  if (threadId === undefined) {
    throw new Error("No debugger thread available to inspect");
  }

  const thread = threads.find((item) => item.id === threadId) ?? { id: threadId };
  const frameIndex = input.frameIndex ?? 0;
  const stackLevels = input.stackLevels ?? 1;
  const stackBody = await manager.sendAdapterRequest<
    DebugProtocol.StackTraceArguments,
    DebugProtocol.StackTraceResponse["body"]
  >(input.sessionId, "stackTrace", {
    threadId,
    startFrame: frameIndex,
    levels: stackLevels,
  });
  const stackFrames = stackBody?.stackFrames ?? [];
  const frame = stackFrames[0];
  if (frame === undefined) {
    throw new Error(`No stack frame available at index ${frameIndex}`);
  }

  const scopesBody = await manager.sendAdapterRequest<
    DebugProtocol.ScopesArguments,
    DebugProtocol.ScopesResponse["body"]
  >(input.sessionId, "scopes", {
    frameId: frame.id,
  });
  const scopes: PausedScope[] = [];
  for (const scope of scopesBody?.scopes ?? []) {
    if (scope.variablesReference <= 0) {
      scopes.push({ ...scope, variables: [] });
      continue;
    }

    try {
      scopes.push({
        ...scope,
        variables: await loadVariablesTree(
          manager,
          input.sessionId,
          scope.variablesReference,
          input.maxVariablesPerScope,
          input.expandDepth ?? 0,
        ),
      });
    } catch (error) {
      scopes.push({
        ...scope,
        variables: [],
        error: variablesErrorMessage(
          error,
          variableRequestForError(
            scope.variablesReference,
            input.maxVariablesPerScope,
          ),
        ),
      });
    }
  }

  return { snapshot, thread, stackFrames, frame, scopes };
}

function compactPausedState(payload: PausedStatePayload): Record<string, unknown> {
  const runtime = payload.snapshot.runtime;

  return omitUndefined({
    sessionId: payload.snapshot.id,
    sessionState: payload.snapshot.state,
    executionState: runtime?.executionState,
    pauseReason: runtime?.pauseReason,
    hitBreakpointIds: runtime?.hitBreakpointIds,
    exception: runtime?.exception,
    thread: compactThread(payload.thread),
    frame: compactStackFrame(payload.frame),
    locals: compactLocals(payload.scopes),
  });
}

function fullPausedState(payload: PausedStatePayload): Record<string, unknown> {
  return {
    snapshot: payload.snapshot,
    thread: payload.thread,
    stackFrames: payload.stackFrames,
    frame: payload.frame,
    scopes: payload.scopes,
  };
}

function compactThread(
  thread: { id: number; name?: string },
): Record<string, unknown> {
  return omitUndefined({
    id: thread.id,
    name: thread.name,
  });
}

function compactStackFrame(frame: DebugProtocol.StackFrame): Record<string, unknown> {
  return omitUndefined({
    id: frame.id,
    name: frame.name,
    path: frame.source?.path,
    sourceName: frame.source?.name,
    line: frame.line,
    column: frame.column,
  });
}

function compactLocals(scopes: PausedScope[]): Array<Record<string, unknown>> {
  const locals: Array<Record<string, unknown>> = [];

  for (const scope of scopes) {
    if (scope.error !== undefined) {
      locals.push(
        omitUndefined({
          scope: scope.name,
          variablesReference: scope.variablesReference,
          error: scope.error,
        }),
      );
      continue;
    }

    for (const variable of scope.variables) {
      locals.push({
        scope: scope.name,
        ...compactVariable(variable),
      });
    }
  }

  return locals;
}

function compactVariablesBatchResult(
  reference: VariableReferenceInput,
  variables: DebugProtocol.Variable[],
): Record<string, unknown> {
  return omitUndefined({
    range: variableRange(reference),
    variables: variables.map((variable) => compactVariable({ ...variable })),
  });
}

function compactVariablesBatchError(
  reference: VariableReferenceInput,
  error: string,
): Record<string, unknown> {
  return omitUndefined({
    range: variableRange(reference),
    variables: [],
    error,
  });
}

function variableRange(reference: VariableReferenceInput): Record<string, unknown> | undefined {
  const range = omitUndefined({
    start: reference.start,
    count: reference.count,
  });

  return Object.keys(range).length > 0 ? range : undefined;
}

function compactVariable(variable: Record<string, unknown>): Record<string, unknown> {
  const variablesReference =
    typeof variable.variablesReference === "number" &&
    variable.variablesReference > 0
      ? variable.variablesReference
      : undefined;
  const compact = omitUndefined({
    name: variable.name,
    value: variable.value,
    type: variable.type,
    variablesReference,
    evaluateName: variable.evaluateName,
    namedVariables: variable.namedVariables,
    indexedVariables: variable.indexedVariables,
    presentationHint: variable.presentationHint,
    error: variable.error,
  });

  if (Array.isArray(variable.variables)) {
    compact.variables = variable.variables
      .filter((child): child is Record<string, unknown> => isRecord(child))
      .map((child) => compactVariable(child));
  }

  return compact;
}

function compactEvaluateResult(
  expression: string,
  body: DebugProtocol.EvaluateResponse["body"] | undefined,
): Record<string, unknown> {
  const result: Record<string, unknown> = { expression, ...(body ?? {}) };
  if (result.variablesReference === 0) {
    delete result.variablesReference;
  }

  return result;
}

async function resolveEvaluationFrameId(
  manager: DebugSessionManager,
  input: {
    sessionId: string;
    frameId?: number;
    threadId?: number;
    frameIndex?: number;
  },
): Promise<number> {
  if (input.frameId !== undefined) {
    return input.frameId;
  }

  const snapshot = manager.getSession(input.sessionId);
  if (snapshot === undefined) {
    throw new Error(`Debug session not found: ${input.sessionId}`);
  }

  let threadId = input.threadId ?? snapshot.runtime?.activeThreadId;
  if (threadId === undefined) {
    const threadsBody = await manager.sendAdapterRequest<
      undefined,
      DebugProtocol.ThreadsResponse["body"]
    >(input.sessionId, "threads");
    threadId = threadsBody?.threads?.[0]?.id;
  }
  if (threadId === undefined) {
    throw new Error("No debugger thread available for expression evaluation");
  }

  const frameIndex = input.frameIndex ?? 0;
  const stackBody = await manager.sendAdapterRequest<
    DebugProtocol.StackTraceArguments,
    DebugProtocol.StackTraceResponse["body"]
  >(input.sessionId, "stackTrace", {
    threadId,
    startFrame: frameIndex,
    levels: 1,
  });
  const frameId = stackBody?.stackFrames?.[0]?.id;
  if (frameId === undefined) {
    throw new Error(`No stack frame available at index ${frameIndex}`);
  }

  return frameId;
}

async function loadVariablesTree(
  manager: DebugSessionManager,
  sessionId: string,
  variablesReference: number,
  count: number | undefined,
  depth: number,
): Promise<Array<Record<string, unknown>>> {
  const body = await sendVariablesRequest(manager, sessionId, {
    variablesReference,
    ...(count !== undefined ? { count } : {}),
  });
  const variables = body?.variables ?? [];

  return Promise.all(
    variables.map(async (variable) => {
      const enriched: Record<string, unknown> = { ...variable };
      if (depth > 0 && variable.variablesReference > 0) {
        try {
          enriched.variables = await loadVariablesTree(
            manager,
            sessionId,
            variable.variablesReference,
            count,
            depth - 1,
          );
        } catch (error) {
          enriched.error = variablesErrorMessage(
            error,
            variableRequestForError(variable.variablesReference, count),
          );
        }
      }

      return enriched;
    }),
  );
}

function variableRequestForError(
  variablesReference: number,
  count: number | undefined,
): DebugProtocol.VariablesArguments {
  const args: DebugProtocol.VariablesArguments = { variablesReference };
  if (count !== undefined) {
    args.count = count;
  }

  return args;
}

function variablesArguments(
  input: VariableReferenceInput,
): DebugProtocol.VariablesArguments {
  const args: DebugProtocol.VariablesArguments = {
    variablesReference: input.variablesReference,
  };
  if (input.start !== undefined) {
    args.start = input.start;
  }
  if (input.count !== undefined) {
    args.count = input.count;
  }

  return args;
}

function hasVariableRange(args: DebugProtocol.VariablesArguments): boolean {
  return args.start !== undefined || args.count !== undefined;
}

function isArrayRangeUnsupportedError(error: unknown): boolean {
  return errorMessage(error).includes("Only Array type is supported");
}

function variablesErrorMessage(
  error: unknown,
  args: DebugProtocol.VariablesArguments,
): string {
  if (isArrayRangeUnsupportedError(error)) {
    const suffix = hasVariableRange(args)
      ? " The request used start/count, which Java DAP accepts only for arrays."
      : "";
    return `DAP rejected variable expansion for variablesReference ${args.variablesReference}: ${errorMessage(error)}.${suffix}`;
  }

  return errorMessage(error);
}

function omitUndefined(
  input: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined),
  );
}

function pickDefined(
  input: Record<string, unknown>,
  keys: string[],
): Record<string, unknown> {
  return Object.fromEntries(
    keys
      .filter((key) => input[key] !== undefined)
      .map((key) => [key, input[key]]),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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
