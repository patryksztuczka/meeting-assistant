// @effect-diagnostics unstableApiUsage:off -- effect/process is the only way to run ffmpeg, and tsconfig.base.json does not list it in allowedUnstableApis yet.
import { DateTime, Effect, Result, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { AudioCaptureError } from "./bot.errors.ts";

const PULSE_SOURCE = "meetbot.monitor";

const CHUNK_PATTERN = "chunk-%06d.ogg";

export interface SegmentEntry {
  readonly file: string;
  readonly seq: number;
  readonly startMs: number;
  readonly endMs: number;
}

export interface CapturedChunk {
  readonly seq: number;
  readonly path: string;
  readonly startedAt: DateTime.Utc;
  readonly durationMs: number;
}

export interface AudioCapture {
  readonly startedAt: DateTime.Utc;
  readonly chunks: Stream.Stream<CapturedChunk, AudioCaptureError>;
  readonly stop: Effect.Effect<void>;
}

const SEGMENT_LINE =
  /^(?<file>chunk-(?<seq>\d+)\.ogg),(?<start>\d+(?:\.\d+)?),(?<end>\d+(?:\.\d+)?)$/u;

export const parseSegmentLine = (line: string): Result.Result<SegmentEntry, string> => {
  const groups = SEGMENT_LINE.exec(line.trim())?.groups;

  if (groups === undefined) return Result.fail(line);
  const { file = "", seq = "", start = "", end = "" } = groups;

  return Result.succeed({
    file,
    seq: Number(seq),
    startMs: Math.round(Number(start) * 1000),
    endMs: Math.round(Number(end) * 1000),
  });
};

const ffmpegArgs = (directory: string, chunkSeconds: number): ReadonlyArray<string> => [
  "-hide_banner",
  "-loglevel",
  "warning",
  "-nostdin",
  "-f",
  "pulse",
  "-i",
  PULSE_SOURCE,
  "-ac",
  "1",
  "-ar",
  "16000",
  "-c:a",
  "libopus",
  "-b:a",
  "32k",
  "-f",
  "segment",
  "-segment_time",
  String(chunkSeconds),
  "-reset_timestamps",
  "1",
  "-segment_format",
  "ogg",
  "-segment_list",
  "pipe:1",
  "-segment_list_type",
  "csv",
  `${directory}/${CHUNK_PATTERN}`,
];

export const startAudioCapture = Effect.fn("AudioCapture.start")(function* (
  directory: string,
  chunkSeconds: number,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const startedAt = yield* DateTime.now;

  const command = ChildProcess.make("ffmpeg", ffmpegArgs(directory, chunkSeconds), {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "inherit",
    killSignal: "SIGINT",
  });

  const handle = yield* spawner
    .spawn(command)
    .pipe(Effect.mapError((cause) => new AudioCaptureError({ operation: "start ffmpeg", cause })));

  const chunks = handle.stdout.pipe(
    Stream.decodeText,
    Stream.splitLines,
    Stream.filterMap(parseSegmentLine),
    Stream.map((entry): CapturedChunk => ({
      seq: entry.seq,
      path: `${directory}/${entry.file}`,
      startedAt: DateTime.add(startedAt, { milliseconds: entry.startMs }),
      durationMs: entry.endMs - entry.startMs,
    })),
    Stream.mapError((cause) => new AudioCaptureError({ operation: "read ffmpeg segments", cause })),
  );

  const stop = handle.kill({ killSignal: "SIGINT" }).pipe(
    Effect.tapError((cause) => Effect.logWarning("ffmpeg did not stop cleanly", { cause })),
    Effect.ignore,
  );

  return { startedAt, chunks, stop } satisfies AudioCapture;
});
