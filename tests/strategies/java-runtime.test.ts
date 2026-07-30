import {
  chmod,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  inspectJavaExecutable,
  JavaRuntimeResolutionError,
  resolveApplicationJavaRuntime,
  type InspectedJavaRuntime,
} from "../../src/strategies/java-runtime.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe("application Java runtime resolution", () => {
  test("uses and canonicalizes Java from PATH when no version is requested", async () => {
    const inspectJava = vi.fn(async (command: string) => {
      expect(command).toBe("java");
      return runtime("/jdks/current/bin/java", "21.0.9", 21);
    });

    await expect(
      resolveApplicationJavaRuntime(undefined, { inspectJava }),
    ).resolves.toEqual({
      executable: "/jdks/current/bin/java",
      version: "21.0.9",
      majorVersion: 21,
      source: "path",
    });
    expect(inspectJava).toHaveBeenCalledTimes(1);
  });

  test("uses matching Java from PATH before other providers", async () => {
    const resolveMacJavaHome = vi.fn(async () => "/jdks/macos-14");

    await expect(
      resolveApplicationJavaRuntime(14, {
        platform: "darwin",
        inspectJava: async () => runtime("/jdks/path-14/bin/java", "14.0.2", 14),
        resolveMacJavaHome,
      }),
    ).resolves.toMatchObject({
      executable: "/jdks/path-14/bin/java",
      source: "path",
    });
    expect(resolveMacJavaHome).not.toHaveBeenCalled();
  });

  test("falls back from macOS java_home to SDKMAN", async () => {
    const sdkmanRoot = await createSdkmanRoot(["14.0.2-tem", "21.0.9-amzn"]);
    const inspectedCommands: string[] = [];

    const resolved = await resolveApplicationJavaRuntime(14, {
      platform: "darwin",
      env: { SDKMAN_DIR: sdkmanRoot },
      inspectJava: async (command) => {
        inspectedCommands.push(command);
        if (command.endsWith("/14.0.2-tem/bin/java")) {
          return runtime(command, "14.0.2", 14);
        }
        return runtime(command, "21.0.9", 21);
      },
      resolveMacJavaHome: async () => undefined,
    });

    expect(resolved).toMatchObject({
      version: "14.0.2",
      majorVersion: 14,
      source: "sdkman",
      sdkmanId: "14.0.2-tem",
    });
    expect(inspectedCommands).not.toContain(
      join(sdkmanRoot, "candidates", "java", "21.0.9-amzn", "bin", "java"),
    );
  });

  test("prefers matching SDKMAN current runtime", async () => {
    const sdkmanRoot = await createSdkmanRoot(["14.0.2-tem"]);
    const currentJava = join(
      sdkmanRoot,
      "candidates",
      "java",
      "current",
      "bin",
      "java",
    );

    const resolved = await resolveApplicationJavaRuntime(14, {
      platform: "linux",
      env: { SDKMAN_DIR: sdkmanRoot },
      inspectJava: async (command) =>
        command === currentJava
          ? runtime("/jdks/current-14/bin/java", "14.0.2", 14)
          : runtime("/jdks/path-21/bin/java", "21.0.9", 21),
    });

    expect(resolved).toMatchObject({
      executable: "/jdks/current-14/bin/java",
      source: "sdkman",
      sdkmanId: "current",
    });
  });

  test("reports exact identifiers when multiple SDKMAN runtimes match", async () => {
    const sdkmanRoot = await createSdkmanRoot([
      "14.0.2-amzn",
      "14.0.2-tem",
      "21.0.9-amzn",
    ]);

    const resolution = resolveApplicationJavaRuntime(14, {
      platform: "linux",
      env: { SDKMAN_DIR: sdkmanRoot },
      inspectJava: async (command) => {
        if (command === "java" || command.endsWith("/current/bin/java")) {
          return runtime("/jdks/path-21/bin/java", "21.0.9", 21);
        }
        const candidateId = command.split("/").at(-3)!;
        return runtime(`/jdks/${candidateId}/bin/java`, "14.0.2", 14);
      },
    });

    await expect(resolution).rejects.toMatchObject({
      name: "JavaRuntimeResolutionError",
      candidates: ["14.0.2-amzn", "14.0.2-tem"],
    });
    await expect(resolution).rejects.toThrow(
      "Retry with javaVersion set to one exact SDKMAN identifier",
    );
  });

  test("does not let SDKMAN current hide another matching runtime", async () => {
    const sdkmanRoot = await createSdkmanRoot([
      "14.0.2-amzn",
      "14.0.2-tem",
    ]);
    const currentJava = join(
      sdkmanRoot,
      "candidates",
      "java",
      "current",
      "bin",
      "java",
    );

    const resolution = resolveApplicationJavaRuntime(14, {
      platform: "linux",
      env: { SDKMAN_DIR: sdkmanRoot },
      inspectJava: async (command) => {
        if (command === "java") {
          return runtime("/jdks/path-21/bin/java", "21.0.9", 21);
        }
        if (
          command === currentJava ||
          command.endsWith("/14.0.2-amzn/bin/java")
        ) {
          return runtime("/jdks/14.0.2-amzn/bin/java", "14.0.2", 14);
        }
        return runtime("/jdks/14.0.2-tem/bin/java", "14.0.2", 14);
      },
    });

    await expect(resolution).rejects.toMatchObject({
      candidates: ["14.0.2-amzn", "14.0.2-tem"],
    });
  });

  test("resolves an exact SDKMAN identifier without inspecting PATH", async () => {
    const sdkmanRoot = await createSdkmanRoot(["14.0.2-tem"]);
    const inspectJava = vi.fn(async (command: string) =>
      runtime(command, "14.0.2", 14),
    );

    await expect(
      resolveApplicationJavaRuntime("14.0.2-tem", {
        env: { SDKMAN_DIR: sdkmanRoot },
        inspectJava,
      }),
    ).resolves.toMatchObject({
      version: "14.0.2",
      source: "sdkman",
      sdkmanId: "14.0.2-tem",
    });
    expect(inspectJava).toHaveBeenCalledWith(
      join(
        sdkmanRoot,
        "candidates",
        "java",
        "14.0.2-tem",
        "bin",
        "java",
      ),
    );
    expect(inspectJava).toHaveBeenCalledTimes(1);
  });

  test("rejects invalid major versions and SDKMAN identifiers", async () => {
    await expect(resolveApplicationJavaRuntime(7)).rejects.toThrow(
      "javaVersion must be an integer greater than or equal to 8",
    );
    await expect(resolveApplicationJavaRuntime("../java-14")).rejects.toThrow(
      "String javaVersion must be an exact SDKMAN identifier",
    );
  });

  test("reports when the requested major version cannot be found", async () => {
    const sdkmanRoot = await createSdkmanRoot(["21.0.9-amzn"]);

    await expect(
      resolveApplicationJavaRuntime(14, {
        platform: "linux",
        env: { SDKMAN_DIR: sdkmanRoot },
        inspectJava: async (command) =>
          runtime(command, "21.0.9", 21),
      }),
    ).rejects.toThrow(
      `Could not find an installed Java 14 runtime. Checked PATH and SDKMAN at ${join(
        sdkmanRoot,
        "candidates",
        "java",
      )}.`,
    );
  });
});

describe("Java executable inspection", () => {
  test("uses the runtime-reported java.home instead of the launcher shim", async () => {
    const directory = await createTemporaryDirectory();
    const actualJava = join(directory, "jdk-21", "bin", "java");
    const launcher = join(directory, "java-launcher");
    await mkdir(join(directory, "jdk-21", "bin"), { recursive: true });
    await writeFile(actualJava, "");
    await writeFile(
      launcher,
      `#!/bin/sh
printf '%s\n' '    java.home = ${join(directory, "jdk-21")}' >&2
printf '%s\n' '    java.version = 21.0.9' >&2
printf '%s\n' '    java.specification.version = 21' >&2
`,
    );
    await chmod(launcher, 0o755);

    await expect(inspectJavaExecutable(launcher, {})).resolves.toEqual({
      executable: await realpath(actualJava),
      version: "21.0.9",
      majorVersion: 21,
    });
  });
});

function runtime(
  executable: string,
  version: string,
  majorVersion: number,
): InspectedJavaRuntime {
  return { executable, version, majorVersion };
}

async function createSdkmanRoot(candidateIds: string[]): Promise<string> {
  const directory = await createTemporaryDirectory();
  await Promise.all(
    [...candidateIds, "current"].map((candidateId) =>
      mkdir(join(directory, "candidates", "java", candidateId), {
        recursive: true,
      }),
    ),
  );
  return directory;
}

async function createTemporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "ai-editor-java-runtime-"));
  temporaryDirectories.push(directory);
  return directory;
}
