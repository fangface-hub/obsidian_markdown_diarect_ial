const test = require("node:test");
const assert = require("node:assert/strict");
const { ESLint } = require("eslint");

test("code lint checks Obsidian DOM rules and ignores bundled output", async () => {
  const eslint = new ESLint();
  const [result] = await eslint.lintText(
    "function isElement(node: Node) { return node instanceof HTMLElement; }",
    { filePath: "main.ts" }
  );

  assert.ok(result.messages.some((message) => message.ruleId === "obsidianmd/prefer-instanceof"));
  assert.equal(await eslint.isPathIgnored("main.js"), true);
});
