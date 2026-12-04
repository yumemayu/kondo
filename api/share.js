// Vercel serverless function: public OGP page for one shared kondo card.
//
// GET /api/share?t=<token>
//   The token is issued per card by the family gateway's shareCard action
//   when a member taps share. Only its SHA-256 hash is stored, and this
//   function reads back exactly that one card through the public
//   kondo_shared_card(token) lookup in Supabase. No other family data is
//   reachable here.
//
//   This page lives on Vercel because neither Supabase Edge Functions
//   (shared domain forces text/plain on HTML) nor GAS HtmlService (OG tags
//   end up inside a script blob) can serve crawler-readable HTML.
//
//   Crawlers (LINE, X, ...) receive HTML carrying the card's Open Graph
//   tags. Human browsers are redirected to the app, which opens the same
//   card through its existing #card= payload flow.

const RPC_URL =
  "https://bqzeidginnblgzbdwtvu.supabase.co/rest/v1/rpc/kondo_shared_card";
const PUBLISHABLE_KEY = "sb_publishable_Tg3DPFpMGTL89x8CrPXm_Q_vCQM-m-7";
const APP_URL = "https://yumemayu.github.io/kondo/";

function esc(value) {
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

const BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

// Some image hosts (notably images.amazon.com) refuse non-browser agents
// such as LINE's crawler with intermittent 403s. For those, og:image
// points back at this function in image mode (?img=1), which fetches the
// image server-side with a browser user agent and streams it through.
function needsImageProxy(imageUrl) {
  try {
    const host = new URL(imageUrl).hostname;
    return host === "images.amazon.com" || host === "m.media-amazon.com" ||
      host.endsWith(".media-amazon.com");
  } catch {
    return false;
  }
}

async function fetchCard(token) {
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
    if (response.ok) return await response.json();
  } catch {
    // fall through
  }
  return null;
}

module.exports = async (req, res) => {
  const token = typeof req.query.t === "string" ? req.query.t : "";
  if (!/^[a-f0-9]{64}$/.test(token)) {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.status(404).send(NOT_FOUND_HTML);
    return;
  }
  const card = await fetchCard(token);
  if (req.query.img !== undefined) {
    const imageUrl = card && typeof card.imageUrl === "string"
      ? card.imageUrl
      : "";
    if (!/^https:\/\//.test(imageUrl)) {
      res.status(404).send("not found");
      return;
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const imgRes = await fetch(imageUrl, {
          headers: {
            "User-Agent": BROWSER_UA,
            Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
          },
        });
        if (imgRes.ok) {
          const buf = Buffer.from(await imgRes.arrayBuffer());
          res.setHeader(
            "Content-Type",
            imgRes.headers.get("content-type") || "image/jpeg",
          );
          res.setHeader("Content-Length", String(buf.length));
          res.setHeader("Cache-Control", "public, max-age=86400");
          res.status(200).send(buf);
          return;
        }
      } catch {
        // retry once, then give up
      }
    }
    res.status(404).send("image unavailable");
    return;
  }
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  if (!card || typeof card.title !== "string" || typeof card.url !== "string") {
    res.status(404).send(NOT_FOUND_HTML);
    return;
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
  let image =
    typeof card.imageUrl === "string" && /^https:\/\//.test(card.imageUrl) &&
      !card.imageUrl.startsWith("https://kondo-storage.invalid/")
      ? card.imageUrl
      : "";
  if (image && needsImageProxy(image)) {
    image = `https://kondo-eight.vercel.app/api/share?t=${token}&img=1`;
  }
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
  res.status(200).send(html);
};
