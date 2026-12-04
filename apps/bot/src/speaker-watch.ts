import type { SpeakerTurn } from "@meeting-assistant/domain/meetings/bot-protocol";
import { Array as Arr, DateTime, Effect, Order, Schema } from "effect";
import type { BrowserContext, Page } from "playwright";

import { pageAction } from "./platforms/meeting-page.ts";
import type { PagePlatform } from "./platforms/meeting-page.ts";

const MEET_SPEAKING =
  '.Oaajhc, .HX2H7, .wEsLMd, .OgVli, [data-audio-level]:not([data-audio-level="0"])';

const watchScript = (platform: PagePlatform) => String.raw`(() => {
  if (window !== window.top || window.__botSpeakerWatch) return;
  window.__botSpeakerWatch = true;
  window.__botSpeakerTurns = [];
  const platform = ${JSON.stringify(platform)};
  const meetSpeaking = ${JSON.stringify(MEET_SPEAKING)};
  const meetTiles = () => {
    const tiles = new Map();
    document.querySelectorAll("[data-participant-id]").forEach((tile) => {
      if (tile.parentElement && tile.parentElement.closest("[data-participant-id]")) return;
      const name =
        (tile.querySelector("span.notranslate")?.textContent || "").trim() ||
        (tile.getAttribute("data-self-name") || "").trim() ||
        tile.getAttribute("data-participant-id");
      const speaking = tile.matches(meetSpeaking) || !!tile.querySelector(meetSpeaking);
      tiles.set(name, (tiles.get(name) || false) || speaking);
    });
    return tiles;
  };
  const teamsTiles = () => {
    const tiles = new Map();
    document.querySelectorAll('[data-tid="voice-level-stream-outline"]').forEach((outline) => {
      const wrapper = outline.closest("[data-stream-type][data-tid]");
      const labelled = outline.closest("[aria-label]");
      const name =
        (wrapper && wrapper.getAttribute("data-tid")) ||
        (labelled && labelled.getAttribute("aria-label")) ||
        "unknown";
      const speaking =
        outline.classList.contains("vdi-frame-occlusion") ||
        !!outline.querySelector(".vdi-frame-occlusion") ||
        !!(wrapper && wrapper.querySelector(".vdi-frame-occlusion"));
      tiles.set(name, (tiles.get(name) || false) || speaking);
    });
    return tiles;
  };
  const status = new Map();
  setInterval(() => {
    if (!window.__botRecording) return;
    const tiles = platform === "teams" ? teamsTiles() : meetTiles();
    const now = Date.now();
    for (const [speaker, speaking] of tiles) {
      const current = status.get(speaker) || { on: false, lastSpoke: 0 };
      if (speaking) {
        current.lastSpoke = now;
        if (!current.on) {
          current.on = true;
          window.__botSpeakerTurns.push({ atMs: now, speaker, speaking: true });
        }
      } else if (current.on && now - current.lastSpoke > 600) {
        current.on = false;
        window.__botSpeakerTurns.push({ atMs: current.lastSpoke, speaker, speaking: false });
      }
      status.set(speaker, current);
    }
    for (const [speaker, current] of status) {
      if (!tiles.has(speaker) && current.on) {
        current.on = false;
        window.__botSpeakerTurns.push({ atMs: now, speaker, speaking: false });
      }
    }
  }, 200);
})();`;

const PageTurns = Schema.Array(
  Schema.Struct({
    atMs: Schema.DateTimeUtcFromMillis,
    speaker: Schema.String,
    speaking: Schema.Boolean,
  }),
);

const byTime = Order.mapInput(DateTime.Order, (turn: SpeakerTurn) => turn.at);

export const installSpeakerWatch = (context: BrowserContext, platform: PagePlatform) =>
  pageAction("install speaker watch", () =>
    context.addInitScript({ content: watchScript(platform) }),
  );

export const setSpeakerWatch = (page: Page, recording: boolean) =>
  pageAction("switch speaker watch", () =>
    page.evaluate(`window.__botRecording = ${JSON.stringify(recording)}`),
  );

export const drainSpeakerTurns = (page: Page) =>
  pageAction("read speaker turns", () =>
    page.evaluate("(window.__botSpeakerTurns || []).splice(0)"),
  ).pipe(
    Effect.flatMap((turns) => Schema.decodeUnknownEffect(PageTurns)(turns)),
    Effect.map((turns) =>
      Arr.sort(
        turns.map(({ atMs, speaker, speaking }): SpeakerTurn => ({ at: atMs, speaker, speaking })),
        byTime,
      ),
    ),
    Effect.tapError((error) => Effect.logWarning("Speaker turns unreadable", { error })),
    Effect.orElseSucceed((): ReadonlyArray<SpeakerTurn> => []),
  );
