import { SpeechToTextArchive } from "@meeting-assistant/core/transcripts";
import type { BotSessionId } from "@meeting-assistant/domain/meetings/meeting";
import { Context, Effect, Layer, Ref } from "effect";

export interface ArchivedSpeechToTextApi {
  readonly holds: (id: BotSessionId) => Effect.Effect<boolean>;
}

export class ArchivedSpeechToText extends Context.Service<
  ArchivedSpeechToText,
  ArchivedSpeechToTextApi
>()("meeting-assistant/api/testing/ArchivedSpeechToText") {
  static readonly layer = Layer.effectContext(
    Effect.gen(function* () {
      const stored = yield* Ref.make<ReadonlySet<BotSessionId>>(new Set());

      return Context.make(ArchivedSpeechToText, {
        holds: (id) => Effect.map(Ref.get(stored), (ids) => ids.has(id)),
      }).pipe(
        Context.add(SpeechToTextArchive, {
          put: (id) => Ref.update(stored, (ids) => new Set(ids).add(id)),
          remove: (id) =>
            Ref.update(stored, (ids) => {
              const kept = new Set(ids);

              kept.delete(id);

              return kept;
            }),
        }),
      );
    }),
  );
}
