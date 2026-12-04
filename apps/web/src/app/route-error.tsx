import { isRouteErrorResponse, useRouteError } from "react-router";

import { AppErrorPage } from "./app-error-page.tsx";
import { ErrorScreen } from "./error-screen.tsx";

export const NotFoundPage = () => (
  <ErrorScreen
    title="Page not found"
    description="This page does not exist, or it moved somewhere else."
  />
);

export const RouteError = () => {
  const error = useRouteError();

  return <AppErrorPage notFound={isRouteErrorResponse(error) && error.status === 404} />;
};
