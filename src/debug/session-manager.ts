import { DapAdapterExitedError } from "../dap/errors.js";
import type { DapExit } from "../dap/client.js";
import type { DebugProtocol } from "@vscode/debugprotocol";

export type DebugSessionState = "starting" | "active" | "stopped" | "failed";
export type DebugExecutionState = "running" | "paused";

export interface DebugRuntimeSnapshot {
  executionState: DebugExecutionState;
  activeThreadId?: number;
  pauseReason?: string;
  hitBreakpointIds?: number[];
  exception?: {
    threadId?: number;
    text?: string;
    description?: string;
  };
}

export interface DebugBreakpointSet {
  sourcePath: string;
  breakpoints: DebugProtocol.Breakpoint[];
}

export interface DebugSessionSnapshot {
  id: string;
  strategyId: string;
  state: DebugSessionState;
  createdAt: number;
  updatedAt: number;
  failureReason?: string;
  runtime?: DebugRuntimeSnapshot;
  breakpoints?: DebugBreakpointSet[];
}

export interface DebugAdapterConnection {
  onExit(listener: (exit: DapExit) => void): () => void;
  onEvent?(listener: (event: DebugProtocol.Event) => void): () => void;
  sendRequest?<TArgs = unknown, TBody = unknown>(
    command: string,
    args?: TArgs,
  ): Promise<{ body?: TBody }>;
  dispose(): Promise<void>;
}

export interface LaunchContext {
  sessionId: string;
}

export interface LaunchedDebugSession {
  adapter: DebugAdapterConnection;
  cleanup?: () => Promise<void> | void;
}

export interface LaunchStrategy<TConfig = unknown> {
  id: string;
  start(config: TConfig, context: LaunchContext): Promise<LaunchedDebugSession>;
}

export interface DebugSessionManagerOptions {
  createId?: () => string;
  now?: () => number;
}

type InternalSession = {
  id: string;
  strategyId: string;
  state: DebugSessionState;
  createdAt: number;
  updatedAt: number;
  cleanupDone: boolean;
  failureReason?: string;
  runtime?: DebugRuntimeSnapshot;
  breakpoints: Map<string, DebugProtocol.Breakpoint[]>;
  adapter?: DebugAdapterConnection;
  cleanup?: () => Promise<void> | void;
  unsubscribeExit?: () => void;
  unsubscribeEvent?: () => void;
};

export class DebugSessionNotFoundError extends Error {
  constructor(sessionId: string) {
    super(`Debug session not found: ${sessionId}`);
    this.name = "DebugSessionNotFoundError";
  }
}

// Coordinates strategy-owned startup with session state and cleanup.
export class DebugSessionManager {
  private readonly sessions = new Map<string, InternalSession>();
  private readonly createId: () => string;
  private readonly now: () => number;
  private nextId = 1;

  constructor(options: DebugSessionManagerOptions = {}) {
    this.createId = options.createId ?? (() => `debug-session-${this.nextId++}`);
    this.now = options.now ?? (() => Date.now());
  }

  async startSession<TConfig>(
    strategy: LaunchStrategy<TConfig>,
    config: TConfig,
  ): Promise<DebugSessionSnapshot> {
    const session = this.createSession(strategy.id);

    try {
      const launched = await strategy.start(config, { sessionId: session.id });
      session.adapter = launched.adapter;
      if (launched.cleanup) {
        session.cleanup = launched.cleanup;
      }
      session.unsubscribeExit = launched.adapter.onExit((exit) => {
        void this.failFromAdapterExit(session, exit);
      });
      if (launched.adapter.onEvent) {
        session.unsubscribeEvent = launched.adapter.onEvent((event) => {
          this.applyAdapterEvent(session, event);
        });
      }
      this.transition(session, "active");
      return this.toSnapshot(session);
    } catch (error) {
      this.transition(session, "failed", errorMessage(error));
      throw error;
    }
  }

  getSession(sessionId: string): DebugSessionSnapshot | undefined {
    const session = this.sessions.get(sessionId);
    return session ? this.toSnapshot(session) : undefined;
  }

  listSessions(): DebugSessionSnapshot[] {
    return [...this.sessions.values()].map((session) => this.toSnapshot(session));
  }

  async stopSession(sessionId: string): Promise<DebugSessionSnapshot> {
    const session = this.getInternalSession(sessionId);

    if (session.state !== "failed") {
      this.transition(session, "stopped");
    }

    await this.runCleanup(session);
    return this.toSnapshot(session);
  }

  async sendAdapterRequest<TArgs = unknown, TBody = unknown>(
    sessionId: string,
    command: string,
    args?: TArgs,
  ): Promise<TBody | undefined> {
    const session = this.getInternalSession(sessionId);
    if (!session.adapter?.sendRequest) {
      throw new Error(`Debug session adapter does not support DAP requests: ${sessionId}`);
    }

    const response = await session.adapter.sendRequest<TArgs, TBody>(command, args);
    return response.body;
  }

  recordBreakpoints(
    sessionId: string,
    sourcePath: string,
    breakpoints: DebugProtocol.Breakpoint[],
  ): DebugBreakpointSet[] {
    const session = this.getInternalSession(sessionId);
    if (breakpoints.length === 0) {
      session.breakpoints.delete(sourcePath);
    } else {
      session.breakpoints.set(sourcePath, breakpoints);
    }
    session.updatedAt = this.now();
    return this.listBreakpoints(sessionId);
  }

  listBreakpoints(sessionId: string): DebugBreakpointSet[] {
    const session = this.getInternalSession(sessionId);
    return [...session.breakpoints.entries()].map(([sourcePath, breakpoints]) => ({
      sourcePath,
      breakpoints,
    }));
  }

  private createSession(strategyId: string): InternalSession {
    const timestamp = this.now();
    const session: InternalSession = {
      id: this.createId(),
      strategyId,
      state: "starting",
      createdAt: timestamp,
      updatedAt: timestamp,
      cleanupDone: false,
      breakpoints: new Map(),
    };

    this.sessions.set(session.id, session);
    return session;
  }

  private async failFromAdapterExit(
    session: InternalSession,
    exit: DapExit,
  ): Promise<void> {
    if (session.state === "stopped" || session.state === "failed") {
      return;
    }

    const error = new DapAdapterExitedError(exit.code, exit.signal);
    this.transition(session, "failed", error.message);
    await this.runCleanup(session);
  }

  private async runCleanup(session: InternalSession): Promise<void> {
    if (session.cleanupDone) {
      return;
    }

    session.cleanupDone = true;
    session.unsubscribeExit?.();
    session.unsubscribeEvent?.();
    await session.adapter?.dispose();
    await session.cleanup?.();
  }

  private applyAdapterEvent(session: InternalSession, event: DebugProtocol.Event): void {
    if (event.event === "stopped") {
      this.applyStoppedEvent(session, event as DebugProtocol.StoppedEvent);
      return;
    }

    if (event.event === "continued") {
      this.applyContinuedEvent(session, event as DebugProtocol.ContinuedEvent);
    }
  }

  private applyStoppedEvent(
    session: InternalSession,
    event: DebugProtocol.StoppedEvent,
  ): void {
    const body = event.body;
    const runtime: DebugRuntimeSnapshot = {
      executionState: "paused",
      pauseReason: body.reason,
    };

    if (body.threadId !== undefined) {
      runtime.activeThreadId = body.threadId;
    }
    if (body.hitBreakpointIds !== undefined) {
      runtime.hitBreakpointIds = body.hitBreakpointIds;
    }
    if (body.reason === "exception") {
      const exception: NonNullable<DebugRuntimeSnapshot["exception"]> = {};
      if (body.threadId !== undefined) {
        exception.threadId = body.threadId;
      }
      if (body.text !== undefined) {
        exception.text = body.text;
      }
      if (body.description !== undefined) {
        exception.description = body.description;
      }
      runtime.exception = exception;
    }

    session.runtime = runtime;
    session.updatedAt = this.now();
  }

  private applyContinuedEvent(
    session: InternalSession,
    event: DebugProtocol.ContinuedEvent,
  ): void {
    const runtime: DebugRuntimeSnapshot = {
      executionState: "running",
    };

    if (event.body.threadId !== undefined) {
      runtime.activeThreadId = event.body.threadId;
    }

    session.runtime = runtime;
    session.updatedAt = this.now();
  }

  private getInternalSession(sessionId: string): InternalSession {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new DebugSessionNotFoundError(sessionId);
    }

    return session;
  }

  private transition(
    session: InternalSession,
    state: DebugSessionState,
    failureReason?: string,
  ): void {
    session.state = state;
    session.updatedAt = this.now();

    if (failureReason !== undefined) {
      session.failureReason = failureReason;
    }
  }

  private toSnapshot(session: InternalSession): DebugSessionSnapshot {
    const snapshot: DebugSessionSnapshot = {
      id: session.id,
      strategyId: session.strategyId,
      state: session.state,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
    };

    if (session.failureReason !== undefined) {
      snapshot.failureReason = session.failureReason;
    }
    if (session.runtime !== undefined) {
      snapshot.runtime = session.runtime;
    }
    if (session.breakpoints.size > 0) {
      snapshot.breakpoints = this.listBreakpoints(session.id);
    }

    return snapshot;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
