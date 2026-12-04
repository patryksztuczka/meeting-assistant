import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { startReceiver } from "./report-receiver.mjs";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    name: { type: "string", default: "Notetaker" },
    chat: { type: "string", default: "Recording a transcript of this meeting" },
    image: { type: "string", default: "meeting-assistant-bot:dev" },
    port: { type: "string", default: "8787" },
    out: { type: "string" },
    "lobby-minutes": { type: "string", default: "10" },
    "alone-seconds": { type: "string", default: "120" },
    "record-minutes": { type: "string", default: "240" },
    "chunk-seconds": { type: "string", default: "30" },
    fake: { type: "boolean", default: false },
  },
});

const FAKE_MEETING_LINK = "https://meet.google.com/abc-defg-hij";

const link = values.fake ? FAKE_MEETING_LINK : positionals[0];

if (link === undefined) {
  process.stderr.write(
    "Usage: node apps/bot/scripts/live-run.mjs '<meeting link>' [--name ...], or --fake\n",
  );
  process.exit(2);
}

const fakeMeeting = values.fake
  ? [
      "--volume",
      `${resolve(import.meta.dirname, "..", "test")}:/fake:ro`,
      "--env",
      "BOT_FAKE_MEETING_URL=file:///fake/fake-meeting.html",
    ]
  : [];

const container = "meeting-assistant-bot-live";

const startedAt = new Date();

const minutesFromNow = (minutes) =>
  new Date(startedAt.getTime() + Number(minutes) * 60_000).toISOString();

const out = resolve(
  values.out ?? join(".scratch", "bot-live", startedAt.toISOString().replace(/[:.]/gu, "-")),
);

const server = startReceiver({ host: "127.0.0.1", port: Number(values.port), out, unavailable: 0 });

server.once("listening", () => {
  const env = {
    BOT_PROTOCOL: "1",
    BOT_SESSION_ID: randomUUID(),
    BOT_ATTEMPT: "1",
    MEETING_LINK: link,
    NOTETAKER_NAME: values.name,
    CHAT_MESSAGE: values.chat,
    LOBBY_DEADLINE: minutesFromNow(values["lobby-minutes"]),
    ALONE_LIMIT_SECONDS: values["alone-seconds"],
    RECORD_UNTIL: minutesFromNow(values["record-minutes"]),
    CHUNK_SECONDS: values["chunk-seconds"],
    REPORT_ORIGIN: `http://host.docker.internal:${server.address().port}`,
  };

  const bot = spawn(
    "docker",
    [
      "run",
      "--rm",
      "--name",
      container,
      "--add-host=host.docker.internal:host-gateway",
      ...fakeMeeting,
      ...Object.entries(env).flatMap(([key, value]) => ["--env", `${key}=${value}`]),
      values.image,
    ],
    { stdio: ["ignore", "inherit", "inherit"] },
  );

  const stop = () => spawn("docker", ["stop", "--time", "60", container], { stdio: "ignore" });
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  bot.on("exit", (code) => {
    server.close();
    process.stderr.write(`The Bot exited with code ${code}. Its reports and audio are in ${out}\n`);
    process.exitCode = code ?? 1;
  });
});
