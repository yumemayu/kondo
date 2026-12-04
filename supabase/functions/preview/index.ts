// preview: OGP metadata lookup for the kondo family app.
//
// POST {url}  -> {imageUrl, title?, description?}
//   Mirrors the old Apps Script previewMeta_ semantics: a fixed host
//   allowlist, up to 5 redirect hops that must stay inside the allowlist,
//   EUC-JP / Shift_JIS aware decoding, and Open Graph extraction from the
//   document head. Any failure returns {imageUrl: ""} with HTTP 200, the
//   same shape the Apps Script endpoint produced.
//
// POST {image} -> {data}
//   Returns the base64 bytes of one of the two official hotel cover images
//   the card editor may store privately, so the client can hand them to the
//   family gateway's storeImage {data} action. Any other URL is refused.
//
// Requests must carry the project publishable key in the apikey header.

const PUBLISHABLE_KEY = "sb_publishable_Tg3DPFpMGTL89x8CrPXm_Q_vCQM-m-7";

const PREVIEW_HOSTS = new Set([
  "www.jalan.net", "travel.rakuten.co.jp", "www.ikyu.com", "www.jtb.co.jp",
  "paipunokemuri.com",
  "www.amazon.co.jp", "amazon.co.jp", "www.amazon.com", "amazon.com",
  "item.rakuten.co.jp", "product.rakuten.co.jp",
  "jp.shein.com", "www.shein.com", "m.shein.com", "shein.com",
  "ja.aliexpress.com", "www.aliexpress.com", "m.aliexpress.com",
  "aliexpress.com",
]);

const COVER_IMAGES = new Set([
  "https://kamenoi-hotels.com/atami/common/img/ogp/ogp.webp",
  "https://www.itoenhotel.com/images/ogp.jpg",
]);

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

function hostOf(url: string): string {
  const match = url.match(/^https:\/\/([^/?#]+)(?:[/?#]|$)/i);
  return match ? match[1].toLowerCase() : "";
}

function resolveRedirect(current: string, location: string): string {
  const loc = String(location || "").trim();
  if (!loc || loc.length > 2500 || /[\s\\]/.test(loc)) return "";
  if (/^https:\/\//i.test(loc)) return loc.split("#")[0];
  if (/^http:\/\//i.test(loc)) return "";
  const origin = "https://" + hostOf(current);
  if (loc.startsWith("//")) return ("https:" + loc).split("#")[0];
  if (loc.startsWith("/")) return origin + loc.split("#")[0];
  const path = current.slice(origin.length).split(/[?#]/)[0];
  const dir = path.slice(0, path.lastIndexOf("/") + 1) || "/";
  return origin + dir + loc.split("#")[0];
}

function cleanText(value: string): string {
  const decoded = String(value)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
  return decoded.replace(/\s+/g, " ").trim().slice(0, 300);
}

function ogMeta(html: string, origin: string) {
  const head = html.split(/<\/head\s*>/i)[0];
  const meta = { imageUrl: "", title: "", description: "" };
  for (const tag of head.match(/<meta\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi) || []) {
    const attrs: Record<string, string> = {};
    for (const m of tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
      attrs[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4];
    }
    const key = (attrs.property || attrs.name || "").toLowerCase();
    const content = (attrs.content || "").trim();
    if (!content) continue;
    if (!meta.imageUrl && /^og:image(?::(?:secure_url|url))?$/.test(key)) {
      let value = content.replace(/&(?:amp|#38|#x26);/gi, "&");
      if (value.startsWith("//")) value = "https:" + value;
      else if (value.startsWith("/")) value = origin + value;
      if (
        value.length <= 2500 && /^https:\/\/[^\s/@?#]+[/]/i.test(value) &&
        !/[\s\\<>]/.test(value)
      ) meta.imageUrl = value;
    } else if (!meta.title && key === "og:title") {
      meta.title = cleanText(content);
    } else if (!meta.description && (key === "og:description" || key === "description")) {
      meta.description = cleanText(content);
    }
  }
  if (!meta.title) {
    const titleTag = head.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (titleTag) meta.title = cleanText(titleTag[1]);
  }
  return meta;
}

async function decodeHtml(response: Response, host: string): Promise<string> {
  const bytes = new Uint8Array(await response.arrayBuffer());
  const contentType = response.headers.get("content-type") || "";
  let declared =
    (contentType.match(/charset\s*=\s*["']?([\w-]+)/i) || [])[1]?.toLowerCase() || "";
  if (!declared) {
    const sniff = new TextDecoder("latin1").decode(bytes.subarray(0, 16000));
    declared =
      (sniff.match(/<meta\b[^>]*\bcharset\s*=\s*["']?([\w-]+)/i) || [])[1]
        ?.toLowerCase() || "";
  }
  const encodings: Record<string, string> = {
    "euc-jp": "euc-jp",
    "shift_jis": "shift_jis",
    "shift-jis": "shift_jis",
    "windows-31j": "shift_jis",
    "cp932": "shift_jis",
  };
  const charset = encodings[declared] || "";
  if (charset) return new TextDecoder(charset).decode(bytes).slice(0, 200000);
  let html = new TextDecoder("utf-8").decode(bytes);
  if (/^(item|product)\.rakuten\.co\.jp$/.test(host) && html.includes("\uFFFD")) {
    html = new TextDecoder("euc-jp").decode(bytes);
  }
  return html.slice(0, 200000);
}

async function previewMeta(url: string) {
  if (typeof url !== "string" || url.length > 1800 || /[\s\\#]/.test(url)) {
    return { imageUrl: "" };
  }
  if (!PREVIEW_HOSTS.has(hostOf(url))) return { imageUrl: "" };
  let meta = { imageUrl: "", title: "", description: "" };
  try {
    let current = url;
    for (let hop = 0; hop < 5; hop++) {
      const response = await fetch(current, {
        redirect: "manual",
        headers: { "User-Agent": UA, "Accept-Language": "ja,en;q=0.8" },
      });
      const code = response.status;
      if (code >= 300 && code < 400) {
        const next = resolveRedirect(current, response.headers.get("location") || "");
        await response.body?.cancel();
        if (!next || !PREVIEW_HOSTS.has(hostOf(next))) break;
        current = next;
        continue;
      }
      if (code === 200) {
        meta = ogMeta(await decodeHtml(response, hostOf(current)), "https://" + hostOf(current));
      } else {
        await response.body?.cancel();
      }
      break;
    }
  } catch {
    // Keep the empty meta, mirroring the Apps Script behaviour.
  }
  const result: Record<string, string> = { imageUrl: meta.imageUrl || "" };
  if (meta.title) result.title = meta.title;
  if (meta.description) result.description = meta.description;
  return result;
}

async function imageMode(source: string): Promise<Response> {
  if (!COVER_IMAGES.has(source)) return json({}, 403);
  try {
    const response = await fetch(source, { headers: { "User-Agent": UA } });
    if (!response.ok) return json({}, 502);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!bytes.length || bytes.length > 2000000) return json({}, 502);
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return json({ data: btoa(binary) });
  } catch {
    return json({}, 502);
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return json({ imageUrl: "" }, 405);
  if (req.headers.get("apikey") !== PUBLISHABLE_KEY) return json({ imageUrl: "" }, 401);
  let body: { url?: unknown; image?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ imageUrl: "" });
  }
  if (typeof body?.image === "string") return imageMode(body.image);
  if (typeof body?.url === "string") return json(await previewMeta(body.url));
  return json({ imageUrl: "" });
});
