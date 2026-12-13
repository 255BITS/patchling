import { changedPaths, createChangeSession } from './change-session.js';

const template = `
  <style>
    :host {
      display: block;
      --_edge: var(--patchling-edge, color-mix(in srgb, currentColor 36%, transparent));
      --_accent: var(--patchling-accent, #006953);
    }
    form { display: grid; grid-template-columns: minmax(0,1fr); gap: .68em; }
    label, summary { font-weight: 650; }
    textarea, button { font: inherit; background: transparent; color: inherit; border: 1px solid var(--_edge); border-radius: .58em; }
    textarea { box-sizing: border-box; width: 100%; min-height: 4.7em; padding: .62em .78em; resize: vertical; }
    .actions { display: flex; flex-wrap: wrap; gap: .5em; }
    button { padding: .56em .86em; font-size: .94em; font-weight: 630; overflow-wrap: anywhere; }
    button:disabled { opacity: .58; }
    button:enabled:hover { text-decoration: underline; text-underline-offset: .18em; }
    :is(#generate,#apply) { background: var(--_accent); color: var(--patchling-on-accent, #fff); border-color: transparent; }
    pre {
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      max-height: 20rem;
      overflow: auto;
      color: inherit;
      background: color-mix(in srgb, currentColor 6%, transparent);
      padding: .9em;
      border-radius: .65em;
      line-height: 1.5;
    }
    details { margin-block: .63em; }
    summary, [role=status] { overflow-wrap: anywhere; }
    summary, button:enabled { cursor: pointer; }
    :focus-visible { outline: 2px solid currentColor; outline-offset: 3px; }
    button:focus-visible { outline-color: var(--_accent); }
    :is(pre, [role=status]):empty { display: none; }
  </style>
  <form>
    <label for="goal">Describe a change</label>
    <textarea id="goal" rows="2" required></textarea>
    <div class="actions">
      <button type="submit" id="generate">Generate diff</button>
      <button type="button" id="discard">Discard</button>
      <button type="button" id="undo">Undo</button>
    </div>
  </form>
  <p id="status" role="status" tabindex="-1"></p>
  <pre role="group" tabindex="0" aria-label="Generated diff"></pre>
  <div id="preview"></div>
  <button type="button" id="apply" hidden>Apply changes</button>
`;

const messages = {
  idle: '', generating: 'Generating diff…', preparing: 'Preparing file preview…',
  review: 'Review the diff and proposed file contents.', applied: 'Changes applied.',
  undone: 'Changes undone.',
};

// The side-effect import is also safe during server-side rendering.
const ElementBase = globalThis.HTMLElement ?? /** @type {typeof HTMLElement} */ (class {});

export class DescribeChange extends ElementBase {
  #session = createChangeSession({});
  #unsubscribe;
  #root = this.attachShadow({ mode: 'open' });
  #lastPreview;
  /** @type {import('./change-session.js').ChangeOptions} */
  #options = {};
  get options() { return this.#options; }
  set options(value) {
    const previous = this.#options;
    this.#options = value ?? {};
    if (previous.apiKey !== this.#options.apiKey || previous.baseUrl !== this.#options.baseUrl ||
        previous.apply?.apiKey !== this.#options.apply?.apiKey || previous.apply?.baseUrl !== this.#options.apply?.baseUrl) {
      this.#session.discard();
    }
  }

  constructor() {
    super();
    this.#root.innerHTML = template;
    this.#root.querySelector('form').addEventListener('submit', event => {
      event.preventDefault();
      if (this.goal.trim()) void this.#session.generate(this.goal, this.options);
    });
    this.#root.querySelector('textarea').addEventListener('input', () => this.#session.discard());
    this.#root.getElementById('discard').addEventListener('click', () => this.#session.discard());
    this.#root.getElementById('apply').addEventListener('click', () => this.#commit('apply'));
    this.#root.getElementById('undo').addEventListener('click', () => this.#commit('undo'));
  }

  get files() { return this.#session.getSnapshot().files; }
  set files(files) { this.#session.setFiles(files); }
  get goal() { return this.#root.querySelector('textarea').value; }
  set goal(value) {
    if (this.goal === value) return;
    this.#root.querySelector('textarea').value = value;
    this.#session.discard();
  }

  connectedCallback() {
    // Replay properties set on an element before its definition loaded.
    for (const key of ['files', 'goal', 'options']) {
      if (Object.prototype.hasOwnProperty.call(this, key)) {
        const value = this[key];
        delete this[key];
        this[key] = value;
      }
    }
    this.#unsubscribe = this.#session.subscribe(() => this.#render());
    this.#render();
  }

  disconnectedCallback() {
    this.#unsubscribe?.();
    this.#session.discard();
  }

  /** @param {'apply'|'undo'} action */
  #commit(action) {
    if (this.#session[action]()) {
      this.dispatchEvent(new CustomEvent('patchling-change', {
        detail: { files: this.files, action }, bubbles: true, composed: true,
      }));
    }
  }

  #render() {
    const { files, diff, status, error, canUndo, proposedFiles } = this.#session.getSnapshot();
    const root = this.#root;
    // Hiding or disabling a focused button can synchronously blur it.
    const focused = root.activeElement;
    const busy = status === 'generating' || status === 'preparing';
    const submit = root.getElementById('generate');
    const discard = root.getElementById('discard');
    const undo = root.getElementById('undo');
    const apply = root.getElementById('apply');
    const feedback = root.getElementById('status');
    submit.toggleAttribute('disabled', busy || !this.goal.trim());
    submit.textContent = status === 'review' ? 'Generate a new diff' : 'Generate diff';
    discard.textContent = busy ? 'Stop' : 'Discard';
    discard.toggleAttribute('disabled', !busy && status !== 'review' && status !== 'error');
    undo.toggleAttribute('disabled', !canUndo || busy || status === 'review');
    apply.hidden = status !== 'review';
    const message = error || messages[status];
    if (feedback.textContent !== message) feedback.textContent = message;
    root.querySelector('pre').textContent = diff;

    // Only hand off focus when the user stayed on the action that just ended.
    if (busy && focused === submit) {
      discard.focus();
      feedback.scrollIntoView({ block: 'nearest' });
    }
    if (!busy && (focused === discard || focused === apply || focused === undo)) {
      if (message) feedback.focus();
      else if (submit.hasAttribute('disabled')) root.querySelector('textarea').focus();
      else submit.focus();
    }

    if (proposedFiles === this.#lastPreview) return;
    this.#lastPreview = proposedFiles;
    const preview = root.getElementById('preview');
    preview.replaceChildren();
    if (!proposedFiles) return;
    for (const path of changedPaths(files, proposedFiles)) {
      const exists = Object.prototype.hasOwnProperty.call(proposedFiles, path);
      const action = !exists ? 'Delete' : Object.prototype.hasOwnProperty.call(files, path) ? 'Modify' : 'Create';
      const details = this.ownerDocument.createElement('details');
      const summary = this.ownerDocument.createElement('summary');
      summary.textContent = `${action} ${path}`;
      const content = this.ownerDocument.createElement('pre');
      content.tabIndex = 0;
      content.setAttribute('role', 'group');
      content.setAttribute('aria-label', exists ? 'Proposed contents' : 'Contents before deletion');
      content.textContent = exists ? proposedFiles[path] : files[path];
      details.append(summary, content);
      preview.append(details);
    }
  }
}

if (globalThis.customElements && !customElements.get('describe-change')) {
  customElements.define('describe-change', DescribeChange);
}
