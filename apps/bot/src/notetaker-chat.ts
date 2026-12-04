import { Option } from "effect";

import type { PagePlatform } from "./platforms/meeting-page.ts";

export const CHAT_LIMITS: Readonly<Record<PagePlatform, number>> = {
  meet: 500,
  teams: 2000,
  fake: 500,
};

export const admissionMessage = (
  platform: PagePlatform,
  chatMessage: string,
): Option.Option<string> => {
  const text = chatMessage.replace(/\s+/gu, " ").trim();
  const limit = CHAT_LIMITS[platform];

  if (text === "") return Option.none();

  if (text.length <= limit) return Option.some(text);

  return Option.some(`${text.slice(0, limit - 1)}…`);
};
