import { Button } from "@meeting-assistant/ui/components/button";
import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router";

import type { RedirectOutcome } from "../api/auth-client.ts";
import { useAuthGateway } from "../api/auth-gateway-context.tsx";
import {
  AuthPage,
  Divider,
  Notice,
  PRIMARY_ACTION,
  SECONDARY_ACTION,
} from "../components/auth-page.tsx";
import { isMcpRequestExpired, mcpClientRequest } from "../mcp-client-request.ts";
import { absoluteUrl, safeRedirectTo, signInPath } from "../redirect-to.ts";

const DEMO_MEMBER = { email: "demo@example.com", name: "Demo Member" };

const REFUSALS = new Map([
  [
    "wrong_tenant",
    "That Microsoft account belongs to another organization. Sign in with your work account.",
  ],
  [
    "entra_guest",
    "Guest accounts cannot sign in. Sign in with an account of this organization, not a guest account.",
  ],
]);

const refusalOf = (code: string) =>
  REFUSALS.get(code) ??
  "Microsoft did not let us sign you in. Try again, and ask your administrator if it keeps happening.";

const MicrosoftMark = () => (
  <svg viewBox="0 0 21 21" aria-hidden="true" className="size-[18px]">
    <rect x="1" y="1" width="9" height="9" fill="#F25022" />
    <rect x="11" y="1" width="9" height="9" fill="#7FBA00" />
    <rect x="1" y="11" width="9" height="9" fill="#00A4EF" />
    <rect x="11" y="11" width="9" height="9" fill="#FFB900" />
  </svg>
);

type Failure =
  | { readonly kind: "mcpRequestExpired" }
  | { readonly kind: "other"; readonly reason: string };

export const SignInPage = ({ devSignIn }: { readonly devSignIn: boolean }) => {
  const navigate = useNavigate();
  const gateway = useAuthGateway();
  const [searchParams] = useSearchParams();
  const redirectTo = safeRedirectTo(searchParams.get("redirectTo"));
  const forMcpClient = mcpClientRequest(searchParams) !== undefined;
  const refusal = searchParams.get("error");
  const [failure, setFailure] = useState<Failure | undefined>(undefined);

  const explain = (result: Extract<RedirectOutcome, { readonly ok: false }>) =>
    setFailure(
      forMcpClient && isMcpRequestExpired(result.code)
        ? { kind: "mcpRequestExpired" }
        : { kind: "other", reason: result.message },
    );

  const signInWithMicrosoft = async () => {
    const result = await gateway.signInMicrosoft(
      absoluteUrl(redirectTo),
      absoluteUrl(signInPath(redirectTo)),
    );

    if (!result.ok) explain(result);
    else if (result.url !== undefined) gateway.followRedirect(result.url);
  };

  const signInAsDemo = async () => {
    const result = await gateway.signInDev(DEMO_MEMBER);

    if (!result.ok) explain(result);
    else if (forMcpClient && result.url !== undefined) gateway.followRedirect(result.url);
    else await navigate(redirectTo);
  };

  return (
    <AuthPage title="Sign in" description="Use your work Microsoft account.">
      {searchParams.get("expired") === "1" ? (
        <Notice>Your session ended. Sign in again to continue.</Notice>
      ) : undefined}
      {refusal === null ? undefined : <Notice tone="error">{refusalOf(refusal)}</Notice>}
      <Button type="button" className={PRIMARY_ACTION} onClick={signInWithMicrosoft}>
        <MicrosoftMark />
        Sign in with Microsoft
      </Button>
      {failure?.kind === "mcpRequestExpired" ? (
        <Notice tone="error">
          This connection request expired. Start it again from the app that sent you here.
        </Notice>
      ) : undefined}
      {failure?.kind === "other" ? (
        <Notice tone="error">{`That did not work: ${failure.reason}`}</Notice>
      ) : undefined}
      {devSignIn ? (
        <div className="flex flex-col gap-4">
          <Divider label="local development" />
          <Button
            type="button"
            variant="outline"
            className={SECONDARY_ACTION}
            onClick={signInAsDemo}
          >
            Sign in as the demo Member
          </Button>
        </div>
      ) : undefined}
    </AuthPage>
  );
};
