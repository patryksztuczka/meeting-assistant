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

const TEAMS = {
  launcher: [
    'button:has-text("Continue on this browser")',
    'button[aria-label="Join meeting from this browser"]',
    'button[aria-label="Continue on this browser"]',
    'button:has-text("Join on the web instead")',
    'button:has-text("Use the web app instead")',
    'a:has-text("Use the web app instead")',
    'button:has-text("Join from browser")',
  ],
  noMedia: ['button:has-text("Continue without audio or video")'],
  name: ['input[data-tid="prejoin-display-name-input"]', 'input[placeholder*="name" i]'],
  cameraOn: [
    'input[data-cid="toggle-video-true"]',
    'input[data-tid="toggle-video"][title^="Turn camera off"]',
    'button[aria-label*="Turn camera off" i]',
    'button[aria-label*="Turn off camera" i]',
  ],
  microphoneOn: [
    'input[data-cid="toggle-mute-true"]',
    'input[data-tid="toggle-mute"][title^="Mute mic"]',
    'button[aria-label*="Mute mic" i]',
    'button[aria-label*="Turn off mic" i]',
  ],
  speakerOff: ['button[aria-label*="Turn speaker on" i]', 'button[aria-label*="Speaker is off" i]'],
  computerAudio: [
    '[role="radio"][aria-label*="Computer audio"]',
    '[data-tid="prejoin-device-computer-audio"]',
  ],
  join: ['button[data-tid="prejoin-join-button"]', 'button:has-text("Join now")'],
  leave: [
    "button#hangup-button",
    'button[data-tid="hangup-main-btn"]',
    'button[aria-label="Leave"]',
    'button[aria-label*="Leave" i]',
  ],
  chatOpen: ["button#chat-button", 'button[data-tid="chat-button"]', 'button[aria-label^="Chat"]'],
  chatInput: [
    '[data-tid="ckeditor"][contenteditable="true"]',
    'div[role="textbox"][contenteditable="true"]',
  ],
  lobby: [
    "Someone will let you in shortly",
    "we'll let people know you're waiting",
    "we’ll let people know you’re waiting",
    "Waiting for someone to let you in",
    "Your request to join has been sent",
  ],
  denied: ["Sorry, but you were denied access", "you were denied", "denied entry"],
  fatal: [
    "This meeting link isn't valid",
    "meeting link is invalid",
    "We couldn't find",
    "can't find this meeting",
    "can’t find this meeting",
    "couldn't connect you",
    "couldn’t connect you",
    "Meeting not found",
    "Unable to join",
    "can only include",
    "Sign in to join",
    "Anonymous users can’t join",
    "Anonymous users can't join",
    "not allowed to join",
    "Something went wrong",
  ],
  ended: ["The meeting has ended", "This meeting has ended", "Call ended", "You left the meeting"],
  removed: ["You've been removed", "You’ve been removed"],
  alone: ["Waiting for others to join", "You're the only one here", "You’re the only one here"],
} as const;

const PREJOIN_LIMIT = Duration.seconds(60);

const JOIN_BUTTON_LIMIT = Duration.seconds(20);

export const microsoftTeamsPage = (page: Page, url: string, notetakerName: string): MeetingPage => {
  const refused = (reason: string, text: string) =>
    new JoinFailedError({ reason, detail: excerpt(text) });

  const fillName = Effect.gen(function* () {
    const name = yield* firstVisible(page, TEAMS.name);

    if (Option.isNone(name)) return false;
    yield* pageAction("fill name", () => name.value.locator.fill(notetakerName));
    yield* Effect.sleep(Duration.millis(800));
    yield* clickFirst(page, TEAMS.cameraOn, "camera off");
    yield* clickFirst(page, TEAMS.microphoneOn, "microphone off");
    yield* clickFirst(page, TEAMS.computerAudio, "computer audio");
    yield* clickFirst(page, TEAMS.speakerOff, "speaker on");

    return true;
  });

  const prepare = Effect.gen(function* () {
    yield* pageAction("open meeting link", () =>
      page.goto(url, { waitUntil: "domcontentloaded", timeout: 60_000 }),
    );
    const deadline = (yield* Clock.currentTimeMillis) + Duration.toMillis(PREJOIN_LIMIT);
    let launcherClicked = false;

    while ((yield* Clock.currentTimeMillis) < deadline) {
      const current = page.url();

      if (current.includes("login.microsoftonline.com") || current.includes("login.live.com")) {
        return yield* refused("sign_in_wall", "");
      }

      if (!launcherClicked && (yield* clickFirst(page, TEAMS.launcher, "continue in browser"))) {
        launcherClicked = true;
        yield* Effect.sleep(Duration.seconds(2));
        continue;
      }

      yield* clickFirst(page, TEAMS.noMedia, "continue without audio or video");

      if (yield* fillName) return;
      const text = yield* bodyText(page);

      if (Option.isSome(findPhrase(text, TEAMS.fatal))) return yield* refused("refused", text);
      yield* Effect.sleep(Duration.seconds(1));
    }

    return yield* refused("prejoin_timeout", yield* bodyText(page));
  });

  const askToJoin = Effect.gen(function* () {
    const join = yield* waitForVisible(page, TEAMS.join, JOIN_BUTTON_LIMIT);

    if (Option.isNone(join)) return yield* refused("join_button_not_found", yield* bodyText(page));

    if (!(yield* isEnabled(join.value))) {
      yield* Effect.sleep(Duration.seconds(5));

      if (!(yield* isEnabled(join.value))) {
        return yield* refused("join_button_disabled", yield* bodyText(page));
      }
    }

    yield* pageAction("ask to join", () => join.value.locator.click());
  });

  const lobbyStatus = Effect.gen(function* () {
    const text = yield* bodyText(page);

    if (Option.isSome(findPhrase(text, TEAMS.denied))) {
      return LobbyStatus.cases.Denied.make({ reason: "denied" });
    }

    const inLobby = Option.isSome(findPhrase(text, TEAMS.lobby));

    if (!inLobby && Option.isSome(yield* firstVisible(page, TEAMS.leave))) {
      return LobbyStatus.cases.Admitted.make({});
    }

    if (inLobby) return LobbyStatus.cases.InLobby.make({});

    if (Option.isSome(findPhrase(text, TEAMS.fatal))) {
      return LobbyStatus.cases.Refused.make({ detail: excerpt(text) });
    }

    return LobbyStatus.cases.Waiting.make({});
  });

  const observe = Effect.gen(function* () {
    const text = yield* bodyText(page);

    return {
      participants: yield* participantCount(page, "[data-stream-type][data-tid]", "data-tid"),
      saysAlone: Option.isSome(findPhrase(text, TEAMS.alone)),
      ended: Option.isSome(findPhrase(text, TEAMS.ended)),
      removed: Option.isSome(findPhrase(text, TEAMS.removed)),
      inCall: Option.isSome(yield* firstVisible(page, TEAMS.leave)),
    };
  });

  const sendChat = (message: string) =>
    Effect.gen(function* () {
      yield* clickFirst(page, TEAMS.chatOpen, "open chat");
      const input = yield* waitForVisible(page, TEAMS.chatInput, Duration.seconds(5));

      if (Option.isNone(input)) {
        yield* Effect.logWarning("Chat input not found", { platform: "teams" });

        return;
      }

      yield* pageAction("type chat message", () => input.value.locator.fill(message));
      yield* pageAction("send chat message", () => input.value.locator.press("Enter"));
    });

  const leave = Effect.gen(function* () {
    yield* clickFirst(page, TEAMS.leave, "leave");
    yield* Effect.sleep(Duration.millis(1500));
  });

  return { platform: "teams", prepare, askToJoin, lobbyStatus, observe, sendChat, leave };
};
