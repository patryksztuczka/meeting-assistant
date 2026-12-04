import { describe, expect, it } from "vite-plus/test";

import { safeRedirectTo, signInPath } from "./redirect-to.ts";

describe("safeRedirectTo", () => {
  it("keeps a same-origin path with its query and hash", () => {
    expect(safeRedirectTo("/meetings?filter=open#top")).toBe("/meetings?filter=open#top");
  });

  it("falls back to the home page when there is no target", () => {
    expect(safeRedirectTo(null)).toBe("/");
    expect(safeRedirectTo(undefined)).toBe("/");
    expect(safeRedirectTo("")).toBe("/");
  });

  it("refuses targets that leave the app", () => {
    for (const target of [
      "https://evil.example/steal",
      "//evil.example/steal",
      "/\\evil.example",
      "javascript:alert(1)",
      "meetings",
    ]) {
      expect(safeRedirectTo(target)).toBe("/");
    }
  });
});

describe("signInPath", () => {
  it("carries the page the user wanted", () => {
    expect(signInPath("/meetings?x=1")).toBe("/sign-in?redirectTo=%2Fmeetings%3Fx%3D1");
  });

  it("marks an expired session", () => {
    expect(signInPath("/meetings", true)).toBe("/sign-in?redirectTo=%2Fmeetings&expired=1");
  });
});
