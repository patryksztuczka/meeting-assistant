import { tester } from "../../../rule-tester.ts";
import { featureBoundariesRule } from "./feature-boundaries.ts";

const meetingsPage = "apps/web/src/features/meetings/components/meetings-page.tsx";

const router = "apps/web/src/app/router.tsx";

const queryClient = "apps/web/src/shared/query-client.ts";

const upward = { messageId: "upward" };

const feature = { messageId: "feature" };

tester.run("@meeting-assistant/frontend/feature-boundaries", featureBoundariesRule, {
  valid: [
    { code: 'import { meetingsQuery } from "../api/meetings.queries.ts";', filename: meetingsPage },
    {
      code: 'import { NewMeetingForm } from "../forms/new-meeting-form.tsx";',
      filename: meetingsPage,
    },
    { code: 'import { authClient } from "../../auth/index.ts";', filename: meetingsPage },
    { code: 'import { authClient } from "../../auth";', filename: meetingsPage },
    {
      code: 'import { queryClient } from "../../../shared/query-client.ts";',
      filename: meetingsPage,
    },
    { code: 'import { runPromise } from "../../../runtime.ts";', filename: meetingsPage },
    { code: 'import { MeetingsPage } from "../features/meetings/index.ts";', filename: router },
    { code: 'import { queryClient } from "../shared/query-client.ts";', filename: router },
    {
      code: 'import { Button } from "@meeting-assistant/ui/components/button";',
      filename: queryClient,
    },
    { code: 'import { cn } from "./cn.ts";', filename: queryClient },
    { code: 'import { router } from "./app/router.tsx";', filename: "apps/web/src/main.tsx" },
    {
      code: 'import { MeetingsHttpClientLayer } from "./features/meetings/api/meetings-http-client.ts";',
      filename: "apps/web/src/runtime.ts",
    },
    {
      code: 'import { x } from "../features/meetings/api/meetings.queries.ts";',
      filename: "apps/api/src/app.layer.ts",
    },
  ],
  invalid: [
    {
      code: 'import { SignInPage } from "../../auth/forms/sign-in-form.tsx";',
      filename: meetingsPage,
      errors: [feature],
    },
    {
      code: 'export { authClient } from "../../auth/api/auth-client.ts";',
      filename: meetingsPage,
      errors: [feature],
    },
    {
      code: 'import { MeetingsPage } from "../features/meetings/components/meetings-page.tsx";',
      filename: router,
      errors: [feature],
    },
    {
      code: 'import { meetingsQuery } from "./features/meetings/api/meetings.queries.ts";',
      filename: "apps/web/src/main.tsx",
      errors: [feature],
    },
    {
      code: 'import { router } from "../../../app/router.tsx";',
      filename: meetingsPage,
      errors: [upward],
    },
    {
      code: 'import { MeetingsPage } from "../features/meetings/index.ts";',
      filename: queryClient,
      errors: [upward],
    },
    {
      code: 'import { AppLayout } from "../../app/app-layout.tsx";',
      filename: "apps/web/src/shared/i18n/language-switcher.tsx",
      errors: [upward],
    },
    {
      code: 'const page = await import("../../auth/forms/sign-in-form.tsx");',
      filename: meetingsPage,
      errors: [feature],
    },
  ],
});
