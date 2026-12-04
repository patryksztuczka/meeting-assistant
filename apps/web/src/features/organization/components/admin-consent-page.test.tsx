import { render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { describe, expect, it } from "vite-plus/test";

import { AdminConsentPage } from "./admin-consent-page.tsx";

const renderAt = (path: string) =>
  render(
    <RouterProvider
      router={createMemoryRouter([{ path: "/admin-consent", element: <AdminConsentPage /> }], {
        initialEntries: [path],
      })}
    />,
  );

describe("AdminConsentPage", () => {
  it.each([
    ["connected", "Microsoft 365 is connected", /list the Members/],
    ["refused", "Microsoft 365 was not connected", /connect Microsoft 365 again/],
    ["not_granted", "Microsoft 365 did not grant every permission", /Calendars.Read/],
    ["not_configured", "Microsoft 365 is not set up here", /tenant id, client id and secret/],
    ["invalid", "This link did not work", /works once, for one hour/],
  ])("says what happened when the result is %s and what to do next", (result, title, next) => {
    renderAt(`/admin-consent?result=${result}`);

    expect(screen.getByText(title)).toBeInTheDocument();
    expect(screen.getByText(next)).toBeInTheDocument();
  });

  it("treats a missing or unknown result as a link that did not work", () => {
    renderAt("/admin-consent?result=hasOwnProperty");

    expect(screen.getByText("This link did not work")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "How to connect Microsoft 365" })).toHaveAttribute(
      "href",
      "https://github.com/patryksztuczka/meeting-assistant/blob/master/docs/user/organization.md#connect-microsoft-365",
    );
  });
});
