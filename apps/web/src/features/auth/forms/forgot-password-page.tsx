import { useState } from "react";
import { Link } from "react-router";

import { useAuthGateway } from "../api/auth-gateway-context.tsx";
import { AuthPage, Notice } from "../components/auth-page.tsx";
import { absoluteUrl } from "../redirect-to.ts";
import { EmailOnlyForm } from "./email-form.tsx";

export const ForgotPasswordPage = () => {
  const gateway = useAuthGateway();
  const [sentTo, setSentTo] = useState<string | undefined>(undefined);

  return (
    <AuthPage
      title="Reset your password"
      description="Enter the email you signed up with and we will send you a link to choose a new password."
    >
      {sentTo === undefined ? (
        <EmailOnlyForm
          submitLabel="Send the link"
          onSubmit={async ({ email }) => {
            await gateway.requestPasswordReset(email, absoluteUrl("/reset-password"));
            setSentTo(email);
          }}
        />
      ) : (
        <Notice>{`If an account exists for ${sentTo}, a link to reset the password is on its way.`}</Notice>
      )}
      <Link to="/sign-in" className="text-sm underline underline-offset-4">
        Back to sign in
      </Link>
    </AuthPage>
  );
};
