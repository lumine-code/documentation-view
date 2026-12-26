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
    assert.deepEqual(
      callback.mock.calls.map((call) => call.arguments),
      [
        [{ text: signature, language: "ts", scopeName: "source.ts" }],
        [{ text: "const x = 1;", language: "js", scopeName: "source.js" }],
      ],
    );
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
