// @effect-diagnostics unstableApiUsage:off -- a copy's content hash is SHA-256 from Crypto (defaults.random), and tsconfig.base.json does not list effect/Crypto in allowedUnstableApis yet.
import type { UserId } from "@meeting-assistant/domain/identity/user";
import { Context, Crypto, DateTime, Effect, Layer } from "effect";
import { Hex } from "effect/encoding";

import type { EntraObjectId } from "../organization/index.ts";
import { CalendarChanges } from "./calendar-changes.ts";
import { CalendarEventStore, CopyChange } from "./calendar-event.store.ts";
import type { CalendarEventData, GraphEventId, ICalUId } from "./calendar-event.ts";
import { CalendarSource, FetchedEvent } from "./calendar-source.ts";
import type { CalendarSourceError } from "./calendar.errors.ts";
import { contentOf, storableEvent } from "./copy-refresh.ts";

export interface CopyWriterApi {
  readonly sha256: (text: string) => Effect.Effect<string>;
  readonly upsertsOf: (
    events: ReadonlyArray<CalendarEventData>,
  ) => Effect.Effect<ReadonlyArray<CopyChange>>;
  readonly fetchByIds: (
    mailbox: EntraObjectId,
    ids: ReadonlyArray<GraphEventId>,
  ) => Effect.Effect<ReadonlyArray<CopyChange>, CalendarSourceError>;
  readonly write: (
    memberId: UserId,
    copies: ReadonlyArray<CopyChange>,
  ) => Effect.Effect<ReadonlyArray<ICalUId>>;
}

const FETCH_CONCURRENCY = 4;

const make = Effect.gen(function* () {
  const source = yield* CalendarSource;
  const store = yield* CalendarEventStore;
  const changes = yield* CalendarChanges;
  const crypto = yield* Crypto.Crypto;

  const sha256 = (text: string) =>
    crypto
      .digest("SHA-256", new TextEncoder().encode(text))
      .pipe(Effect.map(Hex.encode), Effect.orDie);

  const upsertsOf = (
    events: ReadonlyArray<CalendarEventData>,
  ): Effect.Effect<ReadonlyArray<CopyChange>> =>
    Effect.forEach(events, (event) => {
      const storable = storableEvent(event);

      return Effect.map(sha256(contentOf(storable)), (contentHash) =>
        CopyChange.cases.Upsert.make({ event: storable, contentHash }),
      );
    });

  const changesOf = (id: GraphEventId, fetched: FetchedEvent) =>
    FetchedEvent.match(fetched, {
      Found: ({ event }) => upsertsOf([event]),
      NotFound: () =>
        Effect.succeed<ReadonlyArray<CopyChange>>([
          CopyChange.cases.Remove.make({ graphEventId: id }),
        ]),
      SeriesMaster: () => Effect.succeed<ReadonlyArray<CopyChange>>([]),
    });

  const fetchByIds = (mailbox: EntraObjectId, ids: ReadonlyArray<GraphEventId>) =>
    Effect.forEach(
      ids,
      (id) => Effect.flatMap(source.getEvent(mailbox, id), (fetched) => changesOf(id, fetched)),
      { concurrency: FETCH_CONCURRENCY },
    ).pipe(Effect.map((all): ReadonlyArray<CopyChange> => all.flat()));

  const write = Effect.fnUntraced(function* (memberId: UserId, copies: ReadonlyArray<CopyChange>) {
    if (copies.length === 0) {
      return [];
    }

    const changed = yield* store.apply(memberId, copies, yield* DateTime.now);

    if (changed.length > 0) {
      yield* changes.publish(changed);
    }

    return changed;
  });

  return { sha256, upsertsOf, fetchByIds, write };
});

export class CopyWriter extends Context.Service<CopyWriter, CopyWriterApi>()(
  "meeting-assistant/core/calendar/CopyWriter",
) {
  static readonly layer = Layer.effect(this, make);
}
