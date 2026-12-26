const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("documentation-view startup restoration", () => {
  let pack;

  beforeEach(async () => {
    const textGrammarPackage = await lumine.packages.activatePackage("language-text");
    await textGrammarPackage.resourceLoadPromise;

    if (lumine.packages.getLoadedPackage("documentation-view"))
      await lumine.packages.unloadPackage("documentation-view", { serialize: false });
    pack = lumine.packages.loadPackage("documentation-view");
    pack.initializeForExternalUse("startup restoration spec");
  });

  afterEach(async () => {
    if (lumine.packages.getLoadedPackage("documentation-view"))
      await lumine.packages.unloadPackage("documentation-view", { serialize: false });
  });

  it("keeps a restored panel and its service when activation follows", async () => {
    const main = pack.mainModule;
    const view = main.deserializeDocumentationView();
    const service = view.service;
    assert.notEqual(service, undefined);
    await lumine.packages.activatePackage("documentation-view");
    assert.equal(main.ensureView(), view);
    assert.equal(view.service, main.service);
    assert.equal(main.service, service);
    const editor = await lumine.workspace.open();
    const edge = main.consumeContextHelp({
      getHelp: () => ({ contents: { value: "restored panel help" } }),
    });
    try {
      await view.request(editor, [0, 0]);
      assert.ok(view.body.textContent.includes("restored panel help"));
    } finally {
      edge.dispose();
      editor.destroy();
    }
  });

  it("destroys a restored panel if startup stops before activation", async () => {
    const view = pack.mainModule.deserializeDocumentationView();
    await pack.deactivate();
    assert.equal(view.destroyed, true);
  });

  it("retires the restored pane before unload finishes even when pane closure is delayed", async () => {
    const view = pack.mainModule.deserializeDocumentationView();
    const pane = lumine.workspace.getRightDock().getActivePane();
    pane.addItem(view);
    let release;
    const listener = pane.onWillDestroyItem(({ item }) => {
      if (item !== view) return;
      return new Promise((resolve) => (release = resolve));
    });
    let finished = false;
    const stopping = lumine.packages
      .unloadPackage("documentation-view", { serialize: false })
      .then(() => {
        finished = true;
      });
    await new Promise((resolve) => setTimeout(resolve, 0));
    try {
      assert.equal(finished && !view.destroyed, false);
      release?.();
      await stopping;
      assert.equal(view.destroyed, true);
      assert.ok(!pane.getItems().includes(view));
      assert.equal(view.subscriptions.disposed, true);
    } finally {
      release?.();
      listener.dispose();
      await stopping;
      view.destroy();
    }
  });
});
