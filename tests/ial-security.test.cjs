const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const esbuild = require("esbuild");

const source = fs.readFileSync(path.join(__dirname, "../main.ts"), "utf8");
const { code } = esbuild.transformSync(
  `${source}\nexport { parseIAL, filterPandocIAL, applyIALToElement, getRenderableAttributes };`,
  { loader: "ts", format: "cjs" }
);
const pluginModule = { exports: {} };
const mockRequire = (name) => name === "obsidian"
  ? { Plugin: class {}, PluginSettingTab: class {} }
  : require(name);
new Function("require", "module", "exports", code)(mockRequire, pluginModule, pluginModule.exports);
const { parseIAL, filterPandocIAL, applyIALToElement, getRenderableAttributes } = pluginModule.exports;
const settings = { enableOnSave: true, allowId: true, allowClass: true, allowKeyValue: true };

test("unsafe attributes are not rendered in reading or live preview", () => {
  const parsed = parseIAL('OnClIcK=alert(1) style=color:red href=javascript:alert(1) src=evil id=heading class=example title=hello data-test=ok aria-label=label', settings);
  const attributes = {};
  const target = {
    classList: { add: (value) => { attributes.class = value; } },
    setAttribute: (key, value) => { attributes[key] = value; }
  };
  applyIALToElement(target, parsed);
  assert.equal(target.id, "heading");
  assert.deepEqual(attributes, { class: "example", title: "hello", "data-test": "ok", "aria-label": "label" });
  assert.deepEqual(getRenderableAttributes(parsed), { title: "hello", "data-test": "ok", "aria-label": "label" });
});

test("unsupported attributes are preserved when filtering saved notes", () => {
  const note = 'Text {.example onclick=alert(1) style=color:red data-test=ok}';
  assert.equal(filterPandocIAL(note, settings), note);
  assert.equal(filterPandocIAL(note, { ...settings, allowKeyValue: false }), "Text {.example}");
});
