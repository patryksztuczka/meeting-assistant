import { BotReport } from "@meeting-assistant/domain/meetings/bot-protocol";
import type { BotLaunch, LeaveReason } from "@meeting-assistant/domain/meetings/bot-protocol";
import { platformOf } from "@meeting-assistant/domain/meetings/meeting";
import { DateTime, Duration, Effect, Fiber, FileSystem, Option, Ref, Stream } from "effect";
import { chromium } from "playwright";
import type { Browser, Page } from "playwright";

import { startAudioCapture } from "./audio-capture.ts";
import type { AudioCapture, CapturedChunk } from "./audio-capture.ts";
import {
  AudioCaptureError,
  BrowserLaunchError,
  JoinFailedError,
  NotAdmittedError,
} from "./bot.errors.ts";
import type { StaleAttemptError } from "./bot.errors.ts";
import { judge, startWatch } from "./leave-rules.ts";
import type { LeaveRules, Watch } from "./leave-rules.ts";
import { admissionMessage } from "./notetaker-chat.ts";
import { fakeMeetingPage } from "./platforms/fake.page.ts";
import { googleMeetPage } from "./platforms/google-meet.page.ts";
import { LobbyStatus, pageAction } from "./platforms/meeting-page.ts";
import type { MeetingPage, PagePlatform } from "./platforms/meeting-page.ts";
import { microsoftTeamsPage } from "./platforms/microsoft-teams.page.ts";
import { SessionReporter } from "./session-reporter.ts";
import { drainSpeakerTurns, installSpeakerWatch, setSpeakerWatch } from "./speaker-watch.ts";

const LOBBY_POLL_EVERY = Duration.seconds(1);

const MEETING_POLL_EVERY = Duration.seconds(2);

const LOBBY_GUESS_AFTER = Duration.seconds(10);

const CHROMIUM_ARGS: ReadonlyArray<string> = [
  "--no-sandbox",
  "--disable-dev-shm-usage",
  "--autoplay-policy=no-user-gesture-required",
  "--use-fake-ui-for-media-stream",
  "--disable-blink-features=AutomationControlled",
  "--lang=en-US",
  "--accept-lang=en-US,en",
  "--window-size=1280,800",
  "--window-position=0,0",
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-features=Translate,MediaRouter",
];

export interface BotRun {
  readonly launch: BotLaunch;
  readonly fakeMeetingUrl: Option.Option<string>;
  readonly botVersion: string;
  readonly chunkDirectory: string;
}

interface ActiveRecording {
  readonly capture: AudioCapture;
  readonly uploads: Fiber.Fiber<void, AudioCaptureError | StaleAttemptError>;
}

const platformFor = (run: BotRun): PagePlatform =>
  Option.isSome(run.fakeMeetingUrl) ? "fake" : platformOf(run.launch.meetingLink);

const meetingPageFor = (page: Page, run: BotRun): MeetingPage => {
  const name = run.launch.notetakerName;

  if (Option.isSome(run.fakeMeetingUrl))
    return fakeMeetingPage(page, run.fakeMeetingUrl.value, name);

  if (platformOf(run.launch.meetingLink) === "meet") {
    return googleMeetPage(
      page,
      { url: run.launch.meetingLink, notetakerName: name, onGoogleMeet: true },
      "meet",
    );
  }

  return microsoftTeamsPage(page, run.launch.meetingLink, name);
};

const launchBrowser = Effect.acquireRelease(
  Effect.tryPromise({
    try: () =>
      chromium.launch({
        headless: false,
        handleSIGINT: false,
        handleSIGTERM: false,
        handleSIGHUP: false,
        ignoreDefaultArgs: ["--mute-audio", "--enable-automation"],
        args: [...CHROMIUM_ARGS],
      }),
    catch: (cause) => new BrowserLaunchError({ cause }),
  }),
  (browser: Browser) => pageAction("close browser", () => browser.close()).pipe(Effect.ignore),
);

const openPage = Effect.fn("Bot.openPage")(function* (platform: PagePlatform) {
  const browser = yield* launchBrowser;

  const context = yield* pageAction("open browser context", () =>
    browser.newContext({ viewport: { width: 1280, height: 720 }, locale: "en-US" }),
  );

  yield* installSpeakerWatch(context, platform);

  return yield* pageAction("open page", () => context.newPage());
});

export const runBot = Effect.fn("Bot.run")(function* (run: BotRun) {
  const reporter = yield* SessionReporter;
  const fs = yield* FileSystem.FileSystem;
  const { launch } = run;
  const platform = platformFor(run);

  const rules: LeaveRules = {
    aloneLimit: Duration.seconds(launch.aloneLimitSeconds),
    recordUntil: launch.recordUntil,
  };

  yield* Effect.annotateLogsScoped({ attempt: launch.attempt, platform });
  yield* reporter.report(BotReport.cases.Ready.make({ botVersion: run.botVersion }));

  const page = yield* openPage(platform).pipe(
    Effect.onInterrupt(() => reporter.finish(BotReport.cases.Left.make({ reason: "stop_signal" }))),
    Effect.tapError((error) =>
      reporter.finish(
        BotReport.cases.Failed.make({ reason: "browser_error", message: error._tag }),
      ),
    ),
  );

  const meeting = meetingPageFor(page, run);
  const recording = yield* Ref.make(Option.none<ActiveRecording>());

  const uploadChunk = (chunk: CapturedChunk) =>
    Effect.gen(function* () {
      const bytes = yield* fs
        .readFile(chunk.path)
        .pipe(
          Effect.mapError((cause) => new AudioCaptureError({ operation: "read chunk", cause })),
        );

      yield* reporter.uploadChunk({
        seq: chunk.seq,
        startedAt: chunk.startedAt,
        durationMs: chunk.durationMs,
        bytes,
      });
      yield* fs.remove(chunk.path).pipe(Effect.ignore);
      yield* reporter.uploadSpeakers(yield* drainSpeakerTurns(page));
      yield* Effect.logInfo("Audio Chunk uploaded", { seq: chunk.seq, bytes: bytes.length });
    });

  const startRecording = Effect.gen(function* () {
    const capture = yield* startAudioCapture(run.chunkDirectory, launch.chunkSeconds);
    const uploads = yield* capture.chunks.pipe(Stream.runForEach(uploadChunk), Effect.forkScoped);

    yield* Ref.set(recording, Option.some({ capture, uploads }));
    yield* setSpeakerWatch(page, true);
    yield* reporter.report(
      BotReport.cases.Admitted.make({ recordingStartedAt: capture.startedAt }),
    );
    yield* Effect.logInfo("Recording");

    return uploads;
  });

  const stopRecording = Effect.gen(function* () {
    const active = yield* Ref.getAndSet(recording, Option.none());

    if (Option.isNone(active)) return;
    yield* setSpeakerWatch(page, false).pipe(Effect.ignore);
    yield* active.value.capture.stop;
    yield* Fiber.join(active.value.uploads).pipe(
      Effect.catchTag("StaleAttemptError", (error) =>
        Effect.logInfo("Audio Chunk refused; this attempt no longer records", {
          attempt: error.attempt,
        }),
      ),
      Effect.tapError((error) => Effect.logError("Upload stopped early", { error })),
      Effect.ignore,
    );
    yield* drainSpeakerTurns(page).pipe(Effect.flatMap(reporter.uploadSpeakers), Effect.ignore);
  });

  const leaveWith = (reason: LeaveReason) =>
    Effect.gen(function* () {
      yield* Effect.logInfo("Leaving", { reason });
      yield* meeting.leave.pipe(Effect.ignore);
      yield* stopRecording;
      yield* reporter.finish(BotReport.cases.Left.make({ reason }));
    });

  const failWith = (reason: string, message: string) =>
    Effect.gen(function* () {
      yield* Effect.logError("Bot failed", { reason, message });
      yield* meeting.leave.pipe(Effect.ignore);
      yield* stopRecording;
      yield* reporter.finish(BotReport.cases.Failed.make({ reason, message }));
    });

  const awaitAdmission = Effect.gen(function* () {
    const askedAt = yield* DateTime.now;
    const announced = yield* Ref.make(false);

    const announce = (guessed: boolean) =>
      Effect.gen(function* () {
        if (yield* Ref.getAndSet(announced, true)) return false;
        yield* reporter.report(BotReport.cases.InLobby.make({}));
        yield* Effect.logInfo("In the Lobby", { guessed });

        return false;
      });

    while (true) {
      const now = yield* DateTime.now;

      if (DateTime.isGreaterThanOrEqualTo(now, launch.lobbyDeadline)) {
        return yield* new NotAdmittedError({ reason: "lobby_timeout" });
      }

      const waitedLong = Duration.isGreaterThanOrEqualTo(
        DateTime.distance(askedAt, now),
        LOBBY_GUESS_AFTER,
      );

      const admitted = yield* LobbyStatus.match<
        Effect.Effect<boolean, NotAdmittedError | JoinFailedError>
      >(yield* meeting.lobbyStatus, {
        Admitted: () => Effect.succeed(true),
        Denied: ({ reason }) => Effect.fail(new NotAdmittedError({ reason })),
        Refused: ({ detail }) => Effect.fail(new JoinFailedError({ reason: "refused", detail })),
        InLobby: () => announce(false),
        Waiting: () => (waitedLong ? announce(true) : Effect.succeed(false)),
      });

      if (admitted) return;
      yield* Effect.sleep(LOBBY_POLL_EVERY);
    }
  });

  const watchMeeting = Effect.gen(function* () {
    let watch: Watch = startWatch;

    while (true) {
      yield* Effect.sleep(MEETING_POLL_EVERY);
      const observation = yield* meeting.observe;

      yield* reporter.noteParticipants(Option.getOrElse(observation.participants, () => 0));
      const verdict = judge(rules, watch, observation, yield* DateTime.now);

      if (Option.isSome(verdict.leave)) return verdict.leave.value;
      watch = verdict.watch;
    }
  });

  const greet = Option.match(admissionMessage(platform, launch.chatMessage), {
    onNone: () => Effect.void,
    onSome: (message) =>
      meeting.sendChat(message).pipe(
        Effect.tapError((error) => Effect.logWarning("Chat message not sent", { error })),
        Effect.ignore,
      ),
  });

  const lifecycle = Effect.gen(function* () {
    yield* reporter.report(BotReport.cases.Joining.make({}));
    yield* meeting.prepare;
    yield* meeting.askToJoin;
    yield* awaitAdmission;
    const uploads = yield* startRecording;

    yield* greet;

    const reason = yield* watchMeeting.pipe(
      Effect.raceFirst(
        Fiber.join(uploads).pipe(
          Effect.andThen(
            Effect.fail(new AudioCaptureError({ operation: "record", cause: "ffmpeg exited" })),
          ),
        ),
      ),
    );

    yield* leaveWith(reason);
  });

  yield* lifecycle.pipe(
    Effect.onInterrupt(() => leaveWith("stop_signal")),
    Effect.raceFirst(reporter.stale.pipe(Effect.flatMap(Effect.fail))),
    Effect.catchTags({
      StaleAttemptError: (error) =>
        Effect.gen(function* () {
          yield* Effect.logWarning("Durable Object moved on to a newer attempt", {
            attempt: error.attempt,
          });
          yield* meeting.leave.pipe(Effect.ignore);
          yield* stopRecording;
        }),
      NotAdmittedError: (error) =>
        Effect.gen(function* () {
          yield* Effect.logInfo("Not admitted", { reason: error.reason });
          yield* meeting.leave.pipe(Effect.ignore);
          yield* reporter.finish(BotReport.cases.NotAdmitted.make({ reason: error.reason }));
        }),
      JoinFailedError: (error) =>
        failWith(error.reason, error.detail).pipe(Effect.andThen(Effect.fail(error))),
      PageActionError: (error) =>
        failWith("page_error", error.action).pipe(Effect.andThen(Effect.fail(error))),
      AudioCaptureError: (error) =>
        failWith("audio_capture_error", error.operation).pipe(Effect.andThen(Effect.fail(error))),
    }),
  );
});
