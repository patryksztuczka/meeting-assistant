import { RegistryProvider } from "@effect/atom-react";
import { ApiOrigin } from "@meeting-assistant/client-runtime/api-origin";
import { clientLayer } from "@meeting-assistant/client-runtime/atom-runtime";
import { McpClientDirectoryHttpLayer } from "@meeting-assistant/client-runtime/identity";
import { render, screen } from "@testing-library/react";
import { Effect, Layer } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { Atom } from "effect/reactivity";
import { createMemoryRouter, RouterProvider } from "react-router";
import { describe, expect, it } from "vite-plus/test";

import { ConsentPage } from "../features/auth/index.ts";
import { SignedInLayout } from "./signed-in-layout.tsx";

const apiAnswering = (status: number, body: string) =>
  McpClientDirectoryHttpLayer.pipe(
    Layer.provide(ApiOrigin.layer("http://api.test")),
    Layer.provide(
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.promise(async () =>
            HttpClientResponse.fromWeb(
              request,
              new Response(body, { status, headers: { "content-type": "application/json" } }),
            ),
          ),
        ),
      ),
    ),
  );

const renderConsentAnswering = (status: number, body: string) => {
  const router = createMemoryRouter(
    [
      {
        element: <SignedInLayout />,
        children: [{ path: "oauth/consent", element: <ConsentPage /> }],
      },
      { path: "sign-in", element: <p>sign in</p> },
    ],
    { initialEntries: ["/oauth/consent?client_id=client-123&sig=s"] },
  );

  render(
    <RegistryProvider initialValues={[Atom.initialValue(clientLayer, apiAnswering(status, body))]}>
      <RouterProvider router={router} />
    </RegistryProvider>,
  );

  return router;
};

describe("session expiry", () => {
  it("sends the user to sign in when the API says the session is gone", async () => {
    const router = renderConsentAnswering(401, '{"_tag":"UnauthorizedError"}');

    expect(await screen.findByText("sign in")).toBeInTheDocument();
    expect(router.state.location.search).toBe(
      "?redirectTo=%2Foauth%2Fconsent%3Fclient_id%3Dclient-123%26sig%3Ds&expired=1",
    );
  });

  it("leaves other failures to the page", async () => {
    const router = renderConsentAnswering(503, "{}");

    expect(await screen.findByText(/That did not work/)).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/oauth/consent");
  });

  it("shows what the API answers with", async () => {
    renderConsentAnswering(200, JSON.stringify({ client_id: "client-123", client_name: "Claude" }));

    expect(await screen.findByRole("heading", { name: "Connect Claude." })).toBeInTheDocument();
  });
});
