const { CompositeDisposable } = require("lumine");

function deferred() {
  let resolve;
  const promise = new Promise((callback) => {
    resolve = callback;
  });
  return { promise, resolve };
}

describe("documentation panel request lifecycle", () => {
  let main, editor, editorView, disposables;
  beforeEach(async () => {
    const textGrammarPackage = await lumine.packages.activatePackage("language-text");
    await textGrammarPackage.resourceLoadPromise;
    jasmine.attachToDOM(lumine.views.getView(lumine.workspace));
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

  it("disposes retained rendered content immediately when its source switches to None", async () => {
    const cleanup = jasmine.createSpy("dispose retained documentation");
    const element = document.createElement("div");
    element.textContent = "Retained documentation";
    const view = main.ensureView();
    await view.showResult(snapshot({ render: () => ({ element, dispose: cleanup }) }));
    expect(view.body.textContent).toContain("Retained documentation");
    editor.setGrammar(lumine.grammars.nullGrammar);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(view.source).toBeNull();
    expect(view.rendered).toBeNull();
    expect(view.body.textContent).not.toContain("Retained documentation");
    expect(view.refreshButton.disabled).toBeTrue();
  });

  it("discards and disposes a late snapshot render after None is selected", async () => {
    const pending = deferred();
    const cleanup = jasmine.createSpy("dispose late documentation");
    const view = main.ensureView();
    const transfer = view.showResult(snapshot({ render: () => pending.promise }));
    editor.setGrammar(lumine.grammars.nullGrammar);
    pending.resolve({ element: document.createElement("div"), dispose: cleanup });
    expect(await transfer).toBeFalse();
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(view.source).toBeNull();
    expect(view.rendered).toBeNull();
  });

  it("does not open a panel or invoke a provider for None and restores the command with a grammar", async () => {
    const grammar = editor.getGrammar();
    const help = jasmine.createSpy("help").and.returnValue({ contents: { value: "Current help" } });
    add(help);
    editor.setGrammar(lumine.grammars.nullGrammar);
    expect(lumine.commands.canDispatch(editorView, "documentation-view:open")).toBeFalse();
    await main.openAtCursor({ target: editorView });
    expect(main.view).toBeNull();
    expect(help).not.toHaveBeenCalled();
    editor.setGrammar(grammar);
    expect(lumine.commands.canDispatch(editorView, "documentation-view:open")).toBeTrue();
    await main.openAtCursor({ target: editorView });
    expect(help).toHaveBeenCalledTimes(1);
    expect(main.view.body.textContent).toContain("Current help");
  });

  it("does not report a snapshot transfer as successful when Clear supersedes it", async () => {
    const pending = deferred();
    const view = main.ensureView();
    await main.reveal(view);
    const result = snapshot({ render: () => pending.promise });
    const transfer = main.provideContextHelpPanel().show(result);
    await conditionPromise(() => view.controller !== null);
    view.clear();
    pending.resolve(document.createElement("div"));
    expect(await transfer).toBeNull();
    expect(view.element.hasAttribute("aria-busy")).toBe(false);
    expect(view.source).toBeNull();
  });

  it("does not report an unrenderable snapshot as successfully displayed", async () => {
    expect(await main.provideContextHelpPanel().show(snapshot({ value: "   " }))).toBeNull();
  });

  it("reveals the loader immediately and keeps the latest command without taking focus", async () => {
    const firstHelp = deferred();
    const secondHelp = deferred();
    const getHelp = jasmine
      .createSpy("getHelp")
      .and.returnValues(firstHelp.promise, secondHelp.promise);
    add(getHelp);
    editorView.focus();
    const focused = document.activeElement;
    editor.setCursorBufferPosition([0, 1]);
    const first = main.openAtCursor({ target: editorView });
    const view = main.view;
    expect(lumine.workspace.paneContainerForItem(view).isVisible()).toBeTrue();
    expect(view.body.querySelector(".dock-loading")).not.toBeNull();
    expect(document.activeElement).toBe(focused);
    await conditionPromise(() => getHelp.calls.count() === 1);
    editor.setCursorBufferPosition([0, 8]);
    const second = main.openAtCursor({ target: editorView });
    await conditionPromise(() => getHelp.calls.count() === 2);
    secondHelp.resolve({ contents: { value: "latest result" } });
    await second;
    firstHelp.resolve({ contents: { value: "obsolete result" } });
    await first;
    expect(view.body.textContent).toContain("latest result");
    expect(view.body.querySelector(".dock-loading")).toBeNull();
    expect(view.source.position.column).toBe(8);
    expect(document.activeElement).toBe(focused);
  });

  it("keeps the accepted documentation on screen while the same symbol refreshes", async () => {
    const pending = deferred();
    add(
      jasmine
        .createSpy("getHelp")
        .and.returnValues({ contents: { value: "Accepted documentation" } }, pending.promise),
    );
    editor.setCursorBufferPosition([0, 1]);
    await main.openAtCursor({ target: editorView });
    const view = main.view;
    const accepted = view.rendered.element;
    const refreshing = view.refresh();
    expect(view.element.getAttribute("aria-busy")).toBe("true");
    expect(view.body.contains(accepted)).toBeTrue();
    expect(view.body.querySelector(".dock-loading")).toBeNull();
    pending.resolve({ contents: { value: "Refreshed documentation" } });
    await refreshing;
    expect(view.body.textContent).toContain("Refreshed documentation");
  });

  it("clears the busy state when a snapshot supersedes a pending fetch", async () => {
    const pending = deferred();
    add(() => pending.promise);
    const view = main.ensureView();
    await main.reveal(view);
    const request = view.request(editor, [0, 1]);
    expect(view.element.hasAttribute("aria-busy")).toBe(true);
    await main.provideContextHelpPanel().show(snapshot({ value: "snapshot" }));
    expect(view.element.hasAttribute("aria-busy")).toBe(false);
    expect(view.body.textContent).toContain("snapshot");
    await request;
    pending.resolve(null);
  });

  it("marks a source change while a transferred snapshot is rendering", async () => {
    const pending = deferred();
    const view = main.ensureView();
    await main.reveal(view);
    const transfer = view.showResult(snapshot({ render: () => pending.promise }));
    editor.insertText("changed");
    const node = document.createElement("div");
    node.textContent = "retained snapshot";
    pending.resolve(node);
    expect(await transfer).toBe(true);
    expect(view.body.textContent).toContain("retained snapshot");
    expect(view.sourceLabel.textContent).toContain("source changed");
  });

  it("drops a fresh request if its source changes during rendering", async () => {
    const pending = deferred();
    add(() => ({ contents: { render: () => pending.promise } }));
    const view = main.ensureView();
    const cleanup = jasmine.createSpy("dispose");
    const request = view.request(editor, [0, 1]);
    await conditionPromise(() => pending.promise && main.registry.requests.size === 0);
    editor.insertText("changed");
    pending.resolve({ element: document.createElement("div"), dispose: cleanup });
    await request;
    expect(view.source).toBeNull();
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it("returns focus to the active file while retaining help from another file", async () => {
    add(() => ({ contents: { value: "original help" } }));
    await main.openAtCursor({ target: editorView });
    const other = await lumine.workspace.open();
    const otherView = lumine.views.getView(other);
    await main.toggleFocus();
    await main.toggleFocus();
    expect(lumine.workspace.getActiveTextEditor()).toBe(other);
    expect(otherView.hasFocus()).toBe(true);
    expect(main.view.body.textContent).toContain("original help");
    other.destroy();
  });
});
