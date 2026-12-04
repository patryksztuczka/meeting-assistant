import type { WriteQueueClient } from "@alchemy.run/cloudflare/Queues";
import { SendError } from "@alchemy.run/cloudflare/Queues";
import { assert, describe, it } from "@effect/vitest";
import {
  CalendarChanges,
  CalendarJob,
  CalendarJobs,
  GraphEventId,
  ICalUId,
} from "@meeting-assistant/core/calendar";
import { OrganizationJobs } from "@meeting-assistant/core/organization";
import { UserId } from "@meeting-assistant/domain/identity/user";
import { Array as Arr, Effect, Ref } from "effect";

import { QueueSyncJobs } from "./queue-sync-jobs.ts";

interface SentBatch {
  readonly bodies: ReadonlyArray<unknown>;
}

const recordingQueue = (failing: boolean) =>
  Effect.gen(function* () {
    const batches = yield* Ref.make<ReadonlyArray<SentBatch>>([]);

    const queue: WriteQueueClient = {
      raw: Effect.die("the Sync jobs adapter sends through send and sendBatch only"),
      send: () => Effect.die("the Sync jobs adapter sends every job through sendBatch"),
      sendBatch: (messages) =>
        failing
          ? Effect.fail(new SendError({ message: "Queue unavailable" }))
          : Ref.update(batches, (sent) => [
              ...sent,
              { bodies: messages.map((message) => message.body) },
            ]),
    };

    return { queue, batches };
  });

const withAdapter = <A, E>(
  failing: boolean,
  test: (
    batches: Ref.Ref<ReadonlyArray<SentBatch>>,
  ) => Effect.Effect<A, E, OrganizationJobs | CalendarJobs | CalendarChanges>,
) =>
  Effect.gen(function* () {
    const { queue, batches } = yield* recordingQueue(failing);

    return yield* test(batches).pipe(Effect.provide(QueueSyncJobs.layer(queue)));
  });

const wire = (batches: Ref.Ref<ReadonlyArray<SentBatch>>) =>
  Effect.map(Ref.get(batches), (sent) => sent.map((batch) => JSON.stringify(batch.bodies)));

const ana = UserId.make("user-ana");

const eventChanged = (index: number) =>
  CalendarJob.cases.EventChanged.make({
    memberId: ana,
    eventId: GraphEventId.make(`AAMk-${index}`),
  });

describe("QueueSyncJobs", () => {
  it.effect("puts a Directory sync request on the queue as JSON", () =>
    withAdapter(false, (batches) =>
      Effect.gen(function* () {
        yield* OrganizationJobs.use((jobs) => jobs.requestDirectorySync);

        assert.deepStrictEqual(yield* wire(batches), ['[{"_tag":"DirectorySyncRequested"}]']);
      }),
    ),
  );

  it.effect("sends calendar jobs in batches of at most 100", () =>
    withAdapter(false, (batches) =>
      Effect.gen(function* () {
        yield* CalendarJobs.use((jobs) => jobs.enqueue(Arr.makeBy(230, eventChanged)));

        const sent = yield* Ref.get(batches);

        assert.deepStrictEqual(
          sent.map((batch) => batch.bodies.length),
          [100, 100, 30],
        );
        assert.strictEqual(
          JSON.stringify(sent[0]?.bodies[0]),
          '{"_tag":"EventChanged","memberId":"user-ana","eventId":"AAMk-0"}',
        );
      }),
    ),
  );

  it.effect("rings the doorbell with the changed iCalUIds", () =>
    withAdapter(false, (batches) =>
      Effect.gen(function* () {
        yield* CalendarChanges.use((changes) =>
          changes.publish([ICalUId.make("040000008200E-1"), ICalUId.make("040000008200E-2")]),
        );

        assert.deepStrictEqual(yield* wire(batches), [
          '[{"_tag":"CalendarEventsChanged","iCalUIds":["040000008200E-1","040000008200E-2"]}]',
        ]);
      }),
    ),
  );

  it.effect("sends nothing when there are no jobs or no changes", () =>
    withAdapter(false, (batches) =>
      Effect.gen(function* () {
        yield* CalendarJobs.use((jobs) => jobs.enqueue([]));
        yield* CalendarChanges.use((changes) => changes.publish([]));

        assert.deepStrictEqual(yield* Ref.get(batches), []);
      }),
    ),
  );

  it.effect("fails a job the queue refused with the context's publish error", () =>
    withAdapter(true, () =>
      Effect.gen(function* () {
        const organization = yield* Effect.flip(
          OrganizationJobs.use((jobs) => jobs.requestDirectorySync),
        );

        const calendar = yield* Effect.flip(
          CalendarJobs.use((jobs) => jobs.enqueue([eventChanged(1)])),
        );

        assert.strictEqual(organization._tag, "OrganizationJobPublishError");
        assert.strictEqual(calendar._tag, "CalendarJobPublishError");
      }),
    ),
  );

  it.effect("never fails the doorbell, because the sweep replans what it missed", () =>
    withAdapter(true, () =>
      CalendarChanges.use((changes) => changes.publish([ICalUId.make("040000008200E-3")])),
    ),
  );
});
