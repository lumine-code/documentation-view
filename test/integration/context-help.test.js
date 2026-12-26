const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { CompositeDisposable } = require("lumine");

const deferred = () => {
  let resolve;
  const promise = new Promise((callback) => {
    resolve = callback;
  });
  return { promise, resolve };
};

describe("context-help registry", () => {
  let main, service, editor, disposables;
  beforeEach(async () => {
    const textGrammarPackage = await lumine.packages.activatePackage("language-text");
    await textGrammarPackage.resourceLoadPromise;
    await lumine.packages.activatePackage("documentation-view");
    main = lumine.packages.getActivePackage("documentation-view").mainModule;
    service = main.provideContextHelpRegistry();
    editor = await lumine.workspace.open();
    editor.setText("word other\nnext line");
    disposables = new CompositeDisposable();
  });
  afterEach(() => {
    disposables.dispose();
    lumine.packages.deactivatePackage("documentation-view");
    if (!editor.isDestroyed()) editor.destroy();
  });
  function add(provider) {
    disposables.add(main.consumeContextHelp(provider));
  }

  it("aggregates matching providers by priority and intersects their ranges", async () => {
    add({
      priority: 1,
      getHelp: () => ({
        contents: { value: "docs" },
        range: [
          [0, 0],
          [0, 4],
        ],
      }),
    });
    add({
      priority: 100,
      getHelp: () => ({
        contents: { value: "warning" },
        range: [
          [0, 1],
          [0, 3],
        ],
      }),
    });
    add({
      grammarScopes: ["unrelated.scope"],
      getHelp: () => {
        throw new Error("wrong grammar");
      },
    });
    const result = await service.request(editor, [0, 2]);
    assert.deepEqual(
      result.contents.map((contents) => contents.value),
      ["warning", "docs"],
    );
    assert.deepEqual(result.range.serialize(), [
      [0, 1],
      [0, 3],
    ]);
  });

  it("re-reads grammar scopes when a provider gains an editor", async () => {
    let scopes = [];
    add({
      get grammarScopes() {
        return scopes;
      },
      getHelp: () => ({ contents: { value: "dynamic" } }),
    });
    assert.equal(await service.request(editor, [0, 1]), null);
    scopes = [editor.getGrammar().scopeName];
    assert.equal((await service.request(editor, [0, 1])).contents[0].value, "dynamic");
  });

  it("asks row providers only for gutter help", async (t) => {
    const text = t.mock.fn();
    const mockResult = { contents: { value: "row help" } };
    const row = t.mock.fn(() => mockResult);
    add({ getHelp: text, getGutterHelp: row });
    const result = await service.request(editor, [0, 2], { gutter: true });
    assert.equal(text.mock.callCount(), 0);
    assert.ok(row.mock.calls.at(-1).arguments[1] === 0);
    assert.deepEqual(result.range.serialize(), [
      [0, 0],
      [0, 10],
    ]);
  });

  it("does not let a stale range hide another provider's answer", async () => {
    add({
      getHelp: () => ({
        contents: { value: "wrong" },
        range: [
          [1, 0],
          [1, 3],
        ],
      }),
    });
    add({ getHelp: () => ({ contents: { value: "valid" } }) });
    assert.deepEqual(
      (await service.request(editor, [0, 1])).contents.map((contents) => contents.value),
      ["valid"],
    );
  });

  it("isolates a failing provider", async (t) => {
    t.mock.method(console, "error", () => {});
    add({
      priority: 2,
      getHelp: () => {
        throw new Error("provider failed");
      },
    });
    add({ getHelp: () => ({ contents: { value: "remaining" } }) });
    assert.equal((await service.request(editor, [0, 1])).contents[0].value, "remaining");
    assert.ok(console.error.mock.callCount() > 0);
  });

  it("drops a provider that disappears while its answer is pending", async () => {
    const pending = deferred();
    const edge = main.consumeContextHelp({ getHelp: () => pending.promise });
    const request = service.request(editor, [0, 1]);
    edge.dispose();
    pending.resolve({ contents: { value: "removed" } });
    assert.equal(await request, null);
  });

  it("keeps two consumers' cancellation independent", async () => {
    const pending = [];
    const signals = [];
    add({
      getHelp: (_editor, _position, { signal }) => {
        const entry = deferred();
        pending.push(entry);
        signals.push(signal);
        return entry.promise;
      },
    });
    const controller = new AbortController();
    const tooltip = service.request(editor, [0, 1], { signal: controller.signal });
    const panel = service.request(editor, [0, 2]);
    controller.abort();
    pending[0].resolve({ contents: { value: "old" } });
    pending[1].resolve({ contents: { value: "panel" } });
    assert.equal(await tooltip, null);
    assert.equal((await panel).contents[0].value, "panel");
    assert.equal(signals[0].aborted, true);
    assert.equal(signals[1].aborted, false);
  });

  it("invalidates pending answers when source text changes", async () => {
    const pending = deferred();
    add({ getHelp: () => pending.promise });
    const request = service.request(editor, [0, 1]);
    editor.insertText("changed");
    pending.resolve({ contents: { value: "old text" } });
    assert.equal(await request, null);
  });

  it("invalidates the old facade after package deactivation and reactivation", async () => {
    const pending = deferred();
    add({ getHelp: () => pending.promise });
    const request = service.request(editor, [0, 1]);
    lumine.packages.deactivatePackage("documentation-view");
    await lumine.packages.activatePackage("documentation-view");
    main = lumine.packages.getActivePackage("documentation-view").mainModule;
    pending.resolve({ contents: { value: "discarded generation" } });
    assert.equal(await request, null);
    assert.equal(await service.request(editor, [0, 1]), null);
    assert.equal(await service.render({ contents: [{ value: "old facade" }] }), null);
  });

  it("renders independent interactive sections from one result", async (t) => {
    let clicks = 0;
    const cleanup = t.mock.fn();
    const render = () => {
      const element = document.createElement("button");
      element.textContent = "interactive";
      element.addEventListener("click", () => clicks++);
      return { element, dispose: cleanup };
    };
    add({ getHelp: () => ({ contents: { render } }) });
    const result = await service.request(editor, [0, 1]);
    const first = await service.render(result);
    const second = await service.render(result);
    first.element.querySelector("button").click();
    second.element.querySelector("button").click();
    assert.equal(clicks, 2);
    assert.notEqual(first.element, second.element);
    first.dispose();
    first.dispose();
    assert.equal(cleanup.mock.callCount(), 1);
    second.dispose();
    assert.equal(cleanup.mock.callCount(), 2);
  });

  it("renders plaintext literally and neutralizes raw HTML in markdown", async () => {
    const rendered = await service.render({
      contents: [
        { kind: "plaintext", value: "<b>literal</b>\n**plain**" },
        { value: "<script>untrusted()</script>\n\n**markdown**" },
      ],
    });
    assert.ok(
      rendered.element
        .querySelector(".context-help-plaintext")
        .textContent.includes("<b>literal</b>"),
    );
    assert.equal(rendered.element.querySelector("script"), null);
    assert.equal(rendered.element.querySelector("strong").textContent, "markdown");
    rendered.dispose();
  });

  it("destroys fenced-code editors on disposal", async () => {
    const rendered = await service.render({ contents: [{ value: "```text\nexample\n```" }] });
    const model = rendered.element.querySelector("lumine-text-editor").getModel();
    assert.equal(model.isDestroyed(), false);
    rendered.dispose();
    assert.equal(model.isDestroyed(), true);
  });

  it("cleans a custom rendering that finishes after cancellation", async (t) => {
    const pending = deferred();
    const cleanup = t.mock.fn();
    const controller = new AbortController();
    const render = service.render(
      { contents: [{ render: () => pending.promise }] },
      { signal: controller.signal },
    );
    controller.abort();
    assert.equal(await render, null);
    pending.resolve({ element: document.createElement("div"), dispose: cleanup });
    await conditionPromise(() => cleanup.mock.callCount() > 0);
    assert.equal(cleanup.mock.callCount(), 1);
  });
});
