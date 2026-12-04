import type { MeetingId } from "@meeting-assistant/domain/meetings/meeting";
import type { Segment, TranscriptFormat } from "@meeting-assistant/domain/transcripts/transcript";
import { DateTime, Match } from "effect";

export interface TranscriptSource {
  readonly meetingId: MeetingId;
  readonly recordingStartedAt: DateTime.Utc;
  readonly speakers: ReadonlyArray<string>;
  readonly segments: ReadonlyArray<Segment>;
}

export interface RenderedTranscript {
  readonly format: TranscriptFormat;
  readonly fileName: string;
  readonly content: string;
}

const pad = (value: number, width: number) => String(value).padStart(width, "0");

const clock = (ms: number) => {
  const hours = Math.floor(ms / 3_600_000);
  const minutes = Math.floor((ms % 3_600_000) / 60_000);
  const seconds = Math.floor((ms % 60_000) / 1_000);

  return `${pad(hours, 2)}:${pad(minutes, 2)}:${pad(seconds, 2)}`;
};

const cueTime = (ms: number) => `${clock(ms)}.${pad(ms % 1_000, 3)}`;

const escapeCueText = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const markdown = ({ recordingStartedAt, speakers, segments }: TranscriptSource) => {
  const iso = DateTime.formatIso(recordingStartedAt);
  const who = speakers.length === 0 ? "Nobody spoke." : `Speakers: ${speakers.join(", ")}.`;

  const header = [
    "# Transcript",
    "",
    `Recorded ${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC. ${who}`,
  ];

  const lines = segments.flatMap((segment) => [
    "",
    `**${segment.speaker}** (${clock(segment.startMs)}): ${segment.text}`,
  ]);

  return [...header, ...lines, ""].join("\n");
};

const webVtt = ({ segments }: TranscriptSource) => {
  const cues = segments.flatMap((segment, index) => [
    String(index + 1),
    `${cueTime(segment.startMs)} --> ${cueTime(segment.endMs)}`,
    `<v ${escapeCueText(segment.speaker)}>${escapeCueText(segment.text)}`,
    "",
  ]);

  return ["WEBVTT", "", ...cues].join("\n");
};

const json = ({ meetingId, recordingStartedAt, speakers, segments }: TranscriptSource) =>
  JSON.stringify(
    {
      meetingId,
      recordingStartedAt: DateTime.formatIso(recordingStartedAt),
      speakers,
      segments: segments.map(({ speaker, startMs, endMs, text }) => ({
        speaker,
        startMs,
        endMs,
        text,
      })),
    },
    undefined,
    2,
  );

const fileNameOf = (source: TranscriptSource, format: TranscriptFormat) =>
  `transcript-${DateTime.formatIso(source.recordingStartedAt).slice(0, 10)}-${source.meetingId.slice(0, 8)}.${format}`;

export const renderTranscript = (
  source: TranscriptSource,
  format: TranscriptFormat,
): RenderedTranscript => ({
  format,
  fileName: fileNameOf(source, format),
  content: Match.value(format).pipe(
    Match.when("md", () => markdown(source)),
    Match.when("vtt", () => webVtt(source)),
    Match.when("json", () => json(source)),
    Match.exhaustive,
  ),
});
