import { implement } from "@meeting-assistant/capability";
import { TranscriptsService } from "@meeting-assistant/core/transcripts";
import { CurrentUser } from "@meeting-assistant/domain/identity/current-user";
import { GetTranscript } from "@meeting-assistant/domain/transcripts/transcripts.contracts";
import { Effect } from "effect";

export const TranscriptsCapabilities = [
  implement(GetTranscript, ({ meetingId, format, delivery }) =>
    Effect.gen(function* () {
      const user = yield* CurrentUser;
      const transcripts = yield* TranscriptsService;

      return yield* transcripts.read(user.id, meetingId, format, delivery ?? "auto");
    }),
  ),
] as const;
