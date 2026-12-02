const postitRetentionMs = 7 * 24 * 60 * 60 * 1000;
const maxDeletedPostits = 50;
const maxScrapNoteLength = 2000;

function recentDeletedPostits(items, now = Date.now()) {
  if (!Array.isArray(items)) return [];
  return items.filter((item) => {
    const note = item?.postit;
    return typeof item?.id === 'string' && typeof item.scrapId === 'string'
      && Number.isInteger(item.deletedAt) && item.deletedAt > now - postitRetentionMs && item.deletedAt <= now
      && Number.isInteger(item.index) && item.index >= 0 && typeof note?.id === 'string'
      && typeof note.text === 'string' && note.text.length <= maxScrapNoteLength
      && [note.x, note.y].every((value) => Number.isFinite(value) && value >= 0 && value <= 1);
  }).sort((first, second) => second.deletedAt - first.deletedAt).slice(0, maxDeletedPostits);
}

let leaveScrapbookToolEdit = () => {};

function configureScrapbookTools() {
  const rail = byId('scrap-postit-tools');
  const done = byId('finish-scrapbook-tools');
  const hint = byId('scrapbook-reorder-hint');
  const toolIds = ['open-scrapbook-links', 'scrap-postit-stack', 'scrap-postit-bin'];
  const orderKey = storageKey + '-scrapbook-tools';
  let gesture;
  let suppressClick = false;
  let lastTool;

  try {
    const saved = JSON.parse(localStorage.getItem(orderKey));
    if (Array.isArray(saved) && saved.length === toolIds.length && toolIds.every((id) => saved.includes(id))) {
      rail.append(...saved.map(byId));
    }
  } catch {
    // A missing browser preference uses the default order.
  }

  function moveTool(tool, target) {
    if (tool === target || !target) return;
    const slots = Array.from(rail.children);
    const from = slots.indexOf(tool);
    const to = slots.indexOf(target);
    slots.splice(from, 1);
    slots.splice(to, 0, tool);
    rail.append(...slots);
    try {
      localStorage.setItem(orderKey, JSON.stringify(slots.map(({ id }) => id)));
    } catch {
      // Reordering still works during this session.
    }
  }

  function endGesture() {
    if (!gesture) return;
    const { timer, tool, pointerId } = gesture;
    gesture = undefined;
    clearTimeout(timer);
    tool.classList.toggle('is-grabbed', false);
    if (rail.hasPointerCapture(pointerId)) rail.releasePointerCapture(pointerId);
  }

  function editTools(tool) {
    rail.dataset.editing = 'true';
    done.hidden = hint.hidden = false;
    lastTool = tool;
  }

  function startDragging() {
    if (!gesture || sharedGallery) return;
    editTools(gesture.tool);
    suppressClick = true;
    clearPostitDrag();
    rail.setPointerCapture(gesture.pointerId);
    gesture.dragging = true;
    gesture.tool.classList.toggle('is-grabbed', true);
  }

  leaveScrapbookToolEdit = (restoreFocus = false) => {
    endGesture();
    suppressClick = false;
    delete rail.dataset.editing;
    done.hidden = hint.hidden = true;
    if (restoreFocus) lastTool?.focus({ preventScroll: true });
    lastTool = undefined;
  };
  done.onclick = () => leaveScrapbookToolEdit(true);

  rail.addEventListener('pointerdown', (event) => {
    const tool = event.target.closest('.scrapbook-tool');
    if (!tool || sharedGallery || !event.isPrimary || event.button !== 0) return;
    endGesture();
    suppressClick = false;
    gesture = { tool, pointerId: event.pointerId, x: event.clientX, y: event.clientY };
    if (rail.dataset.editing) {
      event.preventDefault();
      startDragging();
    } else gesture.timer = setTimeout(startDragging, 500);
  }, true);

  rail.addEventListener('click', (event) => {
    if (!suppressClick && !rail.dataset.editing) return;
    suppressClick = false;
    event.preventDefault();
    event.stopPropagation();
  }, true);
  rail.addEventListener('contextmenu', (event) => {
    if (gesture || rail.dataset.editing) event.preventDefault();
  });
  document.addEventListener('pointermove', (event) => {
    if (gesture?.pointerId !== event.pointerId) return;
    if (!gesture.dragging) {
      if (Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) >= 6) endGesture();
      return;
    }
    const target = Array.from(rail.children).find((tool) => pointerWithin(event, tool.getBoundingClientRect()));
    moveTool(gesture.tool, target);
  }, true);
  for (const name of ['pointerup', 'pointercancel']) {
    document.addEventListener(name, (event) => {
      if (gesture?.pointerId === event.pointerId) endGesture();
    }, true);
  }
  rail.addEventListener('keydown', (event) => {
    const tool = event.target.closest('.scrapbook-tool');
    const offset = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
    if (sharedGallery || !tool || !event.altKey || !offset) return;
    event.preventDefault();
    editTools(tool);
    const items = Array.from(rail.children);
    moveTool(tool, items[items.indexOf(tool) + offset]);
    tool.focus({ preventScroll: true });
  });
}

function configureScrapbookTrash() {
  const dialog = byId('scrapbook-trash-dialog');
  const list = byId('scrapbook-trash-list');
  const status = byId('scrapbook-trash-status');

  function renderTrash() {
    const entries = recentDeletedPostits(data.deletedPostits);
    const date = new Intl.DateTimeFormat(plannerLocale(), { dateStyle: 'medium' });
    list.replaceChildren(...entries.map((entry) => {
      const scrap = data.scraps.find(({ id }) => id === entry.scrapId);
      const item = element('li');
      const title = element('p', 'hint', scrap ? scrapLabel(scrap) : tr('Original scrap was deleted.'));
      const text = element('p', 'trash-postit-text', entry.postit.text);
      const footer = element('div', 'trash-postit-footer');
      const restore = element('button', '', tr('Restore'));
      restore.type = 'button';
      restore.disabled = !scrap;
      restore.onclick = () => {
        status.textContent = restoreDeletedPostit(entry.id);
        renderTrash();
        (list.querySelector('button:not(:disabled)') || dialog.querySelector('.close')).focus();
      };
      footer.append(element('span', 'hint', date.format(entry.deletedAt)), restore);
      item.append(title, text, footer);
      return item;
    }));
    if (!entries.length) list.append(element('li', 'hint', tr('No deleted Post-its.')));
  }

  postitBin.onclick = () => {
    if (sharedGallery || !closeGalleryPostit()) return;
    status.textContent = '';
    renderTrash();
    postitBin.classList.toggle('is-open', true);
    dialog.showModal();
  };
  dialog.addEventListener('close', () => postitBin.classList.toggle('is-open', false));
}
