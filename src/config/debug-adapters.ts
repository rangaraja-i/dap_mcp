import { homedir } from "node:os";
import { join } from "node:path";

export interface ManagedJavaDebugAdapterConfig {
  jdtlsCommand: string;
  javaExecutable: string;
  javaDebugBundlePath: string;
  debugServerHost: string;
}

const ENV = {
  home: "AI_EDITOR_HOME",
  jdtlsCommand: "AI_EDITOR_JDTLS_COMMAND",
  javaExecutable: "AI_EDITOR_JAVA_EXECUTABLE",
  javaDebugBundlePath: "AI_EDITOR_JAVA_DEBUG_BUNDLE_PATH",
  debugServerHost: "AI_EDITOR_DEBUG_SERVER_HOST",
} as const;

export function readManagedJavaDebugAdapterConfig(
  env: NodeJS.ProcessEnv = process.env,
): ManagedJavaDebugAdapterConfig {
  const aiEditorHome = resolveAiEditorHome(env);
  const javaDebuggerHome = join(aiEditorHome, "debuggers", "java");

  return {
    jdtlsCommand:
      readOptionalEnv(env, ENV.jdtlsCommand) ??
      join(javaDebuggerHome, "jdtls", "bin", "jdtls"),
    javaExecutable: readOptionalEnv(env, ENV.javaExecutable) ?? "java",
    javaDebugBundlePath:
      readOptionalEnv(env, ENV.javaDebugBundlePath) ??
      join(javaDebuggerHome, "java-debug", "java-debug.jar"),
    debugServerHost:
      readOptionalEnv(env, ENV.debugServerHost) ?? "127.0.0.1",
  };
}

function resolveAiEditorHome(env: NodeJS.ProcessEnv): string {
  const configuredHome = readOptionalEnv(env, ENV.home);
  if (configuredHome !== undefined) {
    return configuredHome;
  }

  const dataHome = readOptionalEnv(env, "XDG_DATA_HOME");
  if (dataHome !== undefined) {
    return join(dataHome, "ai-editor");
  }

  return join(
    readOptionalEnv(env, "HOME") ?? homedir(),
    ".local",
    "share",
    "ai-editor",
  );
}

function readOptionalEnv(
  env: NodeJS.ProcessEnv,
  name: string,
): string | undefined {
  const value = env[name]?.trim();
  return value === undefined || value.length === 0 ? undefined : value;
}
