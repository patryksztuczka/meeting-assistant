import { assert, describe, it } from "@effect/vitest";
import { Duration, Option } from "effect";

import { defaultOrganizationPolicy, leaveRulesOf } from "../organization/index.ts";
import type { BotSessionRules } from "./meeting.store.ts";
import { historyText } from "./state-history-text.ts";

const rules: BotSessionRules = {
  lobbyTimeout: Duration.minutes(30),
  leaveRules: leaveRulesOf(defaultOrganizationPolicy),
};

const entry = (
  state: Parameters<typeof historyText>[0]["state"],
  reason: Parameters<typeof historyText>[0]["reason"],
  detail?: string,
) => ({ state, reason, detail: Option.fromNullishOr(detail) });

describe("historyText", () => {
  it("says how long the Notetaker waited when nobody let it in", () => {
    assert.strictEqual(
      historyText(entry("not_admitted", "lobby_timeout"), rules),
      "Nobody let the Notetaker in within 30 min.",
    );
  });

  it("says someone refused the Notetaker when it was denied", () => {
    assert.strictEqual(
      historyText(entry("not_admitted", "denied"), rules),
      "Someone in the meeting refused to let the Notetaker in.",
    );
  });

  it("writes hours and minutes of the Organization's limits", () => {
    assert.strictEqual(
      historyText(entry("not_admitted", "lobby_timeout"), {
        ...rules,
        lobbyTimeout: Duration.minutes(90),
      }),
      "Nobody let the Notetaker in within 1 h 30 min.",
    );
    assert.strictEqual(
      historyText(entry("processing", "record_limit"), rules),
      "The Notetaker left after recording for 4 h, the longest a recording may run. The Transcript is being made from what was recorded.",
    );
  });

  it("says a Transcript is coming whenever the session moves to processing", () => {
    assert.strictEqual(
      historyText(entry("processing", "restart_limit"), rules),
      "The Notetaker kept losing its connection and gave up. The Transcript is being made from what was recorded.",
    );
    assert.strictEqual(
      historyText(entry("failed", "restart_limit"), rules),
      "The Notetaker kept losing its connection and gave up.",
    );
  });

  it("passes on the reason the Bot gave for an error", () => {
    assert.strictEqual(
      historyText(entry("failed", "join_failed", "the link asks for a sign-in"), rules),
      "The Notetaker could not join the meeting: the link asks for a sign-in.",
    );
    assert.strictEqual(
      historyText(entry("failed", "join_failed"), rules),
      "The Notetaker could not join the meeting.",
    );
  });

  it("tells a meeting that ended in the lobby apart from one that ended while recording", () => {
    assert.strictEqual(
      historyText(entry("not_admitted", "meeting_ended"), rules),
      "The meeting ended before anyone let the Notetaker in.",
    );
    assert.strictEqual(
      historyText(entry("processing", "meeting_ended"), rules),
      "The Notetaker left because the meeting ended. The Transcript is being made from what was recorded.",
    );
  });

  it("says a cancelled Notetaker leaves no Transcript", () => {
    assert.strictEqual(
      historyText(entry("cancelled", "cancelled_by_owner"), rules),
      "Cancelled by the Owner. Nothing will be transcribed.",
    );
  });

  it("says where a moved meeting went and when the Notetaker joins", () => {
    assert.strictEqual(
      historyText(
        entry("scheduled", "rescheduled", "10:00 to 11:00; the Notetaker joins at 10:59"),
        rules,
      ),
      "Moved from 10:00 to 11:00; the Notetaker joins at 10:59.",
    );
  });

  it("says what the calendar changed", () => {
    assert.strictEqual(
      historyText(entry("scheduled", "calendar_updated", "the Meeting Link"), rules),
      "The calendar changed the Meeting Link.",
    );
  });

  it("says when the Notetaker starts without the Pre-join check", () => {
    assert.strictEqual(
      historyText(entry("starting", "bot_started", "calendar not checked"), rules),
      "The Notetaker is starting with the meeting details it had, because the calendar could not be checked.",
    );
    assert.strictEqual(
      historyText(entry("starting", "bot_started"), rules),
      "The Notetaker is starting.",
    );
  });

  it("says why the calendar called off a Notetaker", () => {
    assert.deepStrictEqual(
      (["meeting_cancelled", "no_longer_a_meeting", "skipped", "bot_policy"] as const).map(
        (reason) => historyText(entry("cancelled", reason), rules),
      ),
      [
        "The meeting was cancelled in the calendar.",
        "The calendar event no longer has a meeting the Notetaker can join.",
        "The Owner skipped this meeting.",
        "The Owner's Bot Policy sends no Notetaker to this meeting.",
      ],
    );
  });
});
