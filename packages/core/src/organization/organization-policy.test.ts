import { assert, describe, it } from "@effect/vitest";
import type { OrganizationPolicy } from "@meeting-assistant/domain/organization/organization";

import { changePolicy, defaultOrganizationPolicy, samePolicy } from "./organization-policy.ts";

const rulesOf = (policy: OrganizationPolicy) => [
  policy.defaultBotPolicy,
  policy.notetakerNameTemplate,
  policy.lobbyTimeoutMinutes,
  policy.aloneLimitMinutes,
  policy.recordLimitMinutes,
  policy.retentionDays,
];

describe("changePolicy", () => {
  it("changes the rules named and keeps the rest", () => {
    const changed = changePolicy(defaultOrganizationPolicy, {
      defaultBotPolicy: "organized_by_me",
      lobbyTimeoutMinutes: 10,
    });

    assert.deepStrictEqual(rulesOf(changed), [
      "organized_by_me",
      "{Owner} Notetaker",
      10,
      2,
      240,
      365,
    ]);
  });

  it("gives the same policy for an empty change", () => {
    assert.isTrue(
      samePolicy(changePolicy(defaultOrganizationPolicy, {}), defaultOrganizationPolicy),
    );
  });
});

describe("samePolicy", () => {
  it("tells a changed rule apart", () => {
    assert.isFalse(
      samePolicy(
        changePolicy(defaultOrganizationPolicy, { retentionDays: 30 }),
        defaultOrganizationPolicy,
      ),
    );
  });
});
