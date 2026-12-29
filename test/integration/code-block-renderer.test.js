const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("context-help code-block rendering", () => {
  let service, items;
  beforeEach(async () => {
    await lumine.packages.activatePackage("language-typescript");
    await lumine.packages.activatePackage("language-javascript");
    await lumine.packages.activatePackage("documentation-view");
    service = lumine.packages
      .getActivePackage("documentation-view")
      .mainModule.provideContextHelpRegistry();
    items = [];
  });
  afterEach(() => {
    for (const item of items) item.dispose();
    lumine.packages.deactivatePackage("documentation-view");
  });
  async function render(value, renderCodeBlock, kind = "markdown") {
    const item = await service.render({ contents: [{ kind, value, renderCodeBlock }] });
    items.push(item);
    return item.element;
  }

  it("typesets Markdown equations while preserving literal code and custom fence rendering", async (t) => {
    const project = t.mock.fn(({ text }) => {
      const pre = document.createElement("pre");
      pre.textContent = text;
      return pre;
    });
    const element = await render(
      [
        "Compute $x^2$ or read `$example$`. <script> stays text.",
        "",
        "~~~math",
        "\\frac{1}{2}",
        "~~~",
        "",
        "~~~js",
        "const $x$ = 1;",
        "~~~",
      ].join("\n"),
      project,
    );
    assert.ok(element.querySelector(".lumine-math-inline svg path"));
    assert.ok(element.querySelector(".lumine-math-display svg path"));
    assert.equal(element.querySelectorAll(".lumine-math").length, 2);
    assert.equal(element.querySelector("script, [data-mjx-error]"), null);
    assert.ok(element.textContent.includes("<script> stays text."));
    assert.equal(element.querySelector("code").textContent, "$example$");
    assert.deepEqual(globalThis.callArgs(project), [
      [{ text: "const $x$ = 1;", language: "js", scopeName: "source.js" }],
    ]);
  });

  it("leaves plaintext equations and ordinary help on the immediate path", async (t) => {
    const asyncRender = t.mock.method(lumine.tools.markdown, "renderAsync");
    const source = "$x$ and **bold**";
    assert.equal((await render(source, null, "plaintext")).textContent, source);
    assert.equal((await render("**bold**")).querySelector("strong").textContent, "bold");
    assert.equal(asyncRender.mock.callCount(), 0);
  });

  it("cancels only the retiring surface before constructing any of its editors", async (t) => {
    const pending = Promise.withResolvers();
    const render = t.mock.method(lumine.tools.markdown, "renderAsync", () => pending.promise);
    const project = t.mock.fn(() => document.createElement("pre"));
    const result = { contents: [{ value: "$x$", renderCodeBlock: project }] };
    const controller = new AbortController();
    const tooltip = service.render(result, { signal: controller.signal, autoWidth: true });
    const panel = service.render(result);
    assert.equal(render.mock.callCount(), 2);
    controller.abort();
    const [hoverSignal, panelSignal] = render.mock.calls.map((call) => call.arguments[1].signal);
    assert.equal(hoverSignal.aborted, true);
    assert.equal(panelSignal.aborted, false);
    pending.resolve("<pre><code>live</code></pre>");
    assert.equal(await tooltip, null);
    const current = await panel;
    items.push(current);
    assert.ok(current.element.querySelector("pre"));
    assert.equal(project.mock.callCount(), 1);
  });

  it("passes each fence's own language and grammar to the provider and preserves prose", async (t) => {
    const callback = t.mock.fn(async ({ text }) => {
      if (text === "const x = 1;") return null;
      const pre = document.createElement("pre");
      pre.textContent = text;
      return pre;
    });
    const signature = "(method) Array<string>.filter(): string[]";
    const item = await render(
      `\`\`\`ts\n${signature}\n\`\`\`\n\nDocumentation.\n\n\`\`\`js\nconst x = 1;\n\`\`\``,
      callback,
    );
    assert.deepEqual(globalThis.callArgs(callback), [
      [{ text: signature, language: "ts", scopeName: "source.ts" }],
      [{ text: "const x = 1;", language: "js", scopeName: "source.js" }],
    ]);
    assert.equal(item.querySelector("pre").textContent, signature);
    assert.ok(item.textContent.includes("Documentation."));
    assert.equal(
      item.querySelector("lumine-text-editor").getModel().getGrammar().scopeName,
      "source.js",
    );
  });
  it("falls back to the declared grammar when a provider renderer fails", async (t) => {
    const mockFailure = new Error("failed");
    const callback = t.mock.fn(() => Promise.reject(mockFailure));
    const source = "const x: number = 1;";
    const item = await render(`\`\`\`typescript\n${source}\n\`\`\`\n\nDocumentation.`, callback);
    const editor = item.querySelector("lumine-text-editor").getModel();
    assert.equal(editor.getGrammar().scopeName, "source.ts");
    assert.equal(editor.getText(), source);
    assert.ok(item.textContent.includes("Documentation."));
  });
  it("does not interpret plain text or require a custom renderer", async (t) => {
    const callback = t.mock.fn();
    const source = "```ts\nconst x: number = 1;\n```";
    const plain = await render(source, callback, "plaintext");
    assert.ok(plain.textContent.includes(source));
    assert.equal(callback.mock.callCount(), 0);
    const normal = await render(source);
    assert.equal(
      normal.querySelector("lumine-text-editor").getModel().getGrammar().scopeName,
      "source.ts",
    );
  });
});
