import { createClient } from 'npm:@supabase/supabase-js@2.120.0';
import { createAccountDeletionHandler } from './handler.mjs';

const env = (name: string) => Deno.env.get(name);
const url = env('SUPABASE_URL')!;
const keyFrom = (name: string) => JSON.parse(env(name) ?? '{}').default as string | undefined;
const options = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
const auth = createClient(url, keyFrom('SUPABASE_PUBLISHABLE_KEYS') ?? env('SUPABASE_ANON_KEY')!, options);
const admin = createClient(url, keyFrom('SUPABASE_SECRET_KEYS') ?? env('SUPABASE_SERVICE_ROLE_KEY')!, options);

Deno.serve(createAccountDeletionHandler({
  origin: env('ACCOUNT_DELETION_ORIGIN') ?? 'https://ni1nil0.github.io',
  localOrigin: env('ACCOUNT_DELETION_ALLOW_LOCAL') === 'true' ? 'http://127.0.0.1:8000' : undefined,
  async authenticate(token: string) {
    const { data, error } = await auth.auth.getUser(token);
    return !error && data.user?.role === 'authenticated' && !data.user.is_anonymous ? data.user.id : null;
  },
  async deleteUser(userId: string) {
    // Hard deletion also removes the planner, profile, and account counters via their foreign keys.
    const { error } = await admin.auth.admin.deleteUser(userId, false);
    if (error) throw error;
  },
}));
