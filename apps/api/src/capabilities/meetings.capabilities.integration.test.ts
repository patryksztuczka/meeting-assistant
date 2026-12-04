import { assert, layer } from "@effect/vitest";
import { BotReport } from "@meeting-assistant/domain/meetings/bot-protocol";
import { Meeting, MeetingSummary } from "@meeting-assistant/domain/meetings/meeting";
import type { BotSessionView } from "@meeting-assistant/domain/meetings/meeting";
import {
  BotNotCancellableError,
  MeetingNotFoundError,
} from "@meeting-assistant/domain/meetings/meeting.errors";
import { InvalidRequestError } from "@meeting-assistant/domain/system/request-validation.errors";
import { DateTime, Effect, Schema } from "effect";

import {
  alice,
  ApiWithMembersTestLayer,
  bob,
  httpRequest,
  readJson,
  readToolError,
  readToolErrorText,
  readToolResult,
  serveApi,
  toolCall,
} from "../testing/api-harness.ts";
import { FakeBotSessions } from "../testing/fake-bot-sessions.ts";

let nextMeetingNumber = 1000;

const freshTeamsLink = () => `https://teams.microsoft.com/meet/${nextMeetingNumber++}?p=pass`;

const MeetingList = Schema.Struct({ meetings: Schema.Array(MeetingSummary) });

const latestOf = (meeting: Meeting): BotSessionView => {
  const [latest] = meeting.botSessions;

  assert.isDefined(latest);

  return latest;
};

const reasonsOf = (session: BotSessionView) => session.history.map((entry) => entry.reason);

layer(ApiWithMembersTestLayer)("Meetings through the api", (it) => {
  it.effect("sendBot over MCP sends a Notetaker for the signed-in User", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;

      const meeting = yield* readToolResult(
        Meeting,
        yield* send(
          toolCall(alice, "sendBot", { meetingLink: "https://meet.google.com/abc-defg-hij" }),
        ),
      );

      const session = latestOf(meeting);

      assert.strictEqual(meeting.ownerId, alice.id);
      assert.strictEqual(meeting.platform, "meet");
      assert.strictEqual(session.state, "starting");
      assert.strictEqual(session.notetakerName, "Alice Example Notetaker");
      assert.deepStrictEqual(reasonsOf(session), ["sent", "bot_started"]);
    }),
  );

  it.effect("sendBot over HTTP answers 201, and sending the link again returns that Meeting", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;
      const meetingLink = freshTeamsLink();

      const first = yield* send(httpRequest(alice, "POST", "/api/meetings", { meetingLink }));
      const sent = yield* readJson(Meeting, first);

      const again = yield* readJson(
        Meeting,
        yield* send(httpRequest(alice, "POST", "/api/meetings", { meetingLink })),
      );

      assert.strictEqual(first.status, 201);
      assert.strictEqual(sent.platform, "teams");
      assert.strictEqual(again.id, sent.id);
      assert.strictEqual(again.botSessions.length, 1);
    }),
  );

  it.effect("sendBot refuses a link that is not a Teams or Meet join link, and says why", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;
      const meetingLink = "https://zoom.us/j/1234567890";

      const response = yield* send(httpRequest(alice, "POST", "/api/meetings", { meetingLink }));
      const overMcp = yield* send(toolCall(alice, "sendBot", { meetingLink }));

      assert.strictEqual(response.status, 400);
      assert.include(
        (yield* readJson(InvalidRequestError, response)).message,
        "Paste a Microsoft Teams or Google Meet join link.",
      );
      assert.include(
        yield* Effect.promise(() => overMcp.text()),
        "Paste a Microsoft Teams or Google Meet join link.",
      );
    }),
  );

  it.effect("sendBot over HTTP says what is missing from an empty body", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;

      const response = yield* send(httpRequest(alice, "POST", "/api/meetings", {}));

      assert.strictEqual(response.status, 400);
      assert.include(
        (yield* readJson(InvalidRequestError, response)).message,
        `Missing key\n  at ["meetingLink"]`,
      );
    }),
  );

  it.effect("getMeeting explains why the Notetaker did not record", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;
      const bots = yield* FakeBotSessions;

      const sent = yield* readToolResult(
        Meeting,
        yield* send(toolCall(alice, "sendBot", { meetingLink: freshTeamsLink() })),
      );

      yield* bots.report(latestOf(sent).id, BotReport.cases.InLobby.make({}));
      yield* bots.report(latestOf(sent).id, BotReport.cases.NotAdmitted.make({}));

      const overMcp = yield* readToolResult(
        Meeting,
        yield* send(toolCall(alice, "getMeeting", { id: sent.id })),
      );

      const overHttp = yield* readJson(
        Meeting,
        yield* send(httpRequest(alice, "GET", `/api/meetings/${sent.id}`)),
      );

      const session = latestOf(overMcp);

      assert.strictEqual(session.state, "not_admitted");
      assert.deepStrictEqual(reasonsOf(session), [
        "sent",
        "bot_started",
        "lobby_reached",
        "lobby_timeout",
      ]);
      assert.strictEqual(
        session.history.at(-1)?.text,
        "Nobody let the Notetaker in within 30 min.",
      );
      assert.strictEqual(overMcp.summary, "Nobody let the Notetaker in within 30 min.");
      assert.deepStrictEqual(overHttp, overMcp);
    }),
  );

  it.effect("getMeeting says when someone in the meeting refused the Notetaker", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;
      const bots = yield* FakeBotSessions;

      const sent = yield* readToolResult(
        Meeting,
        yield* send(toolCall(alice, "sendBot", { meetingLink: freshTeamsLink() })),
      );

      yield* bots.report(latestOf(sent).id, BotReport.cases.InLobby.make({}));
      yield* bots.report(latestOf(sent).id, BotReport.cases.NotAdmitted.make({ reason: "denied" }));

      const meeting = yield* readToolResult(
        Meeting,
        yield* send(toolCall(alice, "getMeeting", { id: sent.id })),
      );

      const session = latestOf(meeting);

      assert.strictEqual(session.state, "not_admitted");
      assert.strictEqual(session.history.at(-1)?.reason, "denied");
      assert.strictEqual(
        meeting.summary,
        "Someone in the meeting refused to let the Notetaker in.",
      );
    }),
  );

  it.effect("getMeeting does not show another User's Meeting", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;

      const sent = yield* readToolResult(
        Meeting,
        yield* send(toolCall(alice, "sendBot", { meetingLink: freshTeamsLink() })),
      );

      const overHttp = yield* send(httpRequest(bob, "GET", `/api/meetings/${sent.id}`));

      const overMcp = yield* readToolError(
        MeetingNotFoundError,
        yield* send(toolCall(bob, "getMeeting", { id: sent.id })),
      );

      assert.strictEqual(overHttp.status, 404);
      assert.strictEqual(overMcp.meetingId, sent.id);
    }),
  );

  it.effect("listMeetings lists only the signed-in User's Meetings", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;

      const sent = yield* readToolResult(
        Meeting,
        yield* send(toolCall(alice, "sendBot", { meetingLink: freshTeamsLink() })),
      );

      const forAlice = yield* readToolResult(
        MeetingList,
        yield* send(toolCall(alice, "listMeetings", {})),
      );

      const forBob = yield* readJson(
        MeetingList,
        yield* send(httpRequest(bob, "GET", "/api/meetings")),
      );

      const listed = forAlice.meetings.find((meeting) => meeting.id === sent.id);

      assert.isDefined(listed);
      assert.strictEqual(listed?.state, "starting");
      assert.strictEqual(listed?.summary, "The Notetaker is starting.");
      assert.deepStrictEqual(forBob.meetings, []);
    }),
  );

  it.effect("listMeetings over HTTP keeps to the range asked for", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;

      yield* send(toolCall(alice, "sendBot", { meetingLink: freshTeamsLink() }));

      const now = yield* DateTime.now;
      const from = DateTime.formatIso(DateTime.add(now, { days: 1 }));
      const to = DateTime.formatIso(DateTime.add(now, { days: 2 }));

      const later = yield* readJson(
        MeetingList,
        yield* send(httpRequest(alice, "GET", `/api/meetings?from=${from}&to=${to}`)),
      );

      assert.deepStrictEqual(later.meetings, []);
    }),
  );

  it.effect("cancelBot cancels the Notetaker, and cancelling again changes nothing", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;

      const sent = yield* readToolResult(
        Meeting,
        yield* send(toolCall(alice, "sendBot", { meetingLink: freshTeamsLink() })),
      );

      const cancelled = yield* readToolResult(
        Meeting,
        yield* send(toolCall(alice, "cancelBot", { id: sent.id })),
      );

      const again = yield* send(httpRequest(alice, "POST", `/api/meetings/${sent.id}/cancel`));
      const cancelledAgain = yield* readJson(Meeting, again);

      assert.strictEqual(latestOf(cancelled).state, "cancelled");
      assert.strictEqual(latestOf(cancelled).history.at(-1)?.reason, "cancelled_by_owner");
      assert.strictEqual(again.status, 200);
      assert.deepStrictEqual(cancelledAgain, cancelled);
    }),
  );

  it.effect("cancelBot refuses once the recording has ended", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;
      const bots = yield* FakeBotSessions;

      const sent = yield* readToolResult(
        Meeting,
        yield* send(toolCall(alice, "sendBot", { meetingLink: freshTeamsLink() })),
      );

      const id = latestOf(sent).id;

      yield* bots.report(
        id,
        BotReport.cases.Admitted.make({ recordingStartedAt: yield* DateTime.now }),
      );
      yield* bots.report(id, BotReport.cases.Left.make({ reason: "meeting_ended" }));

      const error = yield* readToolError(
        BotNotCancellableError,
        yield* send(toolCall(alice, "cancelBot", { id: sent.id })),
      );

      const overHttp = yield* send(httpRequest(alice, "POST", `/api/meetings/${sent.id}/cancel`));

      assert.strictEqual(error.state, "processing");
      assert.strictEqual(overHttp.status, 409);
    }),
  );

  it.effect("cancelBot does not reach another User's Meeting", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;

      const sent = yield* readToolResult(
        Meeting,
        yield* send(toolCall(alice, "sendBot", { meetingLink: freshTeamsLink() })),
      );

      const overHttp = yield* send(httpRequest(bob, "POST", `/api/meetings/${sent.id}/cancel`));

      const still = yield* readJson(
        Meeting,
        yield* send(httpRequest(alice, "GET", `/api/meetings/${sent.id}`)),
      );

      assert.strictEqual(overHttp.status, 404);
      assert.strictEqual(latestOf(still).state, "starting");
    }),
  );

  it.effect("skipMeeting refuses a Notetaker sent by link and points to cancelBot", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;

      const sent = yield* readToolResult(
        Meeting,
        yield* send(toolCall(alice, "sendBot", { meetingLink: freshTeamsLink() })),
      );

      const overMcp = yield* readToolErrorText(
        yield* send(toolCall(alice, "skipMeeting", { id: sent.id })),
      );

      const overHttp = yield* send(httpRequest(alice, "POST", `/api/meetings/${sent.id}/skip`));

      assert.strictEqual(
        overMcp,
        "Only a calendar Meeting can be skipped. Call cancelBot to stop this Notetaker.",
      );
      assert.strictEqual(overHttp.status, 409);
    }),
  );
});
