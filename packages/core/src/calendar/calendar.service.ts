import type { CalendarSyncStatus } from "@meeting-assistant/domain/calendar/calendar-sync-status";
import type { UserId } from "@meeting-assistant/domain/identity/user";
import { Array as Arr, Context, DateTime, Effect, Layer, Option } from "effect";

import { OrganizationService } from "../organization/index.ts";
import type { OrganizationSettings } from "../organization/index.ts";
import { CalendarEventStore } from "./calendar-event.store.ts";
import type { CalendarEventGroup, GroupRevision, ICalUId, TimeWindow } from "./calendar-event.ts";
import { CalendarSubscriptions } from "./calendar-subscriptions.ts";
import { CalendarSyncStore } from "./calendar-sync.store.ts";
import { CalendarUnavailableError } from "./calendar.errors.ts";
import { CopyWriter } from "./copy-writer.service.ts";
import { syncStatusOf } from "./sync-status.ts";

export interface CalendarServiceApi {
  readonly groups: (
    iCalUIds: ReadonlyArray<ICalUId>,
  ) => Effect.Effect<ReadonlyArray<CalendarEventGroup>>;
  readonly revisions: (window: TimeWindow) => Effect.Effect<ReadonlyArray<GroupRevision>>;
  readonly refreshGroup: (iCalUId: ICalUId) => Effect.Effect<void, CalendarUnavailableError>;
  readonly statusOf: (
    memberIds: ReadonlyArray<UserId>,
  ) => Effect.Effect<ReadonlyMap<UserId, CalendarSyncStatus>>;
}

const REFRESH_CONCURRENCY = 4;

const make = Effect.gen(function* () {
  const organization = yield* OrganizationService;
  const events = yield* CalendarEventStore;
  const sync = yield* CalendarSyncStore;
  const subscriptions = yield* CalendarSubscriptions;
  const writer = yield* CopyWriter;

  const groups = Effect.fn("CalendarService.groups")(function* (iCalUIds: ReadonlyArray<ICalUId>) {
    return iCalUIds.length === 0 ? [] : yield* events.groups(iCalUIds);
  });

  const revisions = Effect.fn("CalendarService.revisions")(function* (window: TimeWindow) {
    return yield* events.revisions(window);
  });

  const refreshGroup = Effect.fn("CalendarService.refreshGroup")(function* (iCalUId: ICalUId) {
    const snapshot = yield* organization.snapshot;
    const refs = yield* events.copyRefs(iCalUId);

    const byMember = Arr.groupBy(refs, (ref) => ref.memberId);

    yield* Effect.forEach(
      Object.values(byMember),
      (memberRefs) => {
        const memberId = memberRefs[0].memberId;

        const mailbox = Option.flatMap(
          Arr.findFirst(snapshot.members, (member) => member.userId === memberId),
          (member) => member.objectId,
        );

        return Option.match(mailbox, {
          onNone: () => Effect.void,
          onSome: (found) =>
            writer
              .fetchByIds(
                found,
                memberRefs.map((ref) => ref.graphEventId),
              )
              .pipe(Effect.flatMap((changes) => writer.write(memberId, changes))),
        });
      },
      { concurrency: REFRESH_CONCURRENCY, discard: true },
    ).pipe(
      Effect.catchTag("CalendarSourceError", (cause) =>
        Effect.fail(new CalendarUnavailableError({ iCalUId, cause })),
      ),
    );
  });

  const statusOf = Effect.fn("CalendarService.statusOf")(function* (
    memberIds: ReadonlyArray<UserId>,
  ) {
    const now = yield* DateTime.now;
    const snapshot = yield* organization.snapshot;
    const states = yield* sync.statesOf(memberIds);
    const stored = subscriptions.enabled ? yield* sync.subscriptions : [];
    const connected = Option.isSome(snapshot.connection);

    return new Map(
      memberIds.map((memberId) => [
        memberId,
        syncStatusOf({
          connected,
          state: Arr.findFirst(states, (state) => state.memberId === memberId),
          subscription: Arr.findFirst(stored, (subscription) => subscription.memberId === memberId),
          now,
        }),
      ]),
    );
  });

  return { groups, revisions, refreshGroup, statusOf };
});

export class CalendarService extends Context.Service<CalendarService, CalendarServiceApi>()(
  "meeting-assistant/core/calendar/CalendarService",
) {
  static readonly layerNoDeps = Layer.effect(this, make);

  static readonly layer = (settings: OrganizationSettings) =>
    this.layerNoDeps.pipe(Layer.provide([OrganizationService.layer(settings), CopyWriter.layer]));
}
