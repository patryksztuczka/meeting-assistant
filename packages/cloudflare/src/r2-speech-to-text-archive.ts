import type { ReadWriteBucketClient } from "@alchemy.run/cloudflare/R2";
import { SpeechToTextArchive, SpeechToTextArchiveError } from "@meeting-assistant/core/transcripts";
import { RuntimeContext } from "alchemy";
import { Effect, Layer, Schema } from "effect";

import { speechToTextKey } from "./recording-keys.ts";

const RawResult = Schema.fromJsonString(Schema.Json);

const layer = (bucket: ReadWriteBucketClient) =>
  Layer.succeed(SpeechToTextArchive, {
    put: (id, raw) =>
      Schema.encodeEffect(RawResult)(raw).pipe(
        Effect.flatMap((json) =>
          bucket.put(speechToTextKey(id), json, {
            httpMetadata: { contentType: "application/json" },
          }),
        ),
        Effect.asVoid,
        Effect.mapError((cause) => new SpeechToTextArchiveError({ botSessionId: id, cause })),
        Effect.provide(RuntimeContext.phantom),
      ),
    remove: (id) =>
      bucket.delete(speechToTextKey(id)).pipe(
        Effect.mapError((cause) => new SpeechToTextArchiveError({ botSessionId: id, cause })),
        Effect.provide(RuntimeContext.phantom),
      ),
  });

export const R2SpeechToTextArchive = { layer };
