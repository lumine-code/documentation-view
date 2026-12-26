const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("Documentation rendering across None transitions", () => {
  let editor, main, service, grammar;
  beforeEach(async () => {
    const pkg = await lumine.packages.activatePackage("language-text");
    await pkg.resourceLoadPromise;
    editor = await lumine.workspace.open();
    grammar = editor.getGrammar();
    main = (await lumine.packages.activatePackage("documentation-view")).mainModule;
    service = main.provideContextHelpRegistry();
  });
  afterEach(() => editor.destroy());

  it("retires public rendering and allows fresh help before an obsolete renderer finishes", async (t) => {
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    const dispose = t.mock.fn();
    const mockResult = document.createElement("p");
    const next = t.mock.fn(() => mockResult);
    const pending = service.render({
      editor,
      contents: [{ render: () => gate }, { render: next }],
    });
    editor.setGrammar(lumine.grammars.nullGrammar);
    editor.setGrammar(grammar);
    const fresh = await service.render({ editor, contents: { kind: "plaintext", value: "Fresh" } });
    assert.equal(fresh.element.textContent, "Fresh");
    release({ element: document.createElement("p"), dispose });
    const stale = await pending;
    assert.equal(stale, null);
    assert.equal(next.mock.callCount(), 0);
    assert.equal(dispose.mock.callCount(), 1);
    stale?.dispose();
    fresh.dispose();
  });

  it("stops later code-block renderers and syntax highlighting after None", async (t) => {
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    const renderCodeBlock = t.mock.fn(() => gate);
    const highlighting = t.mock.method(lumine.tools.markdown, "applySyntaxHighlighting");
    const pending = service.render({
      editor,
      contents: { value: "```text\nfirst\n```\n\n```text\nsecond\n```", renderCodeBlock },
    });
    editor.setGrammar(lumine.grammars.nullGrammar);
    release(document.createElement("pre"));
    assert.deepEqual(await pending, null);
    assert.equal(renderCodeBlock.mock.callCount(), 1);
    assert.equal(highlighting.mock.callCount(), 0);
  });

  it("does not start a request when revealing the panel invalidates its source", async (t) => {
    const reveal = main.reveal.bind(main);
    const originalReveal = main.reveal;
    const showing = t.mock.method(main, "reveal", (...args) => {
      const shown = reveal(...args);
      editor.setGrammar(lumine.grammars.nullGrammar);
      editor.setGrammar(grammar);
      return shown;
    });
    const request = t.mock.method(main.registry, "request", async () => null);
    await main.openAtCursor();
    assert.equal(request.mock.callCount(), 0);
    showing.mock.mockImplementation(originalReveal);
    await main.openAtCursor();
    assert.equal(request.mock.callCount(), 1);
  });
});
