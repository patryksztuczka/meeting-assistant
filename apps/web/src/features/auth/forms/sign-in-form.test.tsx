import { screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vite-plus/test";

import type { AuthGateway } from "../api/auth-client.ts";
import { fakeAuthGateway, renderAuthPage } from "../testing/render-auth-page.tsx";
import { SignInPage } from "./sign-in-form.tsx";

const MCP_CLIENT_REQUEST = new URLSearchParams({
  client_id: "client-123",
  redirect_uri: "http://localhost:33418/callback",
  response_type: "code",
  scope: "openid profile",
  prompt: "login",
  exp: "1893456000",
  sig: "signature",
}).toString();

const MICROSOFT_PAGE =
  "https://login.microsoftonline.com/0b7e1d2c-3a4f-4b5c-8d6e-7f8091a2b3c4/oauth2/v2.0/authorize?client_id=x";

const signInWithMicrosoft = () =>
  userEvent.click(screen.getByRole("button", { name: "Sign in with Microsoft" }));

const signInAsDemo = () =>
  userEvent.click(screen.getByRole("button", { name: "Sign in as the demo Member" }));

describe("SignInPage", () => {
  it("offers Microsoft and nothing else outside local development", () => {
    renderAuthPage(<SignInPage devSignIn={false} />, { path: "/sign-in" });

    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual([
      "Sign in with Microsoft",
    ]);
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("follows Microsoft's page and asks to come back to the page the user wanted", async () => {
    const signInMicrosoft = vi.fn<AuthGateway["signInMicrosoft"]>(() =>
      Promise.resolve({ ok: true, url: MICROSOFT_PAGE }),
    );

    const followRedirect = vi.fn<AuthGateway["followRedirect"]>();

    renderAuthPage(<SignInPage devSignIn={false} />, {
      path: "/sign-in?redirectTo=%2Fmeetings",
      gateway: fakeAuthGateway({ signInMicrosoft, followRedirect }),
    });

    await signInWithMicrosoft();

    expect(signInMicrosoft).toHaveBeenCalledWith(
      `${globalThis.location.origin}/meetings`,
      `${globalThis.location.origin}/sign-in?redirectTo=%2Fmeetings`,
    );
    expect(followRedirect).toHaveBeenCalledWith(MICROSOFT_PAGE);
  });

  it("goes to Microsoft for an MCP client too, which continues the authorization on return", async () => {
    const signInMicrosoft = vi.fn<AuthGateway["signInMicrosoft"]>(() =>
      Promise.resolve({ ok: true, url: MICROSOFT_PAGE }),
    );

    const followRedirect = vi.fn<AuthGateway["followRedirect"]>();

    const router = renderAuthPage(<SignInPage devSignIn={false} />, {
      path: `/sign-in?${MCP_CLIENT_REQUEST}`,
      gateway: fakeAuthGateway({ signInMicrosoft, followRedirect }),
    });

    await signInWithMicrosoft();

    expect(signInMicrosoft).toHaveBeenCalledWith(
      `${globalThis.location.origin}/`,
      `${globalThis.location.origin}/sign-in?redirectTo=%2F`,
    );
    expect(followRedirect).toHaveBeenCalledWith(MICROSOFT_PAGE);
    expect(router.state.location.pathname).toBe("/sign-in");
  });

  it("explains an expired request from an MCP client", async () => {
    const gateway = fakeAuthGateway({
      signInMicrosoft: () =>
        Promise.resolve({
          ok: false,
          status: 400,
          code: "invalid_signature",
          message: "Bad Request",
        }),
    });

    renderAuthPage(<SignInPage devSignIn={false} />, {
      path: `/sign-in?${MCP_CLIENT_REQUEST}`,
      gateway,
    });

    await signInWithMicrosoft();

    expect(
      await screen.findByText(
        "This connection request expired. Start it again from the app that sent you here.",
      ),
    ).toBeInTheDocument();
  });

  it("explains why Microsoft sign-in was refused for an account of another organization", () => {
    renderAuthPage(<SignInPage devSignIn={false} />, {
      path: "/sign-in?redirectTo=%2F&error=wrong_tenant",
    });

    expect(
      screen.getByText(
        "That Microsoft account belongs to another organization. Sign in with your work account.",
      ),
    ).toBeInTheDocument();
  });

  it("explains why Microsoft sign-in was refused for a guest", () => {
    renderAuthPage(<SignInPage devSignIn={false} />, {
      path: "/sign-in?redirectTo=%2F&error=entra_guest",
    });

    expect(
      screen.getByText(
        "Guest accounts cannot sign in. Sign in with an account of this organization, not a guest account.",
      ),
    ).toBeInTheDocument();
  });

  it("signs in the demo Member in local development and returns to the page the user wanted", async () => {
    const signInDev = vi.fn<AuthGateway["signInDev"]>(() =>
      Promise.resolve({ ok: true, url: undefined }),
    );

    const router = renderAuthPage(<SignInPage devSignIn />, {
      path: "/sign-in?redirectTo=%2Fmeetings%3Fx%3D1",
      gateway: fakeAuthGateway({ signInDev }),
    });

    await signInAsDemo();

    expect(await screen.findByText("elsewhere")).toBeInTheDocument();
    expect(`${router.state.location.pathname}${router.state.location.search}`).toBe(
      "/meetings?x=1",
    );
    expect(signInDev).toHaveBeenCalledWith({ email: "demo@example.com", name: "Demo Member" });
  });

  it("continues the MCP client's authorization after the demo Member signs in", async () => {
    const consent = `/oauth/consent?${MCP_CLIENT_REQUEST}`;
    const followRedirect = vi.fn<AuthGateway["followRedirect"]>();

    const router = renderAuthPage(<SignInPage devSignIn />, {
      path: `/sign-in?${MCP_CLIENT_REQUEST}`,
      gateway: fakeAuthGateway({
        signInDev: () => Promise.resolve({ ok: true, url: consent }),
        followRedirect,
      }),
    });

    await signInAsDemo();

    expect(followRedirect).toHaveBeenCalledWith(consent);
    expect(router.state.location.pathname).toBe("/sign-in");
  });

  it("stays in the app after a normal demo sign-in even when the server names a URL", async () => {
    const followRedirect = vi.fn<AuthGateway["followRedirect"]>();

    const router = renderAuthPage(<SignInPage devSignIn />, {
      path: "/sign-in",
      gateway: fakeAuthGateway({
        signInDev: () => Promise.resolve({ ok: true, url: "http://localhost/meetings" }),
        followRedirect,
      }),
    });

    await signInAsDemo();

    expect(await screen.findByText("elsewhere")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/");
    expect(followRedirect).not.toHaveBeenCalled();
  });
});
