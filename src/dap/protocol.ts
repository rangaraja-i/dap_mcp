import type { DebugProtocol } from "@vscode/debugprotocol";
import { DapProtocolError } from "./errors.js";

export type DapMessage = DebugProtocol.ProtocolMessage;

const HEADER_END = "\r\n\r\n";

// DAP uses Content-Length framed JSON over streams.
export function encodeDapMessage(message: DapMessage): Buffer {
  const payload = JSON.stringify(message);
  const header = `Content-Length: ${Buffer.byteLength(payload, "utf8")}${HEADER_END}`;
  return Buffer.from(header + payload, "utf8");
}

export class DapMessageParser {
  private buffer = Buffer.alloc(0);

  // Streams can split or merge DAP packets, so keep unread bytes between chunks.
  push(chunk: Buffer): DapMessage[] {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    const messages: DapMessage[] = [];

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
      messages.push(JSON.parse(payload) as DapMessage);
    }
  }

  private readContentLength(header: string): number {
    const match = /Content-Length: (\d+)/i.exec(header);
    if (!match?.[1]) {
      throw new DapProtocolError(`Missing Content-Length header: ${header}`);
    }

    return Number(match[1]);
  }
}
