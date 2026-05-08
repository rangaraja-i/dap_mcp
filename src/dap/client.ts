import type { DebugProtocol } from "@vscode/debugprotocol";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import {
  DapAdapterExitedError,
  DapProtocolError,
  DapRequestFailedError,
  DapRequestTimeoutError,
} from "./errors.js";
import { DapMessageParser, encodeDapMessage, type DapMessage } from "./protocol.js";

export interface DapClientOptions {
  command: string;
  args?: readonly string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  requestTimeoutMs?: number;
}

export interface DapExit {
  code: number | null;
  signal: NodeJS.Signals | null;
}

type PendingRequest = {
  command: string;
  resolve: (response: DebugProtocol.Response) => void;
  reject: (error: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
};

type DapClientEvents = {
  event: [DebugProtocol.Event];
  exit: [DapExit];
};

// Owns a stdio DAP adapter process and maps DAP responses back to requests.
export class DapClient {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly parser = new DapMessageParser();
  private readonly emitter = new EventEmitter<DapClientEvents>();
  private readonly pending = new Map<number, PendingRequest>();
  private readonly requestTimeoutMs: number;
  private nextSeq = 1;
  private exitInfo: DapExit | undefined;
  private disposed = false;

  private constructor(child: ChildProcessWithoutNullStreams, requestTimeoutMs: number) {
    this.child = child;
    this.requestTimeoutMs = requestTimeoutMs;

    this.child.stdout.on("data", (chunk: Buffer) => {
      this.handleData(chunk);
    });
    this.child.on("exit", (code, signal) => {
      this.handleExit({ code, signal });
    });
    this.child.on("error", (error) => {
      this.rejectPending(error);
    });
  }

  static spawn(options: DapClientOptions): DapClient {
    const child = spawn(options.command, [...(options.args ?? [])], {
      cwd: options.cwd,
      env: options.env,
      stdio: "pipe",
    });

    return new DapClient(child, options.requestTimeoutMs ?? 5_000);
  }

  sendRequest<TArgs = unknown, TBody = unknown>(
    command: string,
    args?: TArgs,
    timeoutMs = this.requestTimeoutMs,
  ): Promise<DebugProtocol.Response & { body?: TBody }> {
    if (this.exitInfo) {
      return Promise.reject(
        new DapAdapterExitedError(this.exitInfo.code, this.exitInfo.signal),
      );
    }

    const seq = this.nextSeq++;
    const request: DebugProtocol.Request = {
      seq,
      type: "request",
      command,
    };

    if (args !== undefined) {
      request.arguments = args;
    }

    return new Promise((resolve, reject) => {
      // DAP responses can arrive out of order, so request_seq is the source of truth.
      const timeout = setTimeout(() => {
        this.pending.delete(seq);
        reject(new DapRequestTimeoutError(command, seq, timeoutMs));
      }, timeoutMs);

      this.pending.set(seq, {
        command,
        resolve: resolve as (response: DebugProtocol.Response) => void,
        reject,
        timeout,
      });

      this.child.stdin.write(encodeDapMessage(request), (error) => {
        if (!error) {
          return;
        }

        const pending = this.pending.get(seq);
        if (!pending) {
          return;
        }

        clearTimeout(pending.timeout);
        this.pending.delete(seq);
        pending.reject(error);
      });
    });
  }

  onEvent(listener: (event: DebugProtocol.Event) => void): () => void {
    this.emitter.on("event", listener);
    return () => this.emitter.off("event", listener);
  }

  onExit(listener: (exit: DapExit) => void): () => void {
    this.emitter.on("exit", listener);
    return () => this.emitter.off("exit", listener);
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

    await new Promise<void>((resolve) => {
      if (this.exitInfo) {
        resolve();
        return;
      }

      this.child.once("exit", () => resolve());
    });
  }

  private handleData(chunk: Buffer): void {
    let messages: DapMessage[];

    try {
      messages = this.parser.push(chunk);
    } catch (error) {
      // A framing error makes in-flight requests unreliable; fail them immediately.
      const protocolError =
        error instanceof Error ? error : new DapProtocolError(String(error));
      this.rejectPending(protocolError);
      return;
    }

    for (const message of messages) {
      this.handleMessage(message);
    }
  }

  private handleMessage(message: DapMessage): void {
    if (message.type === "response") {
      this.handleResponse(message as DebugProtocol.Response);
      return;
    }

    if (message.type === "event") {
      this.emitter.emit("event", message as DebugProtocol.Event);
    }
  }

  private handleResponse(response: DebugProtocol.Response): void {
    const pending = this.pending.get(response.request_seq);
    if (!pending) {
      return;
    }

    clearTimeout(pending.timeout);
    this.pending.delete(response.request_seq);

    if (!response.success) {
      pending.reject(
        new DapRequestFailedError(
          response.command,
          response.request_seq,
          response.message ?? "unknown error",
        ),
      );
      return;
    }

    pending.resolve(response);
  }

  private handleExit(exit: DapExit): void {
    if (this.exitInfo) {
      return;
    }

    this.exitInfo = exit;
    // Adapter death invalidates every pending DAP request.
    this.rejectPending(new DapAdapterExitedError(exit.code, exit.signal));
    this.emitter.emit("exit", exit);
  }

  private rejectPending(error: Error): void {
    for (const [seq, pending] of this.pending) {
      clearTimeout(pending.timeout);
      pending.reject(error);
      this.pending.delete(seq);
    }
  }
}
