import { RegistryProvider } from "@effect/atom-react";
import { clientLayer } from "@meeting-assistant/client-runtime/atom-runtime";
import { McpClientDirectory, McpClientProfile } from "@meeting-assistant/client-runtime/identity";
import type { McpClientDirectoryApi } from "@meeting-assistant/client-runtime/identity";
import { TodosClient } from "@meeting-assistant/client-runtime/todos";
import { render } from "@testing-library/react";
import { Effect, Layer, Option } from "effect";
import { Atom } from "effect/reactivity";
import type { ReactElement } from "react";
import { createMemoryRouter, RouterProvider } from "react-router";

import type { AuthGateway, RedirectOutcome } from "../api/auth-client.ts";
import { AuthGatewayProvider } from "../api/auth-gateway-context.tsx";

const stay = (): Promise<RedirectOutcome> => Promise.resolve({ ok: true, url: undefined });

export const fakeAuthGateway = (overrides: Partial<AuthGateway> = {}): AuthGateway => ({
  isSignedIn: () => Promise.resolve(false),
  signInMicrosoft: stay,
  signInDev: stay,
  answerConsent: stay,
  followRedirect: () => undefined,
  ...overrides,
});

export const unnamedMcpClient: McpClientDirectoryApi["profileOf"] = (clientId) =>
  Effect.succeed(new McpClientProfile({ clientId, name: Option.none() }));

const clientsFor = (profileOf: McpClientDirectoryApi["profileOf"]) =>
  Layer.mergeAll(
    Layer.succeed(McpClientDirectory, McpClientDirectory.of({ profileOf })),
    Layer.mock(TodosClient, {}),
  );

export const renderAuthPage = (
  page: ReactElement,
  options: {
    readonly path: string;
    readonly gateway?: AuthGateway;
    readonly mcpClients?: McpClientDirectoryApi["profileOf"];
  },
) => {
  const router = createMemoryRouter(
    [
      { path: new URL(options.path, "http://test.invalid").pathname, element: page },
      { path: "*", element: <p>elsewhere</p> },
    ],
    { initialEntries: [options.path] },
  );

  render(
    <RegistryProvider
      initialValues={[
        Atom.initialValue(clientLayer, clientsFor(options.mcpClients ?? unnamedMcpClient)),
      ]}
    >
      <AuthGatewayProvider gateway={options.gateway ?? fakeAuthGateway()}>
        <RouterProvider router={router} />
      </AuthGatewayProvider>
    </RegistryProvider>,
  );

  return router;
};
