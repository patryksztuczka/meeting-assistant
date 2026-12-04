import { assert, describe, it } from "@effect/vitest";
import { DateTime, Duration, Option } from "effect";

import { judge, startWatch } from "./leave-rules.ts";
import type { LeaveRules, MeetingObservation, Watch } from "./leave-rules.ts";

const at = (time: string) => DateTime.makeUnsafe(`2026-12-04T${time}Z`);

const rules: LeaveRules = {
  aloneLimit: Duration.minutes(2),
  recordUntil: at("14:00:00"),
};

const withOthers: MeetingObservation = {
  participants: Option.some(3),
  saysAlone: false,
  ended: false,
  removed: false,
  inCall: true,
};

const alone: MeetingObservation = { ...withOthers, participants: Option.some(1) };

const run = (steps: ReadonlyArray<readonly [string, MeetingObservation]>) => {
  let watch: Watch = startWatch;

  const verdicts = steps.map(([time, observation]) => {
    const verdict = judge(rules, watch, observation, at(time));
    watch = verdict.watch;

    return Option.getOrNull(verdict.leave);
  });

  return verdicts;
};

describe("judge", () => {
  it("stays while other people are in the meeting", () => {
    assert.deepStrictEqual(
      run([
        ["10:00:00", withOthers],
        ["11:00:00", withOthers],
      ]),
      [null, null],
    );
  });

  it("leaves once the Notetaker has been alone for the alone limit", () => {
    assert.deepStrictEqual(
      run([
        ["10:00:00", alone],
        ["10:01:59", alone],
        ["10:02:00", alone],
      ]),
      [null, null, "alone"],
    );
  });

  it("starts the alone limit again when someone comes back", () => {
    assert.deepStrictEqual(
      run([
        ["10:00:00", alone],
        ["10:01:30", withOthers],
        ["10:02:00", alone],
        ["10:03:59", alone],
        ["10:04:00", alone],
      ]),
      [null, null, null, null, "alone"],
    );
  });

  it("counts the page saying nobody else is here as alone when the count is unknown", () => {
    const saysAlone = { ...withOthers, participants: Option.none(), saysAlone: true };

    assert.deepStrictEqual(
      run([
        ["10:00:00", saysAlone],
        ["10:02:00", saysAlone],
      ]),
      [null, "alone"],
    );
  });

  it("does not count an unknown participant count as alone", () => {
    const unknown = { ...withOthers, participants: Option.none() };

    assert.deepStrictEqual(
      run([
        ["10:00:00", unknown],
        ["10:30:00", unknown],
      ]),
      [null, null],
    );
  });

  it("leaves at once when the meeting ends", () => {
    assert.deepStrictEqual(run([["10:00:00", { ...withOthers, ended: true }]]), ["meeting_ended"]);
  });

  it("reports being removed before the meeting ending", () => {
    assert.deepStrictEqual(run([["10:00:00", { ...withOthers, ended: true, removed: true }]]), [
      "removed",
    ]);
  });

  it("leaves when the record limit is reached", () => {
    assert.deepStrictEqual(
      run([
        ["13:59:59", withOthers],
        ["14:00:00", withOthers],
      ]),
      [null, "record_until"],
    );
  });

  it("treats a call whose controls stay gone for 15 seconds as ended", () => {
    const outOfCall = { ...withOthers, inCall: false };

    assert.deepStrictEqual(
      run([
        ["10:00:00", outOfCall],
        ["10:00:10", withOthers],
        ["10:00:20", outOfCall],
        ["10:00:34", outOfCall],
        ["10:00:35", outOfCall],
      ]),
      [null, null, null, null, "meeting_ended"],
    );
  });
});
