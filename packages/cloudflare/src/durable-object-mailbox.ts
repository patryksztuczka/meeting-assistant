import {
  BotSessionMailbox,
  BotSessionMessage,
  BotSessionUnavailableError,
} from "@meeting-assistant/core/meetings";
import type { Receipt } from "@meeting-assistant/core/meetings";
import { Duration, Effect, Layer, Schema } from "effect";

const DELIVERY_TIMEOUT = Duration.seconds(30);

export const MailboxMessage = Schema.Union([
  BotSessionMessage.cases.Wake,
  BotSessionMessage.cases.Cancel,
  BotSessionMessage.cases.TranscriptionFinished,
]);

export type EncodedMailboxMessage = typeof MailboxMessage.Encoded;

export interface BotSessionObjectRpc {
  readonly deliver: (
    message: EncodedMailboxMessage,
  ) => Effect.Effect<Receipt, BotSessionUnavailableError>;
}

export interface BotSessionObjects {
  readonly getByName: (name: string) => BotSessionObjectRpc;
}

const layer = (objects: BotSessionObjects) =>
  Layer.succeed(BotSessionMailbox, {
    send: (id, message) => {
      const unavailable = (cause: unknown) =>
        new BotSessionUnavailableError({ botSessionId: id, cause });

      return Schema.encodeEffect(MailboxMessage)(message).pipe(
        Effect.orDie,
        Effect.flatMap((encoded) => objects.getByName(id).deliver(encoded)),
        Effect.timeout(DELIVERY_TIMEOUT),
        Effect.asVoid,
        Effect.mapError(unavailable),
        Effect.catchDefect((defect) => Effect.fail(unavailable(defect))),
      );
    },
  });

export const DurableObjectMailbox = { layer };
