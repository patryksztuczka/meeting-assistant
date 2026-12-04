import type { TodosClientError } from "@meeting-assistant/client-runtime/todos";
import type { TodoNotFoundError } from "@meeting-assistant/domain/todos/todo.errors";
import { Match } from "effect";
import { AsyncResult } from "effect/reactivity";

export const failureMessage = <A>(
  result: AsyncResult.AsyncResult<A, TodosClientError | TodoNotFoundError>,
): string | undefined =>
  AsyncResult.matchWithError(result, {
    onInitial: () => undefined,
    onSuccess: () => undefined,
    onError: (error) =>
      Match.valueTags(error, {
        UnauthorizedError: () => undefined,
        TodosUnavailableError: ({ reason }) => `Could not reach the API: ${reason}`,
        TodoNotFoundError: () => "This todo no longer exists.",
      }),
    onDefect: (defect) => `Could not reach the API: ${String(defect)}`,
  });
