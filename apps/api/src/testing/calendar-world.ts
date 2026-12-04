import { MeetingsService } from "@meeting-assistant/core/meetings";
import { DirectorySyncRequested, OrganizationService } from "@meeting-assistant/core/organization";
import { User } from "@meeting-assistant/domain/identity/user";
import { Meeting, MeetingSummary } from "@meeting-assistant/domain/meetings/meeting";
import type { MeetingId } from "@meeting-assistant/domain/meetings/meeting";
import { ConnectionLink } from "@meeting-assistant/domain/organization/organization";
import { LIFECYCLE_PATH, NOTIFICATIONS_PATH } from "@meeting-assistant/microsoft-graph";
import { FakeMicrosoft365 } from "@meeting-assistant/microsoft-graph/testing";
import type { FakeContact, FakePersonInput } from "@meeting-assistant/microsoft-graph/testing";
import {
  ConfigProvider,
  Context,
  Cron,
  DateTime,
  Duration,
  Effect,
  Layer,
  Option,
  References,
  Result,
  Schema,
} from "effect";
import { TestClock } from "effect/testing";

import { SyncServicesLayer } from "../app.layer.ts";
import { crons } from "../crons/index.ts";
import { SyncJob, handleSyncJob } from "../queues/sync-jobs.consumer.ts";
import {
  ORIGIN,
  alice,
  httpRequest,
  readJson,
  readToolResult,
  serveApi,
  toolCall,
} from "./api-harness.ts";
import { FakeBotSessions } from "./fake-bot-sessions.ts";
import type { BotStart } from "./fake-bot-sessions.ts";
import { RecordedSyncJobs } from "./recorded-sync-jobs.ts";

const STEP = Duration.seconds(15);

const SETTLE_ROUNDS = 50;

const SUBSCRIBED_AFTER = Duration.minutes(8);

const ROUTES = { notifications: NOTIFICATIONS_PATH, lifecycle: LIFECYCLE_PATH } as const;

export interface CalendarWorldApi {
  readonly begin: (at: DateTime.Utc) => Effect.Effect<void>;
  readonly runUntil: (at: DateTime.Utc) => Effect.Effect<void>;
  readonly botStarts: Effect.Effect<ReadonlyArray<BotStart>>;
  readonly userOf: (person: FakeContact) => Effect.Effect<User>;
  readonly send: (request: globalThis.Request) => Effect.Effect<Response>;
  readonly listMeetings: (
    user: User,
    from: DateTime.Utc,
    to: DateTime.Utc,
  ) => Effect.Effect<ReadonlyArray<MeetingSummary>>;
  readonly getMeeting: (user: User, id: MeetingId) => Effect.Effect<Meeting>;
  readonly sweep: Effect.Effect<number>;
  readonly syncDirectory: Effect.Effect<void>;
}

const MeetingList = Schema.Struct({ meetings: Schema.Array(MeetingSummary) });

export class CalendarWorld extends Context.Service<CalendarWorld, CalendarWorldApi>()(
  "meeting-assistant/api/testing/CalendarWorld",
) {
  static readonly layer = (people: ReadonlyArray<FakePersonInput>) =>
    Layer.effect(
      CalendarWorld,
      Effect.gen(function* () {
        const send = yield* serveApi;
        const microsoft = yield* FakeMicrosoft365;
        const jobs = yield* RecordedSyncJobs;
        const sessions = yield* FakeBotSessions;
        const organization = yield* OrganizationService;

        const worker = yield* Layer.build(
          SyncServicesLayer.pipe(
            Layer.provide(
              ConfigProvider.layer(
                ConfigProvider.fromUnknown({ BOOTSTRAP_ADMIN_EMAIL: alice.email }),
              ),
            ),
          ),
        );

        const schedule = crons.map((cron) => ({
          cron: Result.getOrThrow(Cron.parse(cron.expression, "UTC")),
          run: cron.run.pipe(Effect.provide(worker)),
        }));

        yield* Effect.forEach(people, microsoft.addPerson, { discard: true });

        const runJob = (job: SyncJob) =>
          Schema.encodeEffect(SyncJob)(job).pipe(
            Effect.flatMap(handleSyncJob),
            Effect.provide(worker),
            Effect.orDie,
          );

        const drainJobs = Effect.gen(function* () {
          const taken = yield* jobs.take;

          yield* Effect.forEach(taken, runJob, { discard: true });

          return taken.length;
        });

        const settle = Effect.gen(function* () {
          for (let round = 0; round < SETTLE_ROUNDS; round += 1) {
            const ran = yield* drainJobs;
            const woken = yield* sessions.fireDueAlarms;

            if (ran + woken === 0) return;
          }

          return yield* Effect.die("CalendarWorld did not settle: jobs or alarms keep coming");
        });

        const deliverNotifications = Effect.gen(function* () {
          const posts = yield* microsoft.takeDueNotifications;

          yield* Effect.forEach(
            posts,
            (post) =>
              send(
                new Request(new URL(ROUTES[post.route], ORIGIN), {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: post.body,
                }),
              ).pipe(
                Effect.flatMap((response) =>
                  response.status === 202
                    ? Effect.void
                    : Effect.die(`Graph's ${post.route} post was answered ${response.status}`),
                ),
              ),
            { discard: true },
          );
        });

        const fireCrons = Effect.gen(function* () {
          const now = yield* DateTime.now;

          yield* Effect.forEach(
            schedule.filter(({ cron }) => Cron.match(cron, now)),
            ({ run }) => run,
            { discard: true },
          );
        });

        const tick = Effect.gen(function* () {
          yield* TestClock.adjust(STEP);
          yield* deliverNotifications;
          yield* fireCrons;
          yield* settle;
          yield* Effect.orDie(sessions.waitInLobbies);
          yield* settle;
        });

        const runUntil = Effect.fn("CalendarWorld.runUntil")(
          function* (at: DateTime.Utc) {
            while (DateTime.isLessThan(yield* DateTime.now, at)) {
              yield* tick;
            }
          },
          Effect.provideService(References.MinimumLogLevel, "Warn"),
        );

        const connect = Effect.gen(function* () {
          const link = yield* readToolResult(
            ConnectionLink,
            yield* send(toolCall(alice, "connectMicrosoftTenant", {})),
          );

          const callback = yield* microsoft.answerAdminConsent(link.consentUrl, "approve");

          yield* send(new Request(callback));
        }).pipe(Effect.orDie);

        const syncDirectory = Effect.gen(function* () {
          yield* runJob(DirectorySyncRequested.make({}));
          yield* settle;
        }).pipe(Effect.withSpan("CalendarWorld.syncDirectory"));

        const begin = Effect.fn("CalendarWorld.begin")(
          function* (at: DateTime.Utc) {
            yield* TestClock.setTime(DateTime.toEpochMillis(at));

            const { connection } = yield* organization.snapshot;

            if (Option.isNone(connection)) {
              yield* connect;
            }

            yield* syncDirectory;
            yield* runUntil(DateTime.addDuration(at, SUBSCRIBED_AFTER));
          },
          Effect.provideService(References.MinimumLogLevel, "Warn"),
        );

        const userOf = Effect.fn("CalendarWorld.userOf")(function* (person: FakeContact) {
          const { members } = yield* organization.snapshot;
          const address = person.email.toLowerCase();

          const member = members.find((found) => found.addresses.includes(address));

          if (member === undefined) {
            return yield* Effect.die(`${person.email} is not a Member after Directory sync`);
          }

          return new User({ id: member.userId, name: member.name, email: member.email });
        });

        const listMeetings = Effect.fn("CalendarWorld.listMeetings")(function* (
          user: User,
          from: DateTime.Utc,
          to: DateTime.Utc,
        ) {
          const range = new URLSearchParams({
            from: DateTime.formatIso(from),
            to: DateTime.formatIso(to),
          });

          const { meetings } = yield* readJson(
            MeetingList,
            yield* send(httpRequest(user, "GET", `/api/meetings?${range.toString()}`)),
          ).pipe(Effect.orDie);

          return meetings;
        });

        const getMeeting = Effect.fn("CalendarWorld.getMeeting")(function* (
          user: User,
          id: MeetingId,
        ) {
          return yield* readJson(
            Meeting,
            yield* send(httpRequest(user, "GET", `/api/meetings/${id}`)),
          ).pipe(Effect.orDie);
        });

        return CalendarWorld.of({
          begin,
          runUntil,
          botStarts: sessions.botStarts,
          userOf,
          send,
          listMeetings,
          getMeeting,
          sweep: MeetingsService.use((meetings) => meetings.syncStale).pipe(Effect.provide(worker)),
          syncDirectory,
        });
      }),
    );
}
