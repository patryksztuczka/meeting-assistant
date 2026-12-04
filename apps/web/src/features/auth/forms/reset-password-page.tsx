import { effectTsResolver } from "@hookform/resolvers/effect-ts";
import { Button } from "@meeting-assistant/ui/components/button";
import { useState } from "react";
import { useForm, useFormState } from "react-hook-form";
import { Link, useSearchParams } from "react-router";

import { useAuthGateway } from "../api/auth-gateway-context.tsx";
import { AuthPage, Notice, PRIMARY_ACTION } from "../components/auth-page.tsx";
import { ResetPasswordForm } from "./auth-form.schema.ts";
import type { ResetPasswordFormValues, ResetPasswordInput } from "./auth-form.schema.ts";
import { FormField } from "./form-field.tsx";

const ExpiredLink = () => (
  <AuthPage
    title="This link expired"
    description="Reset links work for one hour and only once. Ask for a new one."
  >
    <Button asChild className={PRIMARY_ACTION}>
      <Link to="/forgot-password">Ask for a new link</Link>
    </Button>
  </AuthPage>
);

const NewPasswordForm = ({ token }: { readonly token: string }) => {
  const gateway = useAuthGateway();
  const [done, setDone] = useState(false);
  const [failure, setFailure] = useState<string | undefined>(undefined);

  const form = useForm<ResetPasswordFormValues, unknown, ResetPasswordInput>({
    resolver: effectTsResolver(ResetPasswordForm),
    defaultValues: { password: "", confirm: "" },
  });

  const { errors, isSubmitting } = useFormState({ control: form.control });

  const onSubmit = form.handleSubmit(async (input) => {
    const result = await gateway.resetPassword(input.password, token);

    if (result.ok) setDone(true);
    else setFailure(result.message);
  });

  if (done) {
    return (
      <AuthPage title="Password changed" description="Sign in with your new password.">
        <Button asChild className={PRIMARY_ACTION}>
          <Link to="/sign-in">Sign in</Link>
        </Button>
      </AuthPage>
    );
  }

  return (
    <AuthPage title="Choose a new password" description="Use at least 8 characters.">
      <form noValidate className="flex flex-col gap-5" onSubmit={onSubmit}>
        <FormField
          id="password"
          type="password"
          autoComplete="new-password"
          label="Password"
          error={errors.password === undefined ? undefined : "Use at least 8 characters."}
          {...form.register("password")}
        />
        <FormField
          id="confirm"
          type="password"
          autoComplete="new-password"
          label="Repeat the password"
          error={errors.confirm === undefined ? undefined : "The passwords do not match."}
          {...form.register("confirm")}
        />
        {failure === undefined ? undefined : (
          <Notice tone="error">{`That did not work: ${failure}`}</Notice>
        )}
        <Button type="submit" className={PRIMARY_ACTION} disabled={isSubmitting}>
          Save the new password
        </Button>
      </form>
    </AuthPage>
  );
};

export const ResetPasswordPage = () => {
  const [searchParams] = useSearchParams();
  const token = searchParams.get("token");

  if (searchParams.get("error") !== null || token === null || token === "") return <ExpiredLink />;

  return <NewPasswordForm token={token} />;
};
