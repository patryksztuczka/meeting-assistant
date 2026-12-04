import { effectTsResolver } from "@hookform/resolvers/effect-ts";
import { Button } from "@meeting-assistant/ui/components/button";
import { useState } from "react";
import { useForm, useFormState } from "react-hook-form";
import { Link, useNavigate, useSearchParams } from "react-router";

import { useAuthGateway } from "../api/auth-gateway-context.tsx";
import { AuthPage, Notice, PRIMARY_ACTION } from "../components/auth-page.tsx";
import { SocialButtons } from "../components/social-buttons.tsx";
import { absoluteUrl, safeRedirectTo } from "../redirect-to.ts";
import { SignUpForm } from "./auth-form.schema.ts";
import type { SignUpFormValues, SignUpInput } from "./auth-form.schema.ts";
import { FormField } from "./form-field.tsx";

export const SignUpPage = () => {
  const navigate = useNavigate();
  const gateway = useAuthGateway();
  const [searchParams] = useSearchParams();
  const redirectTo = safeRedirectTo(searchParams.get("redirectTo"));
  const [failure, setFailure] = useState<string | undefined>(undefined);

  const form = useForm<SignUpFormValues, unknown, SignUpInput>({
    resolver: effectTsResolver(SignUpForm),
    defaultValues: { name: "", email: "", password: "" },
  });

  const { errors, isSubmitting } = useFormState({ control: form.control });

  const onSubmit = form.handleSubmit(async (input) => {
    const verified = `/email-verified?redirectTo=${encodeURIComponent(redirectTo)}`;

    const result = await gateway.signUpEmail(
      input.name,
      input.email,
      input.password,
      absoluteUrl(verified),
    );

    if (result.ok) {
      await navigate(`/check-email?email=${encodeURIComponent(input.email)}`);
    } else {
      setFailure(result.message);
    }
  });

  return (
    <AuthPage
      title="Create an account"
      description="Pick a name, an email and a password of at least 8 characters. We will send you a link to confirm the email."
    >
      <SocialButtons redirectTo={redirectTo} />
      <form noValidate className="flex flex-col gap-5" onSubmit={onSubmit}>
        <FormField
          id="name"
          autoComplete="name"
          label="Name"
          error={errors.name === undefined ? undefined : "Enter your name."}
          {...form.register("name")}
        />
        <FormField
          id="email"
          type="email"
          autoComplete="email"
          label="Email"
          error={errors.email === undefined ? undefined : "Enter a valid email address."}
          {...form.register("email")}
        />
        <FormField
          id="password"
          type="password"
          autoComplete="new-password"
          label="Password"
          error={errors.password === undefined ? undefined : "Use at least 8 characters."}
          {...form.register("password")}
        />
        {failure === undefined ? undefined : (
          <Notice tone="error">{`That did not work: ${failure}`}</Notice>
        )}
        <Button type="submit" className={PRIMARY_ACTION} disabled={isSubmitting}>
          Create account
        </Button>
      </form>
      <Link
        to={`/sign-in?redirectTo=${encodeURIComponent(redirectTo)}`}
        className="text-center text-sm underline underline-offset-4"
      >
        Already have an account? Sign in
      </Link>
    </AuthPage>
  );
};
