import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { parseArgs } from "node:util";

const PART = /^\/v1\/attempts\/(?<attempt>\d+)\/(?<kind>chunks|speakers)\/(?<seq>\d+)$/u;

const emit = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);

export const startReceiver = ({ host, port, out, unavailable, staleChunksFrom = Infinity }) => {
  let refusalsLeft = unavailable;
  mkdirSync(out, { recursive: true });

  const store = (request, body) => {
    if (request.method === "POST" && request.url === "/v1/reports") {
      const envelope = JSON.parse(body.toString("utf8"));
      appendFileSync(join(out, "reports.jsonl"), `${JSON.stringify(envelope)}\n`);
      emit({ kind: "report", ...envelope });

      return 204;
    }

    const part = PART.exec(request.url ?? "")?.groups;

    if (request.method !== "PUT" || part === undefined) return 404;
    const attempt = Number(part.attempt);
    const seq = Number(part.seq);
    const directory = join(out, `attempt-${part.attempt}`, part.kind);
    mkdirSync(directory, { recursive: true });

    if (part.kind === "chunks" && seq >= staleChunksFrom) {
      emit({ kind: "stale", url: request.url });

      return 409;
    }

    if (part.kind === "chunks") {
      const file = join(directory, `${part.seq.padStart(6, "0")}.ogg`);
      writeFileSync(file, body);
      emit({
        kind: "chunk",
        attempt,
        seq,
        file,
        bytes: body.length,
        startedAt: request.headers["x-started-at"] ?? null,
        durationMs: Number(request.headers["x-duration-ms"] ?? "NaN"),
      });

      return 204;
    }

    const file = join(directory, `${part.seq.padStart(6, "0")}.jsonl`);

    const turns = body
      .toString("utf8")
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line));

    writeFileSync(file, body);
    emit({ kind: "speakers", attempt, seq, file, turns });

    return 204;
  };

  const server = createServer((request, response) => {
    const parts = [];
    request.on("data", (part) => parts.push(part));
    request.on("end", () => {
      if (refusalsLeft > 0) {
        refusalsLeft -= 1;
        emit({ kind: "refused", method: request.method, url: request.url });
        response.writeHead(503).end();

        return;
      }

      const status = store(request, Buffer.concat(parts));
      response.writeHead(status).end();
    });
  });

  server.listen(port, host, () => emit({ kind: "listening", host, port: server.address().port }));

  return server;
};

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      host: { type: "string", default: "127.0.0.1" },
      port: { type: "string", default: "8787" },
      out: { type: "string", default: ".scratch/bot-reports" },
      unavailable: { type: "string", default: "0" },
      "stale-chunks-from": { type: "string" },
    },
  });

  const server = startReceiver({
    host: values.host,
    port: Number(values.port),
    out: values.out,
    unavailable: Number(values.unavailable),
    staleChunksFrom: Number(values["stale-chunks-from"] ?? Infinity),
  });

  process.on("SIGTERM", () => server.close());
  process.on("SIGINT", () => server.close());
}
