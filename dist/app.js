const byId = (id) => document.getElementById(id);
const storageKey = localPagesPreview ? 'study-planner-pages-preview-v1' : 'study-planner-v1';
const previewMode = document.documentElement.dataset.linkPreviews || 'local';
const defaultBoard = { id: 'general', name: 'General' };
const defaultPlannerEmoji = '📚';
const defaultSettings = { name: 'Study Planner', language: 'system', theme: 'graphite', appearance: 'dark', iconType: 'default', iconValue: '' };

function emptyPlanner() {
  return { settings: defaultSettings, boards: [defaultBoard], tasks: [], taskTags: [], tagColors: {}, scraps: [], events: [], deletedPostits: [], filters: { tasks: true, events: true, hiddenTags: [], untagged: true } };
}

// Normalize older browser records at startup, including single-tag events and scraps saved before boards existed.
function readBrowserPlanner() {
  const defaults = emptyPlanner();
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (!saved || !Array.isArray(saved.tasks) || !Array.isArray(saved.scraps)) return defaults;
    const events = (Array.isArray(saved.events) ? saved.events : []).map(({ tag, ...event }) => ({
      ...event,
      tags: Array.isArray(event.tags) ? event.tags : tag ? [tag] : [],
    }));
    const tags = Array.isArray(saved.taskTags) ? saved.taskTags : [];
    return {
      ...defaults,
      ...saved,
      events,
      deletedPostits: recentDeletedPostits(saved.deletedPostits),
      taskTags: [...new Set([...tags, ...saved.tasks.flatMap((task) => task.tags || []), ...events.flatMap((event) => event.tags)])],
      tagColors: saved.tagColors || {},
      boards: Array.isArray(saved.boards) ? saved.boards : [defaultBoard],
      scraps: saved.scraps.map((scrap) => ({ ...scrap, boardId: scrap.boardId || defaultBoard.id })),
      filters: {
        ...defaults.filters, ...saved.filters,
        hiddenTags: Array.isArray(saved.filters?.hiddenTags) ? saved.filters.hiddenTags : [],
      },
      settings: {
        ...defaultSettings,
        appearance: saved.settings?.theme === 'rose' ? 'light' : defaultSettings.appearance,
        ...saved.settings,
      },
    };
  } catch {
    return defaults;
  }
}

let data = readBrowserPlanner();
let browserPlanner = data;
let plannerCloud;

function hasBrowserPlanner() {
  return JSON.stringify(browserPlanner) !== JSON.stringify(emptyPlanner());
}
let month = new Date();
let activeDay = '';
let activeTask = '';
let selectedTag = data.taskTags[0] || '';
let tagMenuOpen = false;
let editingTag = '';
let chosenTagColor = '';
const tagPalette = [
  ['Red', '#e56670'], ['Orange', '#e89953'], ['Gold', '#d4ab3b'],
  ['Green theme', 'theme:forest'], ['Teal', '#36a6a1'], ['Blue theme', 'theme:midnight'],
  ['Purple theme', 'theme:plum'], ['Soft Pink theme', 'theme:soft-rose'],
  ['Pink theme', 'theme:rose'], ['Gray theme', 'theme:graphite'],
];
const boardPalette = [...tagPalette, ['White', '#ffffff']];
let activeEvent = '';
let activeScrap = '';
let scrapBaseline;
let scrapImageRemoved = false;
let scrapSession = 0;
let activeBoard = data.boards[0]?.id || '';
let showingBoardOverview = false;
let boardToDelete = '';
let editingBoard = '';
let draggedTask = '';
let statusTimeout;
let previewTimer;
let previewRequest;
let previewCheck = 0;
let draftPreview;
let suggestedTitle = '';
let suggestedCredit = '';
const previewCache = new Map();
let hostedPreviewCooldown;
let lastHostedPreviewError;
let accountUsageRetryAt = 0;
let servicePause;
const cloudPauseMessage = 'Account storage and automatic previews are taking a short break.';

function isPinterestLink(link) {
  const url = parseWebUrl(link);
  return url && (url.hostname === 'pin.it' || (/(^|\.)pinterest\.(com|co\.kr|co\.uk|ca|de|fr)$/.test(url.hostname) && url.pathname.startsWith('/pin/')));
}

function pinterestPreviewKey(link) {
  const url = parseWebUrl(link);
  if (!url || url.username || url.password || url.port || link.length > 2048) return '';
  if (url.hostname === 'pin.it') {
    const code = url.pathname.match(/^\/([A-Za-z0-9]{1,32})\/?$/)?.[1];
    return code ? 'short:' + code : '';
  }
  if (!/^(?:(?:www\.)?pinterest\.(?:com|co\.kr|co\.uk|ca|de|fr)|(?:kr|uk)\.pinterest\.com)$/.test(url.hostname)) return '';
  const id = url.pathname.match(/^\/pin\/(?:[^/]+--)?([0-9]{1,30})(?:\/sent)?\/?$/)?.[1];
  return id ? 'pin:' + id : '';
}

function pinterestTitle(link, preview) {
  return isPinterestLink(link) && typeof preview?.title === 'string' ? preview.title.trim().slice(0, 100) : '';
}

function scrapPreviewTitle(link, preview) {
  const project = behanceProjectInfo(link);
  return project ? preview?.title?.slice(0, 100) || project.title : pinterestTitle(link, preview);
}

function withBehanceCredit(note, credit) {
  if (!credit || note.split('\n').includes(credit)) return note;
  const updated = note ? note + '\n' + credit : credit;
  return updated.length <= byId('scrap-note').maxLength ? updated : note;
}

function scrapbookImageLink(image, pageUrl) {
  const url = parseWebUrl(pageUrl);
  if (!url) return image;
  const link = element('a', 'scrap-image-link');
  link.href = url.href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.setAttribute('aria-label', tr('Open original link in a new window'));
  link.append(image);
  link.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    window.open(link.href, '_blank', 'popup,width=900,height=760,noopener,noreferrer');
    event.preventDefault();
  });
  return link;
}

function originalScrapLink(url) {
  const link = element('a', 'scrap-gallery-link', tr('Open original ↗'));
  link.href = url.href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

function behanceProjectFrame(src) {
  const frame = element('iframe', 'behance-preview');
  frame.src = src;
  frame.title = tr('Behance project preview');
  frame.loading = 'lazy';
  frame.referrerPolicy = 'no-referrer';
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
  return frame;
}

function previewCard(preview, pin = false, pageUrl = '') {
  const card = element('div', pin ? 'preview-card pin-preview' : 'preview-card');
  const src = safeImageSource(preview.image);
  if (src) {
    const image = galleryImage(src);
    const thumbnail = scrapbookImageLink(image, pageUrl);
    image.onerror = () => thumbnail.remove();
    card.append(thumbnail);
  }
  if (!pin && preview.title) card.append(element('strong', '', preview.title));
  if (preview.description && (!pin || !src)) card.append(element('p', '', preview.description));
  return card;
}

function showDraft(...content) {
  const container = byId('link-preview');
  container.replaceChildren(...content);
  container.hidden = !content.length;
}

function showDraftHint(message) {
  showDraft(...(message ? [element('p', 'hint', message)] : []));
}

function showBehanceDraft(link) {
  const embed = behanceProjectEmbedUrl(link);
  if (!embed) return false;
  showDraft(behanceProjectFrame(embed), originalScrapLink(parseWebUrl(link)));
  return true;
}

function previewSetupHint(url) {
  if (!parseWebUrl(url)) return '';
  if (window.location?.protocol === 'file:') {
    return tr('Open the planner through its local server for automatic previews. You can still save the link or add an image.');
  }
  if (previewMode === 'off') return tr('Automatic previews are off in this browser-only edition. You can still save the link or add an image.');
  if (previewMode !== 'pinterest') return '';
  if (!pinterestPreviewKey(url)) return tr('The hosted planner can preview public Pinterest pins. You can still save this link.');
  if (!plannerCloud?.state().signedIn) return tr('Sign in to load Pinterest previews. You can still save this link or add an image.');
  return '';
}

function showDraftPreview(preview) {
  const status = element('p', 'hint', preview.image ? tr('Preview available.') : tr('Text preview available. No thumbnail provided.'));
  const card = previewCard(preview, isPinterestLink(byId('scrap-link').value.trim()));
  card.querySelector('img')?.addEventListener('error', () => {
    status.textContent = tr('The thumbnail could not load. You can add an image manually.');
  });
  showDraft(status, card);
}

function cancelPreview() {
  clearTimeout(previewTimer);
  previewCheck++;
  previewRequest?.controller.abort();
  previewRequest = null;
}

const pinterestPreviewMessages = {
  sign_in: 'Sign in to load Pinterest previews. You can still save this link or add an image.',
  invalid_pin: 'The hosted planner can preview public Pinterest pins. You can still save this link.',
  cooldown: 'Too many Pinterest previews. Try again in a few minutes or save the link now.',
  daily_limit: 'Today’s Pinterest preview limit was reached. You can still save this link or add an image.',
  pending: 'This pin is already being checked. You can still save the link.',
  missing: 'No preview found. You can still save this link.',
  disabled: 'Pinterest previews are temporarily paused. You can still save this link.',
  capacity: 'Pinterest previews are temporarily paused. You can still save this link.',
  cloud_paused: cloudPauseMessage,
};

// Reuse a preview already in flight when the user saves a scrap before the automatic lookup finishes.
async function loadPreview(url) {
  const project = behanceProjectInfo(url);
  const hosted = !project && previewMode === 'pinterest';
  const key = project ? 'behance:' + project.id : hosted ? pinterestPreviewKey(url) : url;
  const cached = previewCache.get(key);
  if (cached && cached.expires > Date.now()) return cached.preview;
  if (previewRequest?.key === key) return previewRequest.result;
  if (hosted && hostedPreviewCooldown?.expires > Date.now()) {
    throw new Error(tr(pinterestPreviewMessages[hostedPreviewCooldown.reason]));
  }
  if (hosted && lastHostedPreviewError?.key === key && lastHostedPreviewError.expires > Date.now()) {
    throw new Error(tr(lastHostedPreviewError.message));
  }
  const hint = !project && previewSetupHint(url);
  if (hint) throw new Error(hint);
  const controller = new AbortController();
  const request = { key, controller };
  const timeout = setTimeout(() => controller.abort(), project ? 2500 : 8000);
  const pending = project ? fetchBehanceMetadata(project, controller.signal) : fetchLinkPreview(url, key, controller.signal);
  request.result = pending.then((preview) => {
    if (previewCache.size >= 128) previewCache.delete(previewCache.keys().next().value);
    previewCache.set(key, { preview, expires: Date.now() + 60 * 60 * 1000 });
    return preview;
  }).finally(() => {
    clearTimeout(timeout);
    if (previewRequest === request) previewRequest = null;
  });
  previewRequest = request;
  return request.result;
}

async function fetchBehanceMetadata(project, signal) {
  const local = previewMode === 'local' && window.location?.protocol !== 'file:';
  const endpoint = local ? '/api/preview?' + new URLSearchParams({ url: project.url })
    : 'https://www.behance.net/services/oembed?' + new URLSearchParams({ url: project.url, format: 'json' });
  const response = await fetch(endpoint, { signal, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
  if (!response.ok) throw new Error('Behance metadata is unavailable.');
  const details = await response.json();
  const text = (value, limit) => typeof value === 'string'
    ? value.replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, limit) : '';
  return {
    title: text(details?.title, 100),
    author: text(local ? details?.author : details?.author_name, 200),
  };
}

async function fetchLinkPreview(url, key, signal) {
  const hosted = previewMode === 'pinterest';
  try {
    const response = hosted ? await plannerCloud.pinterestPreview(url, signal)
      : await fetch('/api/preview?' + new URLSearchParams({ url }), { signal });
    const payload = await response.json().catch(() => null);
    if (!response.ok || !payload) {
      const fallback = 'Could not check the preview. You can still save this link.';
      if (!hosted) throw new Error(tr(typeof payload?.error === 'string' ? payload.error : fallback));
      const reason = response.status === 401 ? 'sign_in' : response.status === 402 ? 'cloud_paused'
        : response.status === 429 && !['daily_limit', 'cooldown', 'cloud_paused'].includes(payload?.error)
          ? 'capacity' : payload?.error;
      const message = (Object.hasOwn(pinterestPreviewMessages, reason) && pinterestPreviewMessages[reason]) || fallback;
      if (['daily_limit', 'cooldown', 'capacity', 'disabled'].includes(reason)) {
        const expires = usageRetryAt(response, reason === 'disabled' ? 300 : 60);
        hostedPreviewCooldown = { reason, expires };
        showServicePause('preview', expires);
      }
      if (reason !== 'sign_in') lastHostedPreviewError = { key, message, expires: Date.now() + 15000 };
      throw new Error(tr(message));
    }
    const preview = {
      title: typeof payload.title === 'string' ? payload.title.slice(0, 200) : '',
      description: typeof payload.description === 'string' ? payload.description.slice(0, 350) : '',
      image: parseWebUrl(payload.image)?.href || '',
    };
    if (!preview.title && !preview.description && !preview.image) throw new Error(tr('No preview found. You can still save this link.'));
    return preview;
  } catch (error) {
    if (error instanceof TypeError) {
      const message = 'Could not reach the preview server. You can still save this link.';
      if (hosted) lastHostedPreviewError = { key, message, expires: Date.now() + 15000 };
      throw new Error(tr(message));
    }
    throw error;
  }
}

byId('scrap-link').addEventListener('input', () => {
  cancelPreview();
  draftPreview = undefined;
  const titleInput = byId('scrap-title');
  if (suggestedTitle && titleInput.value === suggestedTitle) titleInput.value = '';
  suggestedTitle = '';
  const noteInput = byId('scrap-note');
  if (suggestedCredit) {
    const lines = noteInput.value.split('\n');
    const index = lines.lastIndexOf(suggestedCredit);
    if (index !== -1) {
      lines.splice(index, 1);
      noteInput.value = lines.join('\n');
    }
  }
  suggestedCredit = '';
  const url = byId('scrap-link').value.trim();
  const behance = showBehanceDraft(url);
  const hint = !behance && previewSetupHint(url);
  if (hint || !parseWebUrl(url)) {
    showDraftHint(hint);
    return;
  }
  if (behance) {
    if (!titleInput.value.trim()) titleInput.value = suggestedTitle = scrapPreviewTitle(url);
  } else showDraftHint(tr('Loading preview…'));
  const check = previewCheck;
  previewTimer = setTimeout(async () => {
    const isCurrent = () => check === previewCheck && byId('scrap-dialog').open && byId('scrap-link').value.trim() === url;
    try {
      const preview = await loadPreview(url);
      if (isCurrent()) {
        draftPreview = preview;
        if (!titleInput.value.trim() || (behance && titleInput.value === suggestedTitle)) {
          suggestedTitle = scrapPreviewTitle(url, preview);
          titleInput.value = suggestedTitle;
        }
        if (behance) {
          const credit = preview.author ? tr('By {name}', { name: preview.author }) : '';
          const updatedNote = withBehanceCredit(noteInput.value, credit);
          if (updatedNote !== noteInput.value) {
            noteInput.value = updatedNote;
            suggestedCredit = credit;
          }
        } else showDraftPreview(preview);
      }
    } catch (error) {
      if (!isCurrent()) return;
      if (behance) draftPreview = {};
      else showDraftHint(error.name === 'AbortError' ? tr('The preview request timed out. You can still save this link.') : error.message);
    }
  }, 350);
});
byId('scrap-dialog').addEventListener('close', cancelPreview);

const number = (value) => String(value).padStart(2, '0');
// Calendar dates follow the device's local day so they stay stable around UTC midnight.
const keyFor = (date) => [date.getFullYear(), number(date.getMonth() + 1), number(date.getDate())].join('-');
const plannerDisplayName = () => data.settings.name === defaultSettings.name ? tr(defaultSettings.name) : data.settings.name;
const boardDisplayName = (board) => board.id === defaultBoard.id && board.name === defaultBoard.name ? tr(board.name) : board.name;
const dateLabel = (key, options) => new Date(key + 'T12:00:00').toLocaleDateString(plannerLocale(), options);
const shortDate = (key) => dateLabel(key, { month: 'short', day: 'numeric' });

function element(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}

function announce(message) {
  byId('status').textContent = message;
  clearTimeout(statusTimeout);
  statusTimeout = setTimeout(() => { byId('status').textContent = ''; }, 3500);
}

function cloudStoragePaused() {
  return plannerCloud?.state().ready && accountUsageRetryAt > Date.now();
}

function plannerSaveError(message) {
  return tr(cloudStoragePaused() ? cloudPauseMessage : message);
}

// Route edits to the active account or the guest copy. A successful return means the UI can render the edit.
// Account writes finish asynchronously and the account window reports whether they reached Supabase.
function save(next, message = '') {
  next = { ...next, deletedPostits: recentDeletedPostits(next.deletedPostits) };
  if (plannerCloud?.state().ready) {
    if (cloudStoragePaused()) {
      announce(tr(cloudPauseMessage));
      return false;
    }
    if (new Blob([JSON.stringify(next)]).size > plannerCloudLimit) {
      announce(tr('Your account planner is full. Remove a few large images before saving.'));
      return false;
    }
    if (!plannerCloud.save(next)) {
      announce(tr('Wait for your account planner to finish loading, then try again.'));
      return false;
    }
  } else {
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      announce(tr('Could not save to this browser. Try a smaller image or free up browser storage.'));
      return false;
    }
    browserPlanner = next;
  }
  data = next;
  render();
  if (message) announce(message);
  return true;
}

function changeTask(id, changes, message) {
  return save({ ...data, tasks: data.tasks.map((task) => task.id === id ? { ...task, ...changes } : task) }, message);
}

function addTask(input, date) {
  const title = input.value.trim();
  if (!title) return;
  const task = { id: crypto.randomUUID(), title, date, done: false };
  if (save({ ...data, tasks: [...data.tasks, task] })) input.value = '';
}

function eventsFor(date) {
  return data.events.filter((event) => {
    if (event.date === date) return true;
    if (!event.endDate || date < event.date || date > event.endDate) return false;
    return date !== event.endDate || event.end !== '00:00';
  }).sort((a, b) => (a.date === date ? a.start : '').localeCompare(b.date === date ? b.start : ''));
}

function displayTime(time) {
  const [hours, minutes] = time.split(':').map(Number);
  const date = new Date(2000, 0, 1, hours, minutes);
  if (Number.isNaN(date.getTime())) return '';
  const format = new Intl.DateTimeFormat(plannerLocale(), { hour: 'numeric', minute: '2-digit' });
  if (plannerLanguage !== 'ko') return format.format(date);
  return format.formatToParts(date).map(({ type, value }) => type === 'dayPeriod' ? tr(hours < 12 ? 'AM' : 'PM') : value).join('');
}

function eventTime(event, date) {
  if (!event.start) return tr('All day');
  if (date !== event.date) return date === event.endDate && event.end ? tr('Until {time}', { time: displayTime(event.end) }) : tr('Continues');
  const start = displayTime(event.start);
  if (event.endDate && event.endDate !== event.date) return tr('From {time}', { time: start });
  return event.end ? start + ' – ' + displayTime(event.end) : start;
}

function openEvent(date, event) {
  activeEvent = event?.id || '';
  byId('event-heading').textContent = event ? tr('Edit event') : tr('Add event');
  byId('event-title').value = event?.title || '';
  byId('event-date').value = event?.date || date;
  byId('event-end-date').value = event?.endDate && event.endDate !== event.date ? event.endDate : '';
  byId('event-start').value = event?.start || '';
  byId('event-end').value = event?.end || '';
  eventTagEditor.set(event?.tags);
  byId('event-error').textContent = '';
  byId('delete-event').hidden = !event;
  byId('event-dialog').showModal();
}

function lastCalendarDay(event) {
  if (!event.endDate || event.endDate <= event.date) return event.date;
  if (event.end !== '00:00') return event.endDate;
  const day = new Date(event.endDate + 'T12:00:00');
  day.setDate(day.getDate() - 1);
  return keyFor(day);
}

// Each week reuses the first free lane for nonoverlapping spans. Day cells reserve only the lanes they need.
function appendWeekBars(fragment, week, row) {
  const laneEnds = [];
  const columnLanes = [];
  const spans = [...week.spans.values()].sort((a, b) => a.first - b.first || b.last - a.last);
  for (const { event, first, last, firstDate, lastDate } of spans) {
    let lane = laneEnds.findIndex((end) => end < first);
    if (lane < 0) lane = laneEnds.length;
    laneEnds[lane] = last;
    for (let column = first; column <= last; column++) {
      columnLanes[column] = Math.max(columnLanes[column] || 0, lane + 1);
    }
    const bar = element('button', 'calendar-span', event.title);
    bar.style.gridRow = String(row);
    bar.style.gridColumn = first + ' / ' + (last + 1);
    bar.style.setProperty('--lane', String(lane));
    if (event.date < firstDate) bar.classList.add('from-previous');
    if (lastCalendarDay(event) > lastDate) bar.classList.add('into-next');
    applyTagColor(bar, data.tagColors[event.tags?.[0]]);
    bar.title = event.title + ' · ' + shortDate(event.date) + ' – ' + shortDate(lastCalendarDay(event));
    bar.setAttribute('aria-label', bar.title);
    bar.onclick = () => openEvent(event.date, event);
    fragment.append(bar);
  }
  week.cells.forEach(({ cell, tasks, events }, column) => {
    const lanes = columnLanes[column] || 0;
    if (lanes) cell.style.setProperty('--span-lanes', String(lanes));
    appendDayItems(cell, tasks, events, lanes);
  });
}

function appendDayItems(cell, tasks, events, lanes) {
  const availableRows = Math.max(1, 4 - lanes);
  const total = tasks.length + events.length;
  const itemRows = total > availableRows ? availableRows - 1 : availableRows;
  const eventRows = tasks.length ? Math.max(0, itemRows - 1) : itemRows;
  const eventChips = events.slice(0, eventRows).map((event) => {
    const chip = element('span', 'chip event-chip', (event.start ? displayTime(event.start) + ' ' : '') + event.title);
    applyPrimaryTagColor(chip, event);
    return chip;
  });
  const taskChips = tasks.slice(0, itemRows - eventChips.length).map((task) => {
    const chip = element('span', task.done ? 'chip done' : 'chip', task.title);
    applyPrimaryTagColor(chip, task);
    return chip;
  });
  cell.append(...eventChips, ...taskChips);
  const remaining = total - taskChips.length - eventChips.length;
  if (remaining) cell.append(element('span', 'more', '+' + remaining + ' more'));
}

function renderCalendar() {
  const year = month.getFullYear();
  const index = month.getMonth();
  const start = new Date(year, index, 1).getDay();
  const length = new Date(year, index + 1, 0).getDate();
  const today = keyFor(new Date());
  byId('month-title').textContent = month.toLocaleDateString(plannerLocale(), { month: 'long', year: 'numeric' });
  const cells = document.createDocumentFragment();
  const weeks = [];
  for (let i = 0; i < Math.ceil((start + length) / 7) * 7; i++) {
    const day = i - start + 1;
    const row = Math.floor(i / 7) + 1;
    const column = i % 7 + 1;
    if (column === 1) weeks.push({ spans: new Map(), cells: [] });
    const week = weeks[row - 1];
    if (day < 1 || day > length) {
      const blank = element('div', 'day blank');
      blank.style.gridRow = String(row);
      blank.style.gridColumn = String(column);
      cells.append(blank);
      continue;
    }
    const date = keyFor(new Date(year, index, day));
    const tasks = data.filters.tasks ? data.tasks.filter((task) => task.date === date && matchesTagFilter(task)) : [];
    const events = data.filters.events ? eventsFor(date).filter(matchesTagFilter) : [];
    const cell = element('button', date === today ? 'day current' : 'day');
    cell.style.gridRow = String(row);
    cell.style.gridColumn = String(column);
    const singleDayEvents = [];
    for (const event of events) {
      if (lastCalendarDay(event) === event.date) {
        singleDayEvents.push(event);
      } else {
        const span = week.spans.get(event.id) || { event, first: column, firstDate: date };
        span.last = column;
        span.lastDate = date;
        week.spans.set(event.id, span);
      }
    }
    week.cells[column] = { cell, tasks, events: singleDayEvents };
    cell.setAttribute('aria-label', tr('{date}, {tasks} tasks, {events} events', { date: dateLabel(date, { dateStyle: 'full' }), tasks: tasks.length, events: events.length }));
    if (date === today) cell.setAttribute('aria-current', 'date');
    cell.append(element('span', 'number', day));
    cell.addEventListener('click', () => {
      activeDay = date;
      byId('day-title').textContent = dateLabel(date, { weekday: 'long', month: 'long', day: 'numeric' });
      byId('day-input').value = '';
      renderDay();
      byId('day-dialog').showModal();
    });
    cell.addEventListener('dragover', (event) => {
      if (!draggedTask) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      cell.classList.add('drop');
    });
    cell.addEventListener('dragleave', (event) => {
      if (!cell.contains(event.relatedTarget)) cell.classList.remove('drop');
    });
    cell.addEventListener('drop', (event) => {
      event.preventDefault();
      cell.classList.remove('drop');
      if (draggedTask) changeTask(draggedTask, { date }, tr('Scheduled for {date}.', { date: shortDate(date) }));
      draggedTask = '';
      byId('days').classList.remove('dragging-task');
    });
    cells.append(cell);
  }
  weeks.forEach((week, i) => appendWeekBars(cells, week, i + 1));
  byId('days').replaceChildren(cells);
}

function themeColorKey(color) {
  return typeof color === 'string' ? /^theme:(graphite|midnight|forest|plum|rose|soft-rose)$/.exec(color)?.[1] : undefined;
}

function normalizeHexColor(value) {
  const hex = typeof value === 'string' ? value.trim().toLowerCase().replace(/^#/, '') : '';
  if (/^[0-9a-f]{6}$/.test(hex)) return '#' + hex;
  if (/^[0-9a-f]{3}$/.test(hex)) return '#' + [...hex].map((digit) => digit + digit).join('');
  return '';
}

function applyTagColor(node, color, property = '--tag-color') {
  const theme = themeColorKey(color);
  const value = theme ? 'var(--palette-' + theme + ')' : normalizeHexColor(color);
  if (!value) return false;
  node.style.setProperty(property, value);
  return true;
}

function boardInk(color) {
  if (themeColorKey(color)) return 'var(--palette-ink)';
  const hex = normalizeHexColor(color);
  const channels = [1, 3, 5].map((offset) => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  return luminance > 0.179 ? '#000' : '#fff';
}

function applyPrimaryTagColor(node, item) {
  if (applyTagColor(node, data.tagColors[item.tags?.[0]], '--primary-tag-color')) {
    node.classList.add('has-primary-tag-color');
  }
}

function createTagEditor(listId, inputId, optionsId, addId, toggleId) {
  const input = byId(inputId);
  const picker = input.closest('.tag-picker');
  const menu = byId(optionsId);
  let tags = [];
  let matches = [];
  let activeOption = -1;

  function closeMenu() {
    menu.hidden = true;
    activeOption = -1;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }

  function showMenu() {
    const query = input.value.trim().toLowerCase();
    matches = data.taskTags.filter((tag) => !tags.includes(tag) && tag.toLowerCase().includes(query));
    closeMenu();
    menu.replaceChildren(...matches.map((tag, index) => {
      const option = element('button', 'tag-picker-option');
      option.type = 'button';
      option.tabIndex = -1;
      option.id = optionsId + '-' + index;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false');
      const dot = element('span', 'tag-dot');
      dot.setAttribute('aria-hidden', 'true');
      applyTagColor(dot, data.tagColors[tag]);
      option.append(dot, element('span', '', tag));
      option.onclick = () => {
        input.focus();
        addTag(tag);
      };
      return option;
    }));
    if (matches.length) {
      menu.hidden = false;
      input.setAttribute('aria-expanded', 'true');
    }
  }

  function highlightOption(index) {
    menu.children[activeOption]?.setAttribute('aria-selected', 'false');
    activeOption = index;
    const option = menu.children[index];
    option.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', option.id);
    option.scrollIntoView({ block: 'nearest' });
  }

  function renderEditor() {
    byId(listId).replaceChildren(...tags.map((tag) => {
      const remove = element('button', 'task-tag remove-tag', tag + ' ×');
      applyTagColor(remove, data.tagColors[tag]);
      remove.type = 'button';
      remove.setAttribute('aria-label', tr('Remove tag {name}', { name: tag }));
      remove.onclick = () => {
        tags = tags.filter((item) => item !== tag);
        input.focus();
        renderEditor();
        showMenu();
      };
      return remove;
    }));
  }

  function addTag(value = input.value) {
    const name = value.trim().replace(/\s+/g, ' ');
    if (name) {
      const tag = data.taskTags.find((item) => item.toLowerCase() === name.toLowerCase()) || name;
      if (!tags.some((item) => item.toLowerCase() === tag.toLowerCase())) tags.push(tag);
      input.value = '';
      renderEditor();
    }
    closeMenu();
  }
  byId(addId).onclick = () => {
    input.focus();
    addTag();
  };
  byId(toggleId).onclick = () => {
    const wasOpen = !menu.hidden;
    input.focus();
    if (wasOpen) closeMenu();
    else showMenu();
  };
  picker.addEventListener('focusout', (event) => {
    if (!picker.contains(event.relatedTarget)) closeMenu();
  });
  menu.addEventListener('mousedown', (event) => event.preventDefault());
  input.addEventListener('focus', showMenu);
  input.addEventListener('input', showMenu);
  input.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (menu.hidden) showMenu();
      if (!matches.length) return;
      event.preventDefault();
      const next = activeOption < 0 ? (event.key === 'ArrowDown' ? 0 : matches.length - 1)
        : Math.max(0, Math.min(matches.length - 1, activeOption + (event.key === 'ArrowDown' ? 1 : -1)));
      highlightOption(next);
    } else if (event.key === 'Escape' && !menu.hidden) {
      event.preventDefault();
      event.stopPropagation();
      closeMenu();
    } else if (event.key === 'Enter' && (activeOption >= 0 || input.value.trim())) {
      event.preventDefault();
      addTag(matches[activeOption] ?? input.value);
    }
  });
  return {
    set(value = []) {
      tags = [...value];
      input.value = '';
      renderEditor();
      closeMenu();
    },
    read() {
      addTag();
      return tags;
    },
  };
}

const taskTagEditor = createTagEditor('edit-tags', 'tag-name', 'known-tags', 'add-tag', 'toggle-task-tags');
const eventTagEditor = createTagEditor('event-edit-tags', 'event-tag-name', 'event-known-tags', 'add-event-tag', 'toggle-event-tags');

function openTask(task, focusTags = false) {
  activeTask = task.id;
  byId('edit-title').value = task.title;
  byId('edit-date').value = task.date;
  taskTagEditor.set(task.tags);
  byId('task-dialog').showModal();
  if (focusTags) byId('tag-name').focus();
}

function taskRow(task, showDate, draggable = showDate) {
  const row = element('div', 'task');
  applyPrimaryTagColor(row, task);
  const checkbox = element('input');
  checkbox.type = 'checkbox';
  checkbox.checked = task.done;
  checkbox.setAttribute('aria-label', tr(task.done ? 'Mark {name} incomplete' : 'Mark {name} complete', { name: task.title }));
  checkbox.addEventListener('change', () => {
    if (!changeTask(task.id, { done: checkbox.checked })) checkbox.checked = task.done;
  });
  const title = element('button', task.done ? 'task-name done' : 'task-name', task.title);
  if (showDate && task.date) title.append(element('span', 'task-date', shortDate(task.date)));
  title.addEventListener('click', () => openTask(task));
  const shortcut = element('button', 'tag-shortcut', tr('+ Tag'));
  shortcut.setAttribute('aria-label', tr('Add a tag to {name}', { name: task.title }));
  shortcut.onclick = () => openTask(task, true);
  row.append(checkbox, title, shortcut);
  if (task.tags?.length) {
    const tags = element('div', 'task-tags');
    tags.append(...task.tags.map((tag) => {
      const chip = element('span', 'task-tag', tag);
      applyTagColor(chip, data.tagColors[tag]);
      return chip;
    }));
    row.append(tags);
  }
  if (draggable) {
    row.draggable = true;
    row.addEventListener('dragstart', (event) => {
      draggedTask = task.id;
      byId('days').classList.add('dragging-task');
      event.dataTransfer.setData('text/plain', task.id);
      event.dataTransfer.effectAllowed = 'move';
    });
    row.addEventListener('dragend', () => {
      draggedTask = '';
      byId('days').classList.remove('dragging-task');
      document.querySelectorAll('.drop').forEach((cell) => cell.classList.remove('drop'));
    });
  }
  return row;
}

function matchesTagFilter(item) {
  if (!item.tags?.length) return data.filters.untagged;
  return item.tags.some((tag) => !data.filters.hiddenTags.includes(tag));
}

function renderTagFilter() {
  for (const type of ['tasks', 'events']) byId('show-' + type).checked = data.filters[type];
  const options = byId('tag-filter-options');
  const tags = [...data.taskTags, ''];
  const rows = tags.map((tag, index) => {
    const label = element('label', 'tag-filter-option');
    const checkbox = element('input');
    checkbox.type = 'checkbox';
    const visible = tag ? !data.filters.hiddenTags.includes(tag) : data.filters.untagged;
    checkbox.checked = visible;
    checkbox.onchange = () => {
      const filters = { ...data.filters };
      if (tag) {
        filters.hiddenTags = checkbox.checked
          ? filters.hiddenTags.filter((hidden) => hidden !== tag) : [...filters.hiddenTags, tag];
      } else {
        filters.untagged = checkbox.checked;
      }
      if (save({ ...data, filters })) options.children[index]?.firstElementChild?.focus();
      else checkbox.checked = visible;
    };
    label.append(checkbox);
    const dot = element('span', tag ? 'tag-dot' : 'tag-dot untagged-dot');
    dot.setAttribute('aria-hidden', 'true');
    if (tag) applyTagColor(dot, data.tagColors[tag]);
    label.append(dot);
    label.append(element('span', '', tag || tr('Untagged')));
    return label;
  });
  options.replaceChildren(...rows);
  const hidden = data.taskTags.filter((tag) => data.filters.hiddenTags.includes(tag)).length + Number(!data.filters.untagged);
  byId('tag-filter-status').textContent = hidden ? tr('{count} hidden', { count: hidden }) : '';
}

byId('reset-tag-filter').onclick = () => {
  const filters = { ...data.filters, hiddenTags: [], untagged: true };
  save({ ...data, filters });
};

const completedTasks = byId('completed-tasks');

function sidebarMonthTasks() {
  const prefix = keyFor(month).slice(0, 7) + '-';
  return data.tasks.filter(({ date }) => !date || (typeof date === 'string' && date.startsWith(prefix)));
}

function renderCompletedTasks(tasks = sidebarMonthTasks().filter((task) => task.done && matchesTagFilter(task))) {
  completedTasks.hidden = !tasks.length;
  if (!tasks.length) completedTasks.open = false;
  byId('completed-task-count').textContent = tasks.length;
  byId('completed-task-list').replaceChildren(...(completedTasks.open ? tasks.map((task) => taskRow(task, true)) : []));
}

completedTasks.addEventListener('toggle', () => renderCompletedTasks());

function renderTasks() {
  const monthTasks = sidebarMonthTasks();
  const visible = monthTasks.filter(matchesTagFilter);
  const active = visible.filter((task) => !task.done);
  const unscheduled = active.filter((task) => !task.date);
  const scheduled = active.filter((task) => task.date).sort((a, b) => a.date.localeCompare(b.date));
  byId('task-count').textContent = active.length;
  byId('scheduled-tasks').hidden = !scheduled.length;
  byId('scheduled-task-count').textContent = scheduled.length;
  byId('scheduled-task-list').replaceChildren(...scheduled.map((task) => taskRow(task, true)));
  renderCompletedTasks(visible.filter((task) => task.done));
  const unscheduledList = byId('unscheduled-task-list');
  if (!active.length) {
    const message = monthTasks.some((task) => !task.done) ? tr('No matching open tasks.') : tr('No open tasks.');
    unscheduledList.replaceChildren(element('p', 'empty', message));
    return;
  }
  unscheduledList.replaceChildren(...(unscheduled.length
    ? [element('h3', 'group', tr('Unscheduled')), ...unscheduled.map((task) => taskRow(task, true))] : []));
}

function scrapLabel(scrap) {
  return scrap.title || scrap.preview?.title || scrapPreviewTitle(scrap.link) || scrap.note?.slice(0, 60) || scrap.link || tr('Image scrap');
}

function lastScrapSave(scrap) {
  return scrap.updatedOn || scrap.createdOn;
}

function renderDayScraps() {
  const rows = data.scraps.filter((scrap) => lastScrapSave(scrap) === activeDay).map((scrap) => {
    const row = element('button', 'event-row', scrapLabel(scrap));
    row.onclick = () => {
      activeBoard = scrap.boardId;
      showingBoardOverview = false;
      byId('day-dialog').close();
      view('board');
      renderScraps();
      const card = byId('scraps').querySelector('[data-scrap-id="' + CSS.escape(scrap.id) + '"]');
      card?.querySelector('button')?.focus({ preventScroll: true });
      card?.scrollIntoView({ block: 'nearest' });
    };
    return row;
  });
  byId('day-scraps').replaceChildren(...(rows.length ? rows : [element('p', 'empty', tr('No scraps were last saved on this date.'))]));
}

function eventRow(event, date, showDate = false) {
  const row = element('button', 'event-row');
  applyPrimaryTagColor(row, event);
  const time = eventTime(event, date);
  row.append(element('span', 'task-date', showDate ? shortDate(date) + ' · ' + time : time),
    element('span', '', event.title));
  for (const tag of event.tags || []) {
    const chip = element('span', 'task-tag', tag);
    applyTagColor(chip, data.tagColors[tag]);
    row.append(chip);
  }
  row.onclick = () => openEvent(date, event);
  return row;
}

function renderDay() {
  renderDayScraps();
  const events = eventsFor(activeDay).filter(matchesTagFilter).map((event) => eventRow(event, activeDay));
  byId('day-events').replaceChildren(...(events.length ? events : [element('p', 'empty', tr('No events scheduled.'))]));
  const tasks = data.tasks.filter((task) => task.date === activeDay && matchesTagFilter(task));
  byId('day-tasks').replaceChildren(...(tasks.length ? tasks.map((task) => taskRow(task, false)) : [element('p', 'empty', tr('No tasks scheduled.'))]));
}

function openBoardEditor(board) {
  editingBoard = board?.id || '';
  byId('board-heading').textContent = board ? tr('Rename board') : tr('New board');
  byId('board-name').value = board?.name || '';
  byId('board-error').textContent = '';
  byId('board-dialog').showModal();
}

function openScrap(scrap) {
  scrapSession++;
  activeScrap = scrap?.id || '';
  byId('scrap-form').reset();
  scrapImageRemoved = false;
  updateScrapImageControls(scrap);
  const select = byId('scrap-board');
  select.replaceChildren(...data.boards.map((board) => {
    const option = element('option', '', boardDisplayName(board));
    option.value = board.id;
    return option;
  }));
  select.value = scrap?.boardId || activeBoard;
  const legacyTitle = !scrap?.title ? scrapPreviewTitle(scrap?.link, scrap?.preview) : '';
  suggestedTitle = scrap?.titleFromPreview ? scrap.title : legacyTitle;
  suggestedCredit = '';
  byId('scrap-title').value = scrap?.title || legacyTitle;
  byId('scrap-note').value = scrap?.note || '';
  byId('scrap-link').value = scrap?.link || '';
  draftPreview = scrap?.preview;
  if (!showBehanceDraft(scrap?.link)) {
    if (draftPreview) showDraftPreview(draftPreview);
    else showDraftHint(previewSetupHint(scrap?.link));
  }
  byId('scrap-heading').textContent = scrap ? tr('Edit scrap') : tr('Add scrap');
  byId('scrap-error').textContent = '';
  byId('delete-scrap').hidden = !scrap;
  scrapBaseline = scrapFields();
  byId('scrap-dialog').showModal();
}

function updateScrapImageControls(scrap) {
  byId('remove-scrap-image').hidden = !byId('scrap-image').files.length && (!scrap?.image || scrapImageRemoved);
  byId('scrap-image-hint').textContent = scrapImageRemoved && !byId('scrap-image').files.length
    ? tr('Image will be removed when you save.')
    : tr('Up to 20 MB. Large images are resized for storage.');
}

const boardMenu = byId('board-actions');
const boardCreate = byId('board-create');
const createToggle = byId('board-create-toggle');
const createActions = byId('board-create-actions');

function closeCreateMenu(restoreFocus = false) {
  createActions.hidden = true;
  createToggle.setAttribute('aria-expanded', 'false');
  if (restoreFocus) createToggle.focus();
}

for (const button of createActions.querySelectorAll('button')) {
  button.addEventListener('pointermove', (event) => {
    if (event.pointerType !== 'mouse') return;
    const origin = createActions.getBoundingClientRect();
    const halfWidth = button.offsetWidth / 2;
    const halfHeight = button.offsetHeight / 2;
    const x = Math.max(-1, Math.min(1, (event.clientX - origin.left - button.offsetLeft - halfWidth) / halfWidth));
    const y = Math.max(-1, Math.min(1, (event.clientY - origin.top - button.offsetTop - halfHeight) / halfHeight));
    const corners = [x + y, -x + y, -x - y, x - y].map((offset) => (50 + offset * 7) + '%');
    button.style.setProperty('--pull-x', x * 6 + 'px');
    button.style.setProperty('--pull-y', y * 6 + 'px');
    button.style.setProperty('--pull-shape', corners.join(' '));
  });
  button.addEventListener('pointerleave', () => {
    for (const property of ['--pull-x', '--pull-y', '--pull-shape']) button.style.removeProperty(property);
  });
}

createToggle.onclick = () => {
  if (!createActions.hidden) {
    closeCreateMenu();
    return;
  }
  closeBoardMenu();
  createActions.hidden = false;
  createToggle.setAttribute('aria-expanded', 'true');
};
let boardMenuTrigger;
let draggedBoardId = '';

function closeBoardMenu(restoreFocus = false) {
  boardMenu.hidden = true;
  boardMenuTrigger?.setAttribute('aria-expanded', 'false');
  if (restoreFocus) boardMenuTrigger?.focus();
}

function moveBoard(from, to) {
  if (from < 0 || to < 0 || to >= data.boards.length || from === to) return false;
  const boards = [...data.boards];
  const [board] = boards.splice(from, 1);
  boards.splice(to, 0, board);
  return save({ ...data, boards }, tr('{name} moved to position {position}.', { name: boardDisplayName(board), position: to + 1 }));
}

function enableBoardDrag(button, board, index, boardList) {
  button.draggable = true;
  const clearDropMarker = () => button.classList.remove('drop-before', 'drop-after');
  const dropsAfter = (event) => {
    const bounds = button.getBoundingClientRect();
    return event.clientX > bounds.left + bounds.width / 2;
  };
  button.addEventListener('dragstart', (event) => {
    closeBoardMenu();
    draggedBoardId = board.id;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', board.id);
  });
  button.addEventListener('dragover', (event) => {
    if (!draggedBoardId || draggedBoardId === board.id) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const after = dropsAfter(event);
    button.classList.toggle('drop-before', !after);
    button.classList.toggle('drop-after', after);
  });
  button.addEventListener('dragleave', clearDropMarker);
  button.addEventListener('drop', (event) => {
    if (!draggedBoardId) return;
    event.preventDefault();
    clearDropMarker();
    const from = data.boards.findIndex((item) => item.id === draggedBoardId);
    const to = index + Number(dropsAfter(event)) - Number(from < index);
    const movedOntoItself = draggedBoardId === board.id;
    draggedBoardId = '';
    if (!movedOntoItself) moveBoard(from, to);
  });
  button.addEventListener('dragend', () => {
    draggedBoardId = '';
    for (const target of boardList.querySelectorAll('.drop-before, .drop-after')) {
      target.classList.remove('drop-before', 'drop-after');
    }
  });
}

function renderScraps() {
  closeBoardMenu();
  boardMenuTrigger = undefined;
  const boardScraps = data.scraps.filter((scrap) => scrap.boardId === activeBoard);
  const galleryButton = byId('open-scrap-gallery');
  galleryButton.hidden = showingBoardOverview || !activeBoard;
  galleryButton.disabled = !boardScraps.length;
  byId('new-scrap').disabled = !activeBoard;
  byId('show-all-boards').setAttribute('aria-pressed', String(showingBoardOverview));
  byId('board-overview').hidden = !showingBoardOverview;
  byId('scraps').hidden = showingBoardOverview;
  const boardList = byId('board-list');
  boardList.after(boardMenu);
  boardList.replaceChildren(...data.boards.map((board, index) => {
    const item = element('div', 'board-picker');
    const button = element('button', 'board-button', boardDisplayName(board));
    const selected = board.id === activeBoard && !showingBoardOverview;
    button.setAttribute('aria-pressed', String(selected));
    if (applyTagColor(button, board.color)) {
      button.classList.add('board-has-color');
      if (normalizeHexColor(board.color) === '#ffffff') button.classList.add('board-color-white');
      button.style.setProperty('--board-ink', boardInk(board.color));
    }
    if (data.boards.length > 1) enableBoardDrag(button, board, index, boardList);
    item.append(button);
    if (selected) {
      boardMenuTrigger = button;
      byId('move-board-left').disabled = index === 0;
      byId('move-board-right').disabled = index === data.boards.length - 1;
      button.setAttribute('aria-controls', 'board-actions');
      button.setAttribute('aria-expanded', 'false');
      item.append(boardMenu);
    }
    button.onclick = () => {
      if (board.id !== activeBoard || showingBoardOverview) {
        activeBoard = board.id;
        showingBoardOverview = false;
        renderScraps();
        boardMenuTrigger?.focus();
        return;
      }
      if (!boardMenu.hidden) {
        closeBoardMenu();
        return;
      }
      boardMenu.hidden = false;
      button.setAttribute('aria-expanded', 'true');
      boardMenu.classList.remove('align-right');
      if (boardMenu.getBoundingClientRect().right > byId('board').getBoundingClientRect().right) {
        boardMenu.classList.add('align-right');
      }
    };
    return item;
  }));
  if (showingBoardOverview) {
    renderBoardOverview();
    return;
  }
  const cards = boardScraps.map((scrap) => {
    const card = element('article', 'scrap');
    card.dataset.scrapId = scrap.id;
    const image = safeImageSource(scrap.image);
    const previewImage = safeImageSource(scrap.preview?.image);
    const behanceEmbed = behanceProjectEmbedUrl(scrap.link);
    if (image) card.append(scrapbookImageLink(galleryImage(image, scrap.title || tr('Moodboard scrap')), scrap.link));
    else if (behanceEmbed) card.append(behanceProjectFrame(behanceEmbed));
    const pin = isPinterestLink(scrap.link);
    const title = scrap.title || scrapPreviewTitle(scrap.link, scrap.preview);
    if (pin && previewImage && !image) card.append(previewCard(scrap.preview, true, scrap.link));
    const pageUrl = parseWebUrl(scrap.link);
    if (pageUrl) {
      const heading = element('h2', title ? '' : 'scrap-link-fallback');
      const link = element('a', 'scrap-title-link', title || pageUrl.hostname);
      link.href = pageUrl.href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      heading.append(link);
      card.append(heading);
    } else if (title) card.append(element('h2', '', title));
    if (scrap.note) card.append(element('p', '', scrap.note));
    if (!behanceEmbed && scrap.preview && (!pin || !previewImage)) card.append(previewCard(scrap.preview, pin, scrap.link));
    const lastSaved = lastScrapSave(scrap);
    if (lastSaved) card.append(element('p', 'task-date', tr('Last saved {date}', { date: dateLabel(lastSaved, { dateStyle: 'medium' }) })));
    if (!title && !scrap.note && !pageUrl && !image && !previewImage) card.append(element('p', 'empty', tr('Empty scrap')));
    const edit = element('button', '', tr('Edit'));
    edit.addEventListener('click', () => openScrap(scrap));
    card.append(edit);
    return card;
  });
  const empty = activeBoard ? tr('Add your first scrap to this board.') : tr('Create a board to start collecting scraps.');
  byId('scraps').replaceChildren(...(cards.length ? cards : [element('p', 'empty', empty)]));
}

function renderBoardOverview() {
  const cards = data.boards.map((board) => {
    const card = element('button', 'board-overview-card');
    const scraps = data.scraps.filter((scrap) => scrap.boardId === board.id);
    const stack = element('span', 'board-stack');
    stack.setAttribute('aria-hidden', 'true');
    const previews = scraps.slice(-3);
    for (const [index, scrap] of previews.entries()) {
      const tile = element('span', 'board-preview');
      tile.style.setProperty('--stack-index', String(index - (previews.length - 1) / 2));
      const image = safeImageSource(scrap.image) || safeImageSource(scrap.preview?.image);
      if (image) {
        const thumbnail = galleryImage(image);
        thumbnail.loading = 'lazy';
        tile.append(thumbnail);
      } else {
        tile.append(element('span', '', scrapLabel(scrap)));
      }
      stack.append(tile);
    }
    applyTagColor(card, board.color);
    card.append(stack, element('strong', '', boardDisplayName(board)),
      element('small', '', tr(scraps.length === 1 ? '{count} scrap' : '{count} scraps', { count: scraps.length })));
    card.onclick = () => {
      activeBoard = board.id;
      showingBoardOverview = false;
      renderScraps();
      boardMenuTrigger?.focus();
    };
    return card;
  });
  byId('board-overview').replaceChildren(...(cards.length ? cards : [element('p', 'empty', tr('Create a board to start collecting scraps.'))]));
}

byId('show-all-boards').onclick = () => {
  showingBoardOverview = !showingBoardOverview;
  renderScraps();
};

const scrapGallery = byId('scrap-gallery');
const galleryStage = byId('scrap-gallery-stage');
const galleryThumbnails = byId('scrap-gallery-thumbnails');
const previousEdge = byId('scrap-edge-previous');
const nextEdge = byId('scrap-edge-next');
const postitStack = byId('scrap-postit-stack');
const postitBin = byId('scrap-postit-bin');
const postitBinMouth = byId('scrap-postit-bin-mouth');
const undoPostitButton = byId('undo-scrap-postit');
const defaultPostitPosition = { x: .14, y: .7 };
const galleryMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const gallerySinglePage = window.matchMedia('(max-width: 640px)');
let galleryScraps = [];
let galleryIndex = 0;
let sharedGallery = false;
let boardScrollY = 0;
let pageSwipe;
let swipeMoved = false;
let postitDrag;
let postitRemoval;
let suppressPostitClick = false;
let galleryLift;

function galleryImage(src, alt = '') {
  const image = element('img');
  image.referrerPolicy = 'no-referrer';
  image.src = src;
  image.alt = alt;
  image.decoding = 'async';
  return image;
}

function galleryThumbnail(scrap, index) {
  const button = element('button', 'scrap-gallery-thumb');
  const label = scrapLabel(scrap);
  button.type = 'button';
  button.tabIndex = -1;
  button.title = label;
  button.setAttribute('aria-label', `${index + 1}. ${label}`);
  const image = safeImageSource(scrap.image) || safeImageSource(scrap.preview?.image);
  if (image) {
    const thumbnail = galleryImage(image);
    thumbnail.loading = 'lazy';
    button.append(thumbnail);
  } else {
    button.append(element('span', '', label));
  }
  button.onclick = () => selectGalleryScrap(index);
  return button;
}

function combinedPostitText(postits) {
  return postits.map(({ text }) => text).join('\n\n');
}

// Keep positioned scrapbook notes compatible with the plain note text used by the scrap editor.
function scrapPostits(scrap) {
  const postits = scrap.postits;
  if (Array.isArray(postits) && postits.every((postit) => postit && typeof postit.id === 'string'
      && typeof postit.text === 'string' && [postit.x, postit.y].every((value) => Number.isFinite(value) && value >= 0 && value <= 1))
      && combinedPostitText(postits) === (scrap.note || '')) return postits;
  return scrap.note ? [{ id: 'legacy', text: scrap.note, ...defaultPostitPosition }] : [];
}

function postitsWithEditedText(postits, text) {
  if (!text || !postits.length) return [];
  const paragraphs = text.split('\n\n');
  if (paragraphs.length === postits.length && postits.every((postit) => !postit.text.includes('\n\n'))) {
    return postits.map((postit, index) => ({ ...postit, text: paragraphs[index] }));
  }
  return [{ ...postits[0], text }];
}

function saveGalleryPostits(scrap, postits, focusId, message = tr('Note saved.'), deletedPostits = data.deletedPostits) {
  const updated = { ...scrap, postits, note: combinedPostitText(postits), updatedOn: keyFor(new Date()) };
  const scraps = data.scraps.map((item) => item.id === scrap.id ? updated : item);
  if (!save({ ...data, scraps, deletedPostits }, message)) return false;
  const index = sharedGallery ? -1 : galleryScraps.findIndex(({ id }) => id === scrap.id);
  if (index < 0) return true;
  galleryScraps[index] = updated;
  galleryThumbnails.children[index].replaceWith(galleryThumbnail(updated, index));
  if (index !== galleryIndex) return true;
  renderGallerySelection();
  if (!focusId) return true;
  const placed = Array.from(galleryStage.querySelectorAll('.scrap-postit')).find((node) => node.dataset.postitId === focusId);
  (placed?.querySelector('button') || postitStack).focus({ preventScroll: true });
  return true;
}

function hasScrapContentBesidesNotes(scrap) {
  return Boolean(scrap.title || scrap.link || scrap.image || scrap.preview?.image);
}

function clearPostitRemoval() {
  postitRemoval = undefined;
  undoPostitButton.hidden = true;
}

function removeGalleryPostit(scrap, id) {
  const postits = scrapPostits(scrap);
  const index = postits.findIndex((postit) => postit.id === id);
  if (index < 0) return false;
  const remaining = [...postits];
  const [postit] = remaining.splice(index, 1);
  const fallbackTitle = !remaining.length && !hasScrapContentBesidesNotes(scrap) ? tr('Untitled scrap') : '';
  const keptScrap = fallbackTitle ? { ...scrap, title: fallbackTitle, titleFromPreview: false } : scrap;
  const removed = { id: crypto.randomUUID(), scrapId: scrap.id, deletedAt: Date.now(), index, postit, fallbackTitle };
  if (!saveGalleryPostits(keptScrap, remaining, remaining[0]?.id, tr('Post-it removed.'), [removed, ...data.deletedPostits])) return false;
  if (!remaining.length) postitStack.focus({ preventScroll: true });
  postitRemoval = removed.id;
  undoPostitButton.hidden = false;
  return true;
}

function restoreDeletedPostit(id, focus = false) {
  const archive = recentDeletedPostits(data.deletedPostits);
  const entry = archive.find((item) => item.id === id);
  if (!entry) return tr('This Post-it has expired.');
  const scrap = data.scraps.find((item) => item.id === entry.scrapId);
  if (!scrap) return tr('Original scrap was deleted.');
  const { postit, index, fallbackTitle } = entry;
  const restored = [...scrapPostits(scrap)];
  const note = restored.some((item) => item.id === postit.id) ? { ...postit, id: crypto.randomUUID() } : postit;
  restored.splice(index, 0, note);
  if (combinedPostitText(restored).length > maxScrapNoteLength) {
    return tr('Shorten the other notes before restoring this Post-it.');
  }
  const restoredScrap = fallbackTitle && scrap.title === fallbackTitle && !scrap.note ? { ...scrap, title: '' } : scrap;
  if (!saveGalleryPostits(restoredScrap, restored, focus ? note.id : undefined, '', archive.filter((item) => item.id !== id))) {
    return plannerSaveError('Could not restore the Post-it. Try again.');
  }
  if (postitRemoval === id) clearPostitRemoval();
  return tr('Post-it restored.');
}

undoPostitButton.onclick = () => {
  if (postitRemoval && closeGalleryPostit()) announce(restoreDeletedPostit(postitRemoval, true));
};

function galleryPostit(scrap, note, draft = false) {
  const postit = element('div', 'scrap-postit');
  postit.dataset.postitId = note.id;
  postit.dataset.draft = String(draft);
  postit.style.setProperty('--postit-x', note.x * 100 + '%');
  postit.style.setProperty('--postit-y', note.y * 100 + '%');
  if (sharedGallery) {
    const text = element('p', 'scrap-postit-button scrap-postit-readonly', note.text);
    text.tabIndex = 0;
    postit.append(text);
    return postit;
  }

  const button = element('button', 'scrap-postit-button');
  button.type = 'button';
  button.append(element('span', 'scrap-postit-text', note.text), element('small', '', tr('Edit note')));
  button.addEventListener('pointerdown', (event) => startPostitDrag(event, button, note));

  const form = element('form', 'scrap-postit-editor');
  form.hidden = true;
  const input = element('textarea');
  input.rows = 4;
  input.maxLength = maxScrapNoteLength;
  input.defaultValue = note.text;
  input.placeholder = tr('Write a note…');
  input.setAttribute('aria-label', tr('Scrap note'));
  const error = element('p', 'scrap-postit-error');
  error.setAttribute('role', 'alert');
  const actions = element('div', 'scrap-postit-actions');
  const cancel = element('button', '', tr('Cancel'));
  cancel.type = 'button';
  const submit = element('button', 'primary', tr('Save note'));
  submit.type = 'submit';
  submit.title = tr('Save note (⌘+Enter or Ctrl+Enter)');
  submit.setAttribute('aria-keyshortcuts', 'Meta+Enter Control+Enter');
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229 || event.altKey
        || event.shiftKey || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    if (!event.repeat) form.requestSubmit(submit);
  });
  actions.append(cancel, submit);
  form.append(input, error, actions);
  const currentScrap = () => galleryScraps[galleryIndex]?.id === scrap.id && data.scraps.find(({ id }) => id === scrap.id);

  if (!draft) {
    const remove = element('button', 'scrap-postit-remove', tr('Remove Post-it'));
    remove.type = 'button';
    remove.onclick = () => {
      const current = currentScrap();
      if (!current || !window.confirm(tr('Remove this Post-it and its text from the scrap?'))) return;
      if (!removeGalleryPostit(current, note.id)) {
        error.textContent = tr('Could not remove the Post-it. Try again.');
      }
    };
    form.append(remove);
  }

  button.onclick = () => {
    if (!closeGalleryPostit()) return;
    clearGalleryLift();
    input.value = input.defaultValue;
    error.textContent = '';
    button.hidden = true;
    form.hidden = false;
    form.classList.toggle('is-editing', true);
    input.focus();
  };
  cancel.onclick = () => dismissGalleryPostit(form);
  form.onsubmit = (event) => {
    event.preventDefault();
    error.textContent = '';
    const current = currentScrap();
    if (!current) return;
    const text = input.value.trim();
    if (!text && draft) {
      error.textContent = tr('Write a note before saving.');
      return;
    }
    if (text === note.text) {
      dismissGalleryPostit(form);
      return;
    }
    const existing = scrapPostits(current);
    const revised = draft ? [...existing, { ...note, text }]
      : existing.map((item) => item.id === note.id ? { ...item, text } : item).filter((item) => item.text);
    const combined = combinedPostitText(revised);
    if (!combined && !hasScrapContentBesidesNotes(current)) {
      error.textContent = tr('Keep a note on this scrap or add other content in Edit scrap.');
      return;
    }
    if (combined.length > maxScrapNoteLength) {
      error.textContent = tr('Keep the total note text to 2,000 characters.');
      return;
    }
    if (!text && !draft) {
      if (!removeGalleryPostit(current, note.id)) error.textContent = tr('Could not remove the Post-it. Try again.');
      return;
    }
    if (!saveGalleryPostits(current, revised, note.id)) {
      error.textContent = tr('Could not save the note. Your draft is still here.');
    }
  };
  postit.append(button, form);
  return postit;
}

function dismissGalleryPostit(form) {
  const postit = form.parentElement;
  if (postit.dataset.draft === 'true') {
    postit.remove();
    postitStack.focus({ preventScroll: true });
    return;
  }
  form.hidden = true;
  form.classList.toggle('is-editing', false);
  const button = form.previousElementSibling;
  button.hidden = false;
  button.focus({ preventScroll: true });
}

function activePostitEditor() {
  return galleryStage.firstElementChild?.querySelector('.is-editing');
}

function closeGalleryPostit() {
  const form = activePostitEditor();
  if (!form) return true;
  const input = form.querySelector('textarea');
  if (input.value.trim() !== input.defaultValue.trim() && !window.confirm(tr('Discard your unsaved note?'))) return false;
  dismissGalleryPostit(form);
  return true;
}

function addGalleryPostit(position) {
  const scrap = galleryScraps[galleryIndex];
  if (!scrap || !closeGalleryPostit()) return;
  const postit = galleryPostit(scrap, { id: crypto.randomUUID(), text: '', ...position }, true);
  galleryStage.firstElementChild.querySelector('.scrap-postit-layer').append(postit);
  postit.querySelector('button').onclick();
}

function startPostitDrag(event, source, note) {
  if (!event.isPrimary || event.button !== 0 || postitDrag) return;
  clearGalleryLift();
  postitDrag = { source, note, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY };
  source.setPointerCapture(event.pointerId);
}

function clearPostitDrag() {
  if (!postitDrag) return;
  const { source, pointerId, ghost } = postitDrag;
  postitDrag = undefined;
  ghost?.remove();
  scrapGallery.classList.toggle('dragging-postit', false);
  postitBin.classList.toggle('is-targeted', false);
  source.classList.toggle('is-dragging', false);
  if (source.hasPointerCapture(pointerId)) source.releasePointerCapture(pointerId);
}

function pointerWithin(event, bounds) {
  return event.clientX >= bounds.left && event.clientX <= bounds.right
    && event.clientY >= bounds.top && event.clientY <= bounds.bottom;
}

function movePostitDrag(event) {
  if (!postitDrag || postitDrag.pointerId !== event.pointerId) return;
  if (!postitDrag.ghost) {
    if (Math.hypot(event.clientX - postitDrag.startX, event.clientY - postitDrag.startY) < 6) return;
    const ghost = element('div', 'scrap-postit-ghost', postitDrag.note?.text || '');
    ghost.setAttribute('aria-hidden', 'true');
    document.body.append(ghost);
    postitDrag.ghost = ghost;
    scrapGallery.classList.toggle('dragging-postit', true);
    if (postitDrag.note) postitDrag.source.classList.toggle('is-dragging', true);
  }
  postitDrag.ghost.style.left = event.clientX + 'px';
  postitDrag.ghost.style.top = event.clientY + 'px';
  if (postitDrag.note) {
    const overBin = pointerWithin(event, postitBin.getBoundingClientRect());
    postitBin.classList.toggle('is-targeted', overBin);
    postitDrag.ghost.classList.toggle('is-over-bin', overBin);
  }
}

function animatePostitDiscard(ghost, event) {
  if (galleryMotion.matches) return;
  const mouth = postitBinMouth.getBoundingClientRect();
  const x = mouth.left + mouth.width / 2;
  const y = mouth.top + mouth.height / 2;
  ghost.style.left = x + 'px';
  ghost.style.top = y + 'px';
  ghost.style.setProperty('--discard-x', (event.clientX - x) + 'px');
  ghost.style.setProperty('--discard-y', (event.clientY - y) + 'px');
  ghost.classList.add('is-discarded');
  for (const eventName of ['animationend', 'animationcancel']) {
    ghost.addEventListener(eventName, () => ghost.remove(), { once: true });
  }
  document.body.append(ghost);
}

function dropPostit(event) {
  const drag = postitDrag;
  if (!drag || drag.pointerId !== event.pointerId) return;
  const ghost = drag.ghost?.getBoundingClientRect();
  const bin = drag.note && ghost ? postitBin.getBoundingClientRect() : null;
  clearPostitDrag();
  if (!ghost) return;
  suppressPostitClick = true;
  if (bin && pointerWithin(event, bin)) {
    if (closeGalleryPostit() && removeGalleryPostit(galleryScraps[galleryIndex], drag.note.id)) {
      animatePostitDiscard(drag.ghost, event);
    }
    return;
  }
  const book = galleryStage.getBoundingClientRect();
  const { clientX, clientY } = event;
  if (!pointerWithin(event, book)) return;
  const pin = (offset, size, paperSize) => Math.max(0, Math.min(1, (offset - paperSize / 2) / Math.max(1, size - paperSize)));
  const position = { x: pin(clientX - book.left, book.width, ghost.width), y: pin(clientY - book.top, book.height, ghost.height) };
  if (!drag.note) {
    addGalleryPostit(position);
    return;
  }
  if (!closeGalleryPostit()) return;
  const scrap = galleryScraps[galleryIndex];
  const notes = scrapPostits(scrap).map((note) => note.id === drag.note.id ? { ...note, ...position } : note);
  saveGalleryPostits(scrap, notes, drag.note.id);
}

function gallerySpread(scrap) {
  const label = scrapLabel(scrap);
  const cover = safeImageSource(scrap.image);
  const behanceEmbed = cover ? '' : behanceProjectEmbedUrl(scrap.link);
  const image = cover || (behanceEmbed ? '' : safeImageSource(scrap.preview?.image));
  const url = parseWebUrl(scrap.link);
  const spread = element('div', 'scrap-spread');
  const details = element('div', 'scrap-book-page scrap-page-details');
  const visual = element('div', 'scrap-book-page scrap-page-visual');
  const copy = element('div', 'scrap-page-copy');
  const untitledNote = !image && scrap.note && !scrap.title && !scrap.preview?.title;
  copy.append(element('h2', '', untitledNote ? tr('Note') : label));
  if (url && !image) copy.append(originalScrapLink(url));
  details.append(copy);
  if (image) {
    visual.classList.add('scrap-page-photo');
    const poster = galleryImage(image, label);
    visual.append(scrapbookImageLink(poster, url?.href));
    spread.classList.add('has-image');
  } else if (behanceEmbed) {
    visual.classList.add('scrap-page-photo');
    visual.append(behanceProjectFrame(behanceEmbed));
    spread.classList.add('has-image');
  } else if (url) {
    visual.append(element('p', 'scrap-page-domain', url.hostname));
  }
  const notes = element('div', 'scrap-postit-layer');
  notes.append(...scrapPostits(scrap).map((note) => galleryPostit(scrap, note)));
  spread.append(details, visual, notes);
  return spread;
}

function cloneGalleryPage(page) {
  const clone = page.cloneNode(true);
  // Keep animation copies from opening duplicate external frames.
  for (const frame of clone.querySelectorAll('iframe.behance-preview')) {
    frame.replaceWith(element('div', 'behance-preview', tr('Behance project preview')));
  }
  return clone;
}

function galleryTurnFace(spread, side, className) {
  const face = element('div', 'scrap-turn-face ' + className);
  const notes = spread.children[2].cloneNode(true);
  notes.classList.add('scrap-turn-notes');
  notes.dataset.side = String(side);
  face.append(cloneGalleryPage(spread.children[side]), notes);
  return face;
}

function clearGalleryLift() {
  if (!galleryLift) return;
  const { overlay, animation } = galleryLift;
  galleryLift = undefined;
  animation.cancel();
  overlay.remove();
  delete galleryStage.dataset.lift;
}

function liftGalleryPage(edge, direction, event) {
  if (event.pointerType !== 'mouse' && event.pointerType !== 'pen') return;
  if (edge.disabled || edge.dataset.waiting || galleryMotion.matches || postitDrag || activePostitEditor()
      || galleryStage.querySelector('.scrap-page-turn')) return;
  if (galleryLift?.direction === direction) {
    if (galleryLift.lowering) {
      galleryLift.lowering = false;
      galleryLift.animation.reverse();
    }
    return;
  }
  clearGalleryLift();
  const spread = galleryStage.firstElementChild;
  if (!spread) return;
  const single = gallerySinglePage.matches;
  const overlay = element('div', 'scrap-page-lift');
  const leaf = element('div', 'scrap-turn-leaf');
  overlay.dataset.direction = direction;
  overlay.dataset.layout = single ? 'single' : 'spread';
  overlay.setAttribute('aria-hidden', 'true');
  overlay.setAttribute('inert', '');
  leaf.append(single ? cloneGalleryPage(spread)
    : galleryTurnFace(spread, direction === 'forward' ? 1 : 0, 'scrap-turn-front'));
  overlay.append(leaf);
  galleryStage.append(overlay);
  galleryStage.dataset.lift = single ? 'single' : direction;
  const angle = direction === 'forward' ? -19 : 19;
  const animation = leaf.animate([
    { transform: 'rotateY(0deg)', boxShadow: '0 0 0 #0000' },
    { transform: `rotateY(${angle}deg)`, boxShadow: '0 12px 28px #0004' },
  ],
    { duration: 280, easing: 'cubic-bezier(.22,.72,.26,1)', fill: 'both' });
  galleryLift = { direction, overlay, leaf, animation };
}

function lowerGalleryPage(direction) {
  const lift = galleryLift;
  if (!lift || lift.direction !== direction || lift.lowering) return;
  if (!lift.animation.currentTime) {
    clearGalleryLift();
    return;
  }
  lift.lowering = true;
  lift.animation.onfinish = () => { if (galleryLift === lift && lift.lowering) clearGalleryLift(); };
  lift.animation.reverse();
}

function animateGalleryPage(previous, current, forward, startTransform) {
  if (galleryMotion.matches) return;
  const turn = element('div', 'scrap-page-turn');
  const leaf = element('div', 'scrap-turn-leaf');
  if (startTransform && startTransform !== 'none') leaf.style.setProperty('--turn-start', startTransform);
  turn.dataset.direction = forward ? 'forward' : 'backward';
  turn.dataset.layout = gallerySinglePage.matches ? 'single' : 'spread';
  turn.setAttribute('aria-hidden', 'true');
  turn.setAttribute('inert', '');
  if (gallerySinglePage.matches) {
    leaf.append(cloneGalleryPage(previous));
  } else {
    const frontPage = forward ? 1 : 0;
    const backPage = 1 - frontPage;
    turn.append(galleryTurnFace(previous, backPage, 'scrap-turn-hold'));
    leaf.append(galleryTurnFace(previous, frontPage, 'scrap-turn-front'),
      galleryTurnFace(current, backPage, 'scrap-turn-back'));
  }
  turn.append(leaf);
  for (const event of ['animationend', 'animationcancel']) {
    leaf.addEventListener(event, () => turn.remove(), { once: true });
  }
  galleryStage.append(turn);
}

function renderGallerySelection(previousIndex) {
  const forward = galleryIndex > previousIndex;
  const turnDirection = forward ? 'forward' : 'backward';
  const startTransform = previousIndex !== undefined && galleryLift?.direction === turnDirection
    ? window.getComputedStyle(galleryLift.leaf).transform : undefined;
  clearGalleryLift();
  const previousSpread = galleryStage.firstElementChild;
  const spread = gallerySpread(galleryScraps[galleryIndex]);
  galleryStage.replaceChildren(spread);
  if (previousIndex !== undefined) animateGalleryPage(previousSpread, spread, forward, startTransform);

  byId('scrap-gallery-count').textContent = `${galleryIndex + 1} / ${galleryScraps.length}`;
  previousEdge.disabled = galleryIndex === 0;
  nextEdge.disabled = galleryIndex === galleryScraps.length - 1;
  const thumbnail = galleryThumbnails.children[galleryIndex];
  thumbnail.tabIndex = 0;
  thumbnail.setAttribute('aria-current', 'true');
  const start = thumbnail.offsetLeft;
  const end = start + thumbnail.offsetWidth;
  if (start < galleryThumbnails.scrollLeft) galleryThumbnails.scrollLeft = start;
  else if (end > galleryThumbnails.scrollLeft + galleryThumbnails.clientWidth) {
    galleryThumbnails.scrollLeft = end - galleryThumbnails.clientWidth;
  }
}

function selectGalleryScrap(index) {
  if (index === galleryIndex || index < 0 || index >= galleryScraps.length) return;
  const previousIndex = galleryIndex;
  const previous = galleryThumbnails.children[previousIndex];
  const focus = document.activeElement;
  const restoreFocus = focus === previous || galleryStage.contains(focus);
  if (!closeGalleryPostit()) return;
  clearPostitRemoval();
  previous.removeAttribute('aria-current');
  previous.tabIndex = -1;
  galleryIndex = index;
  renderGallerySelection(previousIndex);
  if (restoreFocus) galleryThumbnails.children[index].focus({ preventScroll: true });
  if ((focus === previousEdge && previousEdge.disabled) || (focus === nextEdge && nextEdge.disabled)) {
    galleryThumbnails.children[index].focus({ preventScroll: true });
  }
}

function clearGallery() {
  leaveScrapbookToolEdit();
  clearGalleryLift();
  clearPostitDrag();
  clearPostitRemoval();
  suppressPostitClick = false;
  for (const edge of [previousEdge, nextEdge]) delete edge.dataset.waiting;
  pageSwipe = undefined;
  swipeMoved = false;
  galleryScraps = [];
  if (sharedGallery) clearScrapbookAddress();
  sharedGallery = false;
  showSharedScrapbookProfile(null);
  galleryStage.replaceChildren();
  galleryThumbnails.replaceChildren();
}

function showScrapGallery(title, scraps, shared = false) {
  if (!scrapGallery.hidden) clearGallery();
  sharedGallery = shared;
  galleryScraps = scraps;
  galleryIndex = 0;
  postitStack.hidden = postitBin.hidden = shared;
  byId('scrap-postit-tools').dataset.readOnly = String(shared);
  byId('shared-scrapbook-label').hidden = !shared;
  byId('scrap-gallery-heading').textContent = title;
  galleryThumbnails.replaceChildren(...galleryScraps.map(galleryThumbnail));
  view('scrap-gallery');
  galleryThumbnails.scrollLeft = 0;
  renderGallerySelection();
  byId('back-to-board').focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

byId('open-scrap-gallery').onclick = () => {
  const board = data.boards.find(({ id }) => id === activeBoard);
  if (!board || showingBoardOverview || !scrapGallery.hidden) return;
  const scraps = data.scraps.filter((scrap) => scrap.boardId === board.id);
  if (!scraps.length) return;
  boardScrollY = window.scrollY;
  showScrapGallery(boardDisplayName(board), scraps);
};
byId('back-to-board').onclick = () => {
  if (!closeGalleryPostit()) return;
  const wasShared = sharedGallery;
  view('board');
  (wasShared ? byId('board-tab') : byId('open-scrap-gallery')).focus({ preventScroll: true });
  window.scrollTo(0, wasShared ? 0 : boardScrollY);
};
for (const [edge, direction] of [[previousEdge, -1], [nextEdge, 1]]) {
  const turnDirection = direction > 0 ? 'forward' : 'backward';
  edge.onclick = () => {
    if (edge.disabled) return;
    edge.dataset.waiting = 'true';
    selectGalleryScrap(galleryIndex + direction);
  };
  edge.addEventListener('pointerenter', (event) => liftGalleryPage(edge, turnDirection, event));
  edge.addEventListener('pointerleave', () => {
    delete edge.dataset.waiting;
    lowerGalleryPage(turnDirection);
  });
  edge.addEventListener('blur', () => { delete edge.dataset.waiting; });
}
gallerySinglePage.addEventListener('change', clearGalleryLift);
galleryMotion.addEventListener('change', clearGalleryLift);
postitStack.onclick = () => addGalleryPostit(defaultPostitPosition);
postitStack.addEventListener('pointerdown', (event) => {
  if (!byId('scrap-postit-tools').dataset.editing) startPostitDrag(event, postitStack);
});
scrapGallery.addEventListener('pointerdown', () => { suppressPostitClick = false; }, true);
scrapGallery.addEventListener('pointermove', movePostitDrag);
scrapGallery.addEventListener('pointerup', dropPostit);
for (const eventName of ['pointercancel', 'lostpointercapture']) {
  scrapGallery.addEventListener(eventName, (event) => {
    if (postitDrag?.pointerId === event.pointerId) clearPostitDrag();
  });
}
scrapGallery.addEventListener('click', (event) => {
  if (!suppressPostitClick || event.detail === 0) return;
  suppressPostitClick = false;
  event.preventDefault();
  event.stopPropagation();
}, true);
scrapGallery.addEventListener('keydown', (event) => {
  const editor = activePostitEditor();
  if (event.isComposing || event.defaultPrevented) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    if (byId('scrap-postit-tools').dataset.editing) leaveScrapbookToolEdit(true);
    else if (postitDrag) {
      suppressPostitClick = Boolean(postitDrag.ghost);
      clearPostitDrag();
    }
    else if (editor) closeGalleryPostit();
    else byId('back-to-board').onclick();
  } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    if (postitDrag || editor?.contains(event.target)) return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    selectGalleryScrap(galleryIndex + (event.key === 'ArrowRight' ? 1 : -1));
  }
});
galleryStage.addEventListener('pointerdown', (event) => {
  swipeMoved = false;
  if (event.pointerType === 'touch' && event.isPrimary && !event.target.closest('button, form')) {
    pageSwipe = { id: event.pointerId, x: event.clientX, y: event.clientY };
  }
});
galleryStage.addEventListener('pointerup', (event) => {
  if (pageSwipe?.id !== event.pointerId) return;
  const dx = event.clientX - pageSwipe.x;
  const dy = event.clientY - pageSwipe.y;
  pageSwipe = undefined;
  if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.4) {
    swipeMoved = true;
    selectGalleryScrap(galleryIndex + (dx < 0 ? 1 : -1));
  }
});
galleryStage.addEventListener('pointercancel', (event) => {
  if (pageSwipe?.id === event.pointerId) pageSwipe = undefined;
});
galleryStage.addEventListener('click', (event) => {
  if (!swipeMoved || event.detail === 0) return;
  swipeMoved = false;
  event.preventDefault();
}, true);

const settingsTheme = byId('settings-theme');
const settingsLanguage = byId('settings-language');
const settingsDialog = byId('settings-dialog');
const themeSwatches = byId('theme-swatches');
const appearance = byId('settings-form').elements.namedItem('appearance');
const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
const settingsEmoji = byId('settings-emoji');
const settingsEmojiOptions = document.querySelectorAll('[data-emoji]');
const settingsPhoto = byId('settings-photo');
let settingsSession = 0;
let settingsPhotoRemoved = false;
const maxImageBytes = 20 * 1024 * 1024;

function readImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

async function storeImage(file, maxDimension, maxBytes) {
  if (file.size <= maxBytes) return readImage(file);

  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    let scale = Math.min(1, maxDimension / Math.max(image.naturalWidth, image.naturalHeight));
    for (let attempt = 0; attempt < 5; attempt++) {
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', 0.82));
      if (blob && blob.size <= maxBytes) return readImage(blob);
      scale *= 0.65;
    }
    throw new Error(tr('Could not resize image.'));
  } finally {
    URL.revokeObjectURL(url);
  }
}

function settingsIconDraft() {
  const savedPhoto = data.settings.iconType === 'photo' && !settingsPhotoRemoved
    ? safeRasterImage(data.settings.iconValue) : '';
  if (settingsPhoto.files.length || savedPhoto) return { iconType: 'photo', iconValue: savedPhoto };
  const emoji = settingsEmoji.value.trim();
  return { iconType: emoji ? 'emoji' : 'default', iconValue: emoji };
}

function updateSettingsIconControls() {
  const { iconType, iconValue } = settingsIconDraft();
  const hasNewPhoto = settingsPhoto.files.length > 0;
  const usingPhoto = iconType === 'photo';
  byId('remove-settings-photo').hidden = !usingPhoto;
  byId('settings-photo-hint').textContent = hasNewPhoto
    ? tr('This photo will become your icon when you save.')
    : usingPhoto ? tr('Currently using your uploaded photo. Choose an emoji to switch back.') : tr('Up to 20 MB.');
  const selectedEmoji = usingPhoto ? '' : iconValue || defaultPlannerEmoji;
  for (const button of settingsEmojiOptions) {
    button.setAttribute('aria-pressed', String(button.dataset.emoji === selectedEmoji));
  }
}

function appearanceMode(value) {
  if (value === 'system') return systemDark.matches ? 'dark' : 'light';
  return value;
}

function plannerThemeChoice({ theme, pinkTone }) {
  return theme === 'rose' && pinkTone === 'soft' ? 'soft-rose' : theme;
}

function renderSwatches() {
  themeSwatches.dataset.theme = settingsTheme.value;
  themeSwatches.dataset.mode = appearanceMode(appearance.value);
}

function savedPlannerLanguage() {
  return plannerLanguages.includes(data.settings.language) ? data.settings.language : defaultSettings.language;
}

// The open dialog previews its current choice. Closing it returns the app to the saved preference.
function renderSettings() {
  const savedLanguage = savedPlannerLanguage();
  const chosenLanguage = settingsDialog.open ? settingsLanguage.value : savedLanguage;
  if (applyPlannerLanguage(chosenLanguage)) renderHistory();
  byId('settings-language-hint').hidden = chosenLanguage === savedLanguage;
  document.documentElement.dataset.theme = plannerThemeChoice(data.settings);
  const mode = appearanceMode(data.settings.appearance);
  document.documentElement.dataset.mode = mode;
  byId('page-color-scheme').content = mode === 'light' ? 'only light' : 'dark';
  document.title = plannerDisplayName();
  byId('planner-name').textContent = document.title;
  const icon = byId('planner-icon');
  const { iconType, iconValue } = data.settings;
  icon.textContent = iconType === 'emoji' ? iconValue : defaultPlannerEmoji;
  const iconImage = iconType === 'photo' && safeRasterImage(iconValue);
  if (iconImage) {
    const photo = element('img', 'planner-icon-photo');
    photo.src = iconImage;
    photo.alt = '';
    icon.replaceChildren(photo);
  }
}

byId('open-settings').onclick = () => {
  settingsSession++;
  byId('settings-error').textContent = '';
  byId('settings-emoji').value = data.settings.iconType === 'emoji' ? data.settings.iconValue : '';
  byId('settings-photo').value = '';
  settingsPhotoRemoved = false;
  byId('settings-name').value = data.settings.name === defaultSettings.name ? '' : data.settings.name;
  settingsLanguage.value = savedPlannerLanguage();
  settingsTheme.value = plannerThemeChoice(data.settings);
  appearance.value = data.settings.appearance;
  renderSwatches();
  settingsDialog.showModal();
  if (plannerLanguage !== resolvePlannerLanguage(settingsLanguage.value)) render();
  updateSettingsIconControls();
};
settingsLanguage.addEventListener('change', () => {
  if (!settingsDialog.open) return;
  render();
  updateSettingsIconControls();
});
settingsDialog.addEventListener('close', () => {
  if (!settingsDialog.open) {
    byId('settings-language-hint').hidden = true;
    if (plannerLanguage !== resolvePlannerLanguage(savedPlannerLanguage())) render();
  }
});
window.addEventListener('languagechange', () => {
  const preference = settingsDialog.open ? settingsLanguage.value : savedPlannerLanguage();
  if (preference === 'system') render();
});
byId('settings-form').addEventListener('change', renderSwatches);
settingsPhoto.onchange = updateSettingsIconControls;
settingsEmoji.oninput = () => {
  if (settingsEmoji.value.trim()) {
    settingsPhoto.value = '';
    settingsPhotoRemoved = true;
  }
  updateSettingsIconControls();
};
byId('remove-settings-photo').onclick = () => {
  byId('settings-photo').value = '';
  settingsPhotoRemoved = true;
  updateSettingsIconControls();
  settingsEmoji.focus();
};
settingsEmojiOptions.forEach((button) => {
  button.onclick = () => {
    settingsEmoji.value = button.dataset.emoji;
    settingsEmoji.oninput();
  };
});
systemDark.addEventListener('change', () => {
  if (data.settings.appearance === 'system') renderSettings();
  if (settingsDialog.open) renderSwatches();
});
byId('settings-form').onsubmit = async (event) => {
  event.preventDefault();
  const session = settingsSession;
  const error = byId('settings-error');
  error.textContent = '';
  const name = byId('settings-name').value.trim() || defaultSettings.name;
  const file = settingsPhoto.files[0];
  const icon = settingsIconDraft();
  const theme = settingsTheme.value;
  // Keep the stored Pink theme compatible with builds that predate the tone choice.
  const settings = { name, language: settingsLanguage.value, theme: theme === 'soft-rose' ? 'rose' : theme, appearance: appearance.value, ...icon };
  if (theme === 'soft-rose') settings.pinkTone = 'soft';
  if (icon.iconType === 'emoji' && !/\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(icon.iconValue)) {
    error.textContent = tr('Choose or enter an emoji.');
    return;
  }
  if (file) {
    if (!/^image\/(png|jpeg|webp|gif|avif)$/.test(file.type) || file.size > maxImageBytes) {
      error.textContent = tr('Choose a PNG, JPEG, WebP, GIF, or AVIF image up to 20 MB.');
      return;
    }
    try {
      settings.iconValue = await storeImage(file, 256, 128 * 1024);
    } catch {
      if (settingsDialog.open && session === settingsSession) error.textContent = tr('Could not read that photo.');
      return;
    }
    if (!settingsDialog.open || session !== settingsSession || settingsPhoto.files[0] !== file
        || settingsLanguage.value !== settings.language) return;
  }
  if (save({ ...data, settings })) settingsDialog.close();
  else error.textContent = plannerSaveError('Could not save your settings. Try a smaller photo.');
};
function renderColorPalette(palette, selected, choose, { colors = tagPalette, collapseCustom = false } = {}) {
  const custom = element(collapseCustom ? 'details' : 'div', 'custom-color');
  if (collapseCustom) custom.append(element('summary', '', tr('Custom color')));
  const label = element('label', '', collapseCustom ? tr('HEX code') : tr('Custom color'));
  const row = element('div', 'custom-color-row');
  const picker = element('input');
  picker.type = 'color';
  picker.setAttribute('aria-label', tr('Choose custom color'));
  const hex = element('input');
  hex.type = 'text';
  hex.id = palette.id + '-hex';
  hex.placeholder = '#RRGGBB';
  hex.maxLength = 7;
  hex.autocomplete = 'off';
  hex.spellcheck = false;
  label.htmlFor = hex.id;
  const apply = element('button', 'custom-color-apply', tr('Apply'));
  apply.type = 'button';

  function syncCustomColor(color) {
    const theme = themeColorKey(color);
    const themeHex = theme && window.getComputedStyle?.(document.documentElement).getPropertyValue('--palette-' + theme);
    const value = normalizeHexColor(themeHex || color) || '#84909e';
    picker.value = value;
    hex.value = value;
    apply.disabled = false;
  }

  function selectColor(color) {
    if (choose(color) === false) return;
    for (const swatch of swatches) swatch.setAttribute('aria-pressed', String(swatch.value === color));
    syncCustomColor(color);
  }

  const swatches = colors.map(([name, color]) => {
    const button = element('button', 'tag-swatch');
    button.type = 'button';
    button.value = color;
    button.title = tr(name);
    button.setAttribute('aria-label', button.title);
    button.setAttribute('aria-pressed', String(color === selected));
    applyTagColor(button, color);
    button.onclick = () => selectColor(color);
    return button;
  });
  picker.oninput = () => {
    hex.value = picker.value;
    apply.disabled = false;
  };
  hex.oninput = () => {
    const color = normalizeHexColor(hex.value);
    apply.disabled = !color;
    if (color) picker.value = color;
  };
  apply.onclick = () => {
    const color = normalizeHexColor(hex.value);
    if (color) selectColor(color);
  };
  hex.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    apply.onclick();
  });
  syncCustomColor(selected);
  row.append(picker, hex, apply);
  custom.append(label, row);
  palette.replaceChildren(...swatches, custom);
}

function closeTagMenu(restoreFocus = false) {
  if (!tagMenuOpen) return;
  tagMenuOpen = false;
  const button = renderTagView();
  if (restoreFocus) button?.focus();
}

function renderTagView() {
  if (!data.taskTags.includes(selectedTag)) {
    selectedTag = data.taskTags[0] || '';
    tagMenuOpen = false;
  }
  byId('tags-month').textContent = month.toLocaleDateString(plannerLocale(), { month: 'long', year: 'numeric' });
  const monthKey = keyFor(month).slice(0, 7);
  const monthlyTasks = data.tasks.filter((task) => task.date?.slice(0, 7) === monthKey);
  const firstDay = monthKey + '-01';
  const lastDay = keyFor(new Date(month.getFullYear(), month.getMonth() + 1, 0));
  const monthlyEvents = data.events.filter((event) => event.date <= lastDay && lastCalendarDay(event) >= firstDay);
  let selectedButton;
  const items = data.taskTags.map((tag) => {
    const entry = element('div', 'tag-list-entry');
    const item = element('button', 'tag-list-item');
    const selected = tag === selectedTag;
    const expanded = selected && tagMenuOpen;
    item.setAttribute('aria-pressed', String(selected));
    item.setAttribute('aria-expanded', String(expanded));
    if (selected) selectedButton = item;
    const dot = element('span', 'tag-dot');
    dot.setAttribute('aria-hidden', 'true');
    applyTagColor(dot, data.tagColors[tag]);
    const count = monthlyTasks.filter((task) => task.tags?.includes(tag)).length
      + monthlyEvents.filter((event) => event.tags?.includes(tag)).length;
    item.append(dot, element('span', 'tag-list-name', tag), element('span', 'tag-list-count', count));
    item.onclick = () => {
      tagMenuOpen = !expanded;
      selectedTag = tag;
      renderTagView()?.focus();
    };
    entry.append(item);
    if (expanded) {
      const menu = element('div', 'tag-menu');
      menu.id = 'selected-tag-menu';
      item.setAttribute('aria-controls', menu.id);
      const palette = element('div', 'tag-palette');
      palette.id = 'selected-tag-palette';
      palette.setAttribute('role', 'group');
      palette.setAttribute('aria-label', tr('Tag color'));
      const edit = element('button', 'tag-menu-edit', tr('Edit tag'));
      edit.onclick = () => {
        closeTagMenu(true);
        showTagEditor(tag);
      };
      renderColorPalette(palette, data.tagColors[tag], (color) => {
        tagMenuOpen = false;
        if (!save({ ...data, tagColors: { ...data.tagColors, [tag]: color } })) {
          tagMenuOpen = true;
          return false;
        }
        byId('tag-list').querySelector('[aria-pressed="true"]')?.focus();
      }, { collapseCustom: true });
      menu.append(palette, edit);
      entry.append(menu);
    }
    return entry;
  });
  byId('tag-list').replaceChildren(...(items.length ? items : [element('p', 'empty', tr('Create a tag or add one to a task or event.'))]));
  byId('tag-tasks-heading').textContent = selectedTag || tr('Tasks and events');
  const tasks = monthlyTasks.filter((task) => task.tags?.includes(selectedTag))
    .sort((a, b) => a.date.localeCompare(b.date));
  const events = monthlyEvents.filter((event) => event.tags?.includes(selectedTag))
    .sort((a, b) => a.date.localeCompare(b.date));
  byId('tag-tasks').replaceChildren(...(selectedTag ? [
    element('h3', 'group', tr('Tasks')),
    ...(tasks.length ? tasks.map((task) => taskRow(task, true, false)) : [element('p', 'empty', tr('No tasks this month.'))]),
  ] : []));
  byId('tag-events').replaceChildren(...(selectedTag ? [
    element('h3', 'group', tr('Events')),
    ...(events.length ? events.map((event) => eventRow(event, event.date < firstDay ? firstDay : event.date, true))
      : [element('p', 'empty', tr('No events this month.'))]),
  ] : []));
  return selectedButton;
}

function showTagEditor(tag = '') {
  editingTag = tag;
  chosenTagColor = Object.hasOwn(data.tagColors, tag) ? data.tagColors[tag] : tag ? '' : 'theme:graphite';
  byId('tag-dialog-title').textContent = tag ? tr('Edit tag') : tr('New tag');
  byId('manage-tag-name').value = tag;
  byId('tag-error').textContent = '';
  byId('delete-tag').hidden = !tag;
  renderColorPalette(byId('tag-palette'), chosenTagColor, (color) => {
    chosenTagColor = color;
  });
  byId('tag-dialog').showModal();
}

byId('new-tag').onclick = () => {
  closeTagMenu();
  showTagEditor();
};

function replaceTag(items, previous, replacement) {
  return items.map((item) => {
    if (!item.tags?.includes(previous)) return item;
    const tags = replacement ? item.tags.map((tag) => tag === previous ? replacement : tag)
      : item.tags.filter((tag) => tag !== previous);
    return { ...item, tags };
  });
}

byId('tag-form').onsubmit = (event) => {
  event.preventDefault();
  const name = byId('manage-tag-name').value.trim().replace(/\s+/g, ' ');
  if (!name) return;
  if (data.taskTags.some((tag) => tag !== editingTag && tag.toLowerCase() === name.toLowerCase())) {
    byId('tag-error').textContent = tr('A tag already uses that name.');
    return;
  }
  const taskTags = editingTag ? data.taskTags.map((tag) => tag === editingTag ? name : tag) : [...data.taskTags, name];
  const tagColors = { ...data.tagColors };
  delete tagColors[editingTag];
  if (chosenTagColor) Object.defineProperty(tagColors, name, { value: chosenTagColor, enumerable: true, configurable: true });
  const renamed = editingTag && editingTag !== name;
  const tasks = renamed ? replaceTag(data.tasks, editingTag, name) : data.tasks;
  const events = renamed ? replaceTag(data.events, editingTag, name) : data.events;
  const filters = { ...data.filters, hiddenTags: data.filters.hiddenTags.map((tag) => tag === editingTag ? name : tag) };
  if (save({ ...data, taskTags, tasks, tagColors, events, filters })) {
    selectedTag = name;
    renderTagView();
    byId('tag-dialog').close();
  }
};
byId('delete-tag').onclick = () => {
  if (!editingTag) return;
  const taskCount = data.tasks.filter((task) => task.tags?.includes(editingTag)).length;
  const eventCount = data.events.filter((event) => event.tags?.includes(editingTag)).length;
  const tasks = taskCount ? tr(taskCount === 1 ? '{count} task' : '{count} tasks', { count: taskCount }) : '';
  const events = eventCount ? tr(eventCount === 1 ? '{count} event' : '{count} events', { count: eventCount }) : '';
  const assignments = tasks && events ? tr('{first} and {second}', { first: tasks, second: events }) : tasks || events;
  byId('delete-tag-heading').textContent = tr('Delete “{name}”?', { name: editingTag });
  byId('delete-tag-message').textContent = assignments
    ? tr('This deletes the tag and removes it from {items}. Your tasks and events will stay in the planner.', { items: assignments })
    : tr('This deletes the tag and its color from your planner.');
  byId('delete-tag-dialog').showModal();
};
byId('cancel-tag-delete').onclick = () => byId('delete-tag-dialog').close();
byId('confirm-tag-delete').onclick = () => {
  if (!editingTag) return;
  const taskTags = data.taskTags.filter((tag) => tag !== editingTag);
  const tasks = replaceTag(data.tasks, editingTag, '');
  const tagColors = { ...data.tagColors };
  delete tagColors[editingTag];
  const events = replaceTag(data.events, editingTag, '');
  const filters = { ...data.filters, hiddenTags: data.filters.hiddenTags.filter((tag) => tag !== editingTag) };
  if (save({ ...data, taskTags, tasks, tagColors, events, filters })) {
    byId('delete-tag-dialog').close();
    byId('tag-dialog').close();
    byId('new-tag').focus();
  }
};

function render() {
  renderSettings();
  renderCalendar();
  renderTasks();
  renderTagFilter();
  if (activeDay) renderDay();
  renderScraps();
  renderTagView();
  if (plannerCloud) renderPlannerAccount(plannerCloud.state());
  if (servicePause) renderServicePause();
}

function view(section) {
  const showGallery = section === 'scrap-gallery';
  if (!showGallery && !scrapGallery.hidden) clearGallery();
  document.documentElement.classList.toggle('gallery-open', showGallery);
  if (section !== 'tags-view') closeTagMenu();
  if (section !== 'board') {
    closeBoardMenu();
    closeCreateMenu();
  }
  for (const viewId of ['planner', 'board', 'tags-view', 'scrap-gallery']) {
    byId(viewId).hidden = viewId !== section;
  }
  const inMoodboard = section === 'board' || showGallery;
  byId('planner-tab').setAttribute('aria-pressed', String(!inMoodboard));
  byId('board-tab').setAttribute('aria-pressed', String(inMoodboard));
}

for (const filter of ['tasks', 'events']) {
  const checkbox = byId('show-' + filter);
  checkbox.onchange = () => {
    if (!save({ ...data, filters: { ...data.filters, [filter]: checkbox.checked } })) {
      checkbox.checked = data.filters[filter];
    }
  };
}
byId('day-new-event').onclick = () => openEvent(activeDay);
byId('event-form').onsubmit = (submit) => {
  submit.preventDefault();
  const title = byId('event-title').value.trim();
  const date = byId('event-date').value;
  const endDate = byId('event-end-date').value || date;
  const start = byId('event-start').value;
  const end = byId('event-end').value;
  const error = byId('event-error');
  error.textContent = '';
  if (!title || !date) {
    error.textContent = tr('Enter an event name and date.');
    return;
  }
  if (endDate < date) {
    error.textContent = tr('Choose an end date on or after the start date.');
    return;
  }
  if (end && (!start || (endDate === date && end <= start))) {
    error.textContent = tr('Choose an end time after the start time.');
    return;
  }
  const tags = eventTagEditor.read();
  const taskTags = [...new Set([...data.taskTags, ...tags])];
  const event = { id: activeEvent || crypto.randomUUID(), title, date, endDate, start, end, tags };
  const events = activeEvent ? data.events.map((item) => item.id === activeEvent ? { ...item, ...event } : item) : [...data.events, event];
  if (save({ ...data, events, taskTags }, tr('Event saved for {date}', { date: shortDate(date) }))) byId('event-dialog').close();
};
const icalDialog = byId('ical-dialog');
const icalFile = byId('ical-file');
const icalResult = byId('ical-result');
let importSession = 0;

byId('open-ical-import').onclick = () => {
  importSession++;
  icalFile.value = '';
  icalResult.textContent = '';
  icalDialog.showModal();
};

byId('ical-form').onsubmit = async (event) => {
  event.preventDefault();
  const session = importSession;
  const file = icalFile.files[0];
  if (!file || file.size > 10 * 1024 * 1024) {
    icalResult.textContent = tr('Choose an .ics or .csv file up to 10 MB.');
    return;
  }
  const importButton = byId('import-ical');
  importButton.disabled = true;
  try {
    const text = await file.text();
    if (!icalDialog.open || session !== importSession || icalFile.files[0] !== file) return;
    const { events, skipped } = /\.csv$/i.test(file.name) ? parseCalendarCsv(text) : parseIcal(text);
    const seen = new Set(data.events.map((item) => item.importKey).filter(Boolean));
    const imported = [];
    for (const item of events) {
      if (seen.has(item.importKey)) continue;
      seen.add(item.importKey);
      imported.push({ ...item, id: crypto.randomUUID() });
    }
    if (!imported.length || save({ ...data, events: [...data.events, ...imported] })) {
      const duplicates = events.length - imported.length;
      const message = [tr('{count} imported', { count: imported.length })];
      if (duplicates) message.push(tr('{count} already in your planner', { count: duplicates }));
      if (skipped) message.push(tr('{count} skipped', { count: skipped }));
      icalResult.textContent = message.join(' · ');
    } else {
      icalResult.textContent = plannerSaveError('Could not save these events to browser storage.');
    }
  } catch (error) {
    if (icalDialog.open && session === importSession) icalResult.textContent = error instanceof SyntaxError ? tr('Could not read this calendar file.') : error.message;
  } finally {
    importButton.disabled = false;
  }
};

byId('delete-event').onclick = () => {
  if (save({ ...data, events: data.events.filter((event) => event.id !== activeEvent) })) byId('event-dialog').close();
};

byId('planner-tab').onclick = () => view('planner');
byId('board-tab').onclick = () => view('board');
const calendarFilter = byId('calendar-filter');
byId('manage-planner-tags').onclick = () => {
  calendarFilter.open = false;
  view('tags-view');
};
byId('back-to-planner').onclick = () => view('planner');
byId('open-help').onclick = () => byId('help-dialog').showModal();
byId('open-credits').onclick = () => byId('credits-dialog').showModal();
byId('open-backup').onclick = () => {
  byId('backup-file').value = '';
  byId('backup-result').textContent = '';
  byId('backup-dialog').showModal();
};
function downloadPlannerBackup(dialog) {
  const url = URL.createObjectURL(new Blob([encodePlannerBackup(data)], { type: 'application/json' }));
  const download = element('a');
  download.href = url;
  download.download = 'study-planner-backup-' + keyFor(new Date()) + '.json';
  dialog.append(download);
  download.click();
  download.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
byId('export-backup').onclick = () => downloadPlannerBackup(byId('backup-dialog'));
byId('restore-form').onsubmit = async (event) => {
  event.preventDefault();
  const dialog = byId('backup-dialog');
  const input = byId('backup-file');
  const result = byId('backup-result');
  const button = byId('restore-backup');
  const file = input.files[0];
  if (!file || file.size > 10 * 1024 * 1024) {
    result.textContent = tr('Choose a backup file up to 10 MB.');
    return;
  }
  button.disabled = true;
  try {
    const restored = decodePlannerBackup(await file.text());
    if (!dialog.open || input.files[0] !== file) return;
    if (!window.confirm(tr('Replace the open planner with this backup?'))) return;
    const previousBoard = activeBoard;
    activeBoard = restored.boards[0]?.id || '';
    const settings = { ...restored.settings, language: restored.settings.language ?? savedPlannerLanguage() };
    if (save({ ...restored, settings })) {
      input.value = '';
      result.textContent = tr('Backup restored.');
    } else {
      activeBoard = previousBoard;
      result.textContent = plannerSaveError('Could not save the backup.');
    }
  } catch (error) {
    if (dialog.open && input.files[0] === file) result.textContent = error instanceof SyntaxError ? tr('Could not read this backup file.') : error.message;
  } finally {
    button.disabled = false;
  }
};
byId('new-board').onclick = () => {
  closeCreateMenu(true);
  openBoardEditor();
};
document.addEventListener('click', (event) => {
  if (calendarFilter.open && !calendarFilter.contains(event.target)) calendarFilter.open = false;
  if (tagMenuOpen && !event.composedPath().includes(byId('tag-list'))) closeTagMenu();
  if (!createActions.hidden && !boardCreate.contains(event.target)) closeCreateMenu();
  if (!boardMenu.hidden && !boardMenu.contains(event.target) && !boardMenuTrigger?.contains(event.target)) closeBoardMenu();
});
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  if (tagMenuOpen) {
    event.preventDefault();
    closeTagMenu(true);
  }
  if (calendarFilter.open && calendarFilter.contains(document.activeElement)) {
    calendarFilter.open = false;
    calendarFilter.querySelector('summary').focus();
  }
  if (!createActions.hidden) {
    event.preventDefault();
    closeCreateMenu(true);
  }
  if (!boardMenu.hidden) {
    event.preventDefault();
    closeBoardMenu(true);
  }
});
byId('rename-board').onclick = () => {
  closeBoardMenu(true);
  openBoardEditor(data.boards.find((board) => board.id === activeBoard));
};
byId('board-color').onclick = () => {
  const board = data.boards.find((item) => item.id === activeBoard);
  if (!board) return;
  closeBoardMenu(true);
  const dialog = byId('board-color-dialog');
  const chooseColor = (color) => {
    const boards = data.boards.map((item) => item.id === board.id ? { ...item, color } : item);
    if (!save({ ...data, boards })) return false;
    dialog.close();
    boardMenuTrigger?.focus();
  };
  renderColorPalette(byId('board-color-palette'), board.color, chooseColor, { colors: boardPalette });
  dialog.showModal();
};
for (const [id, offset] of [['move-board-left', -1], ['move-board-right', 1]]) {
  byId(id).onclick = () => {
    const index = data.boards.findIndex((board) => board.id === activeBoard);
    if (moveBoard(index, index + offset)) boardMenuTrigger?.focus();
  };
}
byId('board-form').onsubmit = (submit) => {
  submit.preventDefault();
  const name = byId('board-name').value.trim();
  const error = byId('board-error');
  error.textContent = '';
  if (!name) {
    error.textContent = tr('Enter a board name.');
    return;
  }
  if (data.boards.some((board) => board.id !== editingBoard && board.name.toLowerCase() === name.toLowerCase())) {
    error.textContent = tr('A board already uses that name.');
    return;
  }
  const board = { id: editingBoard || crypto.randomUUID(), name };
  const boards = editingBoard ? data.boards.map((item) => item.id === editingBoard ? { ...item, name } : item) : [...data.boards, board];
  const previousBoard = activeBoard;
  activeBoard = board.id;
  if (save({ ...data, boards })) byId('board-dialog').close();
  else activeBoard = previousBoard;
};
const deleteBoardDialog = byId('delete-board-dialog');
const moveScrapsTo = byId('move-scraps-to');

byId('delete-board').onclick = () => {
  const board = data.boards.find((item) => item.id === activeBoard);
  if (!board) return;
  closeBoardMenu(true);
  boardToDelete = board.id;
  const count = data.scraps.filter((scrap) => scrap.boardId === board.id).length;
  const otherBoards = data.boards.filter((item) => item.id !== board.id);
  const needsDestination = count > 0;
  const canDelete = !needsDestination || otherBoards.length > 0;
  byId('delete-board-heading').textContent = tr('Delete {name}?', { name: boardDisplayName(board) });
  byId('delete-board-message').textContent = !canDelete
    ? tr('Create another board first so you have somewhere to move these scraps.')
    : needsDestination
      ? tr('Choose where to move the {items} from this board.', { items: count === 1 && plannerLanguage === 'en' ? 'scrap' : tr('{count} scraps', { count }) })
      : tr('This board is empty and will be removed.');
  byId('move-scraps-field').hidden = !needsDestination || !canDelete;
  byId('confirm-board-delete').disabled = !canDelete;
  byId('confirm-board-delete').textContent = needsDestination ? tr('Move scraps and delete') : tr('Delete board');
  moveScrapsTo.required = needsDestination && canDelete;
  const placeholder = element('option', '', tr('Choose a board'));
  placeholder.value = '';
  moveScrapsTo.replaceChildren(placeholder, ...otherBoards.map((destination) => {
    const option = element('option', '', boardDisplayName(destination));
    option.value = destination.id;
    return option;
  }));
  moveScrapsTo.value = '';
  deleteBoardDialog.showModal();
};

byId('cancel-board-delete').onclick = () => deleteBoardDialog.close();
byId('delete-board-form').onsubmit = (event) => {
  event.preventDefault();
  if (!data.boards.some((board) => board.id === boardToDelete)) return;
  const boards = data.boards.filter((board) => board.id !== boardToDelete);
  const destination = boards.find((board) => board.id === moveScrapsTo.value);
  if (!destination && data.scraps.some((scrap) => scrap.boardId === boardToDelete)) return;
  const scraps = destination
    ? data.scraps.map((scrap) => scrap.boardId === boardToDelete ? { ...scrap, boardId: destination.id } : scrap)
    : data.scraps;
  const previousBoard = activeBoard;
  activeBoard = destination?.id || boards[0]?.id || '';
  if (save({ ...data, boards, scraps }, tr('Board deleted.'))) {
    deleteBoardDialog.close();
    (boardMenuTrigger || createToggle).focus();
  } else {
    activeBoard = previousBoard;
  }
};
byId('new-scrap').onclick = () => {
  if (!activeBoard) return;
  closeCreateMenu(true);
  openScrap();
};
function renderSelectedMonth() {
  renderCalendar();
  renderTasks();
  renderTagView();
}

byId('today').onclick = () => {
  month = new Date();
  renderSelectedMonth();
};
for (const [id, step] of [['previous', -1], ['next', 1], ['tags-previous', -1], ['tags-next', 1]]) {
  byId(id).onclick = () => {
    month = new Date(month.getFullYear(), month.getMonth() + step, 1);
    renderSelectedMonth();
  };
}
function scrapFields() {
  return JSON.stringify([scrapImageRemoved, ...['scrap-board', 'scrap-title', 'scrap-note', 'scrap-link'].map((id) => byId(id).value)]);
}

function mayCloseScrap() {
  const dirty = scrapFields() !== scrapBaseline || byId('scrap-image').files.length > 0;
  return !dirty || window.confirm(tr('Discard your unsaved scrap changes?'));
}

const dialogViewport = window.visualViewport;
if (dialogViewport) {
  // Use the visible viewport to keep dialogs within reach when a mobile keyboard opens.
  const updateDialogViewport = () => {
    const style = document.documentElement.style;
    style.setProperty('--dialog-viewport-top', dialogViewport.offsetTop + 'px');
    style.setProperty('--dialog-viewport-left', dialogViewport.offsetLeft + 'px');
    style.setProperty('--dialog-viewport-height', dialogViewport.height + 'px');
    style.setProperty('--dialog-viewport-width', dialogViewport.width + 'px');
  };
  dialogViewport.addEventListener('resize', updateDialogViewport);
  dialogViewport.addEventListener('scroll', updateDialogViewport);
  updateDialogViewport();
}

document.querySelectorAll('dialog').forEach((dialog) => {
  dialog.setAttribute('aria-labelledby', dialog.querySelector('h2').id || 'edit-heading');
  const isScrap = dialog.id === 'scrap-dialog';
  const close = dialog.querySelector('.close');
  close.onclick = () => {
    if (!isScrap || mayCloseScrap()) dialog.close();
  };
  if (isScrap) {
    dialog.addEventListener('cancel', (event) => {
      if (!mayCloseScrap()) event.preventDefault();
    });
    return;
  }
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog && !close.disabled) {
      const bounds = dialog.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
    }
  });
});
byId('open-recap').onclick = () => {
  const key = keyFor(month).slice(0, 7);
  const tasks = data.tasks.filter((task) => task.date?.startsWith(key + '-'))
    .sort((a, b) => a.date.localeCompare(b.date));
  const days = new Set(tasks.map((task) => task.date));
  const counts = new Map();
  let scrapCount = 0;
  for (const scrap of data.scraps) {
    const date = lastScrapSave(scrap);
    if (!date?.startsWith(key + '-')) continue;
    days.add(date);
    counts.set(scrap.boardId, (counts.get(scrap.boardId) || 0) + 1);
    scrapCount++;
  }
  const boards = data.boards.filter((board) => counts.has(board.id))
    .map((board) => ({ name: boardDisplayName(board), count: counts.get(board.id) }))
    .sort((a, b) => b.count - a.count);
  const events = new Map();
  const lastDay = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  for (let day = 1; day <= lastDay; day++) {
    const date = key + '-' + number(day);
    for (const event of eventsFor(date)) {
      events.set(event.id, event);
      days.add(date);
    }
  }
  const listedEvents = [...events.values()]
    .sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start))
    .map((event) => ({ title: event.title, date: event.date, lastDate: lastCalendarDay(event) }));
  const canvas = byId('monthly-receipt');
  drawMonthlyReceipt(canvas, {
    key, name: plannerDisplayName(), tasks, events: listedEvents, boards, scrapCount, days: days.size,
    monthLabel: month.toLocaleDateString(plannerLocale(), { month: 'long', year: 'numeric' }),
  });
  const download = byId('download-receipt');
  download.href = canvas.toDataURL('image/png');
  download.download = 'planner-receipt-' + key + '.png';
  byId('recap-dialog').showModal();
};

const historyList = byId('history-list');
const historyEntries = [...releaseHistory].reverse();
if (unreleasedChanges.length) historyEntries.unshift(['Unreleased', ...unreleasedChanges]);

function renderHistory() {
  historyList.replaceChildren(...historyEntries.map(([version, ...notes]) => {
    const entry = element('li', 'history-entry');
    const heading = element('h3', 'history-version', version === 'Unreleased' ? tr(version) : version);
    if (version !== 'Unreleased') {
      const [, minor = 0, patch = 0] = version.slice(1).split('.').map(Number);
      const kind = patch > 0 ? 'Patch' : minor > 0 ? 'Minor' : 'Major';
      heading.append(element('span', 'release-kind', tr(kind)));
    }
    entry.append(heading);
    const noteElements = notes.map((note) => {
      const korean = plannerLanguage === 'ko' ? koreanReleaseNotes.get(note) : undefined;
      const item = element(notes.length === 1 ? 'p' : 'li', '', korean || note);
      item.lang = korean ? 'ko' : 'en';
      return item;
    });
    if (noteElements.length === 1) {
      entry.append(noteElements[0]);
    } else {
      const changes = element('ul', 'release-notes');
      changes.append(...noteElements);
      entry.append(changes);
    }
    return entry;
  }));
}
byId('open-history').onclick = () => {
  byId('history-dialog').showModal();
  historyList.scrollTop = 0;
};

for (const [form, input] of [['task-form', 'task-input'], ['day-form', 'day-input']]) {
  byId(form).onsubmit = (event) => {
    event.preventDefault();
    addTask(byId(input), form === 'day-form' ? activeDay : '');
  };
}
byId('edit-form').onsubmit = (event) => {
  event.preventDefault();
  const title = byId('edit-title').value.trim();
  if (!title) return;
  const tags = taskTagEditor.read();
  const date = byId('edit-date').value;
  const tasks = data.tasks.map((task) => task.id === activeTask ? { ...task, title, date, tags } : task);
  const taskTags = [...new Set([...data.taskTags, ...tags])];
  if (save({ ...data, tasks, taskTags })) byId('task-dialog').close();
};
byId('delete-task').onclick = () => {
  if (save({ ...data, tasks: data.tasks.filter((task) => task.id !== activeTask) })) byId('task-dialog').close();
};
byId('delete-scrap').onclick = () => {
  if (save({ ...data, scraps: data.scraps.filter((scrap) => scrap.id !== activeScrap) })) byId('scrap-dialog').close();
};
byId('scrap-image').onchange = () => updateScrapImageControls(data.scraps.find((scrap) => scrap.id === activeScrap));
byId('remove-scrap-image').onclick = () => {
  const input = byId('scrap-image');
  input.value = '';
  const scrap = data.scraps.find((item) => item.id === activeScrap);
  scrapImageRemoved = Boolean(scrap?.image);
  updateScrapImageControls(scrap);
  input.focus();
};
byId('scrap-form').onsubmit = async (event) => {
  event.preventDefault();
  const error = byId('scrap-error');
  error.textContent = '';
  const session = scrapSession;
  const fields = scrapFields();
  const id = activeScrap || crypto.randomUUID();
  const previous = data.scraps.find((scrap) => scrap.id === id);
  const file = byId('scrap-image').files[0];
  const boardId = byId('scrap-board').value;
  const title = byId('scrap-title').value.trim();
  const note = byId('scrap-note').value.trim();
  const linkInput = byId('scrap-link').value.trim();
  const link = parseWebUrl(linkInput)?.href || '';
  if (linkInput && !link) {
    error.textContent = tr('Use an http or https link.');
    return;
  }
  if (!title && !note && !link && !file && !previous?.image) {
    error.textContent = tr('Add a title, note, link, or image.');
    return;
  }
  clearTimeout(previewTimer);
  previewCheck++;
  let image = scrapImageRemoved ? '' : previous?.image || '';
  if (file) {
    if (!rasterImageMime.test(file.type) || file.size > maxImageBytes) {
      error.textContent = tr('Choose a supported photo or bitmap image up to 20 MB.');
      return;
    }
    try {
      image = await storeImage(file, 1600, 512 * 1024);
    } catch {
      if (byId('scrap-dialog').open && session === scrapSession) error.textContent = tr('Could not process that image. Try a smaller file or another format.');
      return;
    }
  }
  let preview = draftPreview;
  const behance = Boolean(behanceProjectInfo(link));
  const lookup = behance ? previous?.link !== link : link && !previewSetupHint(link);
  let author = '';
  if (lookup && !preview && scrapFields() === fields) {
    try {
      if (!behance) showDraftHint(tr('Loading preview…'));
      preview = await loadPreview(link);
      if (behance) author = preview.author;
    } catch {
      // Links can still be saved when a source does not provide metadata.
    }
  }
  if (!byId('scrap-dialog').open || session !== scrapSession) return;
  if (scrapFields() !== fields || byId('scrap-image').files[0] !== file) {
    error.textContent = tr('Your scrap changed while saving. Select Save scrap again.');
    return;
  }
  const updatedOn = keyFor(new Date());
  const createdOn = previous ? previous.createdOn : updatedOn;
  const previewTitle = scrapPreviewTitle(link, preview);
  const useSuggestion = !title || title === suggestedTitle;
  const savedTitle = behance && lookup && useSuggestion && previewTitle ? previewTitle : title || previewTitle;
  const titleFromPreview = Boolean(savedTitle && useSuggestion);
  const savedNote = withBehanceCredit(note, author ? tr('By {name}', { name: author }) : '');
  if (behance) preview = previous?.link === link ? previous.preview : undefined;
  const scrap = { ...previous, id, title: savedTitle, titleFromPreview, note: savedNote, link, image, preview, boardId, createdOn, updatedOn };
  if (previous && savedNote !== (previous.note || '') && previous.postits?.length) {
    scrap.postits = postitsWithEditedText(scrapPostits(previous), savedNote);
  }
  const scraps = previous ? data.scraps.map((item) => item.id === id ? scrap : item) : [...data.scraps, scrap];
  const message = boardId === activeBoard ? '' : tr('Saved to {name}', { name: boardDisplayName(data.boards.find((board) => board.id === boardId)) });
  if (save({ ...data, scraps }, message)) byId('scrap-dialog').close();
  else error.textContent = plannerSaveError('Browser storage is full. Try a smaller image.');
};

// Clear view and editor state when switching between account and guest records.
function replaceOpenPlanner(planner) {
  hostedPreviewCooldown = undefined;
  lastHostedPreviewError = undefined;
  for (const dialog of document.querySelectorAll('dialog[open]')) {
    if (dialog.id === 'scrapbook-links-dialog' && scrapbookTokenInAddress()) continue;
    if (dialog.id === 'shared-scrapbook-profile-dialog' && sharedGallery) continue;
    if (!['account-dialog', 'usage-pause-dialog'].includes(dialog.id)) dialog.close();
  }
  activeDay = '';
  activeTask = '';
  activeEvent = '';
  activeScrap = '';
  draggedTask = '';
  byId('task-input').value = '';
  byId('day-input').value = '';
  byId('status').textContent = '';
  data = planner ?? browserPlanner;
  activeBoard = data.boards[0]?.id || '';
  selectedTag = data.taskTags[0] || '';
  showingBoardOverview = false;
  if (!sharedGallery) view('planner');
  render();
}

const accountMessages = {
  connecting: 'Connecting to account storage…',
  'connect-error': 'Couldn’t connect. Your browser planner is still available.',
  guest: 'Sign in to save your planner and open it on another device.',
  redirecting: 'Opening Google sign-in…',
  'login-error': 'Google sign-in didn’t finish. Please try again.',
  'logout-error': 'Couldn’t sign out. Please try again.',
  deleted: 'Your Study Planner account was deleted.',
  loading: 'Loading your account planner…',
  'load-error': 'Couldn’t load your account planner. Please try again.',
  'setup-required': 'Account storage setup is incomplete. Try again after setup.',
  'usage-paused': cloudPauseMessage,
  new: 'This account has a fresh planner. You can copy in this browser’s records.',
  saving: 'Saving to your account…',
  saved: 'Saved to your account.',
  'save-error': 'Account save failed. Retry or download a backup before closing this tab.',
  conflict: 'Another tab or device saved a newer copy. Back up your changes before loading that copy.',
};

const profileMessages = {
  loading: 'Loading your profile…',
  'load-error': 'Couldn’t load your profile.',
  'setup-required': 'Profile storage setup is incomplete. Try again after setup.',
  'usage-paused': cloudPauseMessage,
  saving: 'Saving your profile…',
  saved: 'Profile saved.',
  'save-error': 'Couldn’t save your profile. Try again.',
};
let profileDraft;

function renderServicePause() {
  const { scope, until } = servicePause;
  byId('usage-pause-message').textContent = tr(scope === 'preview'
    ? 'Automatic Pinterest previews are paused. You can still save links and add images.'
    : 'Account storage and automatic previews are taking a short break. Guest records are still available.');
  const time = byId('usage-pause-time');
  time.hidden = until <= Date.now();
  if (!time.hidden) {
    const formatted = new Intl.DateTimeFormat(plannerLocale(), { dateStyle: 'medium', timeStyle: 'short' }).format(until);
    time.textContent = tr('Try again after {time}.', { time: formatted });
  }
}

function showServicePause(scope, until) {
  if (servicePause?.scope === scope && servicePause.until > Date.now()) return;
  servicePause = { scope, until };
  renderServicePause();
  const dialog = byId('usage-pause-dialog');
  if (!dialog.open) dialog.showModal();
}

function renderProfileSummary(prefix, profile) {
  byId(prefix + '-name').textContent = profile?.display_name || '';
  const bio = byId(prefix + '-bio');
  bio.textContent = profile?.bio || '';
  bio.hidden = !profile?.bio;
  const avatar = byId(prefix + '-avatar');
  const initial = byId(prefix + '-initial');
  const image = safeRasterImage(profile?.avatar);
  if (image) {
    if (avatar.getAttribute('src') !== image) avatar.setAttribute('src', image);
  } else avatar.removeAttribute('src');
  avatar.hidden = !image;
  initial.hidden = Boolean(image);
  initial.textContent = Array.from(profile?.display_name || '')[0]?.toLocaleUpperCase(plannerLocale()) || '';
}

function renderPlannerProfile({ userId, profile, profileStatus }, bothFailed) {
  if (profileDraft && profileDraft.userId !== userId) {
    profileDraft = null;
    byId('account-profile-display-name').value = '';
    byId('account-profile-photo').value = '';
    byId('account-profile-bio-input').value = '';
  }
  const editing = Boolean(profileDraft);
  const saving = Boolean(profileDraft?.saving);
  byId('account-profile').hidden = !userId || bothFailed;
  byId('account-profile-summary').hidden = !profile || editing;
  renderProfileSummary('account-profile', profile);

  const message = saving ? profileMessages.saving : profileMessages[profileStatus];
  byId('account-profile-status').hidden = !message;
  byId('account-profile-status').textContent = message ? tr(message) : '';
  const edit = byId('edit-account-profile');
  edit.hidden = editing || !['ready', 'saved', 'save-error'].includes(profileStatus);
  edit.textContent = tr(profile ? 'Edit profile' : 'Create profile');
  byId('retry-account-profile').hidden = bothFailed || !accountNeedsReload(profileStatus);
  byId('account-profile-form').hidden = !editing;
  byId('account-profile-display-name').disabled = saving;
  byId('account-profile-bio-input').disabled = saving;
  const photo = byId('account-profile-photo');
  photo.disabled = saving;
  const remove = byId('remove-account-profile-photo');
  remove.hidden = !editing || !(photo.files.length || profileDraft.avatar);
  remove.disabled = saving;
  byId('cancel-account-profile').disabled = saving;
  byId('save-account-profile').disabled = saving;
  const error = byId('account-profile-error');
  error.hidden = !profileDraft?.error;
  error.textContent = profileDraft?.error ? tr(profileDraft.error) : '';
}

function configurePlannerProfile() {
  const form = byId('account-profile-form');
  const nameInput = byId('account-profile-display-name');
  const photo = byId('account-profile-photo');
  const bioInput = byId('account-profile-bio-input');
  const edit = byId('edit-account-profile');
  const render = () => renderPlannerAccount(plannerCloud.state());
  const closeEditor = () => {
    profileDraft = null;
    nameInput.value = '';
    photo.value = '';
    bioInput.value = '';
    render();
    edit.focus();
  };

  edit.onclick = () => {
    const { userId, profile, suggestedName } = plannerCloud.state();
    if (!userId) return;
    const name = profile?.display_name ?? (typeof suggestedName === 'string' ? suggestedName.trim() : '');
    profileDraft = { userId, avatar: profile?.avatar || '' };
    nameInput.value = Array.from(name).slice(0, 40).join('');
    photo.value = '';
    bioInput.value = profile?.bio || '';
    render();
    nameInput.focus();
  };
  byId('retry-account-profile').onclick = () => plannerCloud.retryProfile();
  byId('cancel-account-profile').onclick = closeEditor;
  byId('remove-account-profile-photo').onclick = () => {
    if (!profileDraft || profileDraft.saving) return;
    photo.value = '';
    profileDraft.avatar = '';
    profileDraft.error = '';
    render();
    photo.focus();
  };
  photo.onchange = () => {
    if (!profileDraft) return;
    profileDraft.error = '';
    render();
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    const draft = profileDraft;
    if (!draft || draft.saving) return;
    const name = nameInput.value.trim();
    const bio = bioInput.value.trim();
    const file = photo.files[0];
    if (!name || Array.from(name).length > 40) {
      draft.error = 'Enter a display name up to 40 characters.';
      render();
      nameInput.focus();
      return;
    }
    if (Array.from(bio).length > 140) {
      draft.error = 'Keep the bio or status to 140 characters.';
      render();
      bioInput.focus();
      return;
    }
    if (file && (!/^image\/(png|jpeg|webp|gif|avif)$/.test(file.type) || file.size > maxImageBytes)) {
      draft.error = 'Choose a PNG, JPEG, WebP, GIF, or AVIF image up to 20 MB.';
      render();
      return;
    }
    draft.error = '';
    draft.saving = true;
    render();
    try {
      const avatar = file ? await storeImage(file, 192, 72 * 1024) : draft.avatar;
      if (draft !== profileDraft) return;
      const saved = await plannerCloud.saveProfile(draft.userId, { display_name: name, avatar, bio });
      if (saved && draft === profileDraft) closeEditor();
    } catch {
      draft.error = 'Could not read that photo.';
    } finally {
      if (draft === profileDraft) {
        draft.saving = false;
        render();
      }
    }
  };
}

function renderPlannerAccount(state) {
  const { email, signedIn, ready, dirty, empty, status, busy, profileStatus } = state;
  const label = byId('account-email');
  label.hidden = !email;
  label.textContent = email;
  const canImport = empty && hasBrowserPlanner();
  const bothFailed = accountNeedsReload(status) && accountNeedsReload(profileStatus);
  let message = accountMessages[status];
  if (status === 'new' && !canImport) message = 'Your account planner is ready.';
  if (bothFailed) {
    const knownFailure = ['usage-paused', 'setup-required'].find((kind) => [status, profileStatus].includes(kind));
    message = knownFailure ? accountMessages[knownFailure] : 'Couldn’t load your account data. Please try again.';
  }
  byId('account-status').textContent = tr(message);
  byId('account-sign-in').hidden = signedIn || !['guest', 'login-error', 'deleted'].includes(status);
  byId('account-import').hidden = !canImport;
  byId('account-import').disabled = busy;
  byId('account-retry').hidden = !accountNeedsReload(status) && !['connect-error', 'save-error'].includes(status);
  byId('account-download').hidden = !dirty;
  byId('account-use-cloud').hidden = !(ready && status === 'conflict');
  byId('account-sign-out').hidden = !signedIn;
  renderPlannerProfile(state, bothFailed);
  const accountActionBusy = busy || Boolean(profileDraft?.saving);
  byId('account-sign-out').disabled = accountActionBusy;
  byId('open-account-delete').hidden = !signedIn;
  byId('open-account-delete').disabled = accountActionBusy;
}

function configureAccountDeletion() {
  const dialog = byId('account-delete-dialog');
  const close = dialog.querySelector('.close');
  const cancel = byId('cancel-account-delete');
  const confirm = byId('confirm-account-delete');
  const status = byId('account-delete-status');
  let userId;
  byId('open-account-delete').onclick = () => {
    const state = plannerCloud.state();
    if (!state.userId || state.busy) return;
    userId = state.userId;
    byId('account-delete-email').textContent = state.email;
    status.textContent = '';
    dialog.showModal();
  };
  cancel.onclick = () => dialog.close();
  dialog.addEventListener('cancel', (event) => {
    if (confirm.disabled) event.preventDefault();
  });
  confirm.onclick = async () => {
    if (confirm.disabled) return;
    close.disabled = cancel.disabled = confirm.disabled = true;
    status.textContent = tr('Deleting your account…');
    const deleted = await plannerCloud.deleteAccount(userId);
    close.disabled = cancel.disabled = confirm.disabled = false;
    if (deleted) {
      if (dialog.open) dialog.close();
      byId('account-sign-in').focus();
    } else if (dialog.open) {
      status.textContent = tr('Couldn’t confirm account deletion. Please try again.');
      confirm.focus();
    }
  };
}

function configurePlannerAccount() {
  if (!plannerCloudConfig.projectUrl || !plannerCloudConfig.publishableKey || !/^https?:$/.test(window.location?.protocol)) return;
  const accountDialog = byId('account-dialog');
  let returning = false;
  let previousStatus = '';
  try {
    returning = sessionStorage.getItem(plannerOAuthMarker) === '1';
    sessionStorage.removeItem(plannerOAuthMarker);
  } catch {
    // Login can still proceed when session storage is unavailable.
  }
  const callbackParams = new URLSearchParams(window.location.search);
  const callbackHash = new URLSearchParams(window.location.hash.slice(1));
  const oauthFailed = callbackParams.has('error') || callbackHash.has('error');
  returning ||= oauthFailed;
  const showAccount = () => {
    renderPlannerAccount(plannerCloud.state());
    if (!accountDialog.open) accountDialog.showModal();
  };
  const warnBeforeClosing = (event) => {
    event.preventDefault();
    event.returnValue = true;
  };
  plannerCloud = createPlannerCloud({
    connect: () => connectPlannerCloud((until) => {
      accountUsageRetryAt = until;
      showServicePause('account', until);
    }),
    readPlanner: validatePlannerBackup,
    emptyPlanner: () => ({ ...emptyPlanner(), settings: { ...defaultSettings, language: browserPlanner.settings.language } }),
    oauthFailed,
    onPlanner: replaceOpenPlanner,
    onChange(state) {
      renderPlannerAccount(state);
      if (state.dirty) window.addEventListener('beforeunload', warnBeforeClosing);
      else window.removeEventListener('beforeunload', warnBeforeClosing);
      if (returning && !['connecting', 'loading'].includes(state.status)) {
        returning = false;
        if (!byId('usage-pause-dialog').open) showAccount();
      }
      if (state.status !== previousStatus && ['save-error', 'conflict'].includes(state.status)) {
        announce(tr(accountMessages[state.status]));
      }
      previousStatus = state.status;
    },
  });
  byId('open-account').hidden = false;
  byId('open-account').onclick = showAccount;
  configurePlannerProfile();
  configureAccountDeletion();
  byId('account-sign-in').onclick = async () => {
    try {
      sessionStorage.setItem(plannerOAuthMarker, '1');
    } catch {
      // The account is still available from the top bar after login.
    }
    if (await plannerCloud.signIn() === false) {
      try {
        sessionStorage.removeItem(plannerOAuthMarker);
      } catch {
        // The status in the account dialog is still available.
      }
    }
  };
  byId('account-sign-out').onclick = () => {
    if (plannerCloud.state().dirty && !window.confirm(tr('Sign out and discard changes that haven’t saved to your account?'))) return;
    void plannerCloud.signOut();
  };
  byId('account-import').onclick = () => {
    if (!plannerCloud.state().empty) return;
    try {
      save(validatePlannerBackup(browserPlanner));
    } catch (error) {
      byId('account-status').textContent = error.message;
    }
  };
  byId('account-retry').onclick = () => plannerCloud.retry();
  byId('account-download').onclick = () => downloadPlannerBackup(accountDialog);
  byId('account-use-cloud').onclick = () => {
    if (window.confirm(tr('Load the account copy and discard unsaved changes in this tab?'))) void plannerCloud.useCloud();
  };
  window.addEventListener('online', () => {
    if (plannerCloud.state().status === 'save-error') void plannerCloud.retry();
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) plannerCloud.resetRedirect();
  });
  void plannerCloud.start();
}

render();
byId('startup-status').hidden = true;
configurePlannerAccount();
configureScrapbookSharing();
configureScrapbookTools();
configureScrapbookTrash();
