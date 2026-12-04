import type { UserId } from "@meeting-assistant/domain/identity/user";
import { MeetingDeletion } from "@meeting-assistant/domain/meetings/meeting";
import type { MeetingId } from "@meeting-assistant/domain/meetings/meeting";
import {
  MeetingDeletionIncompleteError,
  MeetingNotDeletableError,
} from "@meeting-assistant/domain/meetings/meeting.errors";
import type { NotMeetingOwnerOrAdminError } from "@meeting-assistant/domain/meetings/meeting.errors";
import { Context, DateTime, Effect, Layer, Option } from "effect";

import { MeetingsService } from "../meetings/index.ts";
import type { DeletableMeeting } from "../meetings/index.ts";
import { OrganizationService, retentionPeriodOf } from "../organization/index.ts";
import { SpeechToTextArchive } from "./speech-to-text-archive.ts";
import { TranscriptStore } from "./transcript.store.ts";

export interface DeletionServiceApi {
  readonly deleteMeeting: (
    userId: UserId,
    id: MeetingId,
  ) => Effect.Effect<
    MeetingDeletion,
    NotMeetingOwnerOrAdminError | MeetingNotDeletableError | MeetingDeletionIncompleteError
  >;
  readonly deleteExpired: Effect.Effect<number>;
}

const EXPIRED_BATCH = 50;

const DELETE_CONCURRENCY = 4;

export class DeletionService extends Context.Service<DeletionService, DeletionServiceApi>()(
  "meeting-assistant/core/transcripts/DeletionService",
  {
    make: Effect.gen(function* () {
      const meetings = yield* MeetingsService;
      const organization = yield* OrganizationService;
      const rawResults = yield* SpeechToTextArchive;
      const transcripts = yield* TranscriptStore;

      const erase = Effect.fnUntraced(function* (meeting: DeletableMeeting) {
        yield* meetings.removeRecordings(meeting);
        yield* Effect.forEach(meeting.botSessionIds, rawResults.remove, {
          concurrency: DELETE_CONCURRENCY,
          discard: true,
        });
        yield* transcripts.deleteForMeeting(meeting.meetingId);

        return yield* meetings.removeMeeting(meeting);
      });

      const deleteMeeting = Effect.fn("DeletionService.deleteMeeting")(function* (
        userId: UserId,
        id: MeetingId,
      ) {
        const target = yield* meetings.deletable(userId, id);

        if (Option.isNone(target)) {
          return new MeetingDeletion({ id, deleted: false });
        }

        const removal = yield* erase(target.value).pipe(
          Effect.tapError((error) => Effect.logWarning("Meeting deleted only in part", error)),
          Effect.mapError(() => new MeetingDeletionIncompleteError({ meetingId: id })),
        );

        if (removal === "attended") {
          return yield* new MeetingNotDeletableError({ meetingId: id, reason: "notetaker_active" });
        }

        return new MeetingDeletion({ id, deleted: true });
      });

      const eraseExpired = (meeting: DeletableMeeting) =>
        erase(meeting).pipe(
          Effect.map((removal) => (removal === "removed" ? 1 : 0)),
          Effect.catchTags({
            RecordingWriteError: (error) =>
              Effect.as(
                Effect.logWarning("Expired Meeting not deleted; the next sweep retries", error),
                0,
              ),
            SpeechToTextArchiveError: (error) =>
              Effect.as(
                Effect.logWarning("Expired Meeting not deleted; the next sweep retries", error),
                0,
              ),
          }),
          Effect.annotateLogs({ meetingId: meeting.meetingId }),
        );

      const deleteExpired = Effect.gen(function* () {
        const { policy } = yield* organization.snapshot;
        const cutoff = DateTime.subtractDuration(yield* DateTime.now, retentionPeriodOf(policy));
        let deleted = 0;
        let progressed = true;

        while (progressed) {
          const expired = yield* meetings.endedBefore(cutoff, EXPIRED_BATCH);

          const removed = yield* Effect.forEach(expired, eraseExpired, {
            concurrency: DELETE_CONCURRENCY,
          });

          const count = removed.reduce((total, one) => total + one, 0);

          deleted += count;
          progressed = expired.length === EXPIRED_BATCH && count > 0;
        }

        return deleted;
      }).pipe(Effect.withSpan("DeletionService.deleteExpired"));

      return { deleteMeeting, deleteExpired };
    }),
  },
) {
  static readonly layer = Layer.effect(this, this.make);
}
