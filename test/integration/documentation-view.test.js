const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { CompositeDisposable } = require("lumine");

describe("documentation-view", () => {
  let main, editor, editorView, disposables;
  beforeEach(async () => {
    const textGrammarPackage = await lumine.packages.activatePackage("language-text");
    await textGrammarPackage.resourceLoadPromise;
    globalThis.attachToDOM(lumine.views.getView(lumine.workspace));
    await lumine.packages.activatePackage("documentation-view");
    main = lumine.packages.getActivePackage("documentation-view").mainModule;
    editor = await lumine.workspace.open();
    editor.setText("first second");
    editor.setCursorBufferPosition([0, 1]);
    editorView = lumine.views.getView(editor);
    editorView.focus();
    disposables = new CompositeDisposable();
  });
  afterEach(() => {
    disposables.dispose();
    lumine.packages.deactivatePackage("documentation-view");
    if (!editor.isDestroyed()) editor.destroy();
  });
  function add(getHelp) {
    disposables.add(main.consumeContextHelp({ getHelp }));
  }

  it("creates no panel until requested and opens help without stealing focus", async () => {
    assert.equal(main.view, null);
    add(() => ({ contents: { value: "**first docs**" } }));
    await main.openAtCursor({ target: editorView });
    assert.ok(main.view.body.textContent.includes("first docs"));
    assert.equal(lumine.workspace.paneContainerForItem(main.view).getLocation(), "right");
    assert.equal(editorView.hasFocus(), true);
  });

  it("copies the TeX in a selection containing both prose and SVG", async (t) => {
    const highlighting = t.mock.method(lumine.tools.markdown, "applySyntaxHighlighting");
    add(() => ({ contents: { value: "Before $x^2$ after" } }));
    await main.openAtCursor({ target: editorView });
    const body = main.view.body;
    assert.ok(body.querySelector(".lumine-math-inline svg path"));
    assert.equal(highlighting.mock.callCount(), 0);
    const selection = body.ownerDocument.defaultView.getSelection();
    const range = body.ownerDocument.createRange();
    range.selectNodeContents(body.querySelector("p"));
    selection.removeAllRanges();
    selection.addRange(range);
    try {
      const copy = t.mock.method(lumine.clipboard, "write", () => {});
      await lumine.commands.dispatch(body, "core:copy");
      assert.equal(copy.mock.callCount(), 1);
      assert.equal(copy.mock.calls[0].arguments[0], "Before $x^2$ after");
    } finally {
      selection.removeAllRanges();
    }
  });

  it("scrolls readonly help without treating refreshes or toolbar controls as navigation", async (t) => {
    add(() => ({ contents: { value: "Keyboard-readable documentation" } }));
    await main.openAtCursor({ target: editorView });
    const view = main.view;
    const body = view.body;
    const reveal = t.mock.method(lumine.scrollbars, "reveal", () => {});
    await view.refresh();
    assert.equal(reveal.mock.callCount(), 0);
    const filler = document.createElement("div");
    filler.style.minHeight = "1200px";
    body.append(filler);
    body.style.height = "120px";
    body.style.maxHeight = "120px";
    body.scrollTop = 0;
    lumine.keymaps.loadBundledKeymaps();
    body.focus();
    const key = new KeyboardEvent("keydown", { key: "ArrowDown", cancelable: true });
    Object.defineProperty(key, "target", { value: body });
    lumine.keymaps.handleKeyboardEvent(key);
    assert.equal(key.defaultPrevented, true);
    assert.ok(body.scrollTop > 0);
    assert.deepEqual(globalThis.callArgs(reveal), [[body]]);
    assert.equal(lumine.commands.canDispatch(view.refreshButton, "core:move-down"), false);
    await lumine.commands.dispatch(view.refreshButton, "core:move-down");
    assert.equal(reveal.mock.callCount(), 1);
  });

  it("releases its help-body navigation binding on close", async () => {
    add(() => ({ contents: { value: "Documentation" } }));
    await main.openAtCursor({ target: editorView });
    const view = main.view;
    const body = view.body;
    assert.equal(lumine.scrollbars.navigationBindings.has(body), true);
    await lumine.workspace.paneForItem(view).destroyItem(view, true);
    assert.equal(lumine.scrollbars.navigationBindings.has(body), false);
  });

  it("shows the shared empty body before help and after clearing without replacing its toolbar", async () => {
    const view = main.ensureView();
    const header = view.header;
    assert.equal(view.body.classList.contains("panel-empty-state"), true);
    assert.notEqual(view.body.querySelector("background-tips .background-message"), null);
    add(() => ({ contents: { value: "Selected documentation" } }));
    await main.openAtCursor({ target: editorView });
    assert.equal(view.body.classList.contains("panel-empty-state"), false);
    assert.ok(view.body.textContent.includes("Selected documentation"));
    view.clear();
    assert.equal(view.header, header);
    assert.equal(view.clearButton.isConnected, true);
    assert.equal(view.body.classList.contains("panel-empty-state"), true);
    assert.notEqual(view.body.querySelector("background-tips .background-message"), null);
    assert.ok(!view.body.textContent.includes("Selected documentation"));
  });

  it("retains help when the cursor and active file change", async (t) => {
    const mockResult = { contents: { value: "retained" } };
    const getHelp = t.mock.fn(() => mockResult);
    add(getHelp);
    await main.openAtCursor({ target: editorView });
    editor.setCursorBufferPosition([0, 8]);
    const other = await lumine.workspace.open();
    assert.ok(main.view.body.textContent.includes("retained"));
    assert.equal(getHelp.mock.callCount(), 1);
    other.destroy();
  });

  it("marks the retained answer stale once per source, even while the dock is hidden", async (t) => {
    add(() => ({ contents: { value: "retained" } }));
    await main.openAtCursor({ target: editorView });
    const view = main.view;
    const dock = lumine.workspace.paneContainerForItem(view);
    dock.hide();
    const update = t.mock.method(view, "updateHeader");
    for (const letter of "editing") await editor.insertText(letter);
    assert.equal(update.mock.callCount(), 1);
    assert.ok(view.sourceLabel.textContent.endsWith("source changed"));
    dock.show();
    await view.refresh();
    assert.equal(view.stale, false);
    update.mock.resetCalls();
    for (const letter of "again") await editor.insertText(letter);
    assert.equal(update.mock.callCount(), 1);
    assert.equal(view.stale, true);
  });

  it("retains scroll on refresh and starts a different symbol at the top", async () => {
    add((_editor, position) => ({
      contents: { value: `Symbol at ${position.column}\n\n` + "Paragraph\n\n".repeat(80) },
    }));
    await main.openAtCursor({ target: editorView });
    const view = main.view;
    view.body.style.maxHeight = "120px";
    view.body.scrollTop = 500;
    const initial = view.body.scrollTop;
    assert.ok(initial > 0);
    await view.refresh();
    assert.equal(view.body.scrollTop, initial);
    editor.setCursorBufferPosition([0, 8]);
    await main.openAtCursor({ target: editorView });
    assert.ok(view.body.textContent.includes("Symbol at 8"));
    assert.equal(view.body.scrollTop, 0);
  });

  for (const same of [true, false]) {
    it(`${same ? "preserves" : "resets"} both offsets when a ${same ? "refresh" : "new symbol"} lands behind another dock tab`, async (t) => {
      const workspace = lumine.workspace.getElement();
      const previousStyle = workspace.style.cssText;
      workspace.style.cssText = "position:fixed;inset:0;width:900px;height:520px";
      t.after(() => (workspace.style.cssText = previousStyle));
      const content = (name) => {
        const element = document.createElement("div");
        element.style.cssText = "width:1800px;height:4000px";
        element.textContent = name;
        return element;
      };
      const panel = main.provideContextHelpPanel();
      const present = (column, render) =>
        panel.show({ editor, position: [0, column], contents: [{ render }] });
      const view = await present(1, () => content("first"));
      const { body } = view;
      const pane = lumine.workspace.paneForItem(view);
      const other = document.createElement("div");
      other.getTitle = () => "Other";
      other.getAllowedLocations = () => ["right"];
      pane.addItem(other);
      t.after(() => pane.destroyItem(other, true));
      const position = () => [body.scrollLeft, body.scrollTop];
      await waitForFrames(() => body.clientHeight > 0 && body.clientWidth > 0);
      body.scrollTo({ left: 80, top: 705, behavior: "instant" });
      assert.deepEqual(position(), [80, 705]);
      const started = Promise.withResolvers();
      const ready = Promise.withResolvers();
      const pending = present(same ? 1 : 8, () => {
        started.resolve();
        return ready.promise;
      });
      await started.promise;
      pane.activateItem(other);
      assert.equal(body.clientHeight, 0);
      ready.resolve(content("second"));
      assert.ok((await pending) === view);
      assert.ok(pane.getActiveItem() === other, "the reply must not reopen its tab");
      pane.activateItem(view);
      assert.equal(body.textContent, "second");
      assert.deepEqual(position(), same ? [80, 705] : [0, 0]);
      body.scrollTop = 137;
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      assert.equal(body.scrollTop, 137, "a later user scroll wins");
    });
  }

  it("refreshes the retained source position rather than the current cursor", async () => {
    const positions = [];
    add((_editor, position) => {
      positions.push(position.column);
      return { contents: { value: `docs ${positions.length}` } };
    });
    await main.openAtCursor({ target: editorView });
    editor.setCursorBufferPosition([0, 8]);
    await main.view.refresh();
    assert.deepEqual(positions, [1, 1]);
    assert.ok(main.view.body.textContent.includes("docs 2"));
  });

  it("renders the tooltip snapshot without requesting providers again", async (t) => {
    const mockResult2 = { contents: { value: "snapshot" } };
    const getHelp = t.mock.fn(() => mockResult2);
    add(getHelp);
    const result = await main.service.request(editor, [0, 8]);
    await main.provideContextHelpPanel().show(result);
    assert.equal(getHelp.mock.callCount(), 1);
    assert.ok(main.view.body.textContent.includes("snapshot"));
    assert.equal(main.view.source.position.column, 8);
  });

  it("marks source edits while keeping the retained content readable", async () => {
    add(() => ({ contents: { value: "original" } }));
    await main.openAtCursor({ target: editorView });
    editor.insertText("changed");
    assert.ok(main.view.body.textContent.includes("original"));
    assert.ok(main.view.sourceLabel.textContent.includes("source changed"));
  });

  it("keeps content after source closure and disables refresh", async () => {
    add(() => ({ contents: { value: "retained" } }));
    await main.openAtCursor({ target: editorView });
    editor.destroy();
    assert.ok(main.view.body.textContent.includes("retained"));
    assert.ok(main.view.sourceLabel.textContent.includes("source closed"));
    assert.equal(main.view.refreshButton.disabled, true);
  });

  it("shows an explicit empty result instead of keeping unrelated previous help", async () => {
    add((_editor, position) => (position.column === 1 ? { contents: { value: "first" } } : null));
    await main.openAtCursor({ target: editorView });
    editor.setCursorBufferPosition([0, 8]);
    await main.openAtCursor({ target: editorView });
    assert.ok(main.view.body.textContent.includes("No contextual help"));
    assert.ok(!main.view.body.textContent.includes("first"));
  });

  it("focuses the panel and returns to its source editor", async () => {
    add(() => ({ contents: { value: "docs" } }));
    await main.openAtCursor({ target: editorView });
    await main.toggleFocus();
    assert.equal(main.view.element.contains(document.activeElement), true);
    await main.toggleFocus();
    assert.equal(editorView.hasFocus(), true);
  });

  it("resolves a registered embedded editor from the dispatch target", async (t) => {
    const fragment = lumine.workspace.buildTextEditor();
    fragment.setText("embedded");
    const view = lumine.views.getView(fragment);
    const registration = lumine.textEditors.add(fragment, { role: "fragment" });
    const mockResult3 = { contents: { value: "cell docs" } };
    const getHelp = t.mock.fn(() => mockResult3);
    add(getHelp);
    await main.openAtCursor({ target: view });
    assert.equal(getHelp.mock.calls.at(-1).arguments[0], fragment);
    assert.ok(main.view.body.textContent.includes("cell docs"));
    registration.dispose();
    fragment.destroy();
  });

  it("drops late replies after panel closure and recreates a clean panel", async () => {
    let resolve;
    const pending = new Promise((callback) => {
      resolve = callback;
    });
    add(() => pending);
    const view = main.ensureView();
    await main.reveal(view);
    const request = view.request(editor, [0, 1]);
    lumine.workspace.paneForItem(view).destroyItem(view);
    resolve({ contents: { value: "late" } });
    await request;
    assert.equal(main.view, null);
    assert.equal(view.destroyed, true);
    assert.notEqual(main.ensureView(), view);
  });

  it("destroys old code editors when replacing or clearing a result", async () => {
    add(() => ({ contents: { value: "```text\ncode\n```" } }));
    await main.openAtCursor({ target: editorView });
    const first = main.view.body.querySelector("lumine-text-editor").getModel();
    await main.openAtCursor({ target: editorView });
    assert.equal(first.isDestroyed(), true);
    const second = main.view.body.querySelector("lumine-text-editor").getModel();
    main.view.clear();
    assert.equal(second.isDestroyed(), true);
  });

  it("restores the dock shell without serializing provider DOM", async () => {
    add(() => ({ contents: { value: "docs" } }));
    await main.openAtCursor({ target: editorView });
    const state = main.view.serialize();
    assert.deepEqual(state, { deserializer: "documentation-view/DocumentationView" });
    assert.equal(main.deserializeDocumentationView(state), main.view);
  });
});
