import path from "node:path";

import { defineRule } from "vite-plus/lint/plugins";
import type { ESTree } from "vite-plus/lint/plugins";

import { specifierOf } from "../shared/ast.ts";
import { ruleOptions } from "../shared/options.ts";
import { relativeFilename, splitAtRoot } from "../shared/paths.ts";

const ports: ReadonlyArray<string> = [];

const defaults = {
  sourceRoot: "packages/core/src",
  packagePrefix: "@meeting-assistant/core/",
  ports,
};

const STORE = /Store(?:Api)?$/;

type Named = ESTree.ImportSpecifier | ESTree.ExportSpecifier;

const nameOf = (node: ESTree.ModuleExportName): string =>
  node.type === "Identifier" ? node.name : String(node.value);

export const noForeignPortsRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow a bounded context in core from importing another context's ports; it calls that context's service.",
    },
    messages: {
      port: "`{{name}}` is a port of the `{{context}}` context. Another context never reads it: call `{{context}}`'s service, and add a method there if it lacks one (see CONTEXT-MAP.md and .agents/skills/effect-best-practices/references/05-project-structure.md).",
    },
    schema: [
      {
        type: "object",
        properties: {
          sourceRoot: { type: "string" },
          packagePrefix: { type: "string" },
          ports: { type: "array", items: { type: "string" } },
        },
        additionalProperties: false,
      },
    ],
    defaultOptions: [{ ...defaults, ports: [...ports] }],
  },
  createOnce(context) {
    const contextOf = (specifier: string, importer: string, root: string): string | undefined => {
      const options = ruleOptions(context, defaults);

      if (specifier.startsWith(options.packagePrefix)) {
        return specifier.slice(options.packagePrefix.length).split("/")[0];
      }

      if (!specifier.startsWith("./") && !specifier.startsWith("../")) return undefined;
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(importer), specifier));

      return target.startsWith(`${root}/`)
        ? target.slice(root.length + 1).split("/")[0]
        : undefined;
    };

    const isPort = (name: string): boolean => {
      const options = ruleOptions(context, defaults);

      return (
        STORE.test(name) || options.ports.some((port) => name === port || name === `${port}Api`)
      );
    };

    const check = (
      source: ESTree.Node,
      named: ReadonlyArray<{ readonly node: Named; readonly name: string }>,
    ): void => {
      const specifier = specifierOf(source);

      if (specifier === undefined || specifier.partial) return;
      const options = ruleOptions(context, defaults);
      const importer = relativeFilename(context);
      const split = splitAtRoot(importer, options.sourceRoot);

      if (split === undefined) return;
      const from = split.rest.split("/")[0];
      const to = contextOf(specifier.text, importer, split.root);

      if (to === undefined || to === "" || to === from) return;

      for (const { node, name } of named) {
        if (isPort(name)) {
          context.report({ node, messageId: "port", data: { name, context: to } });
        }
      }
    };

    return {
      ImportDeclaration(node) {
        check(
          node.source,
          node.specifiers.flatMap((specifier) =>
            specifier.type === "ImportSpecifier"
              ? [{ node: specifier, name: nameOf(specifier.imported) }]
              : [],
          ),
        );
      },
      ExportNamedDeclaration(node) {
        if (node.source === null) return;
        check(
          node.source,
          node.specifiers.map((specifier) => ({ node: specifier, name: nameOf(specifier.local) })),
        );
      },
    };
  },
});
