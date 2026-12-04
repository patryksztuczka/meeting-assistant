import { Button } from "@meeting-assistant/ui/components/button";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";

import { useAuthGateway } from "../api/auth-gateway-context.tsx";
import { AuthPage, Notice, PRIMARY_ACTION } from "../components/auth-page.tsx";
import { absoluteUrl, safeRedirectTo } from "../redirect-to.ts";
import { EmailOnlyForm } from "./email-form.tsx";

export const EmailVerifiedPage = () => {
  const gateway = useAuthGateway();
  const [searchParams] = useSearchParams();
  const [sentTo, setSentTo] = useState<string | undefined>(undefined);

  if (searchParams.get("error") === null) {
    return (
      <AuthPage title="Your email is confirmed" description="Thanks. Your account is ready.">
        <Button asChild className={PRIMARY_ACTION}>
          <Link to={safeRedirectTo(searchParams.get("redirectTo"))}>Continue</Link>
        </Button>
      </AuthPage>
    );
  }

  return (
    <AuthPage
      title="That link did not work"
      description="It expired or was already used. Enter your email and we will send a new one."
    >
      {sentTo === undefined ? (
        <EmailOnlyForm
          submitLabel="Send the link again"
          onSubmit={async ({ email }) => {
            await gateway.sendVerificationEmail(email, absoluteUrl("/email-verified"));
            setSentTo(email);
          }}
        />
      ) : (
        <Notice>{`We sent a link to ${sentTo}. Open it to confirm your email and finish signing up.`}</Notice>
      )}
      <Link to="/sign-in" className="text-sm underline underline-offset-4">
        Back to sign in
      </Link>
    </AuthPage>
  );
};
