import { effectTsResolver } from "@hookform/resolvers/effect-ts";
import { Button } from "@meeting-assistant/ui/components/button";
import { useState } from "react";
import { useForm, useFormState } from "react-hook-form";
import { Link, useNavigate, useSearchParams } from "react-router";

import { useAuthGateway } from "../api/auth-gateway-context.tsx";
import { AuthPage, Notice, PRIMARY_ACTION } from "../components/auth-page.tsx";
import { SocialButtons } from "../components/social-buttons.tsx";
import { isMcpRequestExpired, mcpClientRequest } from "../mcp-client-request.ts";
import { absoluteUrl, safeRedirectTo } from "../redirect-to.ts";
import { SignInForm } from "./auth-form.schema.ts";
import type { SignInFormValues, SignInInput } from "./auth-form.schema.ts";
import { FormField } from "./form-field.tsx";
import { ResendVerification } from "./resend-verification.tsx";

const EMAIL_NOT_VERIFIED = "EMAIL_NOT_VERIFIED";

type Failure =
  | { readonly kind: "unverified"; readonly email: string }
  | { readonly kind: "mcpRequestExpired" }
  | { readonly kind: "other"; readonly reason: string };

export const SignInPage = () => {
  const navigate = useNavigate();
  const gateway = useAuthGateway();
  const [searchParams] = useSearchParams();
  const redirectTo = safeRedirectTo(searchParams.get("redirectTo"));
  const forMcpClient = mcpClientRequest(searchParams) !== undefined;
  const [failure, setFailure] = useState<Failure | undefined>(undefined);

  const form = useForm<SignInFormValues, unknown, SignInInput>({
    resolver: effectTsResolver(SignInForm),
    defaultValues: { email: "", password: "" },
  });

  const { errors, isSubmitting } = useFormState({ control: form.control });

  const onSubmit = form.handleSubmit(async (input) => {
    const result = await gateway.signInEmail(input.email, input.password, absoluteUrl(redirectTo));

    if (result.ok && forMcpClient && result.url !== undefined) {
      gateway.followRedirect(result.url);
    } else if (result.ok) {
      await navigate(redirectTo);
    } else if (result.code === EMAIL_NOT_VERIFIED) {
      setFailure({ kind: "unverified", email: input.email });
    } else if (forMcpClient && isMcpRequestExpired(result.code)) {
      setFailure({ kind: "mcpRequestExpired" });
    } else {
      setFailure({ kind: "other", reason: result.message });
    }
  });

  return (
    <AuthPage
      title="Sign in"
      description="Welcome back. Use the email and password you signed up with."
    >
      {searchParams.get("expired") === "1" ? (
        <Notice>Your session ended. Sign in again to continue.</Notice>
      ) : undefined}
      <SocialButtons redirectTo={redirectTo} />
      <form noValidate className="flex flex-col gap-5" onSubmit={onSubmit}>
        <FormField
          id="email"
          type="email"
          autoComplete="email"
          label="Email"
          error={errors.email === undefined ? undefined : "Enter a valid email address."}
          {...form.register("email")}
        />
        <div className="flex flex-col gap-2">
          <FormField
            id="password"
            type="password"
            autoComplete="current-password"
            label="Password"
            error={errors.password === undefined ? undefined : "Use at least 8 characters."}
            {...form.register("password")}
          />
          <Link
            to="/forgot-password"
            className="self-end text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
          >
            Forgot password?
          </Link>
        </div>
        {failure?.kind === "unverified" ? (
          <div className="flex flex-col gap-2">
            <Notice>{`Confirm your email first. We just sent a new link to ${failure.email}.`}</Notice>
            <ResendVerification email={failure.email} />
          </div>
        ) : undefined}
        {failure?.kind === "mcpRequestExpired" ? (
          <Notice tone="error">
            This connection request expired. Start it again from the app that sent you here.
          </Notice>
        ) : undefined}
        {failure?.kind === "other" ? (
          <Notice tone="error">{`That did not work: ${failure.reason}`}</Notice>
        ) : undefined}
        <Button type="submit" className={PRIMARY_ACTION} disabled={isSubmitting}>
          Sign in
        </Button>
      </form>
      <Link
        to={`/sign-up?redirectTo=${encodeURIComponent(redirectTo)}`}
        className="text-center text-sm underline underline-offset-4"
      >
        No account yet? Create one
      </Link>
    </AuthPage>
  );
};
