import { execFile } from "node:child_process";
import { readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export type JavaVersionSelector = number | string;

export interface InspectedJavaRuntime {
  executable: string;
  version: string;
  majorVersion: number;
}

export interface ResolvedJavaRuntime extends InspectedJavaRuntime {
  source: "path" | "macos-java-home" | "sdkman";
  sdkmanId?: string;
}

export interface JavaRuntimeResolverOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  homeDirectory?: string;
  inspectJava?: (command: string) => Promise<InspectedJavaRuntime>;
  resolveMacJavaHome?: (majorVersion: number) => Promise<string | undefined>;
}

export class JavaRuntimeResolutionError extends Error {
  constructor(
    message: string,
    readonly candidates: readonly string[] = [],
  ) {
    super(message);
    this.name = "JavaRuntimeResolutionError";
  }
}

export async function resolveApplicationJavaRuntime(
  version: JavaVersionSelector | undefined,
  options: JavaRuntimeResolverOptions = {},
): Promise<ResolvedJavaRuntime> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const inspect =
    options.inspectJava ??
    ((command: string) => inspectJavaExecutable(command, env));
  const sdkmanCandidatesDirectory = join(
    readOptionalEnv(env, "SDKMAN_DIR") ??
      join(options.homeDirectory ?? homedir(), ".sdkman"),
    "candidates",
    "java",
  );

  if (version === undefined) {
    try {
      return withSource(await inspect("java"), "path");
    } catch (error) {
      throw new JavaRuntimeResolutionError(
        `Could not use application Java from PATH: ${errorMessage(error)}`,
      );
    }
  }

  if (typeof version === "string") {
    validateSdkmanId(version);
    const executable = join(
      sdkmanCandidatesDirectory,
      version,
      "bin",
      "java",
    );

    try {
      const runtime = await inspect(executable);
      if (runtime.majorVersion < 8) {
        throw new Error(
          `Java ${runtime.majorVersion} is not supported; Java 8 or newer is required`,
        );
      }
      return withSource(runtime, "sdkman", version);
    } catch (error) {
      throw new JavaRuntimeResolutionError(
        `SDKMAN Java runtime "${version}" was not found or could not run: ${errorMessage(error)}`,
      );
    }
  }

  validateMajorVersion(version);

  const pathRuntime = await tryInspect(inspect, "java");
  if (pathRuntime?.majorVersion === version) {
    return withSource(pathRuntime, "path");
  }

  if (platform === "darwin") {
    const findMacJavaHome =
      options.resolveMacJavaHome ??
      ((majorVersion: number) => resolveMacJavaHome(majorVersion, env));
    const javaHome = await findMacJavaHome(version);
    if (javaHome !== undefined) {
      const macRuntime = await tryInspect(
        inspect,
        join(javaHome, "bin", "java"),
      );
      if (macRuntime?.majorVersion === version) {
        return withSource(macRuntime, "macos-java-home");
      }
    }
  }

  const sdkmanRuntime = await resolveSdkmanMajorVersion(
    version,
    sdkmanCandidatesDirectory,
    inspect,
  );
  if (sdkmanRuntime !== undefined) {
    return sdkmanRuntime;
  }

  const sources =
    platform === "darwin"
      ? `PATH, macOS java_home, and SDKMAN at ${sdkmanCandidatesDirectory}`
      : `PATH and SDKMAN at ${sdkmanCandidatesDirectory}`;
  throw new JavaRuntimeResolutionError(
    `Could not find an installed Java ${version} runtime. Checked ${sources}.`,
  );
}

export async function inspectJavaExecutable(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<InspectedJavaRuntime> {
  const { stdout, stderr } = await runExecutable(
    command,
    ["-XshowSettings:properties", "-version"],
    env,
  );
  const output = `${stdout}\n${stderr}`;
  const javaHome = readJavaProperty(output, "java.home");
  const version = readJavaProperty(output, "java.version");
  const specificationVersion = readJavaProperty(
    output,
    "java.specification.version",
  );
  const majorVersion = parseJavaMajorVersion(specificationVersion);
  const executable = await realpath(join(javaHome, "bin", "java"));

  return {
    executable,
    version,
    majorVersion,
  };
}

async function resolveMacJavaHome(
  majorVersion: number,
  env: NodeJS.ProcessEnv,
): Promise<string | undefined> {
  try {
    const { stdout } = await runExecutable(
      "/usr/libexec/java_home",
      ["-v", String(majorVersion), "-F"],
      env,
    );
    const javaHome = stdout.trim();
    return javaHome.length > 0 ? javaHome : undefined;
  } catch {
    return undefined;
  }
}

async function resolveSdkmanMajorVersion(
  majorVersion: number,
  candidatesDirectory: string,
  inspect: (command: string) => Promise<InspectedJavaRuntime>,
): Promise<ResolvedJavaRuntime | undefined> {
  const currentRuntime = await tryInspect(
    inspect,
    join(candidatesDirectory, "current", "bin", "java"),
  );
  const matchingCurrent =
    currentRuntime?.majorVersion === majorVersion ? currentRuntime : undefined;

  let entries;
  try {
    entries = await readdir(candidatesDirectory, { withFileTypes: true });
  } catch {
    return matchingCurrent === undefined
      ? undefined
      : withSource(matchingCurrent, "sdkman", "current");
  }

  const candidateIds = entries
    .filter(
      (entry) =>
        entry.name !== "current" &&
        (entry.isDirectory() || entry.isSymbolicLink()) &&
        looksLikeMajorVersion(entry.name, majorVersion),
    )
    .map((entry) => entry.name)
    .sort();

  const inspected = await Promise.all(
    candidateIds.map(async (candidateId) => {
      const runtime = await tryInspect(
        inspect,
        join(candidatesDirectory, candidateId, "bin", "java"),
      );
      return runtime?.majorVersion === majorVersion
        ? { candidateId, runtime }
        : undefined;
    }),
  );

  const matching = new Map<
    string,
    { candidateId: string; runtime: InspectedJavaRuntime }
  >();
  for (const candidate of inspected) {
    if (candidate !== undefined && !matching.has(candidate.runtime.executable)) {
      matching.set(candidate.runtime.executable, candidate);
    }
  }

  if (matching.size === 0) {
    return matchingCurrent === undefined
      ? undefined
      : withSource(matchingCurrent, "sdkman", "current");
  }

  if (matching.size > 1) {
    const candidates = [...matching.values()].map(
      (candidate) => candidate.candidateId,
    );
    throw new JavaRuntimeResolutionError(
      `Multiple SDKMAN Java ${majorVersion} runtimes were found: ${candidates.join(
        ", ",
      )}. Retry with javaVersion set to one exact SDKMAN identifier.`,
      candidates,
    );
  }

  const selected = matching.values().next().value;
  if (selected === undefined) {
    return undefined;
  }
  return withSource(
    selected.runtime,
    "sdkman",
    selected.candidateId,
  );
}

function withSource(
  runtime: InspectedJavaRuntime,
  source: ResolvedJavaRuntime["source"],
  sdkmanId?: string,
): ResolvedJavaRuntime {
  const resolved: ResolvedJavaRuntime = {
    ...runtime,
    source,
  };
  if (sdkmanId !== undefined) {
    resolved.sdkmanId = sdkmanId;
  }
  return resolved;
}

async function tryInspect(
  inspect: (command: string) => Promise<InspectedJavaRuntime>,
  command: string,
): Promise<InspectedJavaRuntime | undefined> {
  try {
    return await inspect(command);
  } catch {
    return undefined;
  }
}

function validateMajorVersion(version: number): void {
  if (!Number.isInteger(version) || version < 8) {
    throw new JavaRuntimeResolutionError(
      "javaVersion must be an integer greater than or equal to 8",
    );
  }
}

function validateSdkmanId(version: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9._+-]*$/u.test(version)) {
    throw new JavaRuntimeResolutionError(
      "String javaVersion must be an exact SDKMAN identifier",
    );
  }
}

function looksLikeMajorVersion(candidateId: string, majorVersion: number): boolean {
  return new RegExp(`^${majorVersion}(?:[._+-]|$)`, "u").test(candidateId);
}

function readJavaProperty(output: string, property: string): string {
  const escapedProperty = property.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const match = new RegExp(
    `^\\s*${escapedProperty}\\s*=\\s*(.+?)\\s*$`,
    "mu",
  ).exec(output);
  if (!match?.[1]) {
    throw new Error(`Java did not report ${property}`);
  }
  return match[1];
}

function parseJavaMajorVersion(version: string): number {
  const major = version.startsWith("1.")
    ? Number.parseInt(version.slice(2).split(".")[0] ?? "", 10)
    : Number.parseInt(version.split(".")[0] ?? "", 10);
  if (!Number.isInteger(major)) {
    throw new Error(`Java reported an invalid specification version: ${version}`);
  }
  return major;
}

function runExecutable(
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      [...args],
      {
        env,
        encoding: "utf8",
        timeout: 5_000,
        maxBuffer: 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(error);
          return;
        }
        resolve({ stdout, stderr });
      },
    );
  });
}

function readOptionalEnv(
  env: NodeJS.ProcessEnv,
  name: string,
): string | undefined {
  const value = env[name]?.trim();
  return value === undefined || value.length === 0 ? undefined : value;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
