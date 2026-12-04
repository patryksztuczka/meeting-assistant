import { TranscriptsService } from "@meeting-assistant/core/transcripts";
import type { TranscriptFormat } from "@meeting-assistant/domain/transcripts/transcript";
import { Effect, Layer, Match, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

const DownloadQuery = Schema.Struct({ token: Schema.String });

const contentTypeOf = (format: TranscriptFormat) =>
  Match.value(format).pipe(
    Match.when("md", () => "text/markdown; charset=utf-8"),
    Match.when("vtt", () => "text/vtt; charset=utf-8"),
    Match.when("json", () => "application/json; charset=utf-8"),
    Match.exhaustive,
  );

const refusal = (status: number, message: string) =>
  Effect.succeed(
    HttpServerResponse.text(message, { status, headers: { "cache-control": "no-store" } }),
  );

const NOT_FOUND = "This Transcript is gone, or you no longer have access to it.";

export const TranscriptDownloadHttpLayer = Layer.unwrap(
  Effect.gen(function* () {
    const transcripts = yield* TranscriptsService;

    return HttpRouter.add(
      "GET",
      "/api/transcripts/download",
      Effect.gen(function* () {
        const { token } = yield* HttpServerRequest.schemaSearchParams(DownloadQuery);
        const rendered = yield* transcripts.readForLink(token);

        return HttpServerResponse.text(rendered.content, {
          contentType: contentTypeOf(rendered.format),
          headers: {
            "content-disposition": `attachment; filename="${rendered.fileName}"`,
            "cache-control": "no-store",
          },
        });
      }).pipe(
        Effect.catchTags({
          SchemaError: () => refusal(400, "Add the token from the download link."),
          TranscriptLinkInvalidError: ({ reason }) =>
            reason === "expired"
              ? refusal(410, "This download link has expired. Ask for the Transcript again.")
              : refusal(403, "This download link is not valid. Ask for the Transcript again."),
          MeetingNotFoundError: () => refusal(404, NOT_FOUND),
          NoTranscriptError: () => refusal(404, NOT_FOUND),
          TranscriptNotReadyError: () => refusal(404, NOT_FOUND),
        }),
      ),
    );
  }),
);
