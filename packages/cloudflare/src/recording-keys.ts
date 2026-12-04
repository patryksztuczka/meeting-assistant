import type { BotSessionId } from "@meeting-assistant/domain/meetings/meeting";
import { Option } from "effect";

export type RecordingPartKind = "audio" | "speakers";

export interface RecordingPartKey {
  readonly kind: RecordingPartKind;
  readonly attempt: number;
  readonly seq: number;
}

const EXTENSIONS: Readonly<Record<RecordingPartKind, string>> = {
  audio: "ogg",
  speakers: "jsonl",
};

const PART_KEY = /^recordings\/[^/]+\/(\d{3,})\/(audio|speakers)\/(\d{6,})\.(?:ogg|jsonl)$/u;

const padded = (value: number, width: number) => String(value).padStart(width, "0");

export const recordingPrefix = (id: BotSessionId): string => `recordings/${id}/`;

export const recordingPartKey = (id: BotSessionId, part: RecordingPartKey): string =>
  `${recordingPrefix(id)}${padded(part.attempt, 3)}/${part.kind}/${padded(part.seq, 6)}.${EXTENSIONS[part.kind]}`;

export const speechToTextKey = (id: BotSessionId): string =>
  `transcripts/${id}/speech-to-text.json`;

export const parseRecordingPartKey = (key: string): Option.Option<RecordingPartKey> => {
  const match = PART_KEY.exec(key);

  if (match === null) {
    return Option.none();
  }

  const [, attempt = "", kind, seq = ""] = match;

  return Option.some({
    kind: kind === "audio" ? "audio" : "speakers",
    attempt: Number(attempt),
    seq: Number(seq),
  });
};

export const inRecordingOrder = (left: RecordingPartKey, right: RecordingPartKey): number =>
  left.attempt - right.attempt || left.seq - right.seq;
