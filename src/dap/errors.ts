// DAP errors keep protocol context so higher layers can return useful MCP errors.
export class DapRequestTimeoutError extends Error {
  readonly command: string;
  readonly seq: number;
  readonly timeoutMs: number;

  constructor(command: string, seq: number, timeoutMs: number) {
    super(`DAP request "${command}" timed out after ${timeoutMs}ms`);
    this.name = "DapRequestTimeoutError";
    this.command = command;
    this.seq = seq;
    this.timeoutMs = timeoutMs;
  }
}

export class DapAdapterExitedError extends Error {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;

  constructor(code: number | null, signal: NodeJS.Signals | null) {
    super(`DAP adapter exited with code ${code ?? "null"} and signal ${signal ?? "null"}`);
    this.name = "DapAdapterExitedError";
    this.code = code;
    this.signal = signal;
  }
}

export class DapRequestFailedError extends Error {
  readonly command: string;
  readonly seq: number;

  constructor(command: string, seq: number, message: string) {
    super(`DAP request "${command}" failed: ${message}`);
    this.name = "DapRequestFailedError";
    this.command = command;
    this.seq = seq;
  }
}

export class DapProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DapProtocolError";
  }
}
