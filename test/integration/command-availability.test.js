const { describe, beforeEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("Documentation retained-source command availability", () => {
  let view;
  beforeEach(async () => {
    const textGrammarPackage = await lumine.packages.activatePackage("language-text");
    await textGrammarPackage.resourceLoadPromise;
    globalThis.attachToDOM(lumine.workspace.getElement());
    await lumine.packages.activatePackage("documentation-view");
    view = await lumine.workspace.open("lumine://documentation-view");
  });
  it("tracks retained source lifetime like the Refresh button", async () => {
    assert.equal(lumine.commands.canDispatch(view.element, "documentation-view:refresh"), false);
    const editor = lumine.workspace.buildTextEditor();
    view.rememberSource({ editor, position: [0, 0] });
    assert.equal(lumine.commands.canDispatch(view.element, "documentation-view:refresh"), true);
    assert.equal(view.refreshButton.disabled, false);
    editor.destroy();
    assert.equal(lumine.commands.canDispatch(view.element, "documentation-view:refresh"), false);
    assert.equal(view.refreshButton.disabled, true);
  });
});
