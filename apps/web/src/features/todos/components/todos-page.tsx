import { useAtom, useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { createTodo, todos } from "@meeting-assistant/client-runtime/todos";
import { Button } from "@meeting-assistant/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@meeting-assistant/ui/components/card";
import { Exit, Option } from "effect";
import { AsyncResult } from "effect/reactivity";

import { NewTodoForm } from "../forms/new-todo-form.tsx";
import { failureMessage } from "./todo-failure.ts";
import { TodoItem } from "./todo-item.tsx";

const remainingLabel = (count: number) => `${count} ${count === 1 ? "todo" : "todos"} left`;

export const TodosPage = () => {
  const list = useAtomValue(todos);
  const refresh = useAtomRefresh(todos);
  const [created, create] = useAtom(createTodo, { mode: "promiseExit" });
  const items = Option.getOrUndefined(AsyncResult.value(list));
  const listFailure = failureMessage(list);
  const createFailure = failureMessage(created);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Todos</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4" aria-busy={list.waiting}>
        <NewTodoForm onCreate={async (input) => Exit.isSuccess(await create(input))} />
        {createFailure === undefined ? undefined : (
          <p role="alert" className="text-sm text-destructive">
            {createFailure}
          </p>
        )}
        {listFailure === undefined ? undefined : (
          <div role="alert" className="flex items-center justify-between gap-3 text-sm">
            <span className="text-destructive">{listFailure}</span>
            <Button variant="outline" size="sm" onClick={refresh}>
              Try again
            </Button>
          </div>
        )}
        {items === undefined ? undefined : (
          <>
            {items.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Nothing to do. Add your first todo above.
              </p>
            ) : (
              <ul className="divide-y">
                {items.map((todo) => (
                  <TodoItem key={todo.id} todo={todo} />
                ))}
              </ul>
            )}
            <p className="text-sm text-muted-foreground">
              {remainingLabel(items.filter((todo) => !todo.completed).length)}
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
};
