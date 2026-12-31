const { CompositeDisposable, Disposable, Emitter, Point } = require("lumine");
const path = require("path");

const observeSourceIdentity = (editor, callback, textChanged = callback) =>
  new CompositeDisposable(
    editor.getBuffer().onDidChangeText(textChanged),
    editor.getBuffer().onDidChangeLanguageMode(callback),
    editor.onDidChangePath(callback),
    editor.onDidChangeGrammar(callback),
  );

module.exports = class DocumentationView {
  constructor(service) {
    this.service = service;
    this.destroyed = false;
    this.generation = 0;
    this.rendered = null;
    this.source = null;
    this.sourceSubscriptions = null;
    this.emitter = new Emitter();
    this.element = document.createElement("div");
    this.element.className = "documentation-view tool-panel";
    this.element.tabIndex = -1;
    this.element.setAttribute("data-context-menu-boundary", "");
    this.header = document.createElement("div");
    this.header.className = "documentation-view-header";
    this.sourceLabel = document.createElement("span");
    this.sourceLabel.className = "documentation-view-source";
    this.header.appendChild(this.sourceLabel);
    this.refreshButton = this.button("Refresh", "sync", () => this.refresh());
    this.clearButton = this.button("Clear", "trashcan", () => this.clear());
    this.header.append(this.refreshButton, this.clearButton);
    this.body = document.createElement("div");
    this.body.className = "documentation-view-body";
    this.body.setAttribute("data-scrollbar", "auto");
    this.body.tabIndex = 0;
    this.element.append(this.header, this.body);
    this.navigation = lumine.scrollbars.bindNavigation(this.body, { wheel: true });
    this.subscriptions = new CompositeDisposable(
      this.navigation,
      lumine.commands.add(".documentation-view", {
        "documentation-view:refresh": {
          isAvailable: () => this.sourceAvailable(),
          description: "Request fresh help for the retained source position.",
          didDispatch: () => this.refresh(),
        },
        "documentation-view:clear": () => this.clear(),
        "documentation-view:return-to-editor": () => this.returnToEditor(),
        "core:copy": (event) => {
          const selection = this.body.ownerDocument.defaultView?.getSelection();
          if (!selection || selection.isCollapsed || !this.body.contains(selection.anchorNode))
            return;
          lumine.clipboard.write(lumine.tools.markdown.getSelectionText(selection));
          event.stopImmediatePropagation();
        },
      }),
    );
    this.clear();
  }

  button(label, icon, handler) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `btn btn-xs icon icon-${icon}`;
    button.title = label;
    button.setAttribute("aria-label", label);
    button.addEventListener("click", handler);
    return button;
  }

  getTitle() {
    return "Documentation";
  }
  getURI() {
    return "lumine://documentation-view";
  }
  getIconName() {
    return "book";
  }
  getDefaultLocation() {
    return "right";
  }
  getAllowedLocations() {
    return ["right", "left", "bottom"];
  }
  getElement() {
    return this.element;
  }
  serialize() {
    return { deserializer: "documentation-view/DocumentationView" };
  }
  onDidDestroy(callback) {
    return this.emitter.on("did-destroy", callback);
  }
  focus() {
    this.body.focus();
  }

  returnToEditor() {
    const editor = lumine.workspace.getActiveTextEditor();
    if (editor && !editor.isDestroyed()) lumine.views.getView(editor).focus();
    else lumine.workspace.getCenter().activate();
  }

  cancelRequest() {
    this.generation++;
    this.controller?.abort();
    this.controller = null;
    this.finishLoading();
  }

  matchesSource({ editor, position, gutter }) {
    return (
      this.source?.editor === editor &&
      this.source.position.isEqual(Point.fromObject(position)) &&
      Boolean(this.source.gutter) === Boolean(gutter)
    );
  }

  startLoading({ editor, position, gutter }) {
    this.element.setAttribute("aria-busy", "true");
    if (this.rendered) {
      // Keep the accepted answer and its label together until the next DOM
      // is ready. Provider controls still belong to the previous source.
      if (this.stale || !this.matchesSource({ editor, position, gutter })) {
        this.rendered.element.inert = true;
        this.updateHeader();
      }
      return;
    }
    this.loadingView = lumine.views.createDockLoadingView({
      icon: this.getIconName(),
      message: "Loading documentation…",
    });
    this.body.classList.remove("panel-empty-state");
    this.body.replaceChildren(this.loadingView);
  }

  finishLoading() {
    this.element.removeAttribute("aria-busy");
    if (this.rendered?.element.inert) {
      this.rendered.element.inert = false;
      this.updateHeader();
    }
    const loadingView = this.loadingView;
    this.loadingView = null;
    if (!loadingView || !this.body.contains(loadingView)) return;
    this.status("Run Documentation View: Open to read help for the symbol under the cursor.");
  }

  rememberSource(result) {
    this.sourceSubscriptions?.dispose();
    const { editor, gutter } = result;
    if (editor.getGrammar?.() === lumine.grammars.nullGrammar) {
      this.clear();
      return;
    }
    const source = (this.source = {
      editor,
      position: Point.fromObject(result.position).copy(),
      gutter,
    });
    this.stale = false;
    const sourceChanged = () => {
      if (this.source !== source) return;
      if (editor.getGrammar?.() === lumine.grammars.nullGrammar) return this.clear();
      this.stale = true;
      this.updateHeader();
    };
    this.sourceSubscriptions = new CompositeDisposable(
      // Only the first edit changes the label. The source path and grammar
      // can still change after that, including while the panel is hidden.
      observeSourceIdentity(editor, sourceChanged, () => {
        if (!this.stale) sourceChanged();
      }),
      editor.onDidDestroy(() => {
        if (this.source === source) this.updateHeader();
      }),
    );
    this.updateHeader();
  }

  sourceAvailable() {
    if (this.rendered?.element.inert) return false;
    const editor = this.source?.editor;
    return Boolean(
      editor && !editor.isDestroyed() && editor.getGrammar?.() !== lumine.grammars.nullGrammar,
    );
  }

  updateHeader() {
    const available = this.sourceAvailable();
    if (this.refreshAvailable !== available) {
      this.refreshAvailable = available;
      lumine.commands.invalidateAvailability({ target: this.element });
    }
    if (!this.source) {
      this.sourceLabel.textContent = "No documentation selected";
      this.sourceLabel.title = "";
      this.refreshButton.disabled = true;
      return;
    }
    const { editor, position } = this.source;
    const name = editor.getPath() ? path.basename(editor.getPath()) : "Untitled";
    const suffix = editor.isDestroyed()
      ? " — source closed"
      : this.stale
        ? " — source changed"
        : "";
    this.sourceLabel.textContent = `${name}:${position.row + 1}:${position.column + 1}${suffix}`;
    this.sourceLabel.title = editor.getPath() ?? name;
    this.refreshButton.disabled = !available;
  }

  status(message) {
    this.cancelScrollReset();
    const background = document.createElement("background-tips");
    const list = document.createElement("ul");
    list.className = "centered background-message";
    const line = document.createElement("li");
    line.textContent = message;
    list.appendChild(line);
    background.appendChild(list);
    this.body.classList.add("panel-empty-state");
    this.body.replaceChildren(background);
  }

  async request(editor, position, { gutter = false, reveal = () => true } = {}) {
    if (editor.getGrammar?.() === lumine.grammars.nullGrammar) {
      this.clear();
      return;
    }
    this.cancelRequest();
    const generation = this.generation;
    const controller = new AbortController();
    this.controller = controller;
    const sourceSubscriptions = new CompositeDisposable(
      editor.onDidDestroy(() => controller.abort()),
      observeSourceIdentity(editor, () => {
        if (generation === this.generation && editor.getGrammar?.() === lumine.grammars.nullGrammar)
          this.clear();
        else controller.abort();
      }),
    );
    this.startLoading({ editor, position, gutter });
    try {
      if (!reveal() || controller.signal.aborted) return;
      const result = await this.service.request(editor, position, {
        gutter,
        signal: controller.signal,
      });
      if (this.destroyed || generation !== this.generation || controller.signal.aborted) return;
      const committed = result && (await this.renderResult(result, controller.signal, generation));
      if (this.destroyed || generation !== this.generation || controller.signal.aborted) return;
      if (!committed) {
        const previous = this.rendered;
        this.rendered = null;
        this.rememberSource({ editor, position, gutter });
        this.status("No contextual help is available at this position.");
        previous?.dispose();
      }
    } catch (error) {
      if (this.destroyed || generation !== this.generation || controller.signal.aborted) return;
      console.error(error);
      if (!this.rendered) this.status("Documentation could not be loaded.");
      lumine.notifications.addWarning("Documentation could not be loaded.");
    } finally {
      sourceSubscriptions.dispose();
      if (generation === this.generation) {
        this.finishLoading();
        this.controller = null;
      }
    }
  }

  async showResult(result, reveal = () => true) {
    if (result.editor?.getGrammar?.() === lumine.grammars.nullGrammar) return false;
    this.cancelRequest();
    const controller = new AbortController();
    this.controller = controller;
    const generation = this.generation;
    let changed = false;
    const subscription = observeSourceIdentity(result.editor, () => {
      if (
        generation === this.generation &&
        result.editor.getGrammar?.() === lumine.grammars.nullGrammar
      )
        this.clear();
      changed = true;
    });
    this.startLoading(result);
    try {
      if (!reveal() || controller.signal.aborted) return false;
      const committed = await this.renderResult(result, controller.signal, generation);
      if (committed && changed) {
        this.stale = true;
        this.updateHeader();
      }
      return committed;
    } finally {
      subscription.dispose();
      if (generation === this.generation) {
        this.controller = null;
        this.finishLoading();
      }
    }
  }

  async renderResult(result, signal, generation) {
    if (result.editor?.getGrammar?.() === lumine.grammars.nullGrammar) return false;
    const rendered = await this.service.render(result, { autoWidth: false, signal });
    if (!rendered) return false;
    if (
      this.destroyed ||
      generation !== this.generation ||
      signal.aborted ||
      result.editor?.getGrammar?.() === lumine.grammars.nullGrammar
    ) {
      rendered.dispose();
      return false;
    }
    const previous = this.rendered;
    const resetScroll = !previous || !this.matchesSource(result);
    if (resetScroll) {
      this.navigation.interrupt();
      if (this.destroyed || generation !== this.generation || signal.aborted) {
        rendered.dispose();
        return false;
      }
    }
    this.rendered = rendered;
    this.rememberSource(result);
    if (this.rendered === rendered) {
      this.body.classList.remove("panel-empty-state");
      this.body.replaceChildren(rendered.element);
      if (resetScroll && this.rendered === rendered) this.resetScroll();
    }
    // Disposal removes the old node and can synchronously dispatch Clear.
    // Retire it only after the swap and respect any newer owner.
    previous?.dispose();
    return this.rendered === rendered && generation === this.generation && !signal.aborted;
  }

  cancelScrollReset() {
    this.pendingScrollReset?.dispose();
    this.pendingScrollReset = null;
  }

  resetScroll() {
    this.cancelScrollReset();
    const body = this.body;
    const reset = () => body.scrollTo({ top: 0, left: 0, behavior: "instant" });
    if (body.checkVisibility()) return reset();
    // A reply may arrive behind another dock tab. Chromium ignores scrollTo
    // on display:none and restores the previous document's offsets on reveal.
    const pane = lumine.workspace.paneForItem(this);
    if (!pane) return;
    const pending = (this.pendingScrollReset = new CompositeDisposable());
    const reveal = () => {
      if (this.pendingScrollReset !== pending || !body.checkVisibility()) return;
      this.cancelScrollReset();
      reset();
    };
    // Reset synchronously on activation, even if the user scrolls before the
    // next paint. A move to another pane can reveal the body independently.
    const observer = new body.ownerDocument.defaultView.ResizeObserver(reveal);
    observer.observe(body);
    pending.add(
      new Disposable(() => observer.disconnect()),
      pane.onDidChangeActiveItem((item) => {
        if (item === this) reveal();
      }),
    );
  }

  async refresh() {
    if (!this.source || this.rendered?.element.inert) return;
    const { editor, position, gutter } = this.source;
    if (editor.isDestroyed()) {
      lumine.notifications.addWarning("The documentation source editor has been closed.");
      return;
    }
    await this.request(editor, editor.clipBufferPosition(position), { gutter });
  }

  clear() {
    this.cancelRequest();
    this.element.removeAttribute("aria-busy");
    const previous = this.rendered;
    this.rendered = null;
    this.sourceSubscriptions?.dispose();
    this.sourceSubscriptions = null;
    this.source = null;
    previous?.dispose();
    this.updateHeader();
    this.status("Run Documentation View: Open to read help for the symbol under the cursor.");
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.clear();
    this.subscriptions.dispose();
    this.element.remove();
    this.emitter.emit("did-destroy");
    this.emitter.dispose();
  }
};
