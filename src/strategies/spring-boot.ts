import {
  readManagedJavaDebugAdapterConfig,
  type ManagedJavaDebugAdapterConfig,
} from "../config/debug-adapters.js";
import { DapClient, type TcpDapClientOptions } from "../dap/client.js";
import type {
  DebugAdapterConnection,
  LaunchStrategy,
  LaunchStrategyMetadata,
} from "../debug/session-manager.js";
import { JdtlsClient } from "../lsp/jdtls-client.js";
import {
  resolveApplicationJavaRuntime,
  type JavaVersionSelector,
  type ResolvedJavaRuntime,
} from "./java-runtime.js";

export {
  readManagedJavaDebugAdapterConfig,
  type ManagedJavaDebugAdapterConfig,
} from "../config/debug-adapters.js";

export interface JdtlsDebugServerOptions {
  cwd: string;
  jdtlsCommand: string;
  javaExecutable: string;
  javaDebugBundlePath: string;
  mainClass: string;
  projectName?: string;
}

export interface JdtlsDebugServer {
  port: number;
  modulePaths: readonly string[];
  classPaths: readonly string[];
  dispose(): Promise<void>;
}

export interface TcpDebugAdapterFactoryOptions {
  host: string;
  port: number;
}

export interface DapRequestClient extends DebugAdapterConnection {
  sendRequest<TArgs = unknown, TBody = unknown>(
    command: string,
    args?: TArgs,
    timeoutMs?: number,
  ): Promise<{ body?: TBody }>;
}

export interface SpringBootLaunchConfig {
  cwd: string;
  mainClass: string;
  projectName?: string;
  javaVersion?: JavaVersionSelector;
  args?: readonly string[];
  vmArgs?: readonly string[];
  env?: Record<string, string>;
}

export interface SpringBootLaunchStrategyOptions {
  adapterConfig?: ManagedJavaDebugAdapterConfig;
  readAdapterConfig?: () => ManagedJavaDebugAdapterConfig;
  startDebugServer?: (options: JdtlsDebugServerOptions) => Promise<JdtlsDebugServer>;
  resolveJavaRuntime?: (
    version: JavaVersionSelector | undefined,
  ) => Promise<ResolvedJavaRuntime>;
  createAdapter?: (
    options: TcpDebugAdapterFactoryOptions,
  ) => DapRequestClient | Promise<DapRequestClient>;
}

export class SpringBootLaunchConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SpringBootLaunchConfigError";
  }
}

const springBootLaunchConfigSchema: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["cwd", "mainClass"],
  properties: {
    cwd: {
      type: "string",
      minLength: 1,
      description: "Absolute path to the Spring Boot project root.",
    },
    mainClass: {
      type: "string",
      minLength: 1,
      description: "Fully qualified Spring Boot application class.",
    },
    projectName: {
      type: "string",
      description: "Optional Java project name when the adapter needs it.",
    },
    javaVersion: {
      oneOf: [
        {
          type: "integer",
          minimum: 8,
        },
        {
          type: "string",
          minLength: 1,
          pattern: "^[A-Za-z0-9][A-Za-z0-9._+-]*$",
        },
      ],
      description:
        "Optional application Java selector. Use an integer major version such as 14, or an exact SDKMAN identifier such as 14.0.2-tem. When omitted, Java is resolved from the MCP server's PATH.",
    },
    args: {
      type: "array",
      items: { type: "string" },
      description: "Application arguments passed to Spring Boot.",
    },
    vmArgs: {
      type: "array",
      items: { type: "string" },
      description: "JVM arguments passed to the debuggee.",
    },
    env: {
      type: "object",
      additionalProperties: { type: "string" },
      description: "Environment variables for the Spring Boot app.",
    },
  },
};

const springBootLaunchMetadata: LaunchStrategyMetadata = {
  title: "Spring Boot",
  description:
    "Launches a Spring Boot application through managed JDT LS and the Microsoft Java debug bundle.",
  requiredConfig: ["cwd", "mainClass"],
  optionalConfig: ["projectName", "javaVersion", "args", "vmArgs", "env"],
  configSchema: springBootLaunchConfigSchema,
  examples: [
    {
      name: "Launch a Spring Boot app with Java 14",
      config: {
        cwd: "/absolute/path/to/spring-boot-project",
        mainClass: "com.example.Application",
        projectName: "spring-boot-project",
        javaVersion: 14,
        args: ["--server.port=8081"],
        vmArgs: ["-Dspring.profiles.active=local"],
        env: {
          SPRING_OUTPUT_ANSI_ENABLED: "always",
        },
      },
    },
  ],
  prerequisites: [
    "JDT LS is installed under AI_EDITOR_HOME or AI_EDITOR_JDTLS_COMMAND overrides its location.",
    "Java 21 or newer is available on PATH or AI_EDITOR_JAVA_EXECUTABLE points to it; this runtime is used by JDT LS.",
    "The application Java is available on PATH, through macOS java_home, or through SDKMAN. Linux version selection currently supports PATH and SDKMAN.",
    "The Microsoft Java debug bundle is installed under AI_EDITOR_HOME or AI_EDITOR_JAVA_DEBUG_BUNDLE_PATH overrides its location.",
    "The Spring Boot project builds and runs locally.",
  ],
};

export function createSpringBootLaunchStrategy(
  options: SpringBootLaunchStrategyOptions = {},
): LaunchStrategy<SpringBootLaunchConfig> {
  const readAdapterConfig =
    options.readAdapterConfig ?? readManagedJavaDebugAdapterConfig;
  const startDebugServer = options.startDebugServer ?? defaultStartDebugServer;
  const resolveJavaRuntime =
    options.resolveJavaRuntime ?? resolveApplicationJavaRuntime;
  const createAdapter = options.createAdapter ?? defaultCreateAdapter;

  return {
    id: "spring-boot",
    metadata: springBootLaunchMetadata,
    validateConfig: validateSpringBootLaunchConfig,
    async start(config) {
      const launchConfig = validateSpringBootLaunchConfig(config);
      const adapterConfig = options.adapterConfig ?? readAdapterConfig();
      const applicationJava = await resolveJavaRuntime(
        launchConfig.javaVersion,
      );
      const debugServerOptions: JdtlsDebugServerOptions = {
        cwd: launchConfig.cwd,
        jdtlsCommand: adapterConfig.jdtlsCommand,
        javaExecutable: adapterConfig.javaExecutable,
        javaDebugBundlePath: adapterConfig.javaDebugBundlePath,
        mainClass: launchConfig.mainClass,
      };
      if (launchConfig.projectName !== undefined) {
        debugServerOptions.projectName = launchConfig.projectName;
      }

      const debugServer = await startDebugServer(debugServerOptions);

      let adapter: DapRequestClient | undefined;

      try {
        adapter = await createAdapter({
          host: adapterConfig.debugServerHost,
          port: debugServer.port,
        });
        await adapter.sendRequest("initialize", buildInitializeArguments());
        const initialized = waitForInitializedEvent(adapter);
        const launch = adapter.sendRequest(
          "launch",
          buildLaunchArguments(
            launchConfig,
            debugServer,
            applicationJava.executable,
          ),
        );
        await Promise.race([initialized, launch.then(() => undefined)]);
        await adapter.sendRequest("configurationDone");
        await launch;
        return {
          adapter,
          workspaceRoot: launchConfig.cwd,
          cleanup: () => debugServer.dispose(),
        };
      } catch (error) {
        await adapter?.dispose();
        await debugServer.dispose();
        throw error;
      }
    },
  };
}

function waitForInitializedEvent(adapter: DapRequestClient): Promise<void> {
  const onEvent = adapter.onEvent;
  if (!onEvent) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    const unsubscribe = onEvent.call(adapter, (event) => {
      if (event.event !== "initialized") {
        return;
      }

      unsubscribe();
      resolve();
    });
  });
}

export const springBootLaunchStrategy = createSpringBootLaunchStrategy();

async function defaultStartDebugServer(
  options: JdtlsDebugServerOptions,
): Promise<JdtlsDebugServer> {
  const client = JdtlsClient.spawn({
    command: options.jdtlsCommand,
    cwd: options.cwd,
    javaExecutable: options.javaExecutable,
    javaDebugBundlePath: options.javaDebugBundlePath,
  });

  try {
    await client.initialize();
    const classpathInput = {
      mainClass: options.mainClass,
    };
    if (options.projectName !== undefined) {
      Object.assign(classpathInput, { projectName: options.projectName });
    }
    const classpath = await client.resolveClasspath(classpathInput);
    const port = await client.startDebugSession();
    return {
      port,
      modulePaths: classpath.modulePaths,
      classPaths: classpath.classPaths,
      dispose: () => client.dispose(),
    };
  } catch (error) {
    await client.dispose();
    throw error;
  }
}

function defaultCreateAdapter(
  options: TcpDebugAdapterFactoryOptions,
): Promise<DapRequestClient> {
  const clientOptions: TcpDapClientOptions = {
    host: options.host,
    port: options.port,
  };

  return DapClient.connectTcp(clientOptions);
}

function validateSpringBootLaunchConfig(config: unknown): SpringBootLaunchConfig {
  if (!isRecord(config)) {
    throw new SpringBootLaunchConfigError(
      "Spring Boot launch config requires an object",
    );
  }

  if ("adapter" in config) {
    throw new SpringBootLaunchConfigError(
      "Spring Boot launch config does not accept adapter; adapter startup is managed by ai-editor",
    );
  }

  if (!isNonEmptyString(config.cwd)) {
    throw new SpringBootLaunchConfigError("Spring Boot launch config requires cwd");
  }

  if (!isNonEmptyString(config.mainClass)) {
    throw new SpringBootLaunchConfigError(
      "Spring Boot launch config requires mainClass",
    );
  }

  rejectUnknownConfigKeys(config);

  const projectName = readOptionalString(config.projectName, "projectName");
  const javaVersion = readOptionalJavaVersion(config.javaVersion);
  const args = readOptionalStringArray(config.args, "args");
  const vmArgs = readOptionalStringArray(config.vmArgs, "vmArgs");
  const env = readOptionalStringRecord(config.env, "env");

  const launchConfig: SpringBootLaunchConfig = {
    cwd: config.cwd,
    mainClass: config.mainClass,
  };
  if (projectName !== undefined) {
    launchConfig.projectName = projectName;
  }
  if (javaVersion !== undefined) {
    launchConfig.javaVersion = javaVersion;
  }
  if (args !== undefined) {
    launchConfig.args = args;
  }
  if (vmArgs !== undefined) {
    launchConfig.vmArgs = vmArgs;
  }
  if (env !== undefined) {
    launchConfig.env = env;
  }

  return launchConfig;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function rejectUnknownConfigKeys(config: Record<string, unknown>): void {
  const knownKeys = new Set([
    "cwd",
    "mainClass",
    "projectName",
    "javaVersion",
    "args",
    "vmArgs",
    "env",
  ]);
  const unknownKey = Object.keys(config).find((key) => !knownKeys.has(key));
  if (unknownKey) {
    throw new SpringBootLaunchConfigError(
      `Spring Boot launch config does not support ${unknownKey}`,
    );
  }
}

function readOptionalJavaVersion(
  value: unknown,
): JavaVersionSelector | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (typeof value === "number") {
    if (!Number.isInteger(value) || value < 8) {
      throw new SpringBootLaunchConfigError(
        "Spring Boot launch config requires numeric javaVersion to be an integer greater than or equal to 8",
      );
    }
    return value;
  }

  if (
    typeof value !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9._+-]*$/u.test(value)
  ) {
    throw new SpringBootLaunchConfigError(
      "Spring Boot launch config requires string javaVersion to be an exact SDKMAN identifier",
    );
  }

  return value;
}

function readOptionalString(value: unknown, path: string): string | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (value !== undefined && typeof value !== "string") {
    throw new SpringBootLaunchConfigError(
      `Spring Boot launch config requires ${path} to be a string`,
    );
  }

  return value;
}

function readOptionalStringArray(
  value: unknown,
  path: string,
): readonly string[] | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new SpringBootLaunchConfigError(
      `Spring Boot launch config requires ${path} to be an array of strings`,
    );
  }

  return value;
}

function readOptionalStringRecord(
  value: unknown,
  path: string,
): Record<string, string> | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (
    !isRecord(value) ||
    Object.values(value).some((item) => typeof item !== "string")
  ) {
    throw new SpringBootLaunchConfigError(
      `Spring Boot launch config requires ${path} to be an object of strings`,
    );
  }

  return value as Record<string, string>;
}

function buildInitializeArguments() {
  return {
    adapterID: "java",
    clientID: "ai-editor",
    clientName: "AI Editor",
    pathFormat: "path",
    linesStartAt1: true,
    columnsStartAt1: true,
    supportsVariableType: true,
    supportsRunInTerminalRequest: false,
  };
}

function buildLaunchArguments(
  config: SpringBootLaunchConfig,
  classpath: Pick<JdtlsDebugServer, "modulePaths" | "classPaths">,
  javaExecutable: string,
) {
  return {
    type: "java",
    request: "launch",
    name: `Spring Boot: ${config.mainClass}`,
    cwd: config.cwd,
    mainClass: config.mainClass,
    projectName: config.projectName,
    modulePaths: classpath.modulePaths,
    classPaths: classpath.classPaths,
    args: toCommandLine(config.args),
    vmArgs: toCommandLine(config.vmArgs),
    env: config.env,
    javaExec: javaExecutable,
  };
}

function toCommandLine(values: readonly string[] | undefined): string | undefined {
  if (!values || values.length === 0) {
    return undefined;
  }

  return values.map(quoteCommandLineArg).join(" ");
}

function quoteCommandLineArg(value: string): string {
  if (!/[\s"]/u.test(value)) {
    return value;
  }

  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}
