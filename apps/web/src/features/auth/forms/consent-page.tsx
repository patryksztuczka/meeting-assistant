import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { mcpClientProfile } from "@meeting-assistant/client-runtime/identity";
import { Button } from "@meeting-assistant/ui/components/button";
import { Match } from "effect";
import { AsyncResult } from "effect/reactivity";
import { CheckIcon } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router";

import { useAuthGateway } from "../api/auth-gateway-context.tsx";
import { AuthPage, Notice, PRIMARY_ACTION, SECONDARY_ACTION } from "../components/auth-page.tsx";
import { isMcpRequestExpired, mcpClientRequest } from "../mcp-client-request.ts";
import type { McpClientRequest } from "../mcp-client-request.ts";

const SCOPE_LABELS = new Map<string, string>([
  ["openid", "Confirm who you are"],
  ["profile", "See your name and profile picture"],
  ["email", "See your email address"],
  ["offline_access", "Keep access when you are not using it"],
]);

const scopeLabel = (scope: string) => SCOPE_LABELS.get(scope) ?? `Use the “${scope}” permission`;

const InvalidRequest = () => (
  <AuthPage
    title="This request is no longer valid"
    description="It expired or was already used. Start the connection again from the app that sent you here."
  />
);

type Decision =
  | { readonly kind: "idle" }
  | { readonly kind: "sending" }
  | { readonly kind: "failed"; readonly reason: string }
  | { readonly kind: "expired" };

const ConsentForm = ({
  request,
  client,
}: {
  readonly request: McpClientRequest;
  readonly client: string;
}) => {
  const gateway = useAuthGateway();
  const [decision, setDecision] = useState<Decision>({ kind: "idle" });

  const answer = async (allow: boolean) => {
    setDecision({ kind: "sending" });

    const result = await gateway.answerConsent(allow);

    if (result.ok && result.url !== undefined) {
      gateway.followRedirect(result.url);
    } else if (!result.ok && !isMcpRequestExpired(result.code)) {
      setDecision({ kind: "failed", reason: result.message });
    } else {
      setDecision({ kind: "expired" });
    }
  };

  if (decision.kind === "expired") return <InvalidRequest />;

  return (
    <AuthPage
      title={`Connect ${client}`}
      description={`${client} is asking to act for you. If you allow it, it can:`}
    >
      <ul className="flex flex-col gap-3 rounded-[10px] bg-muted px-4 py-4 text-[15px]">
        {request.scopes.map((scope) => (
          <li key={scope} className="flex items-center gap-3">
            <CheckIcon aria-hidden="true" className="size-4 text-brand" />
            {scopeLabel(scope)}
          </li>
        ))}
      </ul>
      {request.returnsTo === undefined ? undefined : (
        <p className="text-sm text-muted-foreground">
          {`Either way, you go back to ${request.returnsTo}.`}
        </p>
      )}
      {decision.kind === "failed" ? (
        <Notice tone="error">{`That did not work: ${decision.reason}`}</Notice>
      ) : undefined}
      <div className="flex flex-col gap-3">
        <Button
          type="button"
          className={PRIMARY_ACTION}
          disabled={decision.kind === "sending"}
          onClick={() => answer(true)}
        >
          Allow
        </Button>
        <Button
          type="button"
          variant="outline"
          className={SECONDARY_ACTION}
          disabled={decision.kind === "sending"}
          onClick={() => answer(false)}
        >
          Deny
        </Button>
      </div>
    </AuthPage>
  );
};

const ProfileUnavailable = ({
  reason,
  onRetry,
}: {
  readonly reason: string;
  readonly onRetry: () => void;
}) => (
  <AuthPage title="We could not load this request">
    <Notice tone="error">{`That did not work: ${reason}`}</Notice>
    <Button type="button" variant="outline" className={SECONDARY_ACTION} onClick={onRetry}>
      Try again
    </Button>
  </AuthPage>
);

const Consent = ({ request }: { readonly request: McpClientRequest }) => {
  const profileAtom = mcpClientProfile(request.clientId);
  const profile = useAtomValue(profileAtom);
  const retry = useAtomRefresh(profileAtom);

  return AsyncResult.matchWithError(profile, {
    onInitial: () => undefined,
    onSuccess: ({ value }) => <ConsentForm request={request} client={value.displayName} />,
    onError: (error) =>
      Match.valueTags(error, {
        McpClientNotFoundError: () => <InvalidRequest />,
        UnauthorizedError: () => undefined,
        McpClientDirectoryUnavailableError: ({ reason }) => (
          <ProfileUnavailable reason={reason} onRetry={retry} />
        ),
      }),
    onDefect: (defect) => <ProfileUnavailable reason={String(defect)} onRetry={retry} />,
  });
};

export const ConsentPage = () => {
  const [searchParams] = useSearchParams();
  const request = mcpClientRequest(searchParams);

  if (request === undefined) return <InvalidRequest />;

  return <Consent request={request} />;
};
