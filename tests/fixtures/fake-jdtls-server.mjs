let nextSeq = 1;
let buffer = Buffer.alloc(0);
let initialized = false;

if (process.argv[2] === "exit-with-stderr") {
  process.stderr.write("Exception: jdtls requires at least Java 21\n");
  process.exit(1);
}

if (process.argv[2] === "slow-exit-on-sigterm") {
  const keepAlive = setInterval(() => undefined, 1000);
  process.on("SIGTERM", () => {
    setTimeout(() => {
      clearInterval(keepAlive);
      process.exit(0);
    }, 250);
  });
}

function writeMessage(message) {
  const payload = JSON.stringify(message);
  const header = `Content-Length: ${Buffer.byteLength(payload, "utf8")}\r\n\r\n`;
  process.stdout.write(header + payload);
}

function writeResponse(request, result) {
  writeMessage({
    jsonrpc: "2.0",
    id: request.id,
    result,
  });
}

function writeError(request, message) {
  writeMessage({
    jsonrpc: "2.0",
    id: request.id,
    error: {
      code: -32602,
      message,
    },
  });
}

function handleRequest(message) {
  if (message.method === "initialize") {
    const expectedJavaExecutable = process.env.EXPECTED_JAVA_EXECUTABLE;
    if (
      expectedJavaExecutable &&
      !process.argv.includes("--java-executable") &&
      !process.argv.includes(`--java-executable=${expectedJavaExecutable}`)
    ) {
      writeError(message, "java executable was not passed to jdtls");
      return;
    }

    if (
      expectedJavaExecutable &&
      process.argv.includes("--java-executable") &&
      process.argv[process.argv.indexOf("--java-executable") + 1] !==
        expectedJavaExecutable
    ) {
      writeError(message, "wrong java executable was passed to jdtls");
      return;
    }

    const bundles = message.params?.initializationOptions?.bundles ?? [];
    if (bundles[0] !== process.env.EXPECTED_JAVA_DEBUG_BUNDLE) {
      writeError(message, "java debug bundle was not passed to jdtls");
      return;
    }

    writeResponse(message, {
      capabilities: {},
    });
    return;
  }

  if (message.method === "initialized") {
    initialized = true;
    return;
  }

  if (message.method === "workspace/executeCommand") {
    if (!initialized) {
      writeError(message, "initialized notification was not received");
      return;
    }

    if (message.params?.command === "vscode.java.resolveClasspath") {
      const args = message.params?.arguments ?? [];
      if (
        args[0] !== process.env.EXPECTED_MAIN_CLASS ||
        args[1] !== process.env.EXPECTED_PROJECT_NAME ||
        args[2] !== "runtime"
      ) {
        writeError(message, `unexpected resolveClasspath args: ${JSON.stringify(args)}`);
        return;
      }

      writeResponse(message, [
        ["/workspace/app/target/modules"],
        ["/workspace/app/target/classes", "/workspace/app/dependency.jar"],
      ]);
      return;
    }

    if (message.params?.command !== "vscode.java.startDebugSession") {
      writeError(message, `unexpected command: ${message.params?.command}`);
      return;
    }

    writeResponse(message, Number(process.env.DEBUG_SERVER_PORT));
    return;
  }

  writeError(message, `unexpected method: ${message.method}`);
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
