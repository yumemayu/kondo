// share.gs — LINE/OGP share page host for こんど.
//
// Supabase Edge Functions cannot serve text/html on the shared supabase.co
// domain (responses are forced to text/plain), so the per-card OGP page is
// rendered here instead. Data still lives in Supabase; this endpoint only
// renders the one shared card through the public kondo_shared_card lookup
// and sends humans on to the app. Family data is never exposed here.

var SHARE_RPC_URL_ = 'https://bqzeidginnblgzbdwtvu.supabase.co/rest/v1/rpc/kondo_shared_card';
var SHARE_KEY_ = 'sb_publishable_Tg3DPFpMGTL89x8CrPXm_Q_vCQM-m-7';
var SHARE_APP_URL_ = 'https://yumemayu.github.io/kondo/';

function doGet(e) {
  var token = (e && e.parameter && e.parameter.share) || '';
  var card = null;
  if (/^[a-f0-9]{64}$/.test(token)) {
    try {
      var res = UrlFetchApp.fetch(SHARE_RPC_URL_, {
        method: 'post',
        contentType: 'application/json',
        headers: { apikey: SHARE_KEY_, Authorization: 'Bearer ' + SHARE_KEY_ },
        payload: JSON.stringify({ token: token }),
        muteHttpExceptions: true
      });
      if (res.getResponseCode() === 200) card = JSON.parse(res.getContentText());
    } catch (err) { card = null; }
  }
  return sharePage_(card);
}

function shareEsc_(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function sharePage_(card) {
  if (!card || typeof card.title !== 'string') {
    return HtmlService.createHtmlOutput(
      '<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8">' +
      '<title>こんど</title><meta property="og:title" content="こんど">' +
      '<meta property="og:type" content="website"></head><body>' +
      '<p>この共有リンクは使えませんでした。<a href="' + SHARE_APP_URL_ + '">「こんど」を開く</a></p>' +
      '</body></html>').setTitle('こんど');
  }
  var labels = (Array.isArray(card.labels) ? card.labels : []).slice(0, 12).map(function (l) { return String(l).slice(0, 40); });
  var payload = { title: card.title.slice(0, 120), url: card.url, type: card.type, category: card.category, labels: labels };
  var target = SHARE_APP_URL_ + '#card=' + encodeURIComponent(JSON.stringify(payload));
  var description = [card.type + ' › ' + card.category, labels.join('・')].filter(Boolean).join(' ');
  var image = (typeof card.imageUrl === 'string' && /^https:\/\//.test(card.imageUrl) && card.imageUrl.indexOf('https://kondo-storage.invalid/') !== 0) ? card.imageUrl : '';
  var html = '<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8">' +
    '<title>' + shareEsc_(card.title) + '｜こんど</title>' +
    '<meta property="og:title" content="' + shareEsc_(card.title) + '">' +
    '<meta property="og:description" content="' + shareEsc_(description) + '">' +
    '<meta property="og:type" content="website">' +
    '<meta property="og:site_name" content="こんど">' +
    (image ? '<meta property="og:image" content="' + shareEsc_(image) + '">' : '') +
    '</head><body style="font-family:sans-serif;text-align:center;padding:40px 20px;">' +
    '<p style="font-size:18px;">' + shareEsc_(card.title) + '</p>' +
    '<p><a href="' + shareEsc_(target) + '" style="display:inline-block;padding:12px 24px;background:#ff8fab;color:#fff;border-radius:999px;text-decoration:none;">「こんど」でこのカードを開く</a></p>' +
    '<script>try{window.top.location.href=' + JSON.stringify(target) + ';}catch(e){}</script>' +
    '</body></html>';
  return HtmlService.createHtmlOutput(html).setTitle(card.title + '｜こんど');
}
