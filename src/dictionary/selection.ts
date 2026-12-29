import { lexicalQuery } from './normalize';
import type { DictionaryController, SelectionQuery } from './controller';

function element(node: Node | null): Element | null {
  return node instanceof Element ? node : node?.parentElement || null;
}

function editableRoot(node: Node | null): HTMLElement | undefined {
  const target = element(node);
  const editor = target?.closest<HTMLElement>('[contenteditable]');
  return editor?.isContentEditable ? editor : undefined;
}

export function readSelection(root: HTMLElement, panel: HTMLElement | undefined): SelectionQuery | undefined {
  const active = document.activeElement;
  if (active && panel?.contains(active)) return;
  if ((active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) && root.contains(active)) {
    if (active instanceof HTMLInputElement && active.type === 'password') return;
    const start = active.selectionStart, end = active.selectionEnd;
    if (start === null || end === null || start === end) return;
    const selected = lexicalQuery(active.value.slice(start, end));
    if (!selected) return;
    const sensitive = active instanceof HTMLInputElement && (
      ['email', 'tel', 'url', 'number', 'password', 'hidden'].includes(active.type) ||
      /(?:name|email|phone|tel|address|password|website)/i.test(`${active.name} ${active.id} ${active.autocomplete}`)
    );
    return { text: selected, editable: true, externalAllowed: !sensitive };
  }
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1 || !selection.anchorNode || !selection.focusNode) return;
  if (!root.contains(selection.anchorNode) || !root.contains(selection.focusNode) || panel?.contains(selection.anchorNode) || panel?.contains(selection.focusNode)) return;
  const range = selection.getRangeAt(0);
  if (panel && range.intersectsNode(panel)) return;
  const start = editableRoot(selection.anchorNode), end = editableRoot(selection.focusNode);
  const editable = Boolean(start || end || [...root.querySelectorAll<HTMLElement>('[contenteditable]')].some(node => node.isContentEditable && range.intersectsNode(node)));
  const text = lexicalQuery(selection.toString());
  if (!text) return;
  // Crossing an editable/public boundary is never an externally eligible query.
  return { text, editable, externalAllowed: !editable || Boolean(start && start === end) };
}

export function watchSelection(
  root: () => HTMLElement | undefined,
  panel: () => HTMLElement | undefined,
  controller: DictionaryController,
  onSelectionGesture: (active: boolean) => void,
) {
  let pointerDown = false;
  let panelPointer = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = '';
  const key = (selection: SelectionQuery | undefined) => selection ? JSON.stringify([selection.text, selection.editable, selection.externalAllowed]) : '';
  const current = () => {
    const container = root();
    return container ? readSelection(container, panel()) : undefined;
  };
  const inPanel = (target: EventTarget | null) => target instanceof Node && Boolean(panel()?.contains(target));
  const inMenu = (target: EventTarget | null) => target instanceof Element && Boolean(target.closest('.site-brand-dropdown'));
  const panelFocused = () => inPanel(document.activeElement);
  const panelSelected = () => inPanel(window.getSelection()?.anchorNode ?? null);
  const commit = () => {
    if (panelPointer || panelFocused() || panelSelected() || pointerDown) return;
    const selection = current();
    const next = key(selection);
    if (next === last) return;
    last = next;
    if (selection) void controller.select(selection);
    else controller.close();
  };
  const settleSelection = () => {
    commit();
    onSelectionGesture(false);
  };
  const schedule = () => {
    clearTimeout(timer);
    if (panelPointer || panelFocused() || panelSelected() || pointerDown) {
      if (!pointerDown) onSelectionGesture(false);
      return;
    }
    // Selection handles and keyboard shortcuts can emit several events for one change.
    timer = setTimeout(settleSelection, 12);
  };
  const selectionChanged = () => {
    if (controller.isClosed && !panelPointer && !panelFocused() && !panelSelected()) last = '';
    schedule();
  };
  const down = (event: PointerEvent) => {
    clearTimeout(timer);
    panelPointer = inPanel(event.target) || inMenu(event.target);
    pointerDown = !panelPointer;
    onSelectionGesture(pointerDown);
    if (!panelPointer) controller.close();
  };
  const up = () => {
    const wasPanel = panelPointer;
    pointerDown = false;
    panelPointer = false;
    if (!wasPanel) {
      clearTimeout(timer);
      timer = setTimeout(settleSelection, 0);
    }
  };
  const escape = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      clearTimeout(timer);
      onSelectionGesture(false);
      controller.close();
    }
  };
  document.addEventListener('selectionchange', selectionChanged);
  document.addEventListener('select', selectionChanged, true);
  document.addEventListener('pointerdown', down, true);
  document.addEventListener('pointerup', up, true);
  document.addEventListener('pointercancel', up, true);
  document.addEventListener('keyup', schedule, true);
  document.addEventListener('keydown', escape, true);
  schedule();
  return () => {
    clearTimeout(timer);
    document.removeEventListener('selectionchange', selectionChanged);
    document.removeEventListener('select', selectionChanged, true);
    document.removeEventListener('pointerdown', down, true);
    document.removeEventListener('pointerup', up, true);
    document.removeEventListener('pointercancel', up, true);
    document.removeEventListener('keyup', schedule, true);
    document.removeEventListener('keydown', escape, true);
    onSelectionGesture(false);
    controller.close();
  };
}
