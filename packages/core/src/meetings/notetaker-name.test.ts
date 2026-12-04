import { assert, describe, it } from "@effect/vitest";
import { Schema } from "effect";

import { notetakerChatMessage, notetakerName } from "./notetaker-name.ts";

const template = "{Owner} Notetaker";

describe("notetakerName", () => {
  it("puts the Owner's name into the template", () => {
    assert.strictEqual(notetakerName(template, "Ana Smith"), "Ana Smith Notetaker");
  });

  it("strips accents and turns Ł into L", () => {
    assert.strictEqual(notetakerName(template, "Łukasz Żółć-Gęślą"), "Lukasz Zolc-Gesla Notetaker");
    assert.strictEqual(notetakerName(template, "José Müller"), "Jose Muller Notetaker");
  });

  it("keeps letters, digits, spaces and - ' . _ @ and drops everything else", () => {
    assert.strictEqual(
      notetakerName(template, "O'Brien_2 (ops) <team@x.io> 🎉 / #1"),
      "O'Brien_2 ops team@x.io 1 Notetaker",
    );
  });

  it("keeps letters from scripts without accents", () => {
    assert.strictEqual(notetakerName(template, "Иван"), "Иван Notetaker");
  });

  it("falls back to Notetaker when nothing of the name is left", () => {
    assert.strictEqual(notetakerName("{Owner}", "🎉🎉"), "Notetaker");
  });

  it("caps the name at 64 characters without a trailing space", () => {
    const name = notetakerName(template, `${"a".repeat(55)} bcdefgh`);

    assert.strictEqual(name, `${"a".repeat(55)} bcdefgh`);
    assert.strictEqual(notetakerName(template, "a".repeat(70)), "a".repeat(64));
  });

  it.prop(
    "only ever gives a non-empty name of Teams-safe characters",
    [Schema.String],
    ([owner]) => {
      const name = notetakerName(template, owner);

      return name.length > 0 && name.length <= 64 && /^[\p{L}\p{N} .'_@-]+$/u.test(name);
    },
  );
});

describe("notetakerChatMessage", () => {
  it("tells the meeting who the Notetaker records for", () => {
    assert.strictEqual(notetakerChatMessage("Ana Smith"), "Recording a transcript for Ana Smith");
  });
});
