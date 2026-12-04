import { assert, describe, it } from "@effect/vitest";
import { UserId } from "@meeting-assistant/domain/identity/user";
import { BotSessionId, MeetingId } from "@meeting-assistant/domain/meetings/meeting";
import { OrganizationPolicy } from "@meeting-assistant/domain/organization/organization";
import { DateTime, Duration, Effect, Layer, Option, Predicate, Ref } from "effect";
import { TestClock } from "effect/testing";

import { MeetingsService, RecordingWriteError } from "../meetings/index.ts";
import type { DeletableMeeting, MeetingRemoval, MeetingsServiceApi } from "../meetings/index.ts";
import { OrganizationService } from "../organization/index.ts";
import { DeletionService } from "./deletion.service.ts";
import { SpeechToTextArchive } from "./speech-to-text-archive.ts";
import { TranscriptStore } from "./transcript.store.ts";

const alice = UserId.make("user-alice");

const meetingNumber = (index: number) =>
  MeetingId.make(`0b7e1d2c-3a4f-4b5c-8d6e-${String(index).padStart(12, "0")}`);

const sessionNumber = (index: number) =>
  BotSessionId.make(`6c1f3a52-2b4e-4d7a-9f0e-${String(index).padStart(12, "0")}`);

const deletableMeeting = (index: number): DeletableMeeting => ({
  meetingId: meetingNumber(index),
  botSessionIds: [sessionNumber(index * 10), sessionNumber(index * 10 + 1)],
});

const now = DateTime.makeUnsafe("2027-06-01T00:00:00.000Z");

interface World {
  readonly journal: Ref.Ref<ReadonlyArray<string>>;
  readonly cutoffs: Ref.Ref<ReadonlyArray<string>>;
}

interface Setup {
  readonly meetings?: Partial<MeetingsServiceApi>;
  readonly expired?: ReadonlyArray<DeletableMeeting>;
  readonly removal?: MeetingRemoval;
  readonly failingRecordings?: ReadonlyArray<MeetingId>;
  readonly retentionDays?: number;
}

const withDeletion = <A, E>(
  setup: Setup,
  test: (deletion: DeletionService["Service"], world: World) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const world: World = {
      journal: yield* Ref.make<ReadonlyArray<string>>([]),
      cutoffs: yield* Ref.make<ReadonlyArray<string>>([]),
    };

    const remaining = yield* Ref.make(setup.expired ?? []);
    const note = (line: string) => Ref.update(world.journal, (lines) => [...lines, line]);

    yield* TestClock.setTime(DateTime.toEpochMillis(now));

    const meetings = Layer.mock(MeetingsService)({
      deletable: () => Effect.succeedSome(deletableMeeting(1)),
      endedBefore: (cutoff, limit) =>
        Effect.gen(function* () {
          yield* Ref.update(world.cutoffs, (cutoffs) => [...cutoffs, DateTime.formatIso(cutoff)]);

          return (yield* Ref.get(remaining)).slice(0, limit);
        }),
      removeRecordings: (meeting) =>
        (setup.failingRecordings ?? []).includes(meeting.meetingId)
          ? Effect.fail(
              new RecordingWriteError({
                botSessionId: meeting.botSessionIds[0] ?? sessionNumber(0),
                cause: "R2 did not answer",
              }),
            )
          : note(`recordings ${meeting.meetingId}`),
      removeMeeting: (meeting) =>
        Effect.gen(function* () {
          yield* note(`meeting ${meeting.meetingId}`);
          yield* Ref.update(remaining, (left) =>
            left.filter((found) => found.meetingId !== meeting.meetingId),
          );

          return setup.removal ?? "removed";
        }),
      ...setup.meetings,
    });

    const layer = DeletionService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          meetings,
          Layer.mock(OrganizationService)({
            snapshot: Effect.succeed({
              version: 0,
              policy: new OrganizationPolicy({
                defaultBotPolicy: "all",
                notetakerNameTemplate: "{Owner} Notetaker",
                lobbyTimeoutMinutes: 30,
                aloneLimitMinutes: 2,
                recordLimitMinutes: 240,
                retentionDays: setup.retentionDays ?? 90,
              }),
              connection: Option.none(),
              members: [],
            }),
          }),
          Layer.mock(SpeechToTextArchive)({ remove: (id) => note(`raw ${id}`) }),
          Layer.mock(TranscriptStore)({ deleteForMeeting: (id) => note(`transcripts ${id}`) }),
        ),
      ),
    );

    const deletion = yield* Effect.provide(DeletionService, layer);

    return yield* test(deletion, world);
  });

describe("DeletionService.deleteMeeting", () => {
  it.effect("deletes the audio, then the raw results, then the Transcript, then the Meeting", () =>
    withDeletion({}, (deletion, { journal }) =>
      Effect.gen(function* () {
        const deleted = yield* deletion.deleteMeeting(alice, meetingNumber(1));

        assert.deepStrictEqual([deleted.id, deleted.deleted], [meetingNumber(1), true]);
        assert.deepStrictEqual(yield* Ref.get(journal), [
          `recordings ${meetingNumber(1)}`,
          `raw ${sessionNumber(10)}`,
          `raw ${sessionNumber(11)}`,
          `transcripts ${meetingNumber(1)}`,
          `meeting ${meetingNumber(1)}`,
        ]);
      }),
    ),
  );

  it.effect("deletes nothing when there is no Meeting the caller may delete", () =>
    withDeletion({ meetings: { deletable: () => Effect.succeedNone } }, (deletion, { journal }) =>
      Effect.gen(function* () {
        const deleted = yield* deletion.deleteMeeting(alice, meetingNumber(1));

        assert.isFalse(deleted.deleted);
        assert.deepStrictEqual(yield* Ref.get(journal), []);
      }),
    ),
  );

  it.effect("keeps every row when the audio could not be deleted, so a retry finishes", () =>
    withDeletion({ failingRecordings: [meetingNumber(1)] }, (deletion, { journal }) =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(deletion.deleteMeeting(alice, meetingNumber(1)));

        assert.strictEqual(error._tag, "MeetingDeletionIncompleteError");
        assert.deepStrictEqual(yield* Ref.get(journal), []);
      }),
    ),
  );

  it.effect("refuses when a Notetaker started on the Meeting before its row was deleted", () =>
    withDeletion({ removal: "attended" }, (deletion) =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(deletion.deleteMeeting(alice, meetingNumber(1)));

        assert.strictEqual(
          Predicate.isTagged(error, "MeetingNotDeletableError") ? error.reason : error._tag,
          "notetaker_active",
        );
      }),
    ),
  );
});

describe("DeletionService.deleteExpired", () => {
  it.effect("deletes every Meeting that ended before the Retention period", () =>
    withDeletion(
      { expired: Array.from({ length: 120 }, (_, index) => deletableMeeting(index + 1)) },
      (deletion, { cutoffs }) =>
        Effect.gen(function* () {
          const deleted = yield* deletion.deleteExpired;

          assert.strictEqual(deleted, 120);
          assert.deepStrictEqual(yield* Ref.get(cutoffs), [
            "2027-03-03T00:00:00.000Z",
            "2027-03-03T00:00:00.000Z",
            "2027-03-03T00:00:00.000Z",
          ]);
        }),
    ),
  );

  it.effect("counts back from now by the Organization's current Retention period", () =>
    withDeletion({ retentionDays: 30 }, (deletion, { cutoffs }) =>
      Effect.gen(function* () {
        yield* deletion.deleteExpired;

        assert.deepStrictEqual(yield* Ref.get(cutoffs), [
          DateTime.formatIso(DateTime.subtractDuration(now, Duration.days(30))),
        ]);
      }),
    ),
  );

  it.effect("goes on past a Meeting whose audio could not be deleted and leaves it for later", () =>
    withDeletion(
      {
        expired: [deletableMeeting(1), deletableMeeting(2)],
        failingRecordings: [meetingNumber(1)],
      },
      (deletion, { journal }) =>
        Effect.gen(function* () {
          const deleted = yield* deletion.deleteExpired;

          assert.strictEqual(deleted, 1);
          assert.include(yield* Ref.get(journal), `meeting ${meetingNumber(2)}`);
          assert.notInclude(yield* Ref.get(journal), `meeting ${meetingNumber(1)}`);
        }),
    ),
  );
});
