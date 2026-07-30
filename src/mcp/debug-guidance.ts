import type {
  GetPromptResult,
  ReadResourceResult,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { DebugSessionManager } from "../debug/session-manager.js";

export interface McpPromptRegistrar {
  registerPrompt(
    name: string,
    config: {
      title?: string;
      description?: string;
      argsSchema?: any;
    },
    cb: (args: any, extra?: unknown) => GetPromptResult | Promise<GetPromptResult>,
  ): unknown;
}

export interface McpResourceRegistrar {
  registerResource(
    name: string,
    uri: string,
    config: {
      title?: string;
      description?: string;
      mimeType?: string;
    },
    cb: (uri: URL, extra?: unknown) => ReadResourceResult | Promise<ReadResourceResult>,
  ): unknown;
}

export interface RegisterDebugGuidanceResourcesOptions {
  manager: DebugSessionManager;
}

const optionalText = z.string().optional();
const transparentDebuggingGuidance = [
  "Proceed through routine debugging operations without asking the user for conversational approval at every step. Respect approvals enforced by the MCP client.",
  "Keep the user informed of significant actions, the current hypothesis about where the problem is, observed evidence, and changes in direction.",
  "Clearly distinguish hypotheses from confirmed observations and explain the evidence behind conclusions.",
  "Ask the user only when required input, an external action, or a materially ambiguous decision blocks progress.",
];

export function registerDebugGuidancePrompts(server: McpPromptRegistrar): void {
  server.registerPrompt(
    "debug_spring_boot_request",
    {
      title: "Debug Spring Boot Request",
      description:
        "Guide an AI to start a Spring Boot debug session, set breakpoints, trigger an HTTP request, and inspect paused state.",
      argsSchema: {
        endpoint: optionalText.describe("HTTP endpoint or route being debugged."),
        sourcePath: optionalText.describe(
          "Source file for planned breakpoints. Can be absolute or relative to the debug session workspace.",
        ),
        lines: optionalText.describe(
          "Comma-separated one-based line numbers for planned breakpoints.",
        ),
      },
    },
    ({ endpoint, sourcePath, lines }) =>
      promptResult(
        "Debug a Spring Boot request",
        [
          ...transparentDebuggingGuidance,
          "Use the ai-editor debugger tools to debug a Spring Boot request.",
          "First discover the launch config: list_launch_strategies -> get_launch_config_schema.",
          "Start the session with start_session; it validates config before creating a debug session. Then set source breakpoints before asking the user to trigger the endpoint.",
          "For set_breakpoints, inspect each source's verified flag and breakpoints[].verified. Returned source path keys only confirm path resolution.",
          "After triggering the endpoint, use wait_for_debug_event for stopped, then inspect_paused_state to inspect compact local state in one call.",
          "Use get_debug_events and get_debug_output when startup, breakpoint, or output diagnostics are needed.",
          "If the client receives MCP logging notifications, debug events may arrive without calling wait_for_debug_event.",
          "Call stop_session when finished.",
          formatOptional("Endpoint", endpoint),
          formatOptional("Source path", sourcePath),
          formatOptional("Breakpoint lines", lines),
        ],
      ),
  );

  server.registerPrompt(
    "inspect_paused_session",
    {
      title: "Inspect Paused Session",
      description:
        "Guide an AI through inspecting stack frames, scopes, and variables after a debug session pauses.",
      argsSchema: {
        sessionId: optionalText.describe("Debug session id returned by start_session."),
      },
    },
    ({ sessionId }) =>
      promptResult(
        "Inspect paused debug state",
        [
          ...transparentDebuggingGuidance,
          "Inspect the paused debug session without guessing opaque handles.",
          "Prefer inspect_paused_state for normal stack, scope, and local variable inspection. It returns compact output by default.",
          "Use get_variables_batch when you already have multiple variablesReference values to expand. It returns compact reference-keyed output by default.",
          "Use evaluate_at_pause for targeted computed values at the active paused frame, but avoid expressions that may cause side effects.",
          "Use low-level get_threads -> get_stack_trace -> get_scopes -> get_variables_batch only when you need precise adapter control.",
          "Only use get_variables_batch start/count for array pagination; omit them when expanding object references.",
          "Treat frameId and variablesReference as opaque session-local handles.",
          formatOptional("Session id", sessionId),
        ],
      ),
  );

  server.registerPrompt(
    "diagnose_breakpoint_not_hit",
    {
      title: "Diagnose Breakpoint Not Hit",
      description:
        "Guide an AI through diagnosing verified breakpoints that do not pause execution.",
      argsSchema: {
        sessionId: optionalText.describe("Debug session id returned by start_session."),
        sourcePath: optionalText.describe("Source file whose breakpoints are not hitting."),
      },
    },
    ({ sessionId, sourcePath }) =>
      promptResult(
        "Diagnose why a breakpoint did not hit",
        [
          ...transparentDebuggingGuidance,
          "Diagnose the breakpoint problem in layers; do not assume the breakpoint failed just because execution did not pause.",
          "Call list_breakpoints and inspect breakpoints[].verified for the source file.",
          "If breakpoints are not verified, check sourcePath, line numbers, workspace root, and class/source mismatch.",
          "If breakpoints are verified, check get_debug_snapshot for session state and confirm the user triggered the debugged process and endpoint.",
          "If the app was started manually outside this MCP debug session, current breakpoints will not affect that process until an attach strategy exists.",
          formatOptional("Session id", sessionId),
          formatOptional("Source path", sourcePath),
        ],
      ),
  );
}

export function registerDebugGuidanceResources(
  server: McpResourceRegistrar,
  options: RegisterDebugGuidanceResourcesOptions,
): void {
  registerMarkdownResource(
    server,
    "debugger-workflow",
    "debug://docs/workflow",
    "Debugger Workflow",
    "Step-by-step workflow for using ai-editor debug tools.",
    DEBUG_WORKFLOW_DOC,
  );
  registerMarkdownResource(
    server,
    "breakpoint-contract",
    "debug://docs/breakpoints",
    "Breakpoint Contract",
    "Rules for source paths, breakpoint replacement, and verification.",
    BREAKPOINT_DOC,
  );
  registerMarkdownResource(
    server,
    "spring-boot-debugging",
    "debug://docs/spring-boot",
    "Spring Boot Debugging",
    "Spring Boot launch strategy behavior and current limitations.",
    SPRING_BOOT_DOC,
  );
  server.registerResource(
    "debug-sessions",
    "debug://sessions",
    {
      title: "Debug Sessions",
      description: "Current in-memory debug session snapshots as JSON.",
      mimeType: "application/json",
    },
    () => ({
      contents: [
        {
          uri: "debug://sessions",
          mimeType: "application/json",
          text: JSON.stringify({ sessions: options.manager.listSessions() }, null, 2),
        },
      ],
    }),
  );
}

function registerMarkdownResource(
  server: McpResourceRegistrar,
  name: string,
  uri: string,
  title: string,
  description: string,
  text: string,
): void {
  server.registerResource(
    name,
    uri,
    {
      title,
      description,
      mimeType: "text/markdown",
    },
    () => ({
      contents: [{ uri, mimeType: "text/markdown", text }],
    }),
  );
}

function promptResult(description: string, lines: string[]): GetPromptResult {
  return {
    description,
    messages: [
      {
        role: "user",
        content: {
          type: "text",
          text: lines.filter(Boolean).join("\n"),
        },
      },
    ],
  };
}

function formatOptional(label: string, value: unknown): string {
  return typeof value === "string" && value.trim().length > 0
    ? `${label}: ${value}`
    : "";
}

const DEBUG_WORKFLOW_DOC = `# Debugger Workflow

## Interaction behavior

Proceed through routine debugging operations without asking the user for conversational approval at every step. Respect approvals enforced by the MCP client.
Keep the user informed of significant actions, the current hypothesis about where the problem is, observed evidence, and changes in direction.
Clearly distinguish hypotheses from confirmed observations and explain the evidence behind conclusions.
Ask the user only when required input, an external action, or a materially ambiguous decision blocks progress.

## Workflow

1. Discover launch options with \`list_launch_strategies\`.
2. Inspect the selected strategy config with \`get_launch_config_schema\`.
3. Start the session with \`start_session\`; it validates config before creating a debug session.
4. Set breakpoints with \`set_breakpoints\` and inspect each source's \`verified\` flag plus \`breakpoints[].verified\`.
5. Trigger the app path under test.
6. Wait for a breakpoint hit with \`wait_for_debug_event\` using \`eventTypes: ["stopped"]\`. It returns compact event output by default.
7. Inspect compact local state with \`inspect_paused_state\`; use \`detail: "full"\` only when raw DAP/session detail is needed.
8. Use \`get_variables_batch\` when expanding multiple returned \`variablesReference\` handles. It returns compact reference-keyed output by default.
9. Use \`evaluate_at_pause\` for targeted computed values at the active paused frame.
10. Use \`get_debug_events\` and \`get_debug_output\` for event and adapter output diagnostics.
11. Stop the session with \`stop_session\`.

\`frameId\`, \`threadId\`, and \`variablesReference\` values are discovered from prior debugger responses and should not be guessed.
\`get_variables_batch.start\` and \`get_variables_batch.count\` are for array pagination only. Omit them when expanding object references.
MCP logging notifications may deliver debug events to clients that listen for \`notifications/message\`, but \`wait_for_debug_event\` remains the reliable fallback.
Expression evaluation may execute getters or methods. Prefer side-effect-free expressions such as field reads.
\`inspect_paused_state\` compact output includes session id, session/execution state, pause reason, selected thread, selected frame, and flattened locals.
`;

const BREAKPOINT_DOC = `# Breakpoint Contract

- \`sourcePath\` may be absolute or relative to the debug session workspace root.
- \`set_breakpoints\` accepts one or more source entries and replaces all breakpoints for each source file.
- An empty \`breakpoints\` array clears all breakpoints for that source file.
- Compact output is keyed by resolved source path.
- Returned source path keys only confirm path resolution.
- Breakpoints are installed only when the source \`verified\` flag and returned \`breakpoints[].verified\` values are true.
- Conditional breakpoints, hit-count breakpoints, and logpoints pass through DAP fields: \`condition\`, \`hitCondition\`, and \`logMessage\`.
- If verified breakpoints do not pause execution, check that the request hit the debugged process, not a manually started process.
`;

const SPRING_BOOT_DOC = `# Spring Boot Debugging

The current \`spring-boot\` strategy launches a Spring Boot app through managed JDT LS and the Microsoft Java debug bundle.

The launch config is JSON. Use \`get_launch_config_schema\` before \`start_session\`.

\`AI_EDITOR_JAVA_EXECUTABLE\` configures the pinned Java 21+ runtime used by JDT LS. The application uses Java from the MCP server's \`PATH\` by default. To request an installed Java major version, provide \`javaVersion: 14\` in the launch config. On macOS, resolution checks \`PATH\`, \`java_home\`, then SDKMAN; on Linux, it checks \`PATH\` and SDKMAN. If multiple SDKMAN runtimes match, retry with an exact identifier such as \`javaVersion: "14.0.2-tem"\`.

\`args: ["--server.port=8081"]\` should bind the debugged Spring Boot app to \`localhost:8081\` if the app starts successfully and no other process owns that port.

Manual \`./mvnw spring-boot:run\` processes are not controlled by this launch strategy. Breakpoints set in the MCP-launched debug session do not affect a manually started app until an attach strategy exists.
`;
