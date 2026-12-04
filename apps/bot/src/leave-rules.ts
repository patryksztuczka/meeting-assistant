import type { LeaveReason } from "@meeting-assistant/domain/meetings/bot-protocol";
import { DateTime, Duration, Option } from "effect";

const OUT_OF_CALL_GRACE = Duration.seconds(15);

export interface LeaveRules {
  readonly aloneLimit: Duration.Duration;
  readonly recordUntil: DateTime.Utc;
}

export interface MeetingObservation {
  readonly participants: Option.Option<number>;
  readonly saysAlone: boolean;
  readonly ended: boolean;
  readonly removed: boolean;
  readonly inCall: boolean;
}

export interface Watch {
  readonly aloneSince: Option.Option<DateTime.Utc>;
  readonly outOfCallSince: Option.Option<DateTime.Utc>;
}

export interface Verdict {
  readonly watch: Watch;
  readonly leave: Option.Option<LeaveReason>;
}

export const startWatch: Watch = { aloneSince: Option.none(), outOfCallSince: Option.none() };

const isAlone = (observation: MeetingObservation): boolean =>
  observation.saysAlone ||
  Option.match(observation.participants, { onNone: () => false, onSome: (count) => count <= 1 });

const since = (
  previous: Option.Option<DateTime.Utc>,
  holds: boolean,
  now: DateTime.Utc,
): Option.Option<DateTime.Utc> =>
  holds ? Option.orElse(previous, () => Option.some(now)) : Option.none();

const lasted = (start: Option.Option<DateTime.Utc>, limit: Duration.Duration, now: DateTime.Utc) =>
  Option.match(start, {
    onNone: () => false,
    onSome: (from) => Duration.isGreaterThanOrEqualTo(DateTime.distance(from, now), limit),
  });

const reasonFor = (
  rules: LeaveRules,
  watch: Watch,
  observation: MeetingObservation,
  now: DateTime.Utc,
): Option.Option<LeaveReason> => {
  if (observation.removed) return Option.some("removed");

  if (observation.ended || lasted(watch.outOfCallSince, OUT_OF_CALL_GRACE, now)) {
    return Option.some("meeting_ended");
  }

  if (DateTime.isGreaterThanOrEqualTo(now, rules.recordUntil)) return Option.some("record_until");

  if (lasted(watch.aloneSince, rules.aloneLimit, now)) return Option.some("alone");

  return Option.none();
};

export const judge = (
  rules: LeaveRules,
  previous: Watch,
  observation: MeetingObservation,
  now: DateTime.Utc,
): Verdict => {
  const watch: Watch = {
    aloneSince: since(previous.aloneSince, isAlone(observation), now),
    outOfCallSince: since(previous.outOfCallSince, !observation.inCall, now),
  };

  return { watch, leave: reasonFor(rules, watch, observation, now) };
};
