import type { BotSessionState, HistoryReason } from "@meeting-assistant/domain/meetings/meeting";
import { Duration, Option } from "effect";

import { botSessionTiming } from "./bot-session-timing.ts";
import type { BotSessionRules, HistoryEntryRecord } from "./meeting.store.ts";

const TRANSCRIPT_COMING = "The Transcript is being made from what was recorded.";

const formatDuration = (duration: Duration.Duration): string => {
  const totalMinutes = Math.round(Duration.toMinutes(duration));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;

  if (hours === 0) {
    return `${minutes} min`;
  }

  return minutes === 0 ? `${hours} h` : `${hours} h ${minutes} min`;
};

const withDetail = (sentence: string, detail: Option.Option<string>): string =>
  Option.match(detail, {
    onNone: () => `${sentence}.`,
    onSome: (text) => `${sentence}: ${text}.`,
  });

type Entry = Pick<HistoryEntryRecord, "state" | "reason" | "detail">;

const sentences: Record<HistoryReason, (entry: Entry, rules: BotSessionRules) => string> = {
  sent: () => "Notetaker sent.",
  rescheduled: () => "Moved to the meeting's new start time.",
  bot_started: () => "The Notetaker is starting.",
  lobby_reached: () => "The Notetaker is waiting in the lobby to be let in.",
  admitted: () => "The Notetaker was let in and is recording.",
  container_lost: () => "The Notetaker lost its connection and is rejoining.",
  rejoined: () => "The Notetaker rejoined and is recording again.",
  left_alone: () => "The Notetaker left because everyone else had left.",
  meeting_ended: ({ state }) =>
    state === "not_admitted"
      ? "The meeting ended before anyone let the Notetaker in."
      : "The Notetaker left because the meeting ended.",
  record_limit: (_, rules) =>
    `The Notetaker left after recording for ${formatDuration(rules.leaveRules.recordLimit)}, the longest a recording may run.`,
  stop_requested: () => "The Notetaker was removed from the meeting or asked to leave.",
  lobby_timeout: (_, rules) =>
    `Nobody let the Notetaker in within ${formatDuration(rules.lobbyTimeout)}.`,
  join_failed: ({ state, detail }) =>
    withDetail(
      state === "failed"
        ? "The Notetaker could not join the meeting"
        : "The Notetaker stopped after an error",
      detail,
    ),
  restart_limit: () => "The Notetaker kept losing its connection and gave up.",
  empty_recording: () => "Nothing was recorded, so there is no Transcript.",
  cancelled_by_owner: () => "Cancelled by the Owner. Nothing will be transcribed.",
  transcribed: () => "The Transcript is ready.",
  transcription_failed: ({ detail }) => withDetail("The Transcript could not be made", detail),
  transcription_timeout: () =>
    `The Transcript was not ready within ${formatDuration(botSessionTiming.transcriptionTimeout)}, so it was given up.`,
  calendar_scheduled: () => "Notetaker scheduled from the calendar.",
  calendar_updated: () => "The calendar changed the Meeting Link or the Notetaker's name.",
  meeting_cancelled: () => "The meeting was cancelled in the calendar.",
  no_longer_a_meeting: () => "The calendar event no longer has a meeting the Notetaker can join.",
  skipped: () => "The Owner skipped this meeting.",
  bot_policy: () => "The Owner's Bot Policy sends no Notetaker to this meeting.",
};

const transcriptComing = (state: BotSessionState, sentence: string): string =>
  state === "processing" ? `${sentence} ${TRANSCRIPT_COMING}` : sentence;

export const historyText = (entry: Entry, rules: BotSessionRules): string =>
  transcriptComing(entry.state, sentences[entry.reason](entry, rules));
