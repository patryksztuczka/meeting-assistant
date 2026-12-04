import { Clock, Duration, Effect, Option } from "effect";
import type { Page } from "playwright";

import { JoinFailedError } from "../bot.errors.ts";
import {
  bodyText,
  clickFirst,
  excerpt,
  findPhrase,
  firstVisible,
  isEnabled,
  LobbyStatus,
  pageAction,
  participantCount,
  waitForVisible,
} from "./meeting-page.ts";
import type { MeetingPage } from "./meeting-page.ts";

const MEET = {
  name: [
    'input[aria-label="Your name"]',
    'input[jsname][type="text"]',
    'input[type="text"]:not([aria-hidden="true"])',
  ],
  dismiss: [
    'button:has-text("Continue without microphone and camera")',
    'button:has-text("Got it")',
    'button:has-text("Dismiss")',
  ],
  microphoneOff: [
    '[role="button"][aria-label*="Turn off microphone"]',
    'button[aria-label*="Turn off microphone"]',
  ],
  cameraOff: [
    '[role="button"][aria-label*="Turn off camera"]',
    'button[aria-label*="Turn off camera"]',
  ],
  join: [
    'button:has-text("Ask to join")',
    'button:has-text("Join now")',
    'button:has-text("Join anyway")',
  ],
  leave: ['button[aria-label="Leave call"]', 'button[aria-label*="Leave call"]'],
  inCall: ["[data-participant-id]", 'button[aria-label^="People"]', 'button[aria-label*="Chat"]'],
  chatOpen: ['button[aria-label^="Chat with everyone"]', 'button[aria-label*="Chat"]'],
  chatInput: ['textarea[aria-label*="Send a message"]', 'textarea[placeholder*="Send a message"]'],
  lobby: [
    "Asking to be let in",
    "join the call when someone lets you in",
    "Please wait until a meeting host brings you",
  ],
  denied: ["denied your request", "You can't join this call", "You can’t join this call"],
  noAnswer: ["No one responded to your request"],
  fatal: [
    "You can't join this video call",
    "You can’t join this video call",
    "Check your meeting code",
    "Invalid video call name",
    "Meeting not found",
    "This meeting has ended",
    "Sign in to join",
    "Your browser is not supported",
    "unusual traffic",
    "not a robot",
  ],
  ended: ["You left the meeting", "The call has ended", "The meeting has ended"],
  removed: ["You’ve been removed from the meeting", "You've been removed from the meeting"],
  alone: ["You're the only one here", "You’re the only one here", "No one else is here"],
} as const;

const PREJOIN_LIMIT = Duration.seconds(45);

const JOIN_BUTTON_LIMIT = Duration.seconds(20);

export interface GoogleMeetOptions {
  readonly url: string;
  readonly notetakerName: string;
  readonly onGoogleMeet: boolean;
}

const englishLink = (link: string): string => {
  const url = new URL(link);
  url.searchParams.set("hl", "en");

  return url.toString();
};

export const googleMeetPage = (
  page: Page,
  options: GoogleMeetOptions,
  platform: "meet" | "fake",
): MeetingPage => {
  const refused = (reason: string, text: string) =>
    new JoinFailedError({ reason, detail: excerpt(text) });

  const fillName = Effect.gen(function* () {
    const name = yield* firstVisible(page, MEET.name);

    if (Option.isNone(name)) return false;
    yield* pageAction("fill name", () => name.value.locator.fill(options.notetakerName));
    yield* Effect.sleep(Duration.seconds(1));
    yield* clickFirst(page, MEET.microphoneOff, "microphone off");
    yield* clickFirst(page, MEET.cameraOff, "camera off");

    return true;
  });

  const prejoinStep = Effect.gen(function* () {
    yield* clickFirst(page, MEET.dismiss, "dismiss");
    const url = page.url();

    if (options.onGoogleMeet && url.includes("accounts.google.com")) {
      return yield* refused("sign_in_wall", "");
    }

    if (options.onGoogleMeet && !url.includes("meet.google.com")) {
      return yield* refused("redirected", yield* bodyText(page));
    }

    if (yield* fillName) return true;

    if (Option.isSome(yield* firstVisible(page, MEET.join))) {
      return yield* refused("no_name_field", yield* bodyText(page));
    }

    const text = yield* bodyText(page);

    if (Option.isSome(findPhrase(text, MEET.fatal))) return yield* refused("refused", text);
    yield* Effect.sleep(Duration.seconds(1));

    return false;
  });

  const prepare = Effect.gen(function* () {
    const link = options.onGoogleMeet ? englishLink(options.url) : options.url;

    yield* pageAction("open meeting link", () =>
      page.goto(link, { waitUntil: "domcontentloaded", timeout: 60_000 }),
    );
    const deadline = (yield* Clock.currentTimeMillis) + Duration.toMillis(PREJOIN_LIMIT);

    while ((yield* Clock.currentTimeMillis) < deadline) {
      if (yield* prejoinStep) return;
    }

    return yield* refused("prejoin_timeout", yield* bodyText(page));
  });

  const askToJoin = Effect.gen(function* () {
    const join = yield* waitForVisible(page, MEET.join, JOIN_BUTTON_LIMIT);

    if (Option.isNone(join)) return yield* refused("join_button_not_found", yield* bodyText(page));

    if (!(yield* isEnabled(join.value))) {
      yield* Effect.sleep(Duration.seconds(5));

      if (!(yield* isEnabled(join.value))) {
        return yield* refused("join_button_disabled", yield* bodyText(page));
      }
    }

    yield* pageAction("ask to join", () => join.value.locator.click());
  });

  const admitted = (text: string) =>
    Effect.gen(function* () {
      if (Option.isSome(findPhrase(text, MEET.lobby))) return false;

      if (Option.isNone(yield* firstVisible(page, MEET.leave))) return false;

      return Option.isSome(yield* firstVisible(page, MEET.inCall));
    });

  const lobbyStatus = Effect.gen(function* () {
    const text = yield* bodyText(page);

    if (Option.isSome(findPhrase(text, MEET.denied))) {
      return LobbyStatus.cases.Denied.make({ reason: "denied" });
    }

    if (Option.isSome(findPhrase(text, MEET.noAnswer))) {
      return LobbyStatus.cases.Denied.make({ reason: "no_one_responded" });
    }

    if (yield* admitted(text)) return LobbyStatus.cases.Admitted.make({});

    if (Option.isSome(findPhrase(text, MEET.lobby))) return LobbyStatus.cases.InLobby.make({});

    if (Option.isSome(findPhrase(text, MEET.fatal))) {
      return LobbyStatus.cases.Refused.make({ detail: excerpt(text) });
    }

    return LobbyStatus.cases.Waiting.make({});
  });

  const observe = Effect.gen(function* () {
    const text = yield* bodyText(page);

    return {
      participants: yield* participantCount(page, "[data-participant-id]", "data-participant-id"),
      saysAlone: Option.isSome(findPhrase(text, MEET.alone)),
      ended: Option.isSome(findPhrase(text, MEET.ended)),
      removed: Option.isSome(findPhrase(text, MEET.removed)),
      inCall: Option.isSome(yield* firstVisible(page, MEET.leave)),
    };
  });

  const sendChat = (message: string) =>
    Effect.gen(function* () {
      yield* clickFirst(page, MEET.chatOpen, "open chat");
      const input = yield* waitForVisible(page, MEET.chatInput, Duration.seconds(5));

      if (Option.isNone(input)) {
        yield* Effect.logWarning("Chat input not found", { platform });

        return;
      }

      yield* pageAction("type chat message", () => input.value.locator.fill(message));
      yield* pageAction("send chat message", () => input.value.locator.press("Enter"));
    });

  const leave = Effect.gen(function* () {
    yield* clickFirst(page, MEET.leave, "leave");
    yield* Effect.sleep(Duration.millis(1500));
  });

  return { platform, prepare, askToJoin, lobbyStatus, observe, sendChat, leave };
};
