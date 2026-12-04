import { Link, useSearchParams } from "react-router";

import { AuthPage } from "../components/auth-page.tsx";
import { ResendVerification } from "./resend-verification.tsx";

export const CheckEmailPage = () => {
  const [searchParams] = useSearchParams();
  const email = searchParams.get("email") ?? "";

  return (
    <AuthPage
      title="Check your inbox"
      description={
        email === ""
          ? "We sent you a link. Open it to confirm your email and finish signing up."
          : `We sent a link to ${email}. Open it to confirm your email and finish signing up.`
      }
    >
      <p className="text-sm text-muted-foreground">
        Nothing there? Check the spam folder or send the link again.
      </p>
      {email === "" ? undefined : <ResendVerification email={email} />}
      <Link to="/sign-in" className="text-sm underline underline-offset-4">
        Back to sign in
      </Link>
    </AuthPage>
  );
};
