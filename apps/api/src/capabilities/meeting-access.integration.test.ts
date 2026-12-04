import { assert, layer } from "@effect/vitest";
import { EntraObjectId } from "@meeting-assistant/core/organization";
import { TranscriptionService } from "@meeting-assistant/core/transcripts";
import type { User } from "@meeting-assistant/domain/identity/user";
import { BotReport } from "@meeting-assistant/domain/meetings/bot-protocol";
import { Meeting, MeetingSummary } from "@meeting-assistant/domain/meetings/meeting";
import type { MeetingId } from "@meeting-assistant/domain/meetings/meeting";
import { MeetingNotFoundError } from "@meeting-assistant/domain/meetings/meeting.errors";
import { NotAMemberError } from "@meeting-assistant/domain/organization/organization.errors";
import {
  GetTranscriptResult,
  SearchTranscriptsResult,
} from "@meeting-assistant/domain/transcripts/transcript";
import { FakeMicrosoft365 } from "@meeting-assistant/microsoft-graph/testing";
import type { FakeAttendee, FakeContact } from "@meeting-assistant/microsoft-graph/testing";
import { DateTime, Duration, Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";

import {
  ApiTestLayer,
  httpRequest,
  readJson,
  readToolError,
  readToolErrorText,
  readToolResult,
  toolCall,
} from "../testing/api-harness.ts";
import { CalendarWorld } from "../testing/calendar-world.ts";
import { FakeBotSessions } from "../testing/fake-bot-sessions.ts";

const ana = { name: "Ana Nowak", email: "ana@contoso.example" };

const ben = { name: "Ben Kowal", email: "ben@contoso.example" };

const cy = { name: "Cy Lis", email: "cy@contoso.example" };

const nina = { name: "Nina Brak", email: "nina@contoso.example" };

const lea = {
  objectId: EntraObjectId.make("6f1c2a4e-8b3d-4c5e-9f7a-1b2c3d4e5f60"),
  name: "Lea Odchodzi",
  email: "lea@contoso.example",
};

const xavier = { name: "Xavier Partner", email: "xavier@partner.example" };

const at = (iso: string) => DateTime.makeUnsafe(iso);

const WorldLayer = CalendarWorld.layer([ana, ben, cy, nina, lea]).pipe(
  Layer.provideMerge(ApiTestLayer),
);

const MeetingList = Schema.Struct({ meetings: Schema.Array(MeetingSummary) });

const CHUNK_MS = 30_000;

const userOf = (person: FakeContact) =>
  Effect.flatMap(CalendarWorld, (world) => world.userOf(person));

const send = (request: globalThis.Request) =>
  Effect.flatMap(CalendarWorld, (world) => world.send(request));

const recordAndTranscribe = (meeting: Meeting) =>
  Effect.gen(function* () {
    const bots = yield* FakeBotSessions;
    const transcription = yield* TranscriptionService;
    const [session] = meeting.botSessions;

    if (session === undefined) {
      return yield* Effect.die("the Meeting has no Bot Session to record");
    }

    const startedAt = yield* DateTime.now;

    yield* bots.report(session.id, BotReport.cases.InLobby.make({}));
    yield* bots.report(
      session.id,
      BotReport.cases.Admitted.make({ recordingStartedAt: startedAt }),
    );
    yield* bots.record(
      session.id,
      [0, 1].map((index) => ({
        startedAt: DateTime.addDuration(startedAt, Duration.millis(index * CHUNK_MS)),
        durationMs: CHUNK_MS,
      })),
      [{ at: startedAt, speaker: "Ana Nowak", speaking: true }],
    );
    yield* bots.report(session.id, BotReport.cases.Left.make({ reason: "meeting_ended" }));
    yield* bots.alarm(session.id);
    yield* transcription.transcribe(session.id);
  }).pipe(Effect.orDie);

const transcribedCalendarMeeting = (day: string, attendees: ReadonlyArray<FakeAttendee>) =>
  Effect.gen(function* () {
    const world = yield* CalendarWorld;
    const microsoft = yield* FakeMicrosoft365;

    yield* world.begin(at(`${day}T06:00:00.000Z`));

    yield* microsoft.createEvent({
      organizer: ana,
      attendees,
      subject: "Roadmap",
      startsAt: at(`${day}T10:00:00.000Z`),
      endsAt: at(`${day}T10:30:00.000Z`),
      meetingLink: "teams",
    });

    yield* world.runUntil(at(`${day}T10:00:00.000Z`));

    const owner = yield* userOf(ana);

    const [summary] = yield* world.listMeetings(
      owner,
      at(`${day}T00:00:00.000Z`),
      at(`${day}T23:59:59.000Z`),
    );

    if (summary === undefined) {
      return yield* Effect.die(`no Meeting on ${day}`);
    }

    yield* recordAndTranscribe(yield* world.getMeeting(owner, summary.id));

    return summary.id;
  });

const transcriptFor = (reader: User, meetingId: MeetingId) =>
  Effect.flatMap(send(toolCall(reader, "getTranscript", { meetingId, format: "md" })), (response) =>
    readToolResult(GetTranscriptResult, response),
  );

const refusalFor = (reader: User, meetingId: MeetingId) =>
  Effect.flatMap(send(toolCall(reader, "getTranscript", { meetingId, format: "md" })), (response) =>
    readToolError(MeetingNotFoundError, response),
  );

const meetingStatus = (reader: User, meetingId: MeetingId) =>
  Effect.map(
    send(httpRequest(reader, "GET", `/api/meetings/${meetingId}`)),
    (response) => response.status,
  );

const listedOn = (reader: User, day: string) =>
  Effect.flatMap(
    send(
      toolCall(reader, "listMeetings", {
        from: `${day}T00:00:00.000Z`,
        to: `${day}T23:59:59.000Z`,
      }),
    ),
    (response) => readToolResult(MeetingList, response),
  ).pipe(Effect.map(({ meetings }) => meetings.map((meeting) => meeting.id)));

const foundOn = (reader: User, day: string) =>
  Effect.flatMap(
    send(
      toolCall(reader, "searchTranscripts", {
        query: "Roadmap",
        from: `${day}T00:00:00.000Z`,
        to: `${day}T23:59:59.000Z`,
      }),
    ),
    (response) => readToolResult(SearchTranscriptsResult, response),
  ).pipe(
    Effect.map(({ matches }) =>
      matches.map((match) => `${match.meetingId} ${match.meetingTitle ?? ""} ${match.speaker}`),
    ),
  );

const share = (owner: User, id: MeetingId, person: FakeContact) =>
  Effect.flatMap(
    send(toolCall(owner, "shareMeeting", { id, memberEmail: person.email })),
    (response) => readToolResult(Meeting, response),
  );

const unshareOverHttp = (owner: User, id: MeetingId, person: FakeContact) =>
  send(
    httpRequest(
      owner,
      "DELETE",
      `/api/meetings/${id}/shares?${new URLSearchParams({ memberEmail: person.email }).toString()}`,
    ),
  ).pipe(Effect.flatMap((response) => readJson(Meeting, response)));

layer(WorldLayer, { excludeTestServices: true })("Access to Meetings and Transcripts", (it) => {
  it.effect(
    "an invited Member who did not decline reads the Meeting and its Transcript without a Share",
    () =>
      Effect.gen(function* () {
        const meetingId = yield* transcribedCalendarMeeting("2027-01-11", [
          { person: ben, response: "accepted" },
          { person: cy, response: "declined" },
        ]);

        const invited = yield* userOf(ben);
        const declined = yield* userOf(cy);

        const transcript = yield* transcriptFor(invited, meetingId);
        const refusal = yield* refusalFor(declined, meetingId);

        assert.isTrue(
          GetTranscriptResult.guards.Inline(transcript) &&
            transcript.content.startsWith("# Transcript"),
        );
        assert.strictEqual(yield* meetingStatus(invited, meetingId), 200);
        assert.deepStrictEqual(yield* listedOn(invited, "2027-01-11"), [meetingId]);
        assert.strictEqual(refusal.meetingId, meetingId);
        assert.strictEqual(yield* meetingStatus(declined, meetingId), 404);
        assert.deepStrictEqual(yield* listedOn(declined, "2027-01-11"), []);
      }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect(
    "a Member who was not invited reads it only after shareMeeting, until unshareMeeting",
    () =>
      Effect.gen(function* () {
        const meetingId = yield* transcribedCalendarMeeting("2027-01-12", [
          { person: ben, response: "accepted" },
        ]);

        const owner = yield* userOf(ana);
        const colleague = yield* userOf(nina);

        const before = yield* refusalFor(colleague, meetingId);
        const shared = yield* share(owner, meetingId, nina);
        const transcript = yield* transcriptFor(colleague, meetingId);
        const listed = yield* listedOn(colleague, "2027-01-12");
        const unshared = yield* unshareOverHttp(owner, meetingId, nina);

        assert.strictEqual(before.meetingId, meetingId);
        assert.deepStrictEqual(
          shared.sharedWith.map((member) => [member.name, member.email]),
          [[nina.name, nina.email]],
        );
        assert.isTrue(GetTranscriptResult.guards.Inline(transcript));
        assert.deepStrictEqual(listed, [meetingId]);
        assert.deepStrictEqual(unshared.sharedWith, []);
        assert.strictEqual(yield* meetingStatus(colleague, meetingId), 404);
        assert.deepStrictEqual(yield* listedOn(colleague, "2027-01-12"), []);
      }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect(
    "only the Owner shares a Meeting or cancels its Notetaker, and only with a Member",
    () =>
      Effect.gen(function* () {
        const meetingId = yield* transcribedCalendarMeeting("2027-01-13", [
          { person: ben, response: "accepted" },
        ]);

        const owner = yield* userOf(ana);
        const invited = yield* userOf(ben);

        const byInvitee = yield* send(
          toolCall(invited, "shareMeeting", { id: meetingId, memberEmail: nina.email }),
        ).pipe(Effect.flatMap((response) => readToolErrorText(response)));

        const cancelByInvitee = yield* send(
          httpRequest(invited, "POST", `/api/meetings/${meetingId}/cancel`),
        );

        const toOutsider = yield* send(
          toolCall(owner, "shareMeeting", { id: meetingId, memberEmail: xavier.email }),
        ).pipe(Effect.flatMap((response) => readToolErrorText(response)));

        assert.strictEqual(
          byInvitee,
          "Only the Owner of this Meeting can share it. Ask its Owner.",
        );
        assert.strictEqual(cancelByInvitee.status, 403);
        assert.strictEqual(
          toOutsider,
          "No Member of the Organization has the email address xavier@partner.example. A Meeting can be shared only with a Member.",
        );
        assert.strictEqual(yield* meetingStatus(yield* userOf(nina), meetingId), 404);
      }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("searchTranscripts finds a Meeting's Segments only for the Members with Access", () =>
    Effect.gen(function* () {
      const meetingId = yield* transcribedCalendarMeeting("2027-01-19", [
        { person: ben, response: "accepted" },
        { person: cy, response: "declined" },
      ]);

      const owner = yield* userOf(ana);
      const colleague = yield* userOf(nina);
      const everySegment = Array.from({ length: 6 }, () => `${meetingId} Roadmap Ana Nowak`);

      const beforeShare = yield* foundOn(colleague, "2027-01-19");

      yield* share(owner, meetingId, nina);

      assert.deepStrictEqual(yield* foundOn(owner, "2027-01-19"), everySegment);
      assert.deepStrictEqual(yield* foundOn(yield* userOf(ben), "2027-01-19"), everySegment);
      assert.deepStrictEqual(yield* foundOn(yield* userOf(cy), "2027-01-19"), []);
      assert.deepStrictEqual(beforeShare, []);
      assert.deepStrictEqual(yield* foundOn(colleague, "2027-01-19"), everySegment);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("a download link stops working once the Share it was made under is taken back", () =>
    Effect.gen(function* () {
      const meetingId = yield* transcribedCalendarMeeting("2027-01-14", [
        { person: ben, response: "accepted" },
      ]);

      const owner = yield* userOf(ana);
      const colleague = yield* userOf(nina);

      yield* share(owner, meetingId, nina);

      const link = yield* send(
        toolCall(colleague, "getTranscript", { meetingId, format: "md", delivery: "link" }),
      ).pipe(
        Effect.flatMap((response) => readToolResult(GetTranscriptResult, response)),
        Effect.flatMap((result) =>
          GetTranscriptResult.guards.Link(result)
            ? Effect.succeed(result.url)
            : Effect.die("expected a download link"),
        ),
      );

      const whileShared = yield* send(new Request(link));

      yield* unshareOverHttp(owner, meetingId, nina);

      const afterUnshare = yield* send(new Request(link));

      assert.strictEqual(whileShared.status, 200);
      assert.strictEqual(afterUnshare.status, 404);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("an Ad-hoc Meeting is for its Owner alone until it is shared", () =>
    Effect.gen(function* () {
      const world = yield* CalendarWorld;

      yield* world.begin(at("2027-01-15T06:00:00.000Z"));

      const owner = yield* userOf(ana);
      const colleague = yield* userOf(ben);

      const sent = yield* send(
        toolCall(owner, "sendBot", { meetingLink: "https://teams.microsoft.com/meet/7700112233" }),
      ).pipe(Effect.flatMap((response) => readToolResult(Meeting, response)));

      const before = yield* meetingStatus(colleague, sent.id);

      yield* share(owner, sent.id, ben);

      assert.strictEqual(before, 404);
      assert.strictEqual(yield* meetingStatus(colleague, sent.id), 200);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect(
    "a Member who leaves the Organization loses Access to the Meetings they could read and sends no Notetaker",
    () =>
      Effect.gen(function* () {
        const world = yield* CalendarWorld;
        const microsoft = yield* FakeMicrosoft365;

        const meetingId = yield* transcribedCalendarMeeting("2027-01-18", [
          { person: lea, response: "accepted" },
        ]);

        const leaver = yield* userOf(lea);
        const before = yield* transcriptFor(leaver, meetingId);
        const foundBefore = yield* foundOn(leaver, "2027-01-18");

        yield* microsoft.removePerson(lea.objectId);
        yield* world.syncDirectory;

        const after = yield* refusalFor(leaver, meetingId);
        const foundAfter = yield* foundOn(leaver, "2027-01-18");
        const meetingLink = "https://meet.google.com/lea-left-org";

        const sentOverHttp = yield* send(
          httpRequest(leaver, "POST", "/api/meetings", { meetingLink }),
        );

        const sentOverMcp = yield* readToolErrorText(
          yield* send(toolCall(leaver, "sendBot", { meetingLink })),
        );

        assert.isTrue(GetTranscriptResult.guards.Inline(before));
        assert.strictEqual(foundBefore.length, 6);
        assert.strictEqual(after.meetingId, meetingId);
        assert.deepStrictEqual(yield* listedOn(leaver, "2027-01-18"), []);
        assert.deepStrictEqual(foundAfter, []);
        assert.strictEqual(sentOverHttp.status, 403);
        assert.strictEqual(
          (yield* readJson(NotAMemberError, sentOverHttp))._tag,
          "NotAMemberError",
        );
        assert.strictEqual(sentOverMcp, new NotAMemberError().message);
      }).pipe(Effect.provide(TestClock.layer())),
  );
});
