import { describe, expect, test } from "vitest";
import {
  ManagedJavaDebugAdapterConfigError,
  readManagedJavaDebugAdapterConfig,
} from "../../src/config/debug-adapters.js";

describe("managed Java debug adapter config", () => {
  test("reads Java debug adapter paths from env", () => {
    expect(
      readManagedJavaDebugAdapterConfig({
        AI_EDITOR_JDTLS_COMMAND: "/opt/jdtls/bin/jdtls",
        AI_EDITOR_JAVA_EXECUTABLE: "/opt/jdk-21/bin/java",
        AI_EDITOR_JAVA_DEBUG_BUNDLE_PATH: "/opt/java-debug/plugin.jar",
      }),
    ).toEqual({
      jdtlsCommand: "/opt/jdtls/bin/jdtls",
      javaExecutable: "/opt/jdk-21/bin/java",
      javaDebugBundlePath: "/opt/java-debug/plugin.jar",
      debugServerHost: "127.0.0.1",
    });
  });

  test("allows overriding the debug server host from env", () => {
    expect(
      readManagedJavaDebugAdapterConfig({
        AI_EDITOR_JDTLS_COMMAND: "/opt/jdtls/bin/jdtls",
        AI_EDITOR_JAVA_EXECUTABLE: "/opt/jdk-21/bin/java",
        AI_EDITOR_JAVA_DEBUG_BUNDLE_PATH: "/opt/java-debug/plugin.jar",
        AI_EDITOR_DEBUG_SERVER_HOST: "localhost",
      }),
    ).toMatchObject({
      debugServerHost: "localhost",
    });
  });

  test("fails clearly when required adapter env is missing", () => {
    expect(() => readManagedJavaDebugAdapterConfig({})).toThrow(
      ManagedJavaDebugAdapterConfigError,
    );
    expect(() => readManagedJavaDebugAdapterConfig({})).toThrow(
      "Missing Java debug adapter environment variables: AI_EDITOR_JDTLS_COMMAND, AI_EDITOR_JAVA_EXECUTABLE, AI_EDITOR_JAVA_DEBUG_BUNDLE_PATH",
    );
  });
});
