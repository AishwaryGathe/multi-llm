// The standard SSE data field can span lines and network chunks.
export async function* sseData(body) {
  let buffer = "";
  let data = [];
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += value;
      let newline;
      while ((newline = buffer.search(/[\r\n]/)) >= 0) {
        if (buffer[newline] === "\r" && newline === buffer.length - 1) break;
        const line = buffer.slice(0, newline);
        const separator = buffer.slice(newline, newline + 2) === "\r\n" ? 2 : 1;
        buffer = buffer.slice(newline + separator);
        if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
        if (!line && data.length) {
          yield data.join("\n");
          data = [];
        }
      }
    }
    if (buffer === "\r" && data.length) yield data.join("\n");
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
