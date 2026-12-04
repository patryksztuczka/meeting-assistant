import type { DurableObjectStorage } from "@alchemy.run/cloudflare/Workers";
import { BotSessionHost, DriverMemory } from "@meeting-assistant/core/meetings";
import type { BotSessionId } from "@meeting-assistant/domain/meetings/meeting";
import { RuntimeContext } from "alchemy";
import { DateTime, Effect, Layer, Option, Schema } from "effect";

const MEMORY_KEY = "driver-memory";

const StoredMemory = Schema.Struct({
  version: Schema.Literal(1),
  memory: DriverMemory,
});

export interface DurableObjectHostOptions {
  readonly botSessionId: BotSessionId;
  readonly storage: DurableObjectStorage;
}

const layer = ({ botSessionId, storage }: DurableObjectHostOptions) =>
  Layer.succeed(BotSessionHost, {
    botSessionId,
    loadMemory: Effect.gen(function* () {
      const stored = yield* storage.get(MEMORY_KEY);

      if (stored === undefined) {
        return Option.none<DriverMemory>();
      }

      return yield* Schema.decodeUnknownEffect(StoredMemory)(stored).pipe(
        Effect.map(({ memory }) => Option.some(memory)),
        Effect.catchTag("SchemaError", (error) =>
          Effect.logWarning("Driver memory from another version dropped", {
            botSessionId,
            issue: error.message,
          }).pipe(Effect.andThen(storage.delete(MEMORY_KEY)), Effect.as(Option.none())),
        ),
      );
    }).pipe(Effect.provide(RuntimeContext.phantom)),
    saveMemory: (memory) =>
      Schema.encodeEffect(StoredMemory)({ version: 1, memory }).pipe(
        Effect.orDie,
        Effect.flatMap((stored) => storage.put(MEMORY_KEY, stored)),
        Effect.provide(RuntimeContext.phantom),
      ),
    wakeAt: (at) =>
      Option.match(at, {
        onNone: () => storage.deleteAlarm(),
        onSome: (moment) => storage.setAlarm(DateTime.toEpochMillis(moment)),
      }).pipe(Effect.provide(RuntimeContext.phantom)),
    forget: Effect.andThen(storage.deleteAll(), storage.deleteAlarm()).pipe(
      Effect.provide(RuntimeContext.phantom),
    ),
  });

export const DurableObjectHost = { layer };
