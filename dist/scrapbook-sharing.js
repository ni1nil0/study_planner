const scrapbookTokenPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

function scrapbookTokenInAddress(url = window.location) {
  const token = new URLSearchParams(url.hash?.slice(1)).get('scrapbook');
  return scrapbookTokenPattern.test(token || '') ? token : '';
}

function scrapbookShareUrl(token) {
  const url = new URL(plannerCloudConfig.publicSiteUrl);
  url.hash = 'scrapbook=' + token;
  return url.href;
}

function tokenFromScrapbookLink(value) {
  const url = parseWebUrl(value);
  const site = new URL(plannerCloudConfig.publicSiteUrl);
  if (!url || url.origin !== site.origin
      || ![site.pathname, site.pathname + 'index.html'].includes(url.pathname)) return '';
  return scrapbookTokenInAddress(url);
}

function clearScrapbookAddress() {
  if (!scrapbookTokenInAddress()) return;
  const url = new URL(window.location.href);
  url.hash = '';
  window.history.replaceState(null, '', url);
}

function scrapbookSetupMissing(error) {
  return ['42P01', '42703', 'PGRST202', 'PGRST204', 'PGRST205'].includes(error?.code);
}

function showSharedScrapbookProfile(profile) {
  byId('open-shared-scrapbook-profile').hidden = !profile;
  renderProfileSummary('shared-scrapbook-profile', profile);
  const dialog = byId('shared-scrapbook-profile-dialog');
  if (!profile && dialog.open) dialog.close();
}

async function readSharedScrapbook(token, signal) {
  // The shared view uses the public credential only, even when the viewer is signed in.
  const { projectUrl, publishableKey } = plannerCloudConfig;
  const response = await fetch(new URL('/rest/v1/rpc/read_scrapbook_link', projectUrl), {
    method: 'POST',
    headers: { apikey: publishableKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_token: token }),
    cache: 'no-store',
    signal,
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw Object.assign(new Error('Scrapbook lookup failed'), { code: error?.code });
  }
  const book = await response.json();
  if (typeof book?.name !== 'string' || !Array.isArray(book.scraps)) return null;

  const text = (value) => typeof value === 'string' ? value : '';
  const scraps = book.scraps.filter((scrap) => scrap && typeof scrap === 'object').map((scrap, index) => ({
    id: String(index), title: text(scrap.title), note: text(scrap.note),
    link: parseWebUrl(scrap.link)?.href || '', image: safeImageSource(scrap.image), postits: scrap.postits,
    preview: { title: text(scrap.preview?.title), image: safeImageSource(scrap.preview?.image) },
  }));
  const profile = text(book.profile?.display_name).trim() ? {
    display_name: book.profile.display_name.slice(0, 40),
    avatar: safeRasterImage(book.profile.avatar),
    bio: text(book.profile.bio).slice(0, 140),
  } : null;
  return { name: book.name, scraps, profile };
}

function configureScrapbookSharing() {
  const dialog = byId('scrapbook-links-dialog');
  const share = byId('share-scrapbook');
  const signIn = byId('scrapbook-share-account');
  const accountButton = byId('scrapbook-share-sync');
  const create = byId('create-scrapbook-link');
  const actions = byId('scrapbook-link-actions');
  const revoke = byId('revoke-scrapbook-link');
  const profileOption = byId('scrapbook-share-profile');
  const output = byId('scrapbook-link-output');
  const shareStatus = byId('scrapbook-share-status');
  const openStatus = byId('scrapbook-open-status');
  const input = byId('shared-scrapbook-url');
  const open = byId('open-shared-scrapbook-submit');
  let owner;
  let lookup;

  function showSyncProblem(status) {
    const messages = {
      'not-ready': 'Open Account to check whether your planner has loaded.',
      conflict: 'Another device saved a newer planner. Resolve the sync conflict in Account before sharing.',
      'save-error': 'The board’s changes could not sync. Open Account to retry saving.',
      missing: 'This board could not be found in the saved account planner. Check your saved copy in Account.',
      'sign-in': 'Sign in again to manage this scrapbook link.',
    };
    accountButton.hidden = false;
    shareStatus.textContent = tr(status === 'save-error' && cloudStoragePaused() ? cloudPauseMessage : messages[status]);
  }

  function showLink(link) {
    output.value = link ? scrapbookShareUrl(link.token) : '';
    profileOption.checked = link?.show_profile === true;
    actions.hidden = !link;
    create.hidden = Boolean(link);
  }

  async function changeLink(action) {
    const current = owner;
    if (!current || current.busy) return;
    const isCurrent = () => owner === current && dialog.open && plannerCloud.state().userId === current.userId;
    if (!isCurrent()) return;
    current.busy = create.disabled = revoke.disabled = profileOption.disabled = true;
    accountButton.hidden = true;
    try {
      if (action === 'create') {
        if (plannerCloud.state().dirty) shareStatus.textContent = tr('Syncing your board before sharing…');
        const sync = await plannerCloud.saveBeforeSharing(current.userId);
        if (!isCurrent()) return;
        if (sync !== 'saved') {
          showSyncProblem(sync);
          return;
        }
      }
      shareStatus.textContent = tr('Working on the share link…');
      const link = await plannerCloud.scrapbookLink(current.boardId, action, profileOption.checked);
      if (!isCurrent()) return;
      if (action === 'create' && !link) {
        showSyncProblem('missing');
        return;
      }
      current.link = link;
      showLink(link);
      if (action === 'revoke') shareStatus.textContent = tr('Share link turned off.');
      else if (action === 'profile') shareStatus.textContent = tr(link
        ? 'Profile sharing updated.' : 'This scrapbook link is no longer available.');
      else shareStatus.textContent = '';
    } catch (error) {
      if (!isCurrent()) return;
      profileOption.checked = current.link?.show_profile === true;
      const message = scrapbookSetupMissing(error)
        ? 'Scrapbook sharing needs the latest scrapbook-sharing.sql setup in Supabase.'
        : {
          SIGN_IN_REQUIRED: 'Sign in again to manage this scrapbook link.',
          PGRST301: 'Sign in again to manage this scrapbook link.',
          PGRST303: 'Sign in again to manage this scrapbook link.',
          42501: 'Your account does not have permission to manage this scrapbook link.',
          PLANNER_CLOUD_PAUSED: cloudPauseMessage,
        }[error?.code] || 'Could not manage the share link. Try again.';
      shareStatus.textContent = tr(message);
    } finally {
      if (owner === current) current.busy = create.disabled = revoke.disabled = profileOption.disabled = false;
    }
  }

  function showDialog(boardId) {
    const state = plannerCloud?.state();
    const userId = state?.userId;
    owner = boardId && userId && state.ready ? { boardId, userId } : null;
    share.hidden = !boardId;
    signIn.hidden = Boolean(userId) || !plannerCloud;
    create.hidden = actions.hidden = accountButton.hidden = true;
    create.disabled = revoke.disabled = profileOption.disabled = open.disabled = false;
    profileOption.checked = false;
    output.value = input.value = shareStatus.textContent = openStatus.textContent = '';
    dialog.showModal();
    if (owner) void changeLink('read');
    else if (boardId && userId) showSyncProblem('not-ready');
  }

  async function openBook(token) {
    if (!token) {
      openStatus.textContent = tr('Paste a Study Planner scrapbook link.');
      return;
    }
    lookup?.abort();
    const request = new AbortController();
    lookup = request;
    open.disabled = true;
    openStatus.textContent = tr('Opening shared scrapbook…');
    try {
      const book = await readSharedScrapbook(token, request.signal);
      if (lookup !== request || !dialog.open) return;
      if (!book || !book.scraps.length) {
        openStatus.textContent = tr(book ? 'This shared scrapbook is empty.' : 'This scrapbook link is no longer available.');
        return;
      }
      dialog.close();
      showScrapGallery(book.name, book.scraps, true);
      showSharedScrapbookProfile(book.profile);
      const url = new URL(window.location.href);
      url.hash = 'scrapbook=' + token;
      window.history.replaceState(null, '', url);
    } catch (error) {
      if (lookup === request && dialog.open) openStatus.textContent = tr(scrapbookSetupMissing(error)
        ? 'Scrapbook sharing is still being set up. Try again later.' : 'Could not open the scrapbook. Try again.');
    } finally {
      if (lookup === request) {
        lookup = undefined;
        open.disabled = false;
      }
    }
  }

  byId('open-scrapbook-links').onclick = () => {
    if (closeGalleryPostit()) showDialog(sharedGallery ? '' : activeBoard);
  };
  signIn.onclick = accountButton.onclick = () => {
    dialog.close();
    byId('open-account').onclick();
  };
  create.onclick = () => changeLink('create');
  profileOption.onchange = () => changeLink('profile');
  byId('open-shared-scrapbook-profile').onclick = () => {
    if (sharedGallery && !byId('open-shared-scrapbook-profile').hidden) byId('shared-scrapbook-profile-dialog').showModal();
  };
  revoke.onclick = () => {
    if (window.confirm(tr('Turn off this link for everyone who has it?'))) void changeLink('revoke');
  };
  byId('copy-scrapbook-link').onclick = async () => {
    try {
      await navigator.clipboard.writeText(output.value);
      if (dialog.open) shareStatus.textContent = tr('Link copied.');
    } catch {
      output.focus();
      output.select();
      shareStatus.textContent = tr('Select and copy the link.');
    }
  };
  byId('open-shared-scrapbook').onsubmit = (event) => {
    event.preventDefault();
    void openBook(tokenFromScrapbookLink(input.value.trim()));
  };
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    owner = null;
    lookup?.abort();
    lookup = undefined;
    if (!sharedGallery) clearScrapbookAddress();
  });

  const token = scrapbookTokenInAddress();
  if (token) {
    showDialog('');
    input.value = scrapbookShareUrl(token);
    void openBook(token);
  }
}
