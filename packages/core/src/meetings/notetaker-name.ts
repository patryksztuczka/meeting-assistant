export const NOTETAKER_NAME_MAX_LENGTH = 64;

const FALLBACK_NAME = "Notetaker";

const LETTERS_WITHOUT_DECOMPOSITION: ReadonlyMap<string, string> = new Map([
  ["Ł", "L"],
  ["ł", "l"],
  ["Ø", "O"],
  ["ø", "o"],
  ["Đ", "D"],
  ["đ", "d"],
  ["ß", "ss"],
]);

const toTeamsSafe = (text: string): string =>
  Array.from(text.normalize("NFD"), (char) => LETTERS_WITHOUT_DECOMPOSITION.get(char) ?? char)
    .join("")
    .replaceAll(/\p{M}/gu, "")
    .replaceAll(/[^\p{L}\p{N} .'_@-]/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();

export const notetakerName = (template: string, ownerName: string): string => {
  const name = toTeamsSafe(template.replaceAll("{Owner}", ownerName))
    .slice(0, NOTETAKER_NAME_MAX_LENGTH)
    .trim();

  return name.length > 0 ? name : FALLBACK_NAME;
};

export const notetakerChatMessage = (ownerName: string): string =>
  `Recording a transcript for ${ownerName}`;
