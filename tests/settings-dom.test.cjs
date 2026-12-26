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
const rows = [];
class Setting {
  constructor() { rows.push(this); }
  setName(name) { this.name = name; return this; }
  setDesc(desc) { this.desc = desc; return this; }
  setHeading() { return this; }
  addToggle(callback) {
    const row = this;
    callback({
      setValue(value) { row.value = value; return this; },
      onChange(handler) { row.change = handler; return this; }
    });
    return this;
  }
}
const pluginModule = { exports: {} };
const mockRequire = (name) => name === "obsidian"
  ? { Plugin: class {}, PluginSettingTab: class {
    constructor() { this.containerEl = { empty() { rows.length = 0; } }; }
  }, Setting }
  : require(name);
new Function("require", "module", "exports", code)(mockRequire, pluginModule, pluginModule.exports);
const { MarkdownDialectIALSettingTab, isNodeType } = pluginModule.exports;

test("searchable definitions and legacy settings expose the same saved toggles", async () => {
  let saves = 0;
  const plugin = {
    settings: { enableOnSave: true, allowId: false, allowClass: true, allowKeyValue: false },
    async saveSettings() { saves += 1; }
  };
  const tab = new MarkdownDialectIALSettingTab({}, plugin);
  const [group] = tab.getSettingDefinitions();
  assert.equal(group.heading, "Pandoc IAL");
  assert.deepEqual(group.items.map((item) => item.control.key),
    ["enableOnSave", "allowId", "allowClass", "allowKeyValue"]);

  tab.display();
  for (const [index, item] of group.items.entries()) {
    const row = rows[index + 1];
    assert.equal(item.name, row.name);
    assert.equal(item.description, row.desc);
    assert.equal(item.control.type, "toggle");
    assert.equal(row.value, plugin.settings[item.control.key]);
    await row.change(!row.value);
    assert.equal(plugin.settings[item.control.key], !row.value);
  }
  assert.equal(saves, 4);
});

test("DOM type checks accept nodes from another window on older Obsidian", () => {
  class LocalElement {}
  class OtherElement {}
  class OtherParagraph extends OtherElement {}
  const node = new OtherParagraph();
  node.ownerDocument = { defaultView: { HTMLElement: OtherElement, HTMLParagraphElement: OtherParagraph } };
  assert.equal(isNodeType(node, LocalElement, "HTMLElement"), true);
  assert.equal(isNodeType(node, LocalElement, "HTMLParagraphElement"), true);
  assert.equal(isNodeType({ ownerDocument: null }, LocalElement, "HTMLElement"), false);
});
