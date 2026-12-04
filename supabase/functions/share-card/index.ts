// share-card: public OGP page for one shared kondo card.
//
// GET ?t=<token>
//   The token is issued per card by the family gateway's shareCard action
//   when a member taps share. Only its SHA-256 hash is stored, and this
//   function can read back exactly that one card through the
//   public.kondo_shared_card(token) lookup. No other family data is
//   reachable here.
//
//   Crawlers (LINE, X, ...) receive HTML carrying the card's Open Graph
//   tags. Human browsers are redirected to the app, which opens the same
//   card through its existing #card= payload flow.

const RPC_URL =
  "https://bqzeidginnblgzbdwtvu.supabase.co/rest/v1/rpc/kondo_shared_card";
const PUBLISHABLE_KEY = "sb_publishable_Tg3DPFpMGTL89x8CrPXm_Q_vCQM-m-7";
const APP_URL = "https://yumemayu.github.io/kondo/";

function esc(value: string): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const NOT_FOUND_HTML = `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<title>こんど</title>
<meta property="og:title" content="こんど">
<meta property="og:type" content="website">
</head>
<body>
<p>この共有リンクは使えませんでした。<a href="${APP_URL}">「こんど」を開く</a></p>
</body>
</html>`;

Deno.serve(async (req) => {
  const headers = { "Content-Type": "text/html; charset=utf-8" };
  const token = new URL(req.url).searchParams.get("t") || "";
  if (!/^[a-f0-9]{64}$/.test(token)) {
    return new Response(NOT_FOUND_HTML, { status: 404, headers });
  }
  let card: Record<string, unknown> | null = null;
  try {
    const response = await fetch(RPC_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: PUBLISHABLE_KEY,
        Authorization: `Bearer ${PUBLISHABLE_KEY}`,
      },
      body: JSON.stringify({ token }),
    });
    if (response.ok) card = await response.json();
  } catch {
    card = null;
  }
  if (!card || typeof card.title !== "string" || typeof card.url !== "string") {
    return new Response(NOT_FOUND_HTML, { status: 404, headers });
  }
  const labels = (Array.isArray(card.labels) ? card.labels : [])
    .slice(0, 12)
    .map((label) => String(label).slice(0, 40));
  const payload = {
    title: card.title.slice(0, 120),
    url: card.url,
    type: card.type,
    category: card.category,
    labels,
  };
  const target = APP_URL + "#card=" + encodeURIComponent(JSON.stringify(payload));
  const description = [
    `${card.type} › ${card.category}`,
    labels.join("・"),
  ].filter(Boolean).join(" ");
  const image =
    typeof card.imageUrl === "string" && /^https:\/\//.test(card.imageUrl) &&
      !card.imageUrl.startsWith("https://kondo-storage.invalid/")
      ? card.imageUrl
      : "";
  const html = `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<title>${esc(card.title)}｜こんど</title>
<meta property="og:title" content="${esc(card.title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="こんど">
${image ? `<meta property="og:image" content="${esc(image)}">` : ""}
<meta http-equiv="refresh" content="0;url=${esc(target)}">
<link rel="canonical" href="${esc(target)}">
</head>
<body>
<p><a href="${esc(target)}">「こんど」でこのカードを開く</a></p>
</body>
</html>`;
  return new Response(html, { headers });
});
