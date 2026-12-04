import { NotAdmittedReason } from "@meeting-assistant/domain/meetings/bot-protocol";
import { Duration, Effect, Option, Schedule, Schema } from "effect";
import type { Locator, Page } from "playwright";

import { PageActionError } from "../bot.errors.ts";
import type { JoinFailedError } from "../bot.errors.ts";
import type { MeetingObservation } from "../leave-rules.ts";

export type PagePlatform = "meet" | "teams" | "fake";

export const LobbyStatus = Schema.TaggedUnion({
  Waiting: {},
  InLobby: {},
  Admitted: {},
  Denied: { reason: NotAdmittedReason },
  Refused: { detail: Schema.String },
});

export type LobbyStatus = typeof LobbyStatus.Type;

export interface MeetingPage {
  readonly platform: PagePlatform;
  readonly prepare: Effect.Effect<void, JoinFailedError | PageActionError>;
  readonly askToJoin: Effect.Effect<void, JoinFailedError | PageActionError>;
  readonly lobbyStatus: Effect.Effect<LobbyStatus, PageActionError>;
  readonly observe: Effect.Effect<MeetingObservation, PageActionError>;
  readonly sendChat: (text: string) => Effect.Effect<void, PageActionError>;
  readonly leave: Effect.Effect<void, PageActionError>;
}

const PAGE_ACTION_TIMEOUT = Duration.seconds(30);

const POLL_EVERY = Duration.millis(400);

const DETAIL_LENGTH = 300;

export const pageAction = <A>(action: string, run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => new PageActionError({ action, cause }),
  }).pipe(
    Effect.timeoutOrElse({
      duration: PAGE_ACTION_TIMEOUT,
      orElse: () => Effect.fail(new PageActionError({ action, cause: "timed out" })),
    }),
  );

interface Found {
  readonly locator: Locator;
  readonly selector: string;
}

export const firstVisible = (page: Page, selectors: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    for (const selector of selectors) {
      const locator = page.locator(selector).first();

      const visible = yield* pageAction("isVisible", () => locator.isVisible()).pipe(
        Effect.orElseSucceed(() => false),
      );

      if (visible) return Option.some<Found>({ locator, selector });
    }

    return Option.none<Found>();
  });

export const waitForVisible = (
  page: Page,
  selectors: ReadonlyArray<string>,
  within: Duration.Duration,
) =>
  firstVisible(page, selectors).pipe(
    Effect.repeat({ schedule: Schedule.spaced(POLL_EVERY), until: Option.isSome }),
    Effect.timeoutOption(within),
    Effect.map(Option.flatten),
  );

export const isEnabled = (found: Found) =>
  pageAction("isEnabled", () => found.locator.isEnabled()).pipe(Effect.orElseSucceed(() => true));

export const clickFirst = (page: Page, selectors: ReadonlyArray<string>, label: string) =>
  Effect.gen(function* () {
    const found = yield* firstVisible(page, selectors);

    if (Option.isNone(found) || !(yield* isEnabled(found.value))) return false;
    yield* pageAction(`click ${label}`, () => found.value.locator.click({ timeout: 3000 })).pipe(
      Effect.tapError((error) =>
        Effect.logWarning("Click failed", { label, action: error.action }),
      ),
      Effect.ignore,
    );
    yield* Effect.logDebug("Clicked", { label, selector: found.value.selector });

    return true;
  });

export const bodyText = (page: Page) =>
  pageAction("read page text", () =>
    page.evaluate("document.body ? document.body.innerText : ''"),
  ).pipe(
    Effect.flatMap((text) => Schema.decodeUnknownEffect(Schema.String)(text)),
    Effect.orElseSucceed(() => ""),
  );

export const findPhrase = (text: string, phrases: ReadonlyArray<string>): Option.Option<string> => {
  const lower = text.toLowerCase();

  return Option.fromNullishOr(phrases.find((phrase) => lower.includes(phrase.toLowerCase())));
};

export const excerpt = (text: string): string => text.replace(/\s+/gu, " ").slice(0, DETAIL_LENGTH);

const ParticipantCounts = Schema.Struct({
  fromButton: Schema.NullOr(Schema.Finite),
  tiles: Schema.NullOr(Schema.Finite),
});

const participantScript = (tileSelector: string, tileKey: string) => String.raw`(() => {
  const firstNumber = (text) => {
    const match = /(\d{1,3})/.exec(text || "");
    return match ? Number(match[1]) : null;
  };
  const buttons = Array.from(document.querySelectorAll('button[aria-label], [role="button"][aria-label]'));
  const people = buttons.find((button) => /^(People|Participants)\b|people|participants/i.test(button.getAttribute("aria-label") || ""));
  const fromButton = people ? (firstNumber(people.getAttribute("aria-label")) ?? firstNumber(people.innerText)) : null;
  const keys = new Set(Array.from(document.querySelectorAll(${JSON.stringify(tileSelector)})).map((tile) => tile.getAttribute(${JSON.stringify(tileKey)})));
  return { fromButton, tiles: keys.size || null };
})()`;

export const participantCount = (page: Page, tileSelector: string, tileKey: string) =>
  pageAction("count participants", () =>
    page.evaluate(participantScript(tileSelector, tileKey)),
  ).pipe(
    Effect.flatMap((counts) => Schema.decodeUnknownEffect(ParticipantCounts)(counts)),
    Effect.map(({ fromButton, tiles }) => Option.fromNullishOr(fromButton ?? tiles)),
    Effect.orElseSucceed(() => Option.none<number>()),
  );
