import { DapAdapterExitedError } from "../dap/errors.js";
import type { DapExit } from "../dap/client.js";
import type { DebugProtocol } from "@vscode/debugprotocol";
import path from "node:path";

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

export interface DebugEventRecord {
  id: number;
  timestamp: number;
  event: string;
  body?: unknown;
}

export interface DebugOutputRecord {
  id: number;
  eventId: number;
  timestamp: number;
  category?: string;
  output: string;
  source?: DebugProtocol.Source;
  line?: number;
  column?: number;
}

export interface DebugEventFilter {
  eventTypes?: string[];
  afterEventId?: number;
  limit?: number;
}

export interface DebugOutputFilter {
  categories?: string[];
  afterEventId?: number;
  limit?: number;
}

export interface WaitForDebugEventOptions extends DebugEventFilter {
  timeoutMs: number;
}

export interface DebugEventNotification {
  sessionId: string;
  event: DebugEventRecord;
}

export interface DebugSessionSnapshot {
  id: string;
  strategyId: string;
  state: DebugSessionState;
  createdAt: number;
  updatedAt: number;
  workspaceRoot?: string;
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
    timeoutMs?: number,
  ): Promise<{ body?: TBody }>;
  dispose(): Promise<void>;
}

export interface LaunchContext {
  sessionId: string;
}

export interface LaunchedDebugSession {
  adapter: DebugAdapterConnection;
  workspaceRoot?: string;
  cleanup?: () => Promise<void> | void;
}

export interface LaunchStrategyConfigExample {
  name: string;
  description?: string;
  config: unknown;
}

export interface LaunchStrategyMetadata {
  title: string;
  description: string;
  requiredConfig: readonly string[];
  optionalConfig: readonly string[];
  configSchema: Record<string, unknown>;
  examples: readonly LaunchStrategyConfigExample[];
  prerequisites?: readonly string[];
}

export interface LaunchStrategy<TConfig = unknown> {
  id: string;
  metadata: LaunchStrategyMetadata;
  validateConfig(config: unknown): TConfig;
  start(config: TConfig, context: LaunchContext): Promise<LaunchedDebugSession>;
}

export type LaunchStrategyRegistry = Record<string, LaunchStrategy<any>>;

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
  workspaceRoot?: string;
  breakpoints: Map<string, DebugProtocol.Breakpoint[]>;
  nextEventId: number;
  nextOutputId: number;
  events: DebugEventRecord[];
  output: DebugOutputRecord[];
  eventWaiters: Set<DebugEventWaiter>;
  adapter?: DebugAdapterConnection;
  cleanup?: () => Promise<void> | void;
  unsubscribeExit?: () => void;
  unsubscribeEvent?: () => void;
};

type DebugEventWaiter = {
  filter: DebugEventFilter;
  resolve: (event: DebugEventRecord) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

const MAX_EVENT_RECORDS = 200;
const MAX_OUTPUT_RECORDS = 200;
const DISCONNECT_TIMEOUT_MS = 2_000;

export class DebugSessionNotFoundError extends Error {
  constructor(sessionId: string) {
    super(`Debug session not found: ${sessionId}`);
    this.name = "DebugSessionNotFoundError";
  }
}

// Coordinates strategy-owned startup with session state and cleanup.
export class DebugSessionManager {
  private readonly sessions = new Map<string, InternalSession>();
  private readonly debugEventListeners = new Set<
    (notification: DebugEventNotification) => void
  >();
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
      if (launched.workspaceRoot !== undefined) {
        session.workspaceRoot = path.resolve(launched.workspaceRoot);
      }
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

  async stopAllSessions(): Promise<DebugSessionSnapshot[]> {
    const snapshots: DebugSessionSnapshot[] = [];

    for (const session of this.sessions.values()) {
      if (session.state !== "failed") {
        this.transition(session, "stopped");
      }
      await this.runCleanup(session);
      snapshots.push(this.toSnapshot(session));
    }

    return snapshots;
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

  listDebugEvents(
    sessionId: string,
    filter: DebugEventFilter = {},
  ): DebugEventRecord[] {
    const session = this.getInternalSession(sessionId);
    return applyLimit(
      session.events.filter((event) => matchesEventFilter(event, filter)),
      filter.limit,
    );
  }

  listDebugOutput(
    sessionId: string,
    filter: DebugOutputFilter = {},
  ): DebugOutputRecord[] {
    const session = this.getInternalSession(sessionId);
    return applyLimit(
      session.output.filter((output) => matchesOutputFilter(output, filter)),
      filter.limit,
    );
  }

  waitForDebugEvent(
    sessionId: string,
    options: WaitForDebugEventOptions,
  ): Promise<DebugEventRecord> {
    const session = this.getInternalSession(sessionId);
    const existing = session.events.find((event) =>
      matchesEventFilter(event, options),
    );
    if (existing !== undefined) {
      return Promise.resolve(existing);
    }

    return new Promise((resolve, reject) => {
      const waiter: DebugEventWaiter = {
        filter: options,
        resolve,
        reject,
        timer: setTimeout(() => {
          session.eventWaiters.delete(waiter);
          reject(new Error(`Timed out waiting for debug event after ${options.timeoutMs}ms`));
        }, options.timeoutMs),
      };
      session.eventWaiters.add(waiter);
    });
  }

  onDebugEvent(listener: (notification: DebugEventNotification) => void): () => void {
    this.debugEventListeners.add(listener);
    return () => this.debugEventListeners.delete(listener);
  }

  resolveSourcePath(sessionId: string, sourcePath: string): string {
    const session = this.getInternalSession(sessionId);
    if (path.isAbsolute(sourcePath)) {
      return path.normalize(sourcePath);
    }
    if (session.workspaceRoot !== undefined) {
      return path.resolve(session.workspaceRoot, sourcePath);
    }

    return sourcePath;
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
      nextEventId: 1,
      nextOutputId: 1,
      events: [],
      output: [],
      eventWaiters: new Set(),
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
    this.rejectEventWaiters(session, new Error(`Debug session stopped: ${session.id}`));
    await this.disconnectDebuggee(session);
    await session.adapter?.dispose();
    await session.cleanup?.();
  }

  private async disconnectDebuggee(session: InternalSession): Promise<void> {
    if (session.state !== "stopped" || !session.adapter?.sendRequest) {
      return;
    }

    try {
      await session.adapter.sendRequest<DebugProtocol.DisconnectArguments>(
        "disconnect",
        { terminateDebuggee: true },
        DISCONNECT_TIMEOUT_MS,
      );
    } catch {
      // Cleanup should still dispose local resources if the adapter is already gone.
    }
  }

  private applyAdapterEvent(session: InternalSession, event: DebugProtocol.Event): void {
    const record = this.recordDebugEvent(session, event);
    if (event.event === "output") {
      this.recordDebugOutput(session, record, event as DebugProtocol.OutputEvent);
    }

    if (event.event === "stopped") {
      this.applyStoppedEvent(session, event as DebugProtocol.StoppedEvent);
      return;
    }

    if (event.event === "continued") {
      this.applyContinuedEvent(session, event as DebugProtocol.ContinuedEvent);
    }
  }

  private recordDebugEvent(
    session: InternalSession,
    event: DebugProtocol.Event,
  ): DebugEventRecord {
    const record: DebugEventRecord = {
      id: session.nextEventId++,
      timestamp: this.now(),
      event: event.event,
    };
    if (event.body !== undefined) {
      record.body = event.body;
    }

    session.events.push(record);
    trimToMax(session.events, MAX_EVENT_RECORDS);
    this.resolveEventWaiters(session, record);
    this.notifyDebugEventListeners(session, record);
    return record;
  }

  private notifyDebugEventListeners(
    session: InternalSession,
    event: DebugEventRecord,
  ): void {
    for (const listener of this.debugEventListeners) {
      listener({ sessionId: session.id, event });
    }
  }

  private recordDebugOutput(
    session: InternalSession,
    event: DebugEventRecord,
    outputEvent: DebugProtocol.OutputEvent,
  ): void {
    const body = outputEvent.body;
    const record: DebugOutputRecord = {
      id: session.nextOutputId++,
      eventId: event.id,
      timestamp: event.timestamp,
      output: body.output,
    };
    if (body.category !== undefined) {
      record.category = body.category;
    }
    if (body.source !== undefined) {
      record.source = body.source;
    }
    if (body.line !== undefined) {
      record.line = body.line;
    }
    if (body.column !== undefined) {
      record.column = body.column;
    }

    session.output.push(record);
    trimToMax(session.output, MAX_OUTPUT_RECORDS);
  }

  private resolveEventWaiters(
    session: InternalSession,
    event: DebugEventRecord,
  ): void {
    for (const waiter of session.eventWaiters) {
      if (matchesEventFilter(event, waiter.filter)) {
        clearTimeout(waiter.timer);
        session.eventWaiters.delete(waiter);
        waiter.resolve(event);
      }
    }
  }

  private rejectEventWaiters(session: InternalSession, error: Error): void {
    for (const waiter of session.eventWaiters) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    session.eventWaiters.clear();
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
    if (state === "stopped") {
      delete session.runtime;
    }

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
    if (session.workspaceRoot !== undefined) {
      snapshot.workspaceRoot = session.workspaceRoot;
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

function matchesEventFilter(
  event: DebugEventRecord,
  filter: DebugEventFilter,
): boolean {
  if (filter.afterEventId !== undefined && event.id <= filter.afterEventId) {
    return false;
  }
  if (
    filter.eventTypes !== undefined &&
    filter.eventTypes.length > 0 &&
    !filter.eventTypes.includes(event.event)
  ) {
    return false;
  }

  return true;
}

function matchesOutputFilter(
  output: DebugOutputRecord,
  filter: DebugOutputFilter,
): boolean {
  if (filter.afterEventId !== undefined && output.eventId <= filter.afterEventId) {
    return false;
  }
  if (
    filter.categories !== undefined &&
    filter.categories.length > 0 &&
    (output.category === undefined || !filter.categories.includes(output.category))
  ) {
    return false;
  }

  return true;
}

function applyLimit<T>(items: T[], limit: number | undefined): T[] {
  if (limit === undefined || items.length <= limit) {
    return items;
  }

  return items.slice(items.length - limit);
}

function trimToMax<T>(items: T[], max: number): void {
  if (items.length > max) {
    items.splice(0, items.length - max);
  }
}
