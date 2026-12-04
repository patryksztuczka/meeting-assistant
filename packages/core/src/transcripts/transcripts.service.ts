import type { UserId } from "@meeting-assistant/domain/identity/user";
import type { MeetingId } from "@meeting-assistant/domain/meetings/meeting";
import type { MeetingNotFoundError } from "@meeting-assistant/domain/meetings/meeting.errors";
import {
  GetTranscriptResult,
  TRANSCRIPT_INLINE_MAX_BYTES,
} from "@meeting-assistant/domain/transcripts/transcript";
import type {
  TranscriptDelivery,
  TranscriptFormat,
} from "@meeting-assistant/domain/transcripts/transcript";
import {
  NoTranscriptError,
  TranscriptNotReadyError,
} from "@meeting-assistant/domain/transcripts/transcript.errors";
import { Context, Effect, Layer, Option } from "effect";

import { MeetingsService } from "../meetings/index.ts";
import type { MeetingAccess } from "../meetings/index.ts";
import { TranscriptLinks } from "./transcript-links.ts";
import { renderTranscript } from "./transcript-render.ts";
import type { RenderedTranscript } from "./transcript-render.ts";
import { TranscriptStore } from "./transcript.store.ts";
import type { StoredTranscript } from "./transcript.store.ts";
import type { TranscriptLinkInvalidError } from "./transcripts.errors.ts";

export interface TranscriptsServiceApi {
  readonly read: (
    userId: UserId,
    meetingId: MeetingId,
    format: TranscriptFormat,
    delivery: TranscriptDelivery,
  ) => Effect.Effect<
    GetTranscriptResult,
    MeetingNotFoundError | TranscriptNotReadyError | NoTranscriptError
  >;
  readonly readForLink: (
    token: string,
  ) => Effect.Effect<
    RenderedTranscript,
    TranscriptLinkInvalidError | MeetingNotFoundError | TranscriptNotReadyError | NoTranscriptError
  >;
}

const UNFINISHED_STATES = ["scheduled", "starting", "in_lobby", "recording", "processing"];

const byteLength = (content: string) => new TextEncoder().encode(content).byteLength;

const missing = (access: MeetingAccess) =>
  Option.match(access.latestBotSession, {
    onNone: () => Effect.die("A Meeting without a Bot Session has no Transcript to wait for"),
    onSome: ({ state, reason }) =>
      UNFINISHED_STATES.includes(state)
        ? Effect.fail(new TranscriptNotReadyError({ meetingId: access.meetingId, state }))
        : Effect.fail(new NoTranscriptError({ meetingId: access.meetingId, state, reason })),
  });

export class TranscriptsService extends Context.Service<
  TranscriptsService,
  TranscriptsServiceApi
>()("meeting-assistant/core/transcripts/TranscriptsService", {
  make: Effect.gen(function* () {
    const meetings = yield* MeetingsService;
    const transcripts = yield* TranscriptStore;
    const links = yield* TranscriptLinks;

    const transcriptOf = Effect.fnUntraced(function* (access: MeetingAccess) {
      const stored = yield* transcripts.findLatestForMeeting(access.meetingId);

      if (Option.isNone(stored)) {
        return yield* missing(access);
      }

      return stored.value;
    });

    const deliver = Effect.fnUntraced(function* (
      userId: UserId,
      transcript: StoredTranscript,
      format: TranscriptFormat,
      delivery: TranscriptDelivery,
    ) {
      const rendered = renderTranscript(transcript, format);
      const bytes = byteLength(rendered.content);

      if (delivery !== "link" && bytes <= TRANSCRIPT_INLINE_MAX_BYTES) {
        return GetTranscriptResult.cases.Inline.make({
          format,
          content: rendered.content,
          segmentCount: transcript.segments.length,
        });
      }

      const link = yield* links.sign({ userId, meetingId: transcript.meetingId, format });

      return GetTranscriptResult.cases.Link.make({
        format,
        url: link.url,
        expiresAt: link.expiresAt,
        bytes,
      });
    });

    const read = Effect.fn("TranscriptsService.read")(function* (
      userId: UserId,
      meetingId: MeetingId,
      format: TranscriptFormat,
      delivery: TranscriptDelivery,
    ) {
      const access = yield* meetings.requireAccess(userId, meetingId);
      const transcript = yield* transcriptOf(access);

      return yield* deliver(userId, transcript, format, delivery);
    });

    const readForLink = Effect.fn("TranscriptsService.readForLink")(function* (token: string) {
      const claims = yield* links.verify(token);
      const access = yield* meetings.requireAccess(claims.userId, claims.meetingId);
      const transcript = yield* transcriptOf(access);

      return renderTranscript(transcript, claims.format);
    });

    return { read, readForLink };
  }),
}) {
  static readonly layer = Layer.effect(this, this.make);
}
