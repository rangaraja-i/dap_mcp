export interface ManagedJavaDebugAdapterConfig {
  jdtlsCommand: string;
  javaExecutable: string;
  javaDebugBundlePath: string;
  debugServerHost: string;
}

export class ManagedJavaDebugAdapterConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ManagedJavaDebugAdapterConfigError";
  }
}

const ENV = {
  jdtlsCommand: "AI_EDITOR_JDTLS_COMMAND",
  javaExecutable: "AI_EDITOR_JAVA_EXECUTABLE",
  javaDebugBundlePath: "AI_EDITOR_JAVA_DEBUG_BUNDLE_PATH",
  debugServerHost: "AI_EDITOR_DEBUG_SERVER_HOST",
} as const;

const REQUIRED_ENV = [
  ENV.jdtlsCommand,
  ENV.javaExecutable,
  ENV.javaDebugBundlePath,
] as const;

export function readManagedJavaDebugAdapterConfig(
  env: NodeJS.ProcessEnv = process.env,
): ManagedJavaDebugAdapterConfig {
  const missing = REQUIRED_ENV.filter((name) => !hasValue(env[name]));
  if (missing.length > 0) {
    throw new ManagedJavaDebugAdapterConfigError(
      `Missing Java debug adapter environment variables: ${missing.join(", ")}`,
    );
  }

  return {
    jdtlsCommand: env[ENV.jdtlsCommand]!.trim(),
    javaExecutable: env[ENV.javaExecutable]!.trim(),
    javaDebugBundlePath: env[ENV.javaDebugBundlePath]!.trim(),
    debugServerHost: env[ENV.debugServerHost]?.trim() || "127.0.0.1",
  };
}

function hasValue(value: string | undefined): boolean {
  return value !== undefined && value.trim().length > 0;
}
