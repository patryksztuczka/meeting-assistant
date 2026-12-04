import { Segment } from "@meeting-assistant/domain/transcripts/transcript";
import { Option } from "effect";

import type { Span } from "./recording-time.ts";

export const UNKNOWN_SPEAKER = "Unknown speaker";

export interface TimedUtterance extends Span {
  readonly text: string;
  readonly speakerLabel: Option.Option<string>;
}

export interface TimelineTurn {
  readonly atMs: number;
  readonly speaker: string;
  readonly speaking: boolean;
}

export interface SpeakerNamingInput {
  readonly utterances: ReadonlyArray<TimedUtterance>;
  readonly turns: ReadonlyArray<TimelineTurn>;
  readonly attemptStartsMs: ReadonlyArray<number>;
}

export interface NamedSegments {
  readonly speakers: ReadonlyArray<string>;
  readonly segments: ReadonlyArray<Segment>;
}

type SpeakingTimes = ReadonlyMap<string, ReadonlyArray<Span>>;

const speakingTimes = (
  turns: ReadonlyArray<TimelineTurn>,
  attemptStartsMs: ReadonlyArray<number>,
): SpeakingTimes => {
  const times = new Map<string, Array<Span>>();
  const open = new Map<string, number>();
  const resets = [...attemptStartsMs].sort((left, right) => left - right);
  let nextReset = 0;

  const close = (speaker: string, endMs: number) => {
    const startMs = open.get(speaker);

    if (startMs !== undefined) {
      times.get(speaker)?.push({ startMs, endMs });
      open.delete(speaker);
    }
  };

  for (const turn of turns) {
    while (nextReset < resets.length && (resets[nextReset] ?? 0) <= turn.atMs) {
      const resetMs = resets[nextReset] ?? 0;

      for (const speaker of [...open.keys()]) {
        close(speaker, resetMs);
      }

      nextReset += 1;
    }

    if (!times.has(turn.speaker)) {
      times.set(turn.speaker, []);
    }

    if (!turn.speaking) {
      close(turn.speaker, turn.atMs);
    } else if (!open.has(turn.speaker)) {
      open.set(turn.speaker, turn.atMs);
    }
  }

  for (const speaker of [...open.keys()]) {
    close(speaker, Number.POSITIVE_INFINITY);
  }

  return times;
};

const overlapMs = (span: Span, spoken: ReadonlyArray<Span>): number => {
  const endMs = Math.max(span.endMs, span.startMs + 1);

  return spoken.reduce(
    (total, time) =>
      total + Math.max(0, Math.min(endMs, time.endMs) - Math.max(span.startMs, time.startMs)),
    0,
  );
};

const mostHeard = (spans: ReadonlyArray<Span>, times: SpeakingTimes): Option.Option<string> => {
  let best: Option.Option<string> = Option.none();
  let bestMs = 0;

  for (const [speaker, spoken] of times) {
    const heardMs = spans.reduce((total, span) => total + overlapMs(span, spoken), 0);

    if (heardMs > bestMs) {
      best = Option.some(speaker);
      bestMs = heardMs;
    }
  }

  return best;
};

const nameLabels = (
  utterances: ReadonlyArray<TimedUtterance>,
  times: SpeakingTimes,
): ReadonlyMap<string, string> => {
  const spansByLabel = new Map<string, Array<Span>>();

  for (const utterance of utterances) {
    if (Option.isSome(utterance.speakerLabel)) {
      const spans = spansByLabel.get(utterance.speakerLabel.value) ?? [];
      spans.push(utterance);
      spansByLabel.set(utterance.speakerLabel.value, spans);
    }
  }

  const names = new Map<string, string>();
  let unmatched = 0;

  for (const [label, spans] of spansByLabel) {
    const name = Option.getOrElse(mostHeard(spans, times), () => {
      unmatched += 1;

      return `Speaker ${unmatched}`;
    });

    names.set(label, name);
  }

  return names;
};

export const nameSpeakers = ({
  utterances,
  turns,
  attemptStartsMs,
}: SpeakerNamingInput): NamedSegments => {
  const times = speakingTimes(turns, attemptStartsMs);
  const labelNames = nameLabels(utterances, times);

  const segments = utterances.map(
    (utterance) =>
      new Segment({
        speaker: Option.match(utterance.speakerLabel, {
          onSome: (label) => labelNames.get(label) ?? UNKNOWN_SPEAKER,
          onNone: () => Option.getOrElse(mostHeard([utterance], times), () => UNKNOWN_SPEAKER),
        }),
        startMs: utterance.startMs,
        endMs: utterance.endMs,
        text: utterance.text,
      }),
  );

  return { speakers: [...new Set(segments.map((segment) => segment.speaker))], segments };
};
