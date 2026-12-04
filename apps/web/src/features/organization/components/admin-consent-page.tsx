import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@meeting-assistant/ui/components/card";
import { useSearchParams } from "react-router";

import { REPOSITORY_URL } from "../../../shared/brand/links.ts";

const CONNECT_MICROSOFT_GUIDE_URL = `${REPOSITORY_URL}/blob/master/docs/user/organization.md#connect-microsoft-365`;

interface Outcome {
  readonly title: string;
  readonly description: string;
  readonly next: string;
}

const outcomes = {
  connected: {
    title: "Microsoft 365 is connected",
    description:
      "Notetakers can now read your Organization's directory and every Member's calendar.",
    next: "Members appear within a few minutes. Ask your assistant to list the Members to check that everyone is there.",
  },
  refused: {
    title: "Microsoft 365 was not connected",
    description: "The Microsoft administrator did not approve the request.",
    next: "Ask your assistant to connect Microsoft 365 again for a new link, and send it to a global administrator of your tenant.",
  },
  not_granted: {
    title: "Microsoft 365 did not grant every permission",
    description:
      "The request was approved, but Microsoft did not give the app permission to read calendars and the directory.",
    next: "Check that the app registration asks for Calendars.Read and User.Read.All as application permissions, then ask your assistant to connect Microsoft 365 again.",
  },
  not_configured: {
    title: "Microsoft 365 is not set up here",
    description: "This deployment has no Microsoft Entra app configured, so it cannot connect.",
    next: "Ask the person who runs meeting-assistant to add the Entra app's tenant id, client id and secret.",
  },
  invalid: {
    title: "This link did not work",
    description: "It expired, was already used, or did not come from your assistant.",
    next: "Ask your assistant to connect Microsoft 365 again for a new link. Each link works once, for one hour.",
  },
} satisfies Readonly<Record<string, Outcome>>;

const isKnownResult = (result: string | null): result is keyof typeof outcomes =>
  result !== null && Object.hasOwn(outcomes, result);

export const AdminConsentPage = () => {
  const [searchParams] = useSearchParams();
  const result = searchParams.get("result");
  const outcome = outcomes[isKnownResult(result) ? result : "invalid"];

  return (
    <Card>
      <CardHeader>
        <CardTitle>{outcome.title}</CardTitle>
        <CardDescription>{outcome.description}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 text-sm">
        <p>{outcome.next}</p>
        <p>
          <a href={CONNECT_MICROSOFT_GUIDE_URL} className="underline underline-offset-4">
            How to connect Microsoft 365
          </a>
        </p>
      </CardContent>
    </Card>
  );
};
