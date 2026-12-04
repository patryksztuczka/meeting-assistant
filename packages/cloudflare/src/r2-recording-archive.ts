import type { ReadWriteBucketClient } from "@alchemy.run/cloudflare/R2";
import type { R2Object } from "@alchemy.run/cloudflare/R2";
import {
  RecordingArchive,
  RecordingPart,
  RecordingReadError,
  RecordingWriteError,
} from "@meeting-assistant/core/meetings";
import type { AudioChunk, Recording } from "@meeting-assistant/core/meetings";
import { SpeakerTurn } from "@meeting-assistant/domain/meetings/bot-protocol";
import type { BotSessionId } from "@meeting-assistant/domain/meetings/meeting";
import { RuntimeContext } from "alchemy";
import { Array as Arr, DateTime, Effect, Layer, Option, Order, Schema, Stream } from "effect";

import {
  inRecordingOrder,
  parseRecordingPartKey,
  recordingPartKey,
  recordingPrefix,
} from "./recording-keys.ts";
import type { RecordingPartKey } from "./recording-keys.ts";

const DELETE_BATCH = 1000;

const ChunkMetadata = Schema.Struct({
  startedAt: Schema.DateTimeUtcFromString,
  durationMs: Schema.NumberFromString.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
});

const SpeakerLine = Schema.fromJsonString(SpeakerTurn);

interface StoredPart {
  readonly key: string;
  readonly part: RecordingPartKey;
  readonly object: R2Object;
}

const byAt = Order.mapInput(DateTime.Order, (turn: SpeakerTurn) => turn.at);

const storedParts = (objects: ReadonlyArray<R2Object>): ReadonlyArray<StoredPart> =>
  objects
    .flatMap((object) =>
      Option.match(parseRecordingPartKey(object.key), {
        onNone: () => [],
        onSome: (part) => [{ key: object.key, part, object }],
      }),
    )
    .toSorted((left, right) => inRecordingOrder(left.part, right.part));

const layer = (bucket: ReadWriteBucketClient) =>
  Layer.succeed(RecordingArchive, {
    put: (id, part) => {
      const key = recordingPartKey(id, {
        kind: RecordingPart.guards.AudioChunk(part) ? "audio" : "speakers",
        attempt: part.attempt,
        seq: part.seq,
      });

      return RecordingPart.match(part, {
        AudioChunk: (chunk) =>
          Effect.flatMap(Schema.encodeEffect(ChunkMetadata)(chunk), (customMetadata) =>
            bucket.put(key, chunk.bytes, {
              httpMetadata: { contentType: "audio/ogg" },
              customMetadata,
            }),
          ),
        SpeakerTimeline: (timeline) =>
          Effect.flatMap(
            Effect.forEach(timeline.turns, (turn) => Schema.encodeEffect(SpeakerLine)(turn)),
            (lines) =>
              bucket.put(key, `${lines.join("\n")}\n`, {
                httpMetadata: { contentType: "application/x-ndjson" },
              }),
          ),
      }).pipe(
        Effect.asVoid,
        Effect.mapError((cause) => new RecordingWriteError({ botSessionId: id, cause })),
        Effect.provide(RuntimeContext.phantom),
      );
    },
    read: (id) => read(bucket, id),
    remove: (id) =>
      listAll(bucket, recordingPrefix(id)).pipe(
        Effect.flatMap((objects) =>
          Effect.forEach(
            Arr.chunksOf(
              objects.map((object) => object.key),
              DELETE_BATCH,
            ),
            (keys) => bucket.delete([...keys]),
            { discard: true },
          ),
        ),
        Effect.mapError((cause) => new RecordingWriteError({ botSessionId: id, cause })),
        Effect.provide(RuntimeContext.phantom),
      ),
  });

const listAll = (bucket: ReadWriteBucketClient, prefix: string) =>
  Effect.gen(function* () {
    const objects: Array<R2Object> = [];
    let cursor: string | undefined;

    do {
      const page = yield* bucket.list(
        cursor === undefined
          ? { prefix, include: ["customMetadata"] }
          : { prefix, cursor, include: ["customMetadata"] },
      );

      objects.push(...page.objects);
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor !== undefined);

    return objects;
  });

const objectBody = (bucket: ReadWriteBucketClient, id: BotSessionId, key: string) =>
  bucket.get(key).pipe(
    Effect.filterOrFail(
      (body) => body !== null,
      () => new RecordingReadError({ botSessionId: id, cause: `${key} disappeared while reading` }),
    ),
  );

const read = (bucket: ReadWriteBucketClient, id: BotSessionId) =>
  Effect.gen(function* () {
    const parts = storedParts(yield* listAll(bucket, recordingPrefix(id)));
    const audio = parts.filter((stored) => stored.part.kind === "audio");

    const chunks = yield* Effect.forEach(
      audio,
      ({ part, object }): Effect.Effect<AudioChunk, Schema.SchemaError> =>
        Effect.map(Schema.decodeUnknownEffect(ChunkMetadata)(object.customMetadata), (timing) => ({
          attempt: part.attempt,
          seq: part.seq,
          ...timing,
        })),
    );

    const timelines = yield* Effect.forEach(
      parts.filter((stored) => stored.part.kind === "speakers"),
      ({ key }) =>
        Effect.gen(function* () {
          const text = yield* Effect.flatMap(objectBody(bucket, id, key), (body) => body.text());
          const lines = text.split("\n").filter((line) => line.trim() !== "");

          return yield* Effect.forEach(lines, (line) => Schema.decodeEffect(SpeakerLine)(line));
        }),
    );

    const bytes = Stream.fromIterable(audio).pipe(
      Stream.flatMap(({ key }) =>
        Stream.unwrap(
          Effect.map(objectBody(bucket, id, key), (body) => body.body).pipe(
            Effect.provide(RuntimeContext.phantom),
          ),
        ),
      ),
      Stream.mapError((cause) => new RecordingReadError({ botSessionId: id, cause })),
    );

    const recording: Recording = {
      chunks,
      speakerTimeline: timelines.flat().toSorted(byAt),
      audio: bytes,
    };

    return recording;
  }).pipe(
    Effect.mapError((cause) => new RecordingReadError({ botSessionId: id, cause })),
    Effect.provide(RuntimeContext.phantom),
  );

export const R2RecordingArchive = { layer };
