const { describe, beforeEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
describe("Documentation panel render error lifetime", () => {
  let main, editor;

  beforeEach(async (t) => {
    const textGrammarPackage = await lumine.packages.activatePackage("language-text");
    await textGrammarPackage.resourceLoadPromise;
    globalThis.attachToDOM(lumine.workspace.getElement());
    editor = await lumine.workspace.open();
    editor.setText("documented symbol");
    main = (await lumine.packages.activatePackage("documentation-view")).mainModule;
    t.mock.method(lumine.notifications, "addWarning");
    t.mock.method(console, "error", () => {});
  });

  function startRender() {
    let reject,
      started = false;
    const waiting = new Promise((_resolve, fail) => (reject = fail));
    const showing = main.showResult({
      editor,
      position: [0, 0],
      contents: {
        render: () => {
          started = true;
          return waiting;
        },
      },
    });
    return { showing, reject, started: () => started };
  }

  it("does not notify a replacement activation about an old render failure", async () => {
    const request = startRender();
    await conditionPromise(request.started, "provider rendering started");
    await lumine.packages.deactivatePackage("documentation-view");
    const current = await lumine.packages.activatePackage("documentation-view");

    request.reject(new Error("retired provider failure"));
    assert.deepEqual(await request.showing, null);

    assert.equal(lumine.notifications.addWarning.mock.callCount(), 0);
    assert.equal(current.mainModule.view, null);
  });

  it("does not replace a newer answer with a warning from an old render", async () => {
    const request = startRender();
    await conditionPromise(request.started, "provider rendering started");
    await main.showResult({
      editor,
      position: [0, 0],
      contents: { kind: "plaintext", value: "Current help" },
    });

    request.reject(new Error("superseded provider failure"));
    await request.showing;

    assert.equal(main.view.body.textContent, "Current help");
    assert.equal(lumine.notifications.addWarning.mock.callCount(), 0);
  });

  it("keeps the existing warning for a current render failure", async () => {
    const request = startRender();
    await conditionPromise(request.started, "provider rendering started");
    request.reject(new Error("live provider failure"));
    assert.deepEqual(await request.showing, null);

    assert.ok(
      lumine.notifications.addWarning.mock.calls.some((call) =>
        isDeepStrictEqual(call.arguments, ["Documentation could not be displayed."]),
      ),
    );
  });

  it("respects a real Clear command dispatched while previous content is disposed", async (t) => {
    const element = document.createElement("div");
    element.textContent = "Old custom help";
    await main.showResult({
      editor,
      position: [0, 0],
      contents: {
        render: () => ({
          element,
          dispose: () => lumine.commands.dispatch(main.view.element, "documentation-view:clear"),
        }),
      },
    });
    const replacement = document.createElement("div");
    replacement.textContent = "Late replacement help";
    const dispose = t.mock.fn();

    const result = await main.showResult({
      editor,
      position: [0, 0],
      contents: { render: () => ({ element: replacement, dispose }) },
    });

    assert.equal(result, null);
    assert.equal(main.view.source, null);
    assert.ok(!main.view.body.textContent.includes("Late replacement help"));
    assert.equal(dispose.mock.callCount(), 1);
  });
});
