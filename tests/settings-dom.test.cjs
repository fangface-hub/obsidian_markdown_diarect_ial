const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const esbuild = require("esbuild");

const source = fs.readFileSync(path.join(__dirname, "../main.ts"), "utf8");
const { code } = esbuild.transformSync(
  `${source}\nexport { MarkdownDialectIALSettingTab, isNodeType };`,
  { loader: "ts", format: "cjs" }
);
const pluginModule = { exports: {} };
const mockRequire = (name) => name === "obsidian"
  ? { Plugin: class {}, PluginSettingTab: class {} }
  : require(name);
new Function("require", "module", "exports", code)(mockRequire, pluginModule, pluginModule.exports);
const { MarkdownDialectIALSettingTab, isNodeType } = pluginModule.exports;

test("searchable definitions expose all settings as toggles", () => {
  const plugin = {
    settings: { enableOnSave: true, allowId: false, allowClass: true, allowKeyValue: false }
  };
  const tab = new MarkdownDialectIALSettingTab({}, plugin);
  const [group] = tab.getSettingDefinitions();
  assert.equal(group.heading, "Pandoc IAL");
  assert.deepEqual(group.items.map((item) => item.control.key),
    ["enableOnSave", "allowId", "allowClass", "allowKeyValue"]);

  for (const item of group.items) {
    assert.equal(item.control.type, "toggle");
    assert.equal(item.control.defaultValue, true);
  }
});

test("DOM type checks use the node's constructor window after migration", () => {
  class LocalElement {}
  class OtherElement {}
  class OtherParagraph extends OtherElement {}
  const node = new OtherParagraph();
  node.ownerDocument = { defaultView: { HTMLElement: LocalElement } };
  node.constructorWin = { HTMLElement: OtherElement, HTMLParagraphElement: OtherParagraph, HTMLAnchorElement: class {} };
  assert.equal(isNodeType(node, "HTMLElement"), true);
  assert.equal(isNodeType(node, "HTMLParagraphElement"), true);
  assert.equal(isNodeType(node, "HTMLAnchorElement"), false);
});
