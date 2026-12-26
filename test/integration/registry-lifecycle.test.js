const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const { CompositeDisposable } = require("lumine");

function deferred() {
  let resolve;
  const promise = new Promise((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

describe("context-help provider lifecycle", () => {
  let main, registry, editor, disposables, customEditors;

  beforeEach(async () => {
    const textGrammarPackage = await lumine.packages.activatePackage("language-text");
    await textGrammarPackage.resourceLoadPromise;
    await lumine.packages.activatePackage("documentation-view");
    main = lumine.packages.getActivePackage("documentation-view").mainModule;
    registry = main.provideContextHelpRegistry();
    editor = await lumine.workspace.open();
    editor.setText("word other");
    disposables = new CompositeDisposable();
    customEditors = [];
  });

  afterEach(() => {
    disposables.dispose();
    lumine.packages.deactivatePackage("documentation-view");
    for (const customEditor of customEditors) {
      if (!customEditor.isDestroyed()) customEditor.destroy();
    }
    if (!editor.isDestroyed()) editor.destroy();
  });

  function add(provider) {
    const edge = main.consumeContextHelp(provider);
    disposables.add(edge);
    return edge;
  }

  function buildCustomEditor() {
    const customEditor = lumine.workspace.buildTextEditor();
    customEditor.setText("custom help");
    customEditors.push(customEditor);
    return customEditor;
  }

  it("never asks wildcard providers to read None and resumes after grammar selection", async (t) => {
    const grammar = editor.getGrammar();
    const help = t.mock.fn((source) => ({
      contents: { value: source.getText() },
    }));
    add({ getHelp: help });
    editor.setGrammar(lumine.grammars.nullGrammar);
    const read = t.mock.method(editor, "getText");
    assert.equal(await registry.request(editor, [0, 1]), null);
    assert.equal(help.mock.callCount(), 0);
    assert.equal(read.mock.callCount(), 0);
    editor.setGrammar(grammar);
    assert.equal((await registry.request(editor, [0, 1])).contents[0].value, "word other");
    assert.equal(help.mock.callCount(), 1);
  });

  it("excludes an old reply when the same provider object is registered again", async () => {
    const pending = deferred();
    const provider = { getHelp: () => pending.promise };
    const originalEdge = add(provider);
    const request = registry.request(editor, [0, 1]);
    originalEdge.dispose();
    add(provider);
    pending.resolve({ contents: { value: "old registration" } });
    assert.equal(await request, null);
    assert.equal((await registry.request(editor, [0, 1])).contents[0].value, "old registration");
  });

  it("does not call a provider removed while an earlier provider is pending", async (t) => {
    const pending = deferred();
    add({ priority: 1, getHelp: () => pending.promise });
    const mockResult = { contents: { value: "removed" } };
    const removed = t.mock.fn(() => mockResult);
    const removedEdge = add({ getHelp: removed });
    const request = registry.request(editor, [0, 1]);
    removedEdge.dispose();
    pending.resolve({ contents: { value: "remaining" } });
    assert.deepEqual(
      (await request).contents.map((content) => content.value),
      ["remaining"],
    );
    assert.equal(removed.mock.callCount(), 0);
  });

  it("drops an earlier answer whose provider disappears before aggregation finishes", async () => {
    const started = deferred();
    const pending = deferred();
    const earlyEdge = add({
      priority: 1,
      getHelp: () => ({ contents: { value: "early" } }),
    });
    add({
      getHelp() {
        started.resolve();
        return pending.promise;
      },
    });
    const request = registry.request(editor, [0, 1]);
    await started.promise;
    earlyEdge.dispose();
    pending.resolve({ contents: { value: "later" } });
    assert.deepEqual(
      (await request).contents.map((content) => content.value),
      ["later"],
    );
  });

  it("settles an aborted request even when the provider ignores its signal", async () => {
    add({ getHelp: () => new Promise(() => {}) });
    const controller = new AbortController();
    const request = registry.request(editor, [0, 1], { signal: controller.signal });
    controller.abort();
    let timer;
    const deadline = new Promise((resolve) => {
      timer = setTimeout(() => resolve("request did not settle"), 100);
    });
    try {
      assert.equal(await Promise.race([request, deadline]), null);
    } finally {
      clearTimeout(timer);
    }
  });

  it("isolates a provider whose range cannot be normalized", async (t) => {
    const error = new Error("malformed range");
    t.mock.method(console, "error", () => {});
    add({
      priority: 1,
      getHelp: () => ({
        contents: { value: "invalid" },
        range: {
          get start() {
            throw error;
          },
          end: [0, 4],
        },
      }),
    });
    add({ getHelp: () => ({ contents: { value: "valid" } }) });
    assert.equal((await registry.request(editor, [0, 1])).contents[0].value, "valid");
    assert.ok(console.error.mock.calls.some((call) => isDeepStrictEqual(call.arguments, [error])));
  });

  it("isolates a throwing grammar-scope getter without invoking that provider", async (t) => {
    const error = new Error("scope lookup failed");
    const getHelp = t.mock.fn();
    t.mock.method(console, "error", () => {});
    add({
      get grammarScopes() {
        throw error;
      },
      getHelp,
    });
    add({ getHelp: () => ({ contents: { value: "valid" } }) });
    assert.equal((await registry.request(editor, [0, 1])).contents[0].value, "valid");
    assert.equal(getHelp.mock.callCount(), 0);
    assert.ok(console.error.mock.calls.some((call) => isDeepStrictEqual(call.arguments, [error])));
  });

  it("destroys an editor returned as the custom content root", async () => {
    const customEditor = buildCustomEditor();
    const rendered = await registry.render({
      contents: [{ render: () => lumine.views.getView(customEditor) }],
    });
    disposables.add(rendered);
    assert.equal(customEditor.isDestroyed(), false);
    rendered.dispose();
    assert.equal(customEditor.isDestroyed(), true);
  });

  it("continues custom and editor cleanup after a provider disposer throws", async (t) => {
    const customEditor = buildCustomEditor();
    const cleanup = t.mock.fn();
    const error = new Error("provider cleanup failed");
    t.mock.method(console, "error", () => {});
    const rendered = await registry.render({
      contents: [
        {
          render: () => ({ element: lumine.views.getView(customEditor), dispose: cleanup }),
        },
        {
          render: () => ({
            element: document.createElement("div"),
            dispose() {
              throw error;
            },
          }),
        },
      ],
    });
    disposables.add(rendered);
    rendered.dispose();
    assert.equal(customEditor.isDestroyed(), true);
    assert.equal(cleanup.mock.callCount(), 1);
    assert.ok(console.error.mock.calls.some((call) => isDeepStrictEqual(call.arguments, [error])));
    rendered.dispose();
    assert.equal(cleanup.mock.callCount(), 1);
  });
});
