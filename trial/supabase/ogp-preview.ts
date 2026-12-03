const samples = {
  kamenoi: 'https://kamenoi-hotels.com/atami/',
  oonoya: 'https://www.itoenhotel.com/hoteloonoya/',
  jalan: 'https://www.jalan.net/',
};

function extractImage(html: string, page: string) {
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const attrs = Object.fromEntries([...tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)]
      .map(([, key, doubleQuoted, singleQuoted, bare]) => [key.toLowerCase(), doubleQuoted ?? singleQuoted ?? bare]));
    if ((attrs.property ?? attrs.name)?.toLowerCase() !== 'og:image' || !attrs.content) continue;
    try {
      const image = new URL(attrs.content.replaceAll('&amp;', '&'), page);
      if (image.protocol === 'https:' && !image.username && !image.password) return image.href;
    } catch { /* Ignore malformed tags. */ }
  }
  return null;
}

Deno.serve(async request => {
  const headers = {
    'Access-Control-Allow-Origin': 'https://yumemayu.github.io',
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
  };
  const reply = (data: object, status = 200) => Response.json(data, { status, headers });
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method !== 'POST') return reply({ result: 'method_not_allowed' }, 405);
  const bearer = request.headers.get('Authorization');
  if (!bearer?.startsWith('Bearer ')) return reply({ result: 'sign_in_required' }, 401);
  try {
    const member = await fetch(Deno.env.get('SUPABASE_URL') + '/rest/v1/kondo_trial_members?select=user_id&limit=1', {
      headers: { Authorization: bearer, apikey: Deno.env.get('SUPABASE_ANON_KEY')! },
      signal: AbortSignal.timeout(5000),
    });
    if (!member.ok || !(await member.json()).length) return reply({ result: 'test_member_required' }, 403);
    const input = await request.json().catch(() => null);
    if (typeof input?.sample !== 'string' || !Object.hasOwn(samples, input.sample)) return reply({ result: 'unknown_sample' }, 400);
    const page = samples[input.sample as keyof typeof samples];
    const source = await fetch(page, { redirect: 'manual', signal: AbortSignal.timeout(6000) });
    if (!source.ok || !source.body || !source.headers.get('content-type')?.includes('text/html')) {
      await source.body?.cancel();
      return reply({ result: 'source_response', sourceStatus: source.status });
    }
    const reader = source.body.getReader();
    const decoder = new TextDecoder();
    const limit = 262144;
    let head = '', bytes = 0;
    try {
      while (bytes < limit) {
        const { value, done } = await reader.read();
        if (done) break;
        head += decoder.decode(value.subarray(0, limit - bytes), { stream: true });
        bytes += value.byteLength;
        if (/<\/head\s*>/i.test(head)) break;
      }
    } finally { await reader.cancel(); }
    const imageUrl = extractImage(head, page);
    return reply(imageUrl ? { result: 'found', imageUrl } : { result: 'no_og_image' });
  } catch {
    return reply({ result: 'preview_unavailable' }, 502);
  }
});
