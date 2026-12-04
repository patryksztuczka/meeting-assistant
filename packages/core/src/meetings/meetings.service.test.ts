import { assert, describe, it } from "@effect/vitest";
import { User, UserId } from "@meeting-assistant/domain/identity/user";
import { BotSessionId, MeetingId, MeetingLink } from "@meeting-assistant/domain/meetings/meeting";
import type { BotSessionState } from "@meeting-assistant/domain/meetings/meeting";
import { DateTime, Duration, Effect, Layer, Option, Ref } from "effect";
import { TestClock } from "effect/testing";

import {
  OrganizationService,
  defaultOrganizationPolicy,
  leaveRulesOf,
} from "../organization/index.ts";
import { TranscriptionOutcome } from "./bot-session-machine.ts";
import type { MailboxMessage } from "./bot-session-machine.ts";
import { BotSessionMailbox } from "./bot-session-mailbox.ts";
import { MeetingStore } from "./meeting.store.ts";
import type {
  AdHocSend,
  BotSessionWithHistory,
  MeetingRecord,
  MeetingStoreApi,
} from "./meeting.store.ts";
import { BotSessionUnavailableError } from "./meetings.errors.ts";
import { MeetingsService } from "./meetings.service.ts";
import { RecordingArchive } from "./recording-archive.ts";
import type { RecordingArchiveApi } from "./recording-archive.ts";

const at = (time: string) => DateTime.makeUnsafe(`2026-12-04T${time}:00.000Z`);

const ana = new User({
  id: UserId.make("user-ana"),
  name: "Łucja Nowak",
  email: "lucja@example.com",
});

const meetingId = MeetingId.make("1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f");

const firstSessionId = BotSessionId.make("8a5f1c9e-3b2d-4e7f-9a1b-2c3d4e5f6a7b");

const secondSessionId = BotSessionId.make("9b6a2d0f-4c3e-4f80-8b2c-3d4e5f6a7b8c");

const link = MeetingLink.make("https://meet.google.com/abc-defg-hij");

const botSession = (
  id: BotSessionId,
  state: BotSessionState,
  createdAt: string,
  history: BotSessionWithHistory["history"],
): BotSessionWithHistory => ({
  id,
  meetingId,
  state,
  version: history.length,
  attempt: 0,
  link,
  notetakerName: "Lucja Nowak Notetaker",
  chatMessage: "Recording a transcript for Łucja Nowak",
  rules: {
    lobbyTimeout: Duration.minutes(30),
    leaveRules: leaveRulesOf(defaultOrganizationPolicy),
  },
  meetingEndsAt: Option.none(),
  target: Option.none(),
  scheduledFor: at(createdAt),
  recordingStartedAt: Option.none(),
  recordingEndedAt: Option.none(),
  endedAt: Option.none(),
  createdAt: at(createdAt),
  history,
});

const entry = (
  version: number,
  time: string,
  state: BotSessionState,
  reason: BotSessionWithHistory["history"][number]["reason"],
) => ({ version, at: at(time), state, reason, detail: Option.none() });

const notAdmitted = botSession(firstSessionId, "not_admitted", "09:00", [
  entry(1, "09:00", "scheduled", "sent"),
  entry(2, "09:00", "starting", "bot_started"),
  entry(3, "09:01", "in_lobby", "lobby_reached"),
  entry(4, "09:31", "not_admitted", "lobby_timeout"),
]);

const recording = botSession(secondSessionId, "recording", "09:40", [
  entry(1, "09:40", "scheduled", "sent"),
  entry(2, "09:40", "starting", "bot_started"),
  entry(3, "09:42", "recording", "admitted"),
]);

const meeting = (botSessions: ReadonlyArray<BotSessionWithHistory>): MeetingRecord => ({
  id: meetingId,
  calendar: Option.none(),
  ownerId: ana.id,
  link,
  platform: "meet",
  startsAt: at("09:00"),
  endsAt: Option.none(),
  createdAt: at("09:00"),
  botSessions,
});

interface Mailbox {
  readonly sent: Ref.Ref<ReadonlyArray<string>>;
  readonly down: Ref.Ref<ReadonlyArray<BotSessionId>>;
}

const describeMessage = (id: BotSessionId, message: MailboxMessage) =>
  `${message._tag}:${id === firstSessionId ? "first" : "second"}`;

const makeMailbox = Effect.gen(function* () {
  const mailbox: Mailbox = {
    sent: yield* Ref.make<ReadonlyArray<string>>([]),
    down: yield* Ref.make<ReadonlyArray<BotSessionId>>([]),
  };

  return mailbox;
});

const withService = <A, E>(
  store: Partial<MeetingStoreApi>,
  test: (service: MeetingsService["Service"], mailbox: Mailbox) => Effect.Effect<A, E>,
  existingMailbox?: Mailbox,
  archive: Partial<RecordingArchiveApi> = {},
) =>
  Effect.gen(function* () {
    const mailbox = existingMailbox ?? (yield* makeMailbox);

    const mailboxLayer = Layer.succeed(BotSessionMailbox, {
      send: (id, message) =>
        Effect.flatMap(Ref.get(mailbox.down), (down) =>
          down.includes(id)
            ? Effect.fail(new BotSessionUnavailableError({ botSessionId: id, cause: "no answer" }))
            : Ref.update(mailbox.sent, (sent) => [...sent, describeMessage(id, message)]),
        ),
    });

    const service = yield* MeetingsService.pipe(
      Effect.provide(
        MeetingsService.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.mock(MeetingStore, store),
              mailboxLayer,
              Layer.mock(RecordingArchive, archive),
              Layer.mock(OrganizationService, {
                snapshot: Effect.succeed({
                  version: 0,
                  policy: defaultOrganizationPolicy,
                  connection: Option.none(),
                  members: [],
                }),
              }),
            ),
          ),
        ),
      ),
    );

    return yield* test(service, mailbox);
  });

const findsOnly = (record: MeetingRecord): Partial<MeetingStoreApi> => ({
  findMeeting: (ownerId, id) =>
    Effect.succeed(
      ownerId === record.ownerId && id === record.id ? Option.some(record) : Option.none(),
    ),
});

describe("MeetingsService.sendBot", () => {
  it.effect("sends a Notetaker named after the Owner and arms its Bot Session", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(at("10:00")));
      const sends = yield* Ref.make<ReadonlyArray<AdHocSend>>([]);

      yield* withService(
        {
          ...findsOnly(meeting([recording])),
          sendAdHoc: (request) =>
            Effect.as(
              Ref.update(sends, (all) => [...all, request]),
              {
                meetingId,
                botSessionId: secondSessionId,
                created: true,
              },
            ),
        },
        (service, mailbox) =>
          Effect.gen(function* () {
            const sent = yield* service.sendBot(ana, link);

            assert.strictEqual(sent.id, meetingId);
            assert.deepStrictEqual(yield* Ref.get(mailbox.sent), ["Wake:second"]);
          }),
      );

      const [request] = yield* Ref.get(sends);

      assert.isDefined(request);
      assert.deepStrictEqual(
        {
          ownerId: request.ownerId,
          platform: request.platform,
          sentAt: DateTime.formatIso(request.sentAt),
          reuseSince: DateTime.formatIso(request.reuseSince),
          notetakerName: request.notetakerName,
          chatMessage: request.chatMessage,
          lobbyTimeout: Duration.toMinutes(request.rules.lobbyTimeout),
        },
        {
          ownerId: ana.id,
          platform: "meet",
          sentAt: "2026-12-04T10:00:00.000Z",
          reuseSince: "2026-12-04T09:00:00.000Z",
          notetakerName: "Lucja Nowak Notetaker",
          chatMessage: "Recording a transcript for Łucja Nowak",
          lobbyTimeout: 30,
        },
      );
    }),
  );

  it.effect("returns the Meeting even when its Bot Session did not answer the wake", () =>
    withService(
      {
        ...findsOnly(meeting([recording])),
        sendAdHoc: () =>
          Effect.succeed({ meetingId, botSessionId: secondSessionId, created: false }),
      },
      (service, mailbox) =>
        Effect.gen(function* () {
          yield* Ref.set(mailbox.down, [secondSessionId]);

          const sent = yield* service.sendBot(ana, link);

          assert.strictEqual(sent.botSessions[0]?.state, "recording");
        }),
    ),
  );
});

describe("MeetingsService.getMeeting", () => {
  it.effect("shows Bot Sessions newest first, each with its history in sentences", () =>
    withService(findsOnly(meeting([notAdmitted, recording])), (service) =>
      Effect.gen(function* () {
        const found = yield* service.getMeeting(ana.id, meetingId);

        assert.deepStrictEqual(
          found.botSessions.map((session) => session.id),
          [secondSessionId, firstSessionId],
        );
        assert.deepStrictEqual(
          found.botSessions[1]?.history.map((item) => item.text),
          [
            "Notetaker sent.",
            "The Notetaker is starting.",
            "The Notetaker is waiting in the lobby to be let in.",
            "Nobody let the Notetaker in within 30 min.",
          ],
        );
        assert.strictEqual(found.summary, "The Notetaker was let in and is recording.");
      }),
    ),
  );

  it.effect("hides a Meeting from anyone but its Owner", () =>
    withService(findsOnly(meeting([recording])), (service) =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(
          service.getMeeting(UserId.make("user-someone-else"), meetingId),
        );

        assert.strictEqual(error._tag, "MeetingNotFoundError");
      }),
    ),
  );
});

describe("MeetingsService.cancelBot", () => {
  it.effect("sends Cancel to the latest Bot Session and returns the Meeting as it is now", () =>
    Effect.gen(function* () {
      const mailbox = yield* makeMailbox;

      yield* withService(
        {
          findMeeting: () =>
            Effect.map(Ref.get(mailbox.sent), (sent) =>
              Option.some(
                sent.includes("Cancel:second")
                  ? meeting([notAdmitted, { ...recording, state: "cancelled" }])
                  : meeting([notAdmitted, recording]),
              ),
            ),
        },
        (service) =>
          Effect.gen(function* () {
            const cancelled = yield* service.cancelBot(ana.id, meetingId);

            assert.deepStrictEqual(yield* Ref.get(mailbox.sent), ["Cancel:second"]);
            assert.strictEqual(cancelled.botSessions[0]?.state, "cancelled");
          }),
        mailbox,
      );
    }),
  );

  it.effect("refuses once recording has ended and sends nothing", () =>
    withService(findsOnly(meeting([{ ...recording, state: "processing" }])), (service, mailbox) =>
      Effect.gen(function* () {
        const refusedIn = yield* service.cancelBot(ana.id, meetingId).pipe(
          Effect.as(null),
          Effect.catchTag("BotNotCancellableError", (error) => Effect.succeed(error.state)),
        );

        assert.strictEqual(refusedIn, "processing");
        assert.deepStrictEqual(yield* Ref.get(mailbox.sent), []);
      }),
    ),
  );

  it.effect("answers a second cancel with the cancelled Meeting", () =>
    withService(findsOnly(meeting([{ ...recording, state: "cancelled" }])), (service, mailbox) =>
      Effect.gen(function* () {
        const cancelled = yield* service.cancelBot(ana.id, meetingId);

        assert.strictEqual(cancelled.botSessions[0]?.state, "cancelled");
        assert.deepStrictEqual(yield* Ref.get(mailbox.sent), []);
      }),
    ),
  );

  it.effect("checks Access before it sends anything", () =>
    withService(findsOnly(meeting([recording])), (service, mailbox) =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(
          service.cancelBot(UserId.make("user-someone-else"), meetingId),
        );

        assert.strictEqual(error._tag, "MeetingNotFoundError");
        assert.deepStrictEqual(yield* Ref.get(mailbox.sent), []);
      }),
    ),
  );

  it.effect("fails as unreachable when the Bot Session does not answer", () =>
    withService(findsOnly(meeting([recording])), (service, mailbox) =>
      Effect.gen(function* () {
        yield* Ref.set(mailbox.down, [secondSessionId]);

        const error = yield* Effect.flip(service.cancelBot(ana.id, meetingId));

        assert.strictEqual(error._tag, "BotSessionUnreachableError");
      }),
    ),
  );
});

describe("MeetingsService.listMeetings", () => {
  it.effect("summarises each Meeting by its latest Bot Session", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(at("10:00")));

      yield* withService(
        {
          listMeetings: (ownerId, range) =>
            Effect.succeed(
              ownerId === ana.id && DateTime.formatIso(range.from) === "2026-11-27T10:00:00.000Z"
                ? [
                    meeting([notAdmitted, recording]),
                    { ...meeting([]), id: MeetingId.make("2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a") },
                  ]
                : [],
            ),
        },
        (service) =>
          Effect.gen(function* () {
            const listed = yield* service.listMeetings(ana.id, {});

            assert.deepStrictEqual(
              listed.map((summary) => ({ state: summary.state, summary: summary.summary })),
              [
                { state: "recording", summary: "The Notetaker was let in and is recording." },
                { state: null, summary: "No Notetaker has been sent to this meeting." },
              ],
            );
          }),
      );
    }),
  );
});

describe("MeetingsService for Transcripts and the sweep", () => {
  it.effect("tells Transcripts the latest Bot Session's state and why", () =>
    withService(findsOnly(meeting([notAdmitted, recording])), (service) =>
      Effect.gen(function* () {
        const access = yield* service.requireAccess(ana.id, meetingId);

        assert.deepStrictEqual(Option.getOrThrow(access.latestBotSession), {
          id: secondSessionId,
          state: "recording",
          reason: "admitted",
        });
      }),
    ),
  );

  it.effect("passes the transcription outcome to the Bot Session", () =>
    withService({}, (service, mailbox) =>
      Effect.gen(function* () {
        yield* service.reportTranscription(
          firstSessionId,
          TranscriptionOutcome.cases.Transcribed.make({}),
        );

        assert.deepStrictEqual(yield* Ref.get(mailbox.sent), ["TranscriptionFinished:first"]);
      }),
    ),
  );

  it.effect("wakes every overdue Bot Session and counts the ones that answered", () =>
    withService(
      { findOverdue: () => Effect.succeed([firstSessionId, secondSessionId]) },
      (service, mailbox) =>
        Effect.gen(function* () {
          yield* Ref.set(mailbox.down, [secondSessionId]);

          const woken = yield* service.wakeOverdue;

          assert.strictEqual(woken, 1);
          assert.deepStrictEqual(yield* Ref.get(mailbox.sent), ["Wake:first"]);
        }),
    ),
  );

  it.effect("reads a Bot Session's Meeting, state and recording start for Transcripts", () =>
    withService(
      {
        loadBotSession: (id) =>
          Effect.succeed(
            id === secondSessionId
              ? Option.some({ ...recording, recordingStartedAt: Option.some(at("09:42")) })
              : Option.none(),
          ),
      },
      (service) =>
        Effect.gen(function* () {
          const found = Option.getOrThrow(yield* service.readBotSession(secondSessionId));

          assert.strictEqual(found.meetingId, meetingId);
          assert.strictEqual(found.state, "recording");
          assert.deepStrictEqual(
            Option.map(found.recordingStartedAt, DateTime.formatIso),
            Option.some("2026-12-04T09:42:00.000Z"),
          );
          assert.isTrue(Option.isNone(yield* service.readBotSession(firstSessionId)));
        }),
    ),
  );

  it.effect("discards the Recording of a cancelled Bot Session and keeps any other", () =>
    Effect.gen(function* () {
      const removed = yield* Ref.make<ReadonlyArray<BotSessionId>>([]);

      const cancelled = botSession(firstSessionId, "cancelled", "09:00", [
        entry(1, "09:00", "scheduled", "sent"),
        entry(2, "09:05", "cancelled", "cancelled_by_owner"),
      ]);

      yield* withService(
        {
          loadBotSession: (id) => Effect.succeedSome(id === firstSessionId ? cancelled : recording),
        },
        (service) =>
          Effect.gen(function* () {
            yield* service.discardCancelledRecording(firstSessionId);
            yield* service.discardCancelledRecording(secondSessionId);
          }),
        undefined,
        { remove: (id) => Ref.update(removed, (ids) => [...ids, id]) },
      );

      assert.deepStrictEqual(yield* Ref.get(removed), [firstSessionId]);
    }),
  );
});
