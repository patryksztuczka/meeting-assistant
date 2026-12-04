import { oauthProviderClient } from "@better-auth/oauth-provider/client";
import { createAuthClient } from "better-auth/react";

const client = createAuthClient({
  basePath: "/api/auth",
  disableDefaultFetchPlugins: true,
  plugins: [oauthProviderClient()],
});

export const authClient = { useSession: client.useSession, signOut: client.signOut };

interface AuthFailure {
  readonly ok: false;
  readonly status: number;
  readonly code: string | undefined;
  readonly message: string;
}

export type RedirectOutcome = { readonly ok: true; readonly url: string | undefined } | AuthFailure;

export interface DevMember {
  readonly email: string;
  readonly name: string;
}

export interface AuthGateway {
  readonly isSignedIn: () => Promise<boolean>;
  readonly signInMicrosoft: (
    callbackURL: string,
    errorCallbackURL: string,
  ) => Promise<RedirectOutcome>;
  readonly signInDev: (member: DevMember) => Promise<RedirectOutcome>;
  readonly answerConsent: (allow: boolean) => Promise<RedirectOutcome>;
  readonly followRedirect: (url: string) => void;
}

interface BetterAuthError {
  readonly status: number;
  readonly statusText: string;
  readonly code?: string | undefined;
  readonly message?: string | undefined;
  readonly error?: string | undefined;
  readonly error_description?: string | undefined;
}

interface Redirect {
  readonly redirect?: boolean | undefined;
  readonly url?: string | undefined;
}

const failure = (error: BetterAuthError): AuthFailure => ({
  ok: false,
  status: error.status,
  code: error.code ?? error.error,
  message: error.message ?? error.error_description ?? error.statusText,
});

const redirectOutcome = (result: {
  readonly data: Redirect | null;
  readonly error: BetterAuthError | null;
}): RedirectOutcome =>
  result.error === null
    ? { ok: true, url: result.data?.redirect === true ? result.data.url : undefined }
    : failure(result.error);

const UNSAFE_SCHEMES = new Set(["javascript:", "data:", "vbscript:"]);

const followRedirect = (url: string) => {
  const target = URL.parse(url, globalThis.location.href);

  if (target === null || UNSAFE_SCHEMES.has(target.protocol)) return;

  globalThis.location.assign(target.href);
};

export const betterAuthGateway: AuthGateway = {
  isSignedIn: async () => (await client.getSession()).data !== null,
  signInMicrosoft: async (callbackURL, errorCallbackURL) =>
    redirectOutcome(
      await client.signIn.social({ provider: "microsoft", callbackURL, errorCallbackURL }),
    ),
  signInDev: async (member) => {
    const result = await client.$fetch<Redirect>("/dev/sign-in", { method: "POST", body: member });

    if (result.error === null) client.$store.notify("$sessionSignal");

    return redirectOutcome(result);
  },
  answerConsent: async (allow) => redirectOutcome(await client.oauth2.consent({ accept: allow })),
  followRedirect,
};
