const mode = process.argv[2] ?? "basic";
let nextSeq = 1;
let buffer = Buffer.alloc(0);

function writeMessage(message) {
  const payload = JSON.stringify(message);
  const header = `Content-Length: ${Buffer.byteLength(payload, "utf8")}\r\n\r\n`;
  process.stdout.write(header + payload);
}

function writeResponse(request, body = {}) {
  writeMessage({
    seq: nextSeq++,
    type: "response",
    request_seq: request.seq,
    success: true,
    command: request.command,
    body,
  });
}

function writeEvent(event, body = {}) {
  writeMessage({
    seq: nextSeq++,
    type: "event",
    event,
    body,
  });
}

function handleRequest(request) {
  if (mode === "silent") {
    return;
  }

  if (mode === "exit-on-request") {
    process.exit(42);
  }

  if (request.command === "initialize") {
    writeResponse(request, { supportsConfigurationDoneRequest: true });
    writeEvent("initialized");
    return;
  }

  if (request.command === "slow") {
    setTimeout(() => writeResponse(request, { label: "slow" }), 50);
    return;
  }

  if (request.command === "fast") {
    writeResponse(request, { label: "fast" });
    return;
  }

  writeResponse(request);
}

function parseMessages() {
  while (true) {
    const headerEnd = buffer.indexOf("\r\n\r\n");
    if (headerEnd === -1) {
      return;
    }

    const header = buffer.subarray(0, headerEnd).toString("utf8");
    const lengthMatch = /Content-Length: (\d+)/i.exec(header);
    if (!lengthMatch) {
      throw new Error(`Missing Content-Length header: ${header}`);
    }

    const contentLength = Number(lengthMatch[1]);
    const messageStart = headerEnd + 4;
    const messageEnd = messageStart + contentLength;
    if (buffer.length < messageEnd) {
      return;
    }

    const payload = buffer.subarray(messageStart, messageEnd).toString("utf8");
    buffer = buffer.subarray(messageEnd);
    handleRequest(JSON.parse(payload));
  }
}

process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  parseMessages();
});

process.stdin.resume();
