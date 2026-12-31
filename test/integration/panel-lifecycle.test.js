const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { CompositeDisposable } = require("lumine");

describe("documentation panel request lifecycle", () => {
  let main, editor, editorView, disposables;
  beforeEach(async () => {
    const textGrammarPackage = await lumine.packages.activatePackage("language-text");
    await textGrammarPackage.resourceLoadPromise;
    globalThis.attachToDOM(lumine.views.getView(lumine.workspace));
    await lumine.packages.activatePackage("documentation-view");
    main = lumine.packages.getActivePackage("documentation-view").mainModule;
    editor = await lumine.workspace.open();
    editor.setText("first second");
    editorView = lumine.views.getView(editor);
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
  function snapshot(contents) {
    return { editor, position: [0, 1], contents: [contents] };
  }

  it("disposes retained rendered content immediately when its source switches to None", async (t) => {
    const cleanup = t.mock.fn();
    const element = document.createElement("div");
    element.textContent = "Retained documentation";
    const view = main.ensureView();
    await view.showResult(snapshot({ render: () => ({ element, dispose: cleanup }) }));
    assert.ok(view.body.textContent.includes("Retained documentation"));
    editor.setGrammar(lumine.grammars.nullGrammar);
    assert.equal(cleanup.mock.callCount(), 1);
    assert.equal(view.source, null);
    assert.equal(view.rendered, null);
    assert.ok(!view.body.textContent.includes("Retained documentation"));
    assert.equal(view.refreshButton.disabled, true);
  });

  it("discards and disposes a late snapshot render after None is selected", async (t) => {
    const pending = Promise.withResolvers();
    const cleanup = t.mock.fn();
    const view = main.ensureView();
    const transfer = view.showResult(snapshot({ render: () => pending.promise }));
    editor.setGrammar(lumine.grammars.nullGrammar);
    pending.resolve({ element: document.createElement("div"), dispose: cleanup });
    assert.equal(await transfer, false);
    assert.equal(cleanup.mock.callCount(), 1);
    assert.equal(view.source, null);
    assert.equal(view.rendered, null);
  });

  it("does not open a panel or invoke a provider for None and restores the command with a grammar", async (t) => {
    const grammar = editor.getGrammar();
    const mockResult = { contents: { value: "Current help" } };
    const help = t.mock.fn(() => mockResult);
    add(help);
    editor.setGrammar(lumine.grammars.nullGrammar);
    assert.equal(lumine.commands.canDispatch(editorView, "documentation-view:open"), false);
    await main.openAtCursor({ target: editorView });
    assert.equal(main.view, null);
    assert.equal(help.mock.callCount(), 0);
    editor.setGrammar(grammar);
    assert.equal(lumine.commands.canDispatch(editorView, "documentation-view:open"), true);
    await main.openAtCursor({ target: editorView });
    assert.equal(help.mock.callCount(), 1);
    assert.ok(main.view.body.textContent.includes("Current help"));
  });

  it("does not report a snapshot transfer as successful when Clear supersedes it", async () => {
    const pending = Promise.withResolvers();
    const view = main.ensureView();
    await main.reveal(view);
    const result = snapshot({ render: () => pending.promise });
    const transfer = main.provideContextHelpPanel().show(result);
    await conditionPromise(() => view.controller !== null);
    view.clear();
    pending.resolve(document.createElement("div"));
    assert.equal(await transfer, null);
    assert.equal(view.element.hasAttribute("aria-busy"), false);
    assert.equal(view.source, null);
  });

  it("does not report an unrenderable snapshot as successfully displayed", async () => {
    assert.equal(await main.provideContextHelpPanel().show(snapshot({ value: "   " })), null);
  });

  it("respects Clear during interruption of the previous document's scroll", async (t) => {
    const view = main.ensureView();
    const first = t.mock.fn();
    const second = t.mock.fn();
    const answer = (column, dispose) => ({
      ...snapshot({ render: () => ({ element: document.createElement("div"), dispose }) }),
      position: [0, column],
    });
    assert.equal(await view.showResult(answer(1, first)), true);
    t.mock.method(view.navigation, "interrupt", () => view.clear());
    assert.equal(await view.showResult(answer(8, second)), false);
    assert.equal(view.source, null);
    assert.equal(view.rendered, null);
    assert.ok(view.body.classList.contains("panel-empty-state"));
    assert.equal(first.mock.callCount(), 1);
    assert.equal(second.mock.callCount(), 1);
  });

  it("reveals the loader immediately and keeps the latest command without taking focus", async (t) => {
    const firstHelp = Promise.withResolvers();
    const secondHelp = Promise.withResolvers();
    const getHelp = t.mock.fn(
      globalThis.mockResult.sequence([firstHelp.promise, secondHelp.promise]),
    );
    add(getHelp);
    editorView.focus();
    const focused = document.activeElement;
    editor.setCursorBufferPosition([0, 1]);
    const first = main.openAtCursor({ target: editorView });
    const view = main.view;
    assert.equal(lumine.workspace.paneContainerForItem(view).isVisible(), true);
    assert.notEqual(view.body.querySelector(".dock-loading"), null);
    assert.equal(document.activeElement, focused);
    await conditionPromise(() => getHelp.mock.callCount() === 1);
    editor.setCursorBufferPosition([0, 8]);
    const second = main.openAtCursor({ target: editorView });
    await conditionPromise(() => getHelp.mock.callCount() === 2);
    secondHelp.resolve({ contents: { value: "latest result" } });
    await second;
    firstHelp.resolve({ contents: { value: "obsolete result" } });
    await first;
    assert.ok(view.body.textContent.includes("latest result"));
    assert.equal(view.body.querySelector(".dock-loading"), null);
    assert.equal(view.source.position.column, 8);
    assert.equal(document.activeElement, focused);
  });

  it("keeps the accepted documentation on screen while the same symbol refreshes", async (t) => {
    const pending = Promise.withResolvers();
    add(
      t.mock.fn(
        globalThis.mockResult.sequence([
          { contents: { value: "Accepted documentation" } },
          pending.promise,
        ]),
      ),
    );
    editor.setCursorBufferPosition([0, 1]);
    await main.openAtCursor({ target: editorView });
    const view = main.view;
    const accepted = view.rendered.element;
    const refreshing = view.refresh();
    assert.equal(view.element.getAttribute("aria-busy"), "true");
    assert.equal(view.body.contains(accepted), true);
    assert.equal(view.body.querySelector(".dock-loading"), null);
    pending.resolve({ contents: { value: "Refreshed documentation" } });
    await refreshing;
    assert.ok(view.body.textContent.includes("Refreshed documentation"));
  });

  it("keeps the old answer inert until the next document is ready to replace it", async (t) => {
    const pending = Promise.withResolvers();
    const dispose = t.mock.fn();
    const button = document.createElement("button");
    button.textContent = "First document";
    const view = main.ensureView();
    await view.showResult(snapshot({ render: () => ({ element: button, dispose }) }));
    await main.reveal(view);
    const accepted = view.rendered.element;
    const previousLabel = view.sourceLabel.textContent;
    const other = await lumine.workspace.open();
    other.setText("replacement");
    const mutations = [];
    const observer = new MutationObserver((changes) => mutations.push(...changes));
    observer.observe(view.body, { childList: true });
    try {
      const showing = view.showResult({
        editor: other,
        position: [0, 3],
        contents: { render: () => pending.promise },
      });
      assert.equal(view.body.firstChild, accepted);
      assert.equal(view.sourceLabel.textContent, previousLabel);
      assert.equal(accepted.inert, true);
      assert.equal(view.refreshButton.disabled, true);
      assert.equal(lumine.commands.canDispatch(view.element, "documentation-view:refresh"), false);
      await view.refresh();
      assert.equal(view.body.firstChild, accepted);
      assert.equal(dispose.mock.callCount(), 0);

      const replacement = document.createElement("div");
      replacement.textContent = "Second document";
      pending.resolve(replacement);
      assert.equal(await showing, true);
      mutations.push(...observer.takeRecords());
      assert.equal(mutations.length, 1);
      assert.equal(mutations[0].removedNodes[0], accepted);
      assert.equal(mutations[0].addedNodes[0], view.rendered.element);
      assert.equal(view.body.textContent, "Second document");
      assert.equal(view.source.editor, other);
      assert.equal(view.refreshButton.disabled, false);
      assert.equal(dispose.mock.callCount(), 1);
    } finally {
      observer.disconnect();
      other.destroy();
    }
  });

  it("restores the same accepted node when an edit cancels a stale-source refresh", async () => {
    const pending = Promise.withResolvers();
    add(() => pending.promise);
    const view = main.ensureView();
    await view.showResult(snapshot({ kind: "plaintext", value: "Retained" }));
    const accepted = view.rendered.element;
    editor.insertText("first edit");
    const refreshing = view.refresh();
    assert.equal(view.body.firstChild, accepted);
    assert.equal(accepted.inert, true);
    editor.insertText("later edit");
    await refreshing;
    pending.resolve(null);
    assert.equal(view.body.firstChild, accepted);
    assert.equal(accepted.inert, false);
    assert.equal(view.refreshButton.disabled, false);
    assert.equal(view.element.hasAttribute("aria-busy"), false);
  });

  it("clears the busy state when a snapshot supersedes a pending fetch", async () => {
    const pending = Promise.withResolvers();
    add(() => pending.promise);
    const view = main.ensureView();
    await main.reveal(view);
    const request = view.request(editor, [0, 1]);
    assert.equal(view.element.hasAttribute("aria-busy"), true);
    await main.provideContextHelpPanel().show(snapshot({ value: "snapshot" }));
    assert.equal(view.element.hasAttribute("aria-busy"), false);
    assert.ok(view.body.textContent.includes("snapshot"));
    await request;
    pending.resolve(null);
  });

  it("marks a source change while a transferred snapshot is rendering", async () => {
    const pending = Promise.withResolvers();
    const view = main.ensureView();
    await main.reveal(view);
    const transfer = view.showResult(snapshot({ render: () => pending.promise }));
    editor.insertText("changed");
    const node = document.createElement("div");
    node.textContent = "retained snapshot";
    pending.resolve(node);
    assert.equal(await transfer, true);
    assert.ok(view.body.textContent.includes("retained snapshot"));
    assert.ok(view.sourceLabel.textContent.includes("source changed"));
  });

  it("drops a fresh request if its source changes during rendering", async (t) => {
    const pending = Promise.withResolvers();
    add(() => ({ contents: { render: () => pending.promise } }));
    const view = main.ensureView();
    const cleanup = t.mock.fn();
    const request = view.request(editor, [0, 1]);
    await conditionPromise(() => pending.promise && main.registry.requests.size === 0);
    editor.insertText("changed");
    pending.resolve({ element: document.createElement("div"), dispose: cleanup });
    await request;
    assert.equal(view.source, null);
    assert.equal(cleanup.mock.callCount(), 1);
  });

  it("returns focus to the active file while retaining help from another file", async () => {
    add(() => ({ contents: { value: "original help" } }));
    await main.openAtCursor({ target: editorView });
    const other = await lumine.workspace.open();
    const otherView = lumine.views.getView(other);
    await main.toggleFocus();
    await main.toggleFocus();
    assert.equal(lumine.workspace.getActiveTextEditor(), other);
    assert.equal(otherView.hasFocus(), true);
    assert.ok(main.view.body.textContent.includes("original help"));
    other.destroy();
  });
});
