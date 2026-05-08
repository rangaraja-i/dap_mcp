import { DapAdapterExitedError } from "../dap/errors.js";
import type { DapExit } from "../dap/client.js";

export type DebugSessionState = "starting" | "active" | "stopped" | "failed";

export interface DebugSessionSnapshot {
  id: string;
  strategyId: string;
  state: DebugSessionState;
  createdAt: number;
  updatedAt: number;
  failureReason?: string;
}

export interface DebugAdapterConnection {
  onExit(listener: (exit: DapExit) => void): () => void;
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
  adapter?: DebugAdapterConnection;
  cleanup?: () => Promise<void> | void;
  unsubscribeExit?: () => void;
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

  private createSession(strategyId: string): InternalSession {
    const timestamp = this.now();
    const session: InternalSession = {
      id: this.createId(),
      strategyId,
      state: "starting",
      createdAt: timestamp,
      updatedAt: timestamp,
      cleanupDone: false,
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
    await session.adapter?.dispose();
    await session.cleanup?.();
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

    return snapshot;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
