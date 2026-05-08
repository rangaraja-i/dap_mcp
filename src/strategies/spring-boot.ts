import { DapClient, type DapClientOptions } from "../dap/client.js";
import type {
  DebugAdapterConnection,
  LaunchStrategy,
} from "../debug/session-manager.js";

export interface DebugAdapterFactoryOptions {
  command: string;
  args?: readonly string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
}

export interface DapRequestClient extends DebugAdapterConnection {
  sendRequest<TArgs = unknown, TBody = unknown>(
    command: string,
    args?: TArgs,
  ): Promise<{ body?: TBody }>;
}

export interface SpringBootLaunchConfig {
  adapter: {
    command: string;
    args?: readonly string[];
    env?: NodeJS.ProcessEnv;
  };
  cwd: string;
  mainClass: string;
  projectName?: string;
  args?: readonly string[];
  vmArgs?: readonly string[];
  env?: Record<string, string>;
}

export interface SpringBootLaunchStrategyOptions {
  createAdapter?: (options: DebugAdapterFactoryOptions) => DapRequestClient;
}

export class SpringBootLaunchConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SpringBootLaunchConfigError";
  }
}

export function createSpringBootLaunchStrategy(
  options: SpringBootLaunchStrategyOptions = {},
): LaunchStrategy<SpringBootLaunchConfig> {
  const createAdapter = options.createAdapter ?? defaultCreateAdapter;

  return {
    id: "spring-boot",
    async start(config) {
      validateSpringBootLaunchConfig(config);
      const adapterOptions: DebugAdapterFactoryOptions = {
        command: config.adapter.command,
        cwd: config.cwd,
      };
      if (config.adapter.args) {
        adapterOptions.args = config.adapter.args;
      }
      if (config.adapter.env) {
        adapterOptions.env = config.adapter.env;
      }

      const adapter = createAdapter(adapterOptions);

      try {
        await adapter.sendRequest("initialize", buildInitializeArguments());
        await adapter.sendRequest("launch", buildLaunchArguments(config));
        await adapter.sendRequest("configurationDone");
        return { adapter };
      } catch (error) {
        await adapter.dispose();
        throw error;
      }
    },
  };
}

export const springBootLaunchStrategy = createSpringBootLaunchStrategy();

function defaultCreateAdapter(options: DebugAdapterFactoryOptions): DapRequestClient {
  const clientOptions: DapClientOptions = {
    command: options.command,
    cwd: options.cwd,
  };

  if (options.args) {
    clientOptions.args = options.args;
  }
  if (options.env) {
    clientOptions.env = options.env;
  }

  return DapClient.spawn(clientOptions);
}

function validateSpringBootLaunchConfig(config: SpringBootLaunchConfig): void {
  if (!config.adapter.command.trim()) {
    throw new SpringBootLaunchConfigError(
      "Spring Boot launch config requires adapter.command",
    );
  }

  if (!config.cwd.trim()) {
    throw new SpringBootLaunchConfigError("Spring Boot launch config requires cwd");
  }

  if (!config.mainClass.trim()) {
    throw new SpringBootLaunchConfigError(
      "Spring Boot launch config requires mainClass",
    );
  }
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

function buildLaunchArguments(config: SpringBootLaunchConfig) {
  return {
    type: "java",
    request: "launch",
    name: `Spring Boot: ${config.mainClass}`,
    cwd: config.cwd,
    mainClass: config.mainClass,
    projectName: config.projectName,
    args: config.args,
    vmArgs: config.vmArgs,
    env: config.env,
  };
}
