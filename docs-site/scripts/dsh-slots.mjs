// Read the official Git objects, even if the local checkout has Studio patches.
// Parse TypeScript as data. The upstream catalog is never evaluated.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import ts from "typescript";

const {
  values: { source, check },
} = parseArgs({
  options: { source: { type: "string" }, check: { type: "boolean" } },
});
assert(
  source,
  "Usage: pnpm docs:slots --source <deepseek-harness checkout> [--check]",
);
const root = resolve(import.meta.dirname, "../..");
const { version, commit } = JSON.parse(
  readFileSync(resolve(root, "dsh-pin.json"), "utf8"),
);
const target = resolve(root, "docs-site/lib/dsh-slots.json");
const git = (...args) =>
  execFileSync("git", ["-C", source, ...args], { encoding: "utf8" });
const read = (file) => git("show", `${commit}:${file}`);
const parse = (file) =>
  ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);
const line = (node) =>
  node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1;
const packages = new Map();

function packageName(path) {
  const dir = path.slice(0, path.indexOf("/src/"));
  if (!packages.has(dir))
    packages.set(dir, JSON.parse(read(`${dir}/package.json`)).name);
  return packages.get(dir);
}

function field(properties, name) {
  const prop = properties.find((p) => p.name?.text === name);
  const value = prop?.initializer ?? prop?.type?.literal;
  assert(
    value && ts.isStringLiteral(value),
    `Expected string literal for ${name}`,
  );
  return value.text;
}

// Check the generated slot catalog against the actual declarations. Reusable
// components have their own SlotFactoryMap and must never inflate the slot count.
const contracts = new Map();
const factories = [];
const files = git(
  "grep",
  "-l",
  "-E",
  "interface[[:space:]]+(SlotMap|SlotFactoryMap)[[:space:]{]",
  commit,
  "--",
  "packages/*/*/src/*.ts",
  "packages/*/*/src/*.tsx",
)
  .trim()
  .split("\n");
for (const file of files) {
  const path = file.slice(commit.length + 1);
  for (const block of parse(path).statements) {
    if (
      !ts.isModuleDeclaration(block) ||
      !/^@deepseek-ai\/dsh-client-ui-slots(\/client)?$/.test(block.name.text)
    )
      continue;
    for (const declaration of block.body.statements) {
      if (
        !ts.isInterfaceDeclaration(declaration) ||
        !["SlotMap", "SlotFactoryMap"].includes(declaration.name.text)
      )
        continue;
      for (const member of declaration.members) {
        const key = member.name.text;
        const entry = {
          key,
          scope: field(member.type.members, "scope"),
          pkg: packageName(path),
          source: `${path}:${line(member)}`,
        };
        if (declaration.name.text === "SlotFactoryMap") {
          factories.push(entry);
        } else {
          assert(!contracts.has(key), `Duplicate slot ${key}`);
          contracts.set(key, {
            ...entry,
            kind: field(member.type.members, "kind"),
          });
        }
      }
    }
  }
}

const catalog = parse(
  "packages/extensions/cordis-client-runner/src/client/slot-catalog.ts",
);
const api = catalog.statements
  .filter(ts.isVariableStatement)
  .flatMap((s) => s.declarationList.declarations)
  .find((d) => d.name.text === "CLIENT_SLOT_API");
assert(
  api && ts.isArrayLiteralExpression(api.initializer),
  "Missing DSH CLIENT_SLOT_API",
);
const slots = api.initializer.elements.map((item) => {
  const value = (name) => field(item.properties, name);
  const key = value("key");
  const contract = contracts.get(key);
  assert(contract, `Missing or duplicate DSH declaration for ${key}`);
  for (const name of ["kind", "scope", "source"])
    assert.equal(value(name), contract[name], `${key} ${name}`);
  contracts.delete(key);
  const parent = /^(?:an entry in|factory) '([^']+)'/.exec(
    value("declaredBy"),
  )?.[1];
  assert(parent || key === "root", `Unknown slot owner for ${key}`);
  const example = item.properties.find((p) => p.name?.text === "example");
  return {
    ...contract,
    parent,
    risk: value("replaceRisk"),
    example: line(example),
  };
});
assert(
  !contracts.size,
  `Missing from DSH CLIENT_SLOT_API: ${[...contracts.keys()].join(", ")}`,
);
assert(slots.length && factories.length, "No DSH client contracts found");
factories.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

// Keep each entry on a single line so a contract edit is easy to review.
const rows = (items) =>
  `[\n${items.map((item) => `    ${JSON.stringify(item)}`).join(",\n")}\n  ]`;
const output = [
  "{",
  `  "version": ${JSON.stringify(version)},`,
  `  "commit": ${JSON.stringify(commit)},`,
  `  "slots": ${rows(slots)},`,
  `  "factories": ${rows(factories)}`,
  "}",
  "",
].join("\n");
if (check) {
  assert(
    readFileSync(target, "utf8") === output,
    "DSH client contracts are stale. Run pnpm docs:slots --source <checkout>",
  );
} else {
  writeFileSync(target, output);
  execFileSync(
    process.execPath,
    [resolve(import.meta.dirname, "extract-reference.mjs")],
    { stdio: "inherit" },
  );
}
console.log(
  `DSH ${version} • ${slots.length} slots • ${factories.length} component factories`,
);
