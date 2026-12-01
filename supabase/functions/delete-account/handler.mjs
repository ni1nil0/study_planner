// The request carries confirmation only. The verified session identifies the account to delete.
export function createAccountDeletionHandler({ origin, localOrigin, authenticate, deleteUser }) {
  return async (request) => {
    const requestOrigin = request.headers.get('Origin');
    if (!requestOrigin || (requestOrigin !== origin && requestOrigin !== localOrigin)) {
      return new Response(null, { status: 403 });
    }
    const headers = {
      'Access-Control-Allow-Origin': requestOrigin,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'authorization, apikey, x-confirm-account-deletion',
      'Cache-Control': 'no-store',
      Vary: 'Origin',
    };
    const respond = (body, status = 200) => Response.json(body, { status, headers });
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    if (request.method !== 'POST') return respond({ error: 'method_not_allowed' }, 405);
    if (request.headers.get('X-Confirm-Account-Deletion') !== 'true') {
      return respond({ error: 'confirmation_required' }, 400);
    }
    const token = request.headers.get('Authorization')?.match(/^Bearer (\S+)$/i)?.[1];
    if (!token) return respond({ error: 'sign_in' }, 401);
    try {
      const userId = await authenticate(token);
      if (!userId) return respond({ error: 'sign_in' }, 401);
      await deleteUser(userId);
      return respond({ deleted: true });
    } catch {
      return respond({ error: 'deletion_failed' }, 503);
    }
  };
}
