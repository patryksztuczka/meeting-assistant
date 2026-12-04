import { createBrowserRouter } from "react-router";
import type { RouteObject } from "react-router";

import {
  ConsentPage,
  redirectSignedIn,
  requireSession,
  SignInPage,
} from "../features/auth/index.ts";
import { HomePage } from "../features/home/index.ts";
import { AdminConsentPage } from "../features/organization/index.ts";
import { TodosPage } from "../features/todos/index.ts";
import { devSignIn } from "../runtime.ts";
import { AppLayout } from "./app-layout.tsx";
import { NotFoundPage, RouteError } from "./route-error.tsx";
import { SignedInLayout } from "./signed-in-layout.tsx";

export const privateRoutes: Array<RouteObject> = [
  { index: true, element: <HomePage /> },
  {
    path: "todos",
    element: <TodosPage />,
  },
  {
    path: "oauth/consent",
    element: <ConsentPage />,
  },
];

export const routes: Array<RouteObject> = [
  {
    element: <AppLayout />,
    hydrateFallbackElement: <div className="min-h-svh" />,
    errorElement: <RouteError />,
    children: [
      {
        children: [
          {
            path: "sign-in",
            loader: redirectSignedIn,
            element: <SignInPage devSignIn={devSignIn} />,
          },
          { path: "admin-consent", element: <AdminConsentPage /> },
          { middleware: [requireSession], element: <SignedInLayout />, children: privateRoutes },
          { path: "*", element: <NotFoundPage /> },
        ],
      },
    ],
  },
];

export const router = createBrowserRouter(routes);
