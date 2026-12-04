import { Wordmark } from "../shared/brand/wordmark.tsx";
import { ErrorScreen } from "./error-screen.tsx";

export const AppErrorPage = ({ notFound = false }: { readonly notFound?: boolean }) => (
  <div className="mx-auto flex min-h-svh max-w-[768px] flex-col gap-10 px-6 py-9">
    <header>
      <h1>
        <a href="/" className="text-[30px]">
          <Wordmark />
        </a>
      </h1>
    </header>
    <main className="flex-1">
      <ErrorScreen
        title={notFound ? "Page not found" : "Something went wrong"}
        description={
          notFound
            ? "This page does not exist, or it moved somewhere else."
            : "Something broke on our side. Reload the page and try again."
        }
        reload={!notFound}
      />
    </main>
  </div>
);
