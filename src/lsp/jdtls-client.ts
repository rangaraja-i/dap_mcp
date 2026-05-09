import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";

interface JsonRpcResponseError {
  code: number;
  message: string;
  data?: unknown;
}

interface JsonRpcMessage {
  jsonrpc?: "2.0";
  id?: number | string;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: JsonRpcResponseError;
}

interface PendingRequest {
  method: string;
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
}

export interface JdtlsClientOptions {
  command: string;
  args?: readonly string[];
  cwd: string;
  javaDebugBundlePath: string;
  javaExecutable?: string;
  env?: NodeJS.ProcessEnv;
  requestTimeoutMs?: number;
  disposeTimeoutMs?: number;
}

export interface ResolveClasspathInput {
  mainClass: string;
  projectName?: string;
}

export interface ResolvedJavaClasspath {
  modulePaths: string[];
  classPaths: string[];
}

export class JdtlsRequestError extends Error {
  constructor(
    readonly method: string,
    readonly code: number,
    message: string,
  ) {
    super(`JDT LS request "${method}" failed: ${message}`);
    this.name = "JdtlsRequestError";
  }
}

export class JdtlsClient {
  private readonly parser = new JsonRpcMessageParser();
  private readonly pending = new Map<number | string, PendingRequest>();
  private readonly requestTimeoutMs: number;
  private readonly disposeTimeoutMs: number;
  private readonly rootUri: string;
  private nextId = 1;
  private initialized = false;
  private disposed = false;
  private exitInfo: { code: number | null; signal: NodeJS.Signals | null } | undefined;
  private stderr = "";

  private constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    private readonly options: JdtlsClientOptions,
  ) {
    this.requestTimeoutMs = options.requestTimeoutMs ?? 30_000;
    this.disposeTimeoutMs = options.disposeTimeoutMs ?? 2_000;
    this.rootUri = pathToFileURL(options.cwd).toString();

    this.child.stdout.on("data", (chunk: Buffer) => {
      this.handleData(chunk);
    });
    this.child.stderr.on("data", (chunk: Buffer) => {
      this.stderr += chunk.toString("utf8");
    });
    this.child.on("exit", (code, signal) => {
      this.exitInfo = { code, signal };
      this.rejectPending(this.createExitError());
    });
    this.child.on("error", (error) => {
      this.exitInfo = { code: null, signal: null };
      this.rejectPending(error);
    });
  }

  static spawn(options: JdtlsClientOptions): JdtlsClient {
    const child = spawn(options.command, buildJdtlsArgs(options), {
      cwd: options.cwd,
      env: {
        ...process.env,
        ...(options.env ?? {}),
      },
      stdio: "pipe",
    });

    return new JdtlsClient(child, options);
  }

  async initialize(): Promise<void> {
    if (this.initialized) {
      return;
    }

    await this.sendRequest("initialize", this.buildInitializeParams());
    this.sendNotification("initialized", {});
    this.initialized = true;
  }

  async startDebugSession(): Promise<number> {
    const port = await this.sendRequest("workspace/executeCommand", {
      command: "vscode.java.startDebugSession",
      arguments: [],
    });

    if (!Number.isInteger(port)) {
      throw new Error(`JDT LS returned an invalid Java debug server port: ${String(port)}`);
    }

    return port as number;
  }

  async resolveClasspath(
    input: ResolveClasspathInput,
  ): Promise<ResolvedJavaClasspath> {
    const result = await this.sendRequest("workspace/executeCommand", {
      command: "vscode.java.resolveClasspath",
      arguments: [input.mainClass, input.projectName ?? "", "runtime"],
    });

    return readResolvedJavaClasspath(result);
  }

  async dispose(): Promise<void> {
    if (this.disposed) {
      return;
    }

    this.disposed = true;
    this.child.stdin.end();

    if (!this.exitInfo && !this.child.killed) {
      this.child.kill();
    }

    await this.waitForExitAfterDispose();
  }

  private waitForExitAfterDispose(): Promise<void> {
    return new Promise((resolve) => {
      if (this.exitInfo) {
        resolve();
        return;
      }

      const forceKill = setTimeout(() => {
        if (!this.exitInfo) {
          this.child.kill("SIGKILL");
        }
      }, this.disposeTimeoutMs);
      const giveUp = setTimeout(resolve, this.disposeTimeoutMs + 1_000);

      this.child.once("exit", () => {
        clearTimeout(forceKill);
        clearTimeout(giveUp);
        resolve();
      });
    });
  }

  private buildInitializeParams(): Record<string, unknown> {
    return {
      processId: process.pid,
      clientInfo: {
        name: "ai-editor",
      },
      rootPath: this.options.cwd,
      rootUri: this.rootUri,
      capabilities: {
        workspace: {
          configuration: true,
          workspaceFolders: true,
        },
      },
      initializationOptions: {
        bundles: [this.options.javaDebugBundlePath],
      },
      workspaceFolders: [
        {
          uri: this.rootUri,
          name: basename(this.options.cwd),
        },
      ],
    };
  }

  private sendRequest(method: string, params?: unknown): Promise<unknown> {
    if (this.exitInfo) {
      return Promise.reject(this.createExitError());
    }

    const id = this.nextId++;
    const request: JsonRpcMessage = {
      jsonrpc: "2.0",
      id,
      method,
    };
    if (params !== undefined) {
      request.params = params;
    }

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`JDT LS request "${method}" timed out`));
      }, this.requestTimeoutMs);

      this.pending.set(id, {
        method,
        resolve,
        reject,
        timeout,
      });

      this.child.stdin.write(encodeJsonRpcMessage(request), (error) => {
        if (!error) {
          return;
        }

        const pending = this.pending.get(id);
        if (!pending) {
          return;
        }

        clearTimeout(pending.timeout);
        this.pending.delete(id);
        pending.reject(error);
      });
    });
  }

  private sendNotification(method: string, params?: unknown): void {
    const notification: JsonRpcMessage = {
      jsonrpc: "2.0",
      method,
    };
    if (params !== undefined) {
      notification.params = params;
    }

    this.child.stdin.write(encodeJsonRpcMessage(notification));
  }

  private handleData(chunk: Buffer): void {
    let messages: JsonRpcMessage[];

    try {
      messages = this.parser.push(chunk);
    } catch (error) {
      this.rejectPending(error instanceof Error ? error : new Error(String(error)));
      return;
    }

    for (const message of messages) {
      this.handleMessage(message);
    }
  }

  private handleMessage(message: JsonRpcMessage): void {
    if (message.id !== undefined && message.method === undefined) {
      this.handleResponse(message);
      return;
    }

    if (message.id !== undefined && message.method !== undefined) {
      this.handleServerRequest(message);
    }
  }

  private handleResponse(response: JsonRpcMessage): void {
    const pending = this.pending.get(response.id!);
    if (!pending) {
      return;
    }

    clearTimeout(pending.timeout);
    this.pending.delete(response.id!);

    if (response.error) {
      pending.reject(
        new JdtlsRequestError(
          pending.method,
          response.error.code,
          response.error.message,
        ),
      );
      return;
    }

    pending.resolve(response.result);
  }

  private handleServerRequest(request: JsonRpcMessage): void {
    if (request.id === undefined) {
      return;
    }

    const result = this.readServerRequestResult(request.method);
    const response: JsonRpcMessage = {
      jsonrpc: "2.0",
      id: request.id,
      result,
    };
    this.child.stdin.write(encodeJsonRpcMessage(response));
  }

  private readServerRequestResult(method: string | undefined): unknown {
    if (method === "workspace/workspaceFolders") {
      return [
        {
          uri: this.rootUri,
          name: basename(this.options.cwd),
        },
      ];
    }

    if (method === "workspace/configuration") {
      return [];
    }

    return null;
  }

  private rejectPending(error: Error): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timeout);
      pending.reject(error);
      this.pending.delete(id);
    }
  }

  private createExitError(): Error {
    const code = this.exitInfo?.code ?? null;
    const signal = this.exitInfo?.signal ?? null;
    const stderr = this.stderr.trim();
    const suffix = stderr ? `: ${stderr}` : "";
    return new Error(
      `JDT LS exited with code ${code ?? "null"} and signal ${signal ?? "null"}${suffix}`,
    );
  }
}

const HEADER_END = "\r\n\r\n";

function readResolvedJavaClasspath(result: unknown): ResolvedJavaClasspath {
  if (
    !Array.isArray(result) ||
    result.length < 2 ||
    !isStringArray(result[0]) ||
    !isStringArray(result[1])
  ) {
    throw new Error(
      `JDT LS returned an invalid Java classpath resolution: ${JSON.stringify(result)}`,
    );
  }

  return {
    modulePaths: result[0],
    classPaths: result[1],
  };
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function buildJdtlsArgs(options: JdtlsClientOptions): string[] {
  const args = [...(options.args ?? [])];
  if (options.javaExecutable) {
    args.push("--java-executable", options.javaExecutable);
  }
  return args;
}

function encodeJsonRpcMessage(message: JsonRpcMessage): Buffer {
  const payload = JSON.stringify(message);
  const header = `Content-Length: ${Buffer.byteLength(payload, "utf8")}${HEADER_END}`;
  return Buffer.from(header + payload, "utf8");
}

class JsonRpcMessageParser {
  private buffer = Buffer.alloc(0);

  push(chunk: Buffer): JsonRpcMessage[] {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    const messages: JsonRpcMessage[] = [];

    while (true) {
      const headerEnd = this.buffer.indexOf(HEADER_END);
      if (headerEnd === -1) {
        return messages;
      }

      const header = this.buffer.subarray(0, headerEnd).toString("utf8");
      const contentLength = this.readContentLength(header);
      const messageStart = headerEnd + HEADER_END.length;
      const messageEnd = messageStart + contentLength;

      if (this.buffer.length < messageEnd) {
        return messages;
      }

      const payload = this.buffer.subarray(messageStart, messageEnd).toString("utf8");
      this.buffer = this.buffer.subarray(messageEnd);
      messages.push(JSON.parse(payload) as JsonRpcMessage);
    }
  }

  private readContentLength(header: string): number {
    const match = /Content-Length: (\d+)/i.exec(header);
    if (!match?.[1]) {
      throw new Error(`Missing Content-Length header: ${header}`);
    }

    return Number(match[1]);
  }
}
