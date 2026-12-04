import { tester } from "../../../rule-tester.ts";
import { noForeignPortsRule } from "./no-foreign-ports.ts";

const transcription = "packages/core/src/transcripts/transcription.service.ts";

const transcriptionTest = "packages/core/src/transcripts/transcription.service.test.ts";

const options = [{ ports: ["RecordingArchive", "BotSessionMailbox"] }];

const port = (name: string, context: string) => ({
  messageId: "port" as const,
  data: { name, context },
});

tester.run("@meeting-assistant/effect/no-foreign-ports", noForeignPortsRule, {
  valid: [
    {
      code: 'import { MeetingsService, TranscriptionOutcome } from "../meetings/index.ts";',
      filename: transcription,
      options,
    },
    {
      code: 'import type { AudioChunk, MeetingAccess } from "../meetings/index.ts";',
      filename: transcription,
      options,
    },
    {
      code: 'import { RecordingReadError } from "../meetings/index.ts";',
      filename: transcription,
      options,
    },
    {
      code: 'import { TranscriptStore } from "./transcript.store.ts";',
      filename: transcription,
      options,
    },
    {
      code: 'import { MeetingStore, RecordingArchive } from "./meeting.store.ts";',
      filename: "packages/core/src/meetings/meetings.service.ts",
      options,
    },
    {
      code: 'import { MeetingStore, RecordingArchive } from "@meeting-assistant/core/meetings";',
      filename: "packages/database/src/meeting.repository.ts",
      options,
    },
    {
      code: 'import { MeetingStore } from "@meeting-assistant/core/meetings";',
      filename: "apps/api/src/app.layer.ts",
      options,
    },
    {
      code: 'import { Effect } from "effect";',
      filename: transcription,
      options,
    },
  ],
  invalid: [
    {
      code: 'import {\n  MeetingStore,\n  MeetingsService,\n  RecordingArchive,\n  TranscriptionOutcome,\n} from "../meetings/index.ts";',
      filename: transcription,
      options,
      errors: [port("MeetingStore", "meetings"), port("RecordingArchive", "meetings")],
    },
    {
      code: 'import { MeetingStore, RecordingArchive } from "../meetings/index.ts";',
      filename: transcriptionTest,
      options,
      errors: [port("MeetingStore", "meetings"), port("RecordingArchive", "meetings")],
    },
    {
      code: 'import type { MeetingStoreApi, RecordingArchiveApi } from "../meetings/index.ts";',
      filename: transcription,
      options,
      errors: [port("MeetingStoreApi", "meetings"), port("RecordingArchiveApi", "meetings")],
    },
    {
      code: 'import { BotSessionMailbox } from "../meetings/bot-session-mailbox.ts";',
      filename: transcription,
      options,
      errors: [port("BotSessionMailbox", "meetings")],
    },
    {
      code: 'import { MeetingStore as Meetings } from "@meeting-assistant/core/meetings";',
      filename: transcription,
      options,
      errors: [port("MeetingStore", "meetings")],
    },
    {
      code: 'export { RecordingArchive } from "../meetings/index.ts";',
      filename: "packages/core/src/transcripts/index.ts",
      options,
      errors: [port("RecordingArchive", "meetings")],
    },
    {
      code: 'import { OrganizationStore } from "../organization/index.ts";',
      filename: "packages/core/src/calendar/calendar.service.ts",
      errors: [port("OrganizationStore", "organization")],
    },
  ],
});
