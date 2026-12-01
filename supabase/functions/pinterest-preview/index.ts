import { createClient } from 'npm:@supabase/supabase-js@2.120.0';
import { createPinterestHandler, fetchPinterestPreview } from './preview.mjs';

const env = (name: string) => Deno.env.get(name);
const url = env('SUPABASE_URL')!;
const keyFrom = (name: string) => JSON.parse(env(name) ?? '{}').default as string | undefined;
const options = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
// Use the public client for identity checks and keep the privileged cache calls in the Edge Function.
const auth = createClient(url, keyFrom('SUPABASE_PUBLISHABLE_KEYS') ?? env('SUPABASE_ANON_KEY')!, options);
const admin = createClient(url, keyFrom('SUPABASE_SECRET_KEYS') ?? env('SUPABASE_SERVICE_ROLE_KEY')!, options);

Deno.serve(createPinterestHandler({
  origin: env('PINTEREST_PREVIEW_ORIGIN') ?? 'https://ni1nil0.github.io',
  localOrigin: env('PINTEREST_PREVIEW_ALLOW_LOCAL') === 'true' ? 'http://127.0.0.1:8000' : undefined,
  isEnabled: () => env('PINTEREST_PREVIEWS_ENABLED') !== 'false',
  lookup: (pin: Parameters<typeof fetchPinterestPreview>[0]) => fetchPinterestPreview(pin, fetch, (attempts) => {
    console.warn('Pinterest preview unavailable', JSON.stringify(attempts));
  }),
  async authenticate(header: string | null) {
    const token = header?.match(/^Bearer (\S+)$/i)?.[1];
    if (!token || token.length > 8192) return null;
    const { data, error } = await auth.auth.getClaims(token);
    const claims = data?.claims;
    return !error && claims?.role === 'authenticated' && claims.is_anonymous !== true && claims.sub
      ? claims.sub : null;
  },
  async reserve(user: string, pin: string) {
    const { data, error } = await admin.rpc('reserve_pinterest_preview', { p_user: user, p_pin: pin });
    if (error) throw error;
    return data;
  },
  async finish(pin: string, ticket: string, payload: Record<string, string> | null) {
    const { error } = await admin.rpc('finish_pinterest_preview', { p_pin: pin, p_ticket: ticket, p_payload: payload });
    if (error) throw error;
  },
}));
