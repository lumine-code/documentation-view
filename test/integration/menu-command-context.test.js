const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const packageRoot = path.join(__dirname, "..", "..");

describe("documentation-view menu commands in captured presentation contexts", () => {
  let main, first, second, firstPane, notebook, lease, captured;

  beforeEach(async (t) => {
    const textGrammarPackage = await lumine.packages.activatePackage("language-text");
    await textGrammarPackage.resourceLoadPromise;

    for (const method of ["openExternal", "openPath", "showItemInFolder", "openApplication"])
      if (!(typeof lumine.shell[method]?.mock?.callCount === "function"))
        t.mock.method(lumine.shell, method, async () => {});
    if (!(typeof lumine.application.openWindow?.mock?.callCount === "function"))
      t.mock.method(lumine.application, "openWindow", async () => {});
    globalThis.attachToDOM(lumine.workspace.getElement());
    first = await lumine.workspace.open();
    firstPane = lumine.workspace.paneForItem(first);
    second = lumine.workspace.buildTextEditor();
    main = (await lumine.packages.activatePackage(packageRoot)).mainModule;
    const result = { contents: { value: "Captured docs" } };
    captured = t.mock.fn(() => result);
    lease = main.consumeContextHelp({ getHelp: captured });
    t.mock.method(main, "reveal", async () => {});
  });

  afterEach(async () => {
    lease?.dispose();
    await lumine.packages.deactivatePackage("documentation-view");
    await lumine.workspace.discardEditorWindows();
    if (notebook) await lumine.workspace.paneForItem(notebook)?.destroyItem(notebook);
    first?.destroy();
    second?.destroy();
    main = first = second = firstPane = notebook = lease = captured = null;
  });

  it("offers symbol help on a document editor while panel toggles remain global", async () => {
    const workspace = lumine.workspace.getElement();
    assert.equal(lumine.commands.canDispatch(workspace, "documentation-view:toggle"), true);
    assert.equal(lumine.commands.canDispatch(workspace, "documentation-view:open"), false);
    assert.equal(lumine.commands.canDispatch(first.getElement(), "documentation-view:open"), true);
    const mini = lumine.workspace.buildTextEditor({ mini: true });
    workspace.appendChild(mini.getElement());
    assert.equal(lumine.commands.canDispatch(mini.getElement(), "documentation-view:open"), false);
    mini.destroy();

    await lumine.commands.dispatch(first.getElement(), "documentation-view:open");

    assert.equal(captured.mock.callCount(), 1);
    assert.equal(captured.mock.calls[0].arguments[0], first);
  });

  it("does not redirect a window control to the document in that window", async () => {
    const extra = await lumine.workspace.openEditorWindow({ show: false });
    extra.getEditorContainer().getActivePane().activateItem(second, { activatePane: true });
    firstPane.activate();
    firstPane.activateItem(first);
    const button = extra.getDocument().createElement("button");
    extra.getElement().appendChild(button);
    assert.equal(lumine.workspace.getActiveTextEditor(), first);

    await lumine.commands.dispatch(button, "documentation-view:open");

    assert.equal(lumine.commands.canDispatch(button, "documentation-view:open"), false);
    assert.equal(captured.mock.callCount(), 0);
  });

  it("does not redirect a notebook control to its active cell editor", async () => {
    const element = document.createElement("div");
    const button = document.createElement("button");
    element.appendChild(button);
    notebook = {
      element,
      getTitle: () => "Command Context Notebook",
      getActiveEmbeddedTextEditor: () => second,
    };
    const pane = firstPane.splitRight();
    pane.activateItem(notebook, { activatePane: true });
    firstPane.activate();
    firstPane.activateItem(first);
    const context = lumine.workspace.resolveCommandContext(button);
    assert.equal(context.editor, undefined);
    assert.equal(context.embeddedEditor, second);
    assert.equal(lumine.workspace.getActiveTextEditor(), first);

    await lumine.commands.dispatch(button, "documentation-view:open");

    assert.equal(lumine.commands.canDispatch(button, "documentation-view:open"), false);
    assert.equal(captured.mock.callCount(), 0);
  });

  it("does not select a shared main editor when the invoking presentation has no document", async () => {
    const extra = await lumine.workspace.openEditorWindow({ show: false });
    firstPane.activate();
    firstPane.activateItem(first);
    const button = extra.getDocument().createElement("button");
    extra.getElement().appendChild(button);
    assert.equal(lumine.workspace.getActiveTextEditor(), first);

    await lumine.commands.dispatch(button, "documentation-view:open");

    assert.equal(captured.mock.callCount(), 0);
  });
});
