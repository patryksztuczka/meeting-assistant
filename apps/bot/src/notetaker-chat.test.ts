import { assert, describe, it } from "@effect/vitest";
import { Option } from "effect";

import { admissionMessage, CHAT_LIMITS } from "./notetaker-chat.ts";

describe("admissionMessage", () => {
  it("sends the chat message on one line", () => {
    assert.deepStrictEqual(
      admissionMessage("meet", "  Recording a transcript\n for   Alice Example "),
      Option.some("Recording a transcript for Alice Example"),
    );
  });

  it("sends nothing when the chat message is blank", () => {
    assert.deepStrictEqual(admissionMessage("teams", " \n\t "), Option.none());
  });

  it("cuts a message that Google Meet would refuse to its chat limit", () => {
    const message = Option.getOrThrow(admissionMessage("meet", "a".repeat(600)));

    assert.strictEqual(message.length, CHAT_LIMITS.meet);
    assert.isTrue(message.endsWith("…"));
  });

  it("keeps a message Teams accepts whole", () => {
    const long = "b".repeat(600);

    assert.deepStrictEqual(admissionMessage("teams", long), Option.some(long));
  });
});
