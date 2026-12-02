const plannerCloudLimit = 9 * 1024 * 1024;
const localPagesPreview = document.documentElement.dataset.localPreview === 'true';
const plannerOAuthMarker = localPagesPreview ? 'study-planner-pages-preview-oauth' : 'study-planner-oauth';

// Services can send Retry-After as seconds or as an HTTP date. Use a fallback for missing headers.
function usageRetryAt(response, fallbackSeconds) {
  const now = Date.now();
  const value = response.headers.get('Retry-After');
  const delay = /^\d+$/.test(value || '') ? Number(value) * 1000 : Date.parse(value || '') - now;
  return now + Math.min(86400000, Number.isFinite(delay) && delay > 0 ? delay : fallbackSeconds * 1000);
}

function loadPlannerCloudSdk() {
  if (window.supabase?.createClient) return Promise.resolve(window.supabase);
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0';
    script.onload = () => {
      if (window.supabase?.createClient) resolve(window.supabase);
      else reject(new Error('Supabase client unavailable'));
    };
    script.onerror = () => {
      script.remove();
      reject(new Error('Could not load the Supabase client'));
    };
    document.head.append(script);
  });
}

// Construct the Supabase transport for sign-in, per-account records, and hosted Pinterest previews.
async function connectPlannerCloud(onPause = () => {}) {
  const { projectUrl, publishableKey } = plannerCloudConfig;
  const url = new URL(projectUrl);
  if (url.protocol !== 'https:' || !publishableKey.startsWith('sb_publishable_')) {
    throw new Error('Invalid planner cloud configuration');
  }
  const { createClient } = await loadPlannerCloudSdk();
  const auth = { flowType: 'pkce', detectSessionInUrl: true };
  if (localPagesPreview) auth.storageKey = 'study-planner-pages-preview-auth';
  let restrictedUntil = 0;
  function pauseCloud(response) {
    restrictedUntil = usageRetryAt(response, response.status === 402 ? 900 : 60);
    onPause(restrictedUntil);
  }
  function pausedResponse() {
    return Response.json({ code: 'PLANNER_CLOUD_PAUSED', error: 'cloud_paused', message: 'Account storage is paused.' }, {
      status: 402,
      headers: { 'Retry-After': String(Math.max(1, Math.ceil((restrictedUntil - Date.now()) / 1000))) },
    });
  }
  const client = createClient(url.origin, publishableKey, {
    auth,
    global: {
      async fetch(input, init) {
        const requestUrl = new URL(typeof input === 'string' ? input : input.url || input.href);
        const accountData = requestUrl.origin === url.origin && requestUrl.pathname.startsWith('/rest/v1/');
        if (accountData && restrictedUntil > Date.now()) return pausedResponse();
        const response = await fetch(input, init);
        if (!accountData || ![402, 429].includes(response.status)) return response;
        if (restrictedUntil <= Date.now()) pauseCloud(response);
        return pausedResponse();
      },
    },
  });
  const select = (userId) => client.from('study_planners').select('planner,revision').eq('user_id', userId);
  return {
    listen(onSession) {
      client.auth.onAuthStateChange((event, session) => {
        // Query the database after the auth callback has released its lock.
        setTimeout(() => onSession(session?.user ?? null), 0);
      });
    },
    async signIn() {
      const { error } = await client.auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo: new URL('./', window.location.href).href },
      });
      if (error) throw error;
    },
    async signOut() {
      const { error } = await client.auth.signOut({ scope: 'local' });
      if (error) throw error;
    },
    async deleteAccount(userId) {
      const { data, error } = await client.auth.getSession();
      const session = data?.session;
      if (error || session?.user.id !== userId) return false;
      const response = await fetch(new URL('/functions/v1/delete-account', projectUrl), {
        method: 'POST',
        headers: {
          apikey: publishableKey,
          Authorization: 'Bearer ' + session.access_token,
          'X-Confirm-Account-Deletion': 'true',
        },
      });
      if (!response.ok || (await response.json()).deleted !== true) return false;
      // Clear this session without signing out a different account opened in another tab.
      try {
        const { data: current } = await client.auth.getSession();
        if (current?.session?.user.id === userId) await client.auth.signOut({ scope: 'local' });
      } catch {
        // The server has already confirmed the deletion.
      }
      return true;
    },
    async scrapbookLink(userId, boardId, action, showProfile) {
      const { data: session, error: sessionError } = await client.auth.getSession();
      if (sessionError) throw sessionError;
      if (session?.session?.user.id !== userId) throw Object.assign(new Error('Account changed'), { code: 'SIGN_IN_REQUIRED' });
      if (action === 'create') {
        const { data, error } = await client.rpc('create_scrapbook_link', { p_board: boardId });
        if (error) throw error;
        if (!data) return null;
      }
      const table = client.from('study_planner_scrapbook_links');
      if (action === 'revoke') {
        const { error } = await table.delete().eq('user_id', userId).eq('board_id', boardId);
        if (error) throw error;
        return null;
      }
      const columns = 'token,show_profile';
      const query = action === 'profile'
        ? table.update({ show_profile: showProfile }).select(columns)
        : table.select(columns);
      const { data, error } = await query.eq('user_id', userId).eq('board_id', boardId).maybeSingle();
      if (error) throw error;
      return data;
    },
    async pinterestPreview(userId, url, signal) {
      if (restrictedUntil > Date.now()) return pausedResponse();
      const { data, error } = await client.auth.getSession();
      const session = data?.session;
      if (error || !session || session.user.id !== userId) {
        return Response.json({ error: 'sign_in' }, { status: 401 });
      }
      const response = await fetch(new URL('/functions/v1/pinterest-preview', projectUrl), {
        method: 'POST',
        headers: {
          apikey: publishableKey,
          Authorization: 'Bearer ' + session.access_token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ url }),
        signal,
      });
      if (response.status === 402) {
        if (restrictedUntil <= Date.now()) pauseCloud(response);
        return pausedResponse();
      }
      return response;
    },
    async read(userId) {
      const { data, error } = await select(userId).maybeSingle();
      if (error) throw error;
      return data;
    },
    async readProfile(userId) {
      const { data, error } = await client.from('study_planner_profiles')
        .select('display_name,avatar,bio').eq('user_id', userId).maybeSingle();
      if (error) throw error;
      return data;
    },
    async writeProfile(userId, profile) {
      const { error } = await client.from('study_planner_profiles')
        .upsert({ user_id: userId, display_name: profile.display_name, avatar: profile.avatar, bio: profile.bio });
      if (error) throw error;
    },
    async write(userId, expected, revision, planner) {
      // Match the last known revision so a write from a second device can be detected.
      const table = client.from('study_planners');
      const { data, error } = await (expected
        ? table.update({ revision, planner }).eq('user_id', userId).eq('revision', expected)
        : table.insert({ user_id: userId, revision, planner }))
        .select('revision').maybeSingle();
      if (error && (expected || error.code !== '23505')) throw error;
      if (data) return true;
      // A retry may find the previous write after its response was lost.
      const latest = await select(userId).maybeSingle();
      if (latest.error) throw latest.error;
      return latest.data?.revision === revision;
    },
  };
}

function accountLoadFailure(error) {
  if (error?.code === 'PLANNER_CLOUD_PAUSED') return 'usage-paused';
  return ['PGRST204', 'PGRST205', '42P01', '42703'].includes(error?.code) ? 'setup-required' : 'load-error';
}

function accountNeedsReload(status) {
  return ['load-error', 'setup-required', 'usage-paused'].includes(status);
}

// Manage the current account and its save queue. UI callbacks keep the controller independent of the DOM.
function createPlannerCloud({ connect, onChange, onPlanner, readPlanner, emptyPlanner, oauthFailed = false }) {
  let remote;
  let account;
  let authStatus = 'connecting';

  function state() {
    const metadata = account?.user.user_metadata;
    return {
      userId: account?.user.id,
      email: account?.user.email || '',
      signedIn: Boolean(account),
      ready: Boolean(account?.ready),
      dirty: Boolean(account?.pending),
      empty: account?.ready && !account.revision && !account.pending,
      status: authStatus || account?.status || 'guest',
      busy: Boolean(account?.endingSession || account?.loading || account?.writing || account?.profileStatus === 'saving'),
      profile: account?.profile,
      profileStatus: account?.profileStatus,
      suggestedName: metadata?.full_name || metadata?.name,
    };
  }

  async function loadProfile(current) {
    if (current.endingSession || ['loading', 'saving'].includes(current.profileStatus)) return;
    current.profileStatus = 'loading';
    notify();
    try {
      current.profile = await remote.readProfile(current.user.id);
      current.profileStatus = 'ready';
    } catch (error) {
      current.profileStatus = accountLoadFailure(error);
    } finally {
      if (account === current) notify();
    }
  }

  function notify() {
    onChange(state());
  }

  async function load(current) {
    if (current.endingSession || current.loading || current.writing) return;
    current.loading = true;
    current.status = 'loading';
    notify();
    try {
      const row = await remote.read(current.user.id);
      if (account !== current) return;
      const value = row ? readPlanner(row.planner) : emptyPlanner();
      current.revision = row?.revision ?? null;
      current.ready = true;
      current.pending = null;
      current.attempt = null;
      current.status = row ? 'saved' : 'new';
      onPlanner(value);
    } catch (error) {
      current.status = current.pending ? 'conflict' : accountLoadFailure(error);
    } finally {
      current.loading = false;
      if (account === current) notify();
    }
  }

  function useSession(user) {
    if (authStatus === 'connecting') authStatus = oauthFailed && !user ? 'login-error' : '';
    if (account?.user.id === user?.id) {
      notify();
      return;
    }
    authStatus = '';
    const wasReady = account?.ready;
    account = user ? { user, ready: false, revision: null } : null;
    if (wasReady) onPlanner(null);
    if (account) {
      void load(account);
      void loadProfile(account);
    } else notify();
  }

  function flush(current = account) {
    if (current?.writing) return current.writing;
    if (!current?.ready || !current.pending || current.loading
        || current.status === 'conflict' || current.endingSession) return;
    current.status = 'saving';
    current.writing = Promise.resolve().then(() => writePending(current));
    notify();
    return current.writing;
  }

  async function writePending(current) {
    try {
      while (account === current && current.pending) {
        // Retry the same snapshot and revision after a failed response before sending newer edits.
        const attempt = current.attempt ??= { value: current.pending, revision: crypto.randomUUID() };
        const written = await remote.write(current.user.id, current.revision, attempt.revision, attempt.value);
        if (account !== current) return;
        if (!written) {
          current.status = 'conflict';
          return;
        }
        current.revision = attempt.revision;
        if (current.pending === attempt.value) current.pending = null;
        current.attempt = null;
      }
      current.status = 'saved';
    } catch {
      current.status = 'save-error';
    } finally {
      current.writing = false;
      if (account === current) notify();
    }
  }

  return {
    state,
    async saveBeforeSharing(userId) {
      const current = account;
      if (!current || current.user.id !== userId || current.endingSession) return 'sign-in';
      if (!current.ready || current.loading) return 'not-ready';
      await flush(current);
      if (account !== current || current.endingSession) return 'sign-in';
      if (current.status === 'conflict') return 'conflict';
      if (current.pending) return 'save-error';
      return 'saved';
    },
    async scrapbookLink(boardId, action = 'read', showProfile) {
      if (!account || account.endingSession) throw new Error('Sign in required');
      return remote.scrapbookLink(account.user.id, boardId, action, showProfile);
    },
    pinterestPreview(url, signal) {
      if (!account || account.endingSession) return Response.json({ error: 'sign_in' }, { status: 401 });
      return remote.pinterestPreview(account.user.id, url, signal);
    },
    async start() {
      if (remote) return;
      authStatus = 'connecting';
      notify();
      try {
        remote = await connect();
        remote.listen(useSession);
      } catch {
        remote = null;
        authStatus = 'connect-error';
        notify();
      }
    },
    async signIn() {
      if (!remote || account) return;
      authStatus = 'redirecting';
      notify();
      try {
        await remote.signIn();
      } catch {
        authStatus = 'login-error';
        notify();
        return false;
      }
      return true;
    },
    resetRedirect() {
      if (authStatus !== 'redirecting') return;
      authStatus = '';
      notify();
    },
    async signOut() {
      const current = account;
      if (!current || state().busy) return;
      current.endingSession = true;
      notify();
      try {
        await remote.signOut();
        if (account === current) useSession(null);
      } catch {
        if (account === current) authStatus = 'logout-error';
      } finally {
        current.endingSession = false;
        notify();
      }
    },
    async deleteAccount(userId) {
      const current = account;
      if (!current || current.user.id !== userId || state().busy) return false;
      current.endingSession = true;
      notify();
      try {
        if (!await remote.deleteAccount(userId)) return false;
        if (account === current) useSession(null);
        if (!account) authStatus = 'deleted';
        return true;
      } catch {
        return false;
      } finally {
        current.endingSession = false;
        notify();
      }
    },
    save(value) {
      if (!account?.ready || account.loading || account.endingSession) return false;
      account.pending = value;
      authStatus = '';
      void flush();
      return true;
    },
    retry() {
      if (!account) return this.start();
      const current = account;
      const reloadProfile = !current.ready && accountNeedsReload(current.profileStatus);
      const planner = current.ready ? flush(current) : load(current);
      return reloadProfile ? Promise.all([planner, loadProfile(current)]) : planner;
    },
    useCloud() {
      if (account) return load(account);
    },
    retryProfile() {
      if (account) return loadProfile(account);
    },
    async saveProfile(userId, value) {
      const current = account;
      if (!current || current.user.id !== userId || current.endingSession
          || !['ready', 'saved', 'save-error'].includes(current.profileStatus)) return false;
      current.profileStatus = 'saving';
      notify();
      try {
        await remote.writeProfile(userId, value);
        current.profile = value;
        current.profileStatus = 'saved';
        return current === account;
      } catch {
        current.profileStatus = 'save-error';
        return false;
      } finally {
        if (current === account) notify();
      }
    },
  };
}
