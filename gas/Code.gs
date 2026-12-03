const GROUPS = {
  おでかけ: ["海外旅行","国内宿泊","実家泊","日帰り遠出","体験","近場イベント・施設","近場の公園","買い物","カフェ・ごはん","未分類"],
  ほしいもの: ['服・小物','おもちゃ','暮らし','未分類'],
  アイディア: ['レシピ','工作','おうち遊び','未分類']
};

// Run once as the owner. The generated spreadsheet is private by default.
function initializeKondo_() {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('KONDO_SHEET_ID')) throw new Error('Already initialized');
  const ss = SpreadsheetApp.create('こんど 家族スペース');
  ss.getSheets()[0].setName('Records').appendRow(['Record']);
  props.setProperty('KONDO_SHEET_ID',ss.getId());
  resetSetupCode_();
}

function resetSetupCode_() {
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('KONDO_SHEET_ID')) throw new Error('Initialize first');
  if (readRecords_(sheet_()).some(record => record.data.kind === 'member' && record.data.owner)) {
    throw new Error('This deployment already has an owner');
  }
  const code = secret_();
  props.setProperty('KONDO_SETUP_HASH', hash_(code));
  console.log('Owner setup code: ' + code);
}

function doPost(e) {
  let lock;
  try {
    const raw = e?.postData?.contents;
    if (!raw || raw.length > 2800000) fail_('invalid_request');
    let input;
    try { input = JSON.parse(raw); } catch { fail_('invalid_request'); }
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail_('invalid_request');
    if (input.action === 'storeImage' || input.action === 'readImage') return reply_(cardImage_(input));
    if (raw.length > 16000) fail_('invalid_request');
    if (input.action === 'preview') return reply_(previewMeta_(input.url));
    if (input.action === 'state') return reply_(dispatch_(input, sheet_()));
    lock = LockService.getScriptLock();
    if (!lock.tryLock(5000)) fail_('busy');
    const result = dispatch_(input, sheet_());
    SpreadsheetApp.flush();
    return reply_(result);
  } catch (error) {
    if (!error.publicCode) console.error(String(error));
    return reply_({error:error.publicCode || 'server_error'});
  } finally {
    if (lock && lock.hasLock()) lock.releaseLock();
  }
}

function reply_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}
function fail_(code) { throw Object.assign(new Error(code), {publicCode:code}); }
function sheet_() {
  const id = PropertiesService.getScriptProperties().getProperty('KONDO_SHEET_ID');
  if (!id) fail_('not_configured');
  return SpreadsheetApp.openById(id).getSheetByName('Records');
}
function secret_() { return Utilities.getUuid().replace(/-/g,'') + Utilities.getUuid().replace(/-/g,''); }
function validSecret_(value) { return typeof value==='string' && /^[a-f0-9]{64}$/.test(value); }
function hash_(value) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,value,Utilities.Charset.UTF_8)
    .map(byte => ((byte+256)%256).toString(16).padStart(2,'0')).join('');
}
function readRecords_(sheet) {
  const count=sheet.getLastRow()-1;
  return count>0 ? sheet.getRange(2,1,count,1).getValues()
    .map(([value],index) => value ? {row:index+2,data:JSON.parse(value)} : null).filter(Boolean) : [];
}
function write_(sheet, records, data, existing) {
  const value=JSON.stringify(data);
  if (value.length>45000) fail_('record_too_large');
  if (existing) {
    sheet.getRange(existing.row,1).setValue(value);
    existing.data=data;
  } else {
    sheet.appendRow([value]);
    records.push({row:sheet.getLastRow(),data});
  }
}
function member_(secret, owner, name = '') {
  return {kind:'member',id:Utilities.getUuid(),tokenHash:hash_(secret),owner,name};
}
function snapshot_(records, member) {
  return {memberId:member.id,owner:member.owner,supportsPrivateImages:Boolean(cardStorage_()),supportsMemberNames:true,supportsCardDeletion:true,supportsExpandedOutingCategories:true,supportsArtActivityCategories:true,supportsCardLanguages:true,supportsCardGallery:true,supportsOutingPlace:true,supportsWantComments:true,supportsMemberTransfer:true,supportsOutingPoints:true,supportsMonthlyPlans:true,supportsWishlistPoints:true,supportsOutingEndDates:true,
    plans:Object.fromEntries(records.filter(record=>record.data.kind==='monthPlan').map(record=>[record.data.month,record.data.plan])),
    memberNames:records.filter(record=>record.data.kind==='member'&&record.data.name).map(record=>record.data.name),
    entries:records
      .filter(record=>record.data.kind==='card')
      .map(record=>record.data.item)};
}
function dispatch_(input, sheet) {
  const {action,session} = input;
  if (!['state','create','join','invite','card','vote','deleteCard','makeTransfer','acceptTransfer','savePlan'].includes(action)) fail_('invalid_request');
  if (action!=='state' && !validSecret_(session)) fail_('invalid_session');
  if (action==='state' && !validSecret_(session)) return {memberId:null,supportsMemberNames:true};
  const records=readRecords_(sheet);
  const sessionHash=hash_(session);
  const member=records.find(record=>record.data.kind==='member'&&record.data.tokenHash===sessionHash)?.data;
  if (action==='state') return member?snapshot_(records,member):{memberId:null,supportsMemberNames:true};
  if (action==='makeTransfer') {
    if (!member) fail_('membership_required');
    const code=secret_();
    const source=records.find(record=>record.data===member);
    write_(sheet,records,{...member,transferHash:hash_(code),transferExpires:Date.now()+600000},source);
    return {code};
  }
  if (action==='acceptTransfer') {
    if (member) fail_('transfer_target_joined');
    if (!validSecret_(input.code)) fail_('invalid_transfer');
    const codeHash=hash_(input.code);
    const source=records.find(record=>record.data.kind==='member' && record.data.transferHash===codeHash && record.data.transferExpires>Date.now());
    if (!source) fail_('invalid_transfer');
    const moved={...source.data,tokenHash:sessionHash};
    delete moved.transferHash;
    delete moved.transferExpires;
    write_(sheet,records,moved,source);
    return snapshot_(records,moved);
  }
  if (action==='create') {
    if (member?.owner) return snapshot_(records,member);
    if (member || records.some(record=>record.data.kind==='member'&&record.data.owner)) fail_('already_joined');
    const expected=PropertiesService.getScriptProperties().getProperty('KONDO_SETUP_HASH');
    if (!expected || !validSecret_(input.setupCode)||hash_(input.setupCode)!==expected) fail_('invalid_setup');
    const owner=member_(session,true);
    write_(sheet,records,owner);
    return snapshot_(records,owner);
  }
  if (action==='join') {
    if (member) return snapshot_(records,member);
    if (!validSecret_(input.code)) fail_('invalid_invite');
    const invite=records.find(record=>record.data.kind==='invite'&&record.data.tokenHash===hash_(input.code)&&record.data.expires>Date.now());
    if (!invite) fail_('invalid_invite');
    const name=typeof input.name==='string'?input.name.trim():'';
    if (!name||name.length>30||/[\u0000-\u001F\u007F-\u009F]/.test(name)) fail_('invalid_name');
    if (records.filter(record=>record.data.kind==='member').length>=30) fail_('member_limit');
    const guest=member_(session,false,name);
    write_(sheet,records,guest,invite);
    return snapshot_(records,guest);
  }
  if (!member) fail_('membership_required');
  if (action==='invite') {
    if (!member.owner) fail_('owner_required');
    const active=records.filter(record=>record.data.kind==='invite'&&record.data.expires>Date.now());
    if (active.length>=20) fail_('too_many_invites');
    const reusable=records.find(record=>record.data.kind==='invite'&&record.data.expires<=Date.now());
    const code=secret_();
    write_(sheet,records,{kind:'invite',tokenHash:hash_(code),expires:Date.now()+86400000},reusable);
    return {code};
  }
  if (action==='savePlan') {
    const month=input.month;
    if (typeof month!=='string'||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) fail_('invalid_plan');
    const record=records.find(record=>record.data.kind==='monthPlan'&&record.data.month===month);
    const previous=record?.data.plan;
    if ((previous?.version||0)!==input.version) fail_('card_changed');
    const slots={};
    for (const category of Object.keys(OUTING_POINTS_)) {
      const picks=input.slots?.[category];
      if (!Array.isArray(picks)||picks.length>20) fail_('invalid_plan');
      slots[category]=picks.map(id => {
        if (id==='' || (typeof id==='string' && /^[a-f\d-]{36}$/i.test(id))) return id;
        fail_('invalid_plan');
      });
    }
    write_(sheet,records,{kind:'monthPlan',month,plan:{version:(previous?.version||0)+1,slots}},record);
    return snapshot_(records,member);
  }
  const id=action==='card'?input.item?.id:input.id;
  if (typeof id!=='string'||!/^[a-f\d-]{36}$/i.test(id)) fail_('invalid_card');
  const record=records.find(record=>record.data.kind==='card'&&record.data.item.id===id);
  const prior=record?.data.item;
  if (action === 'deleteCard') {
    if (!member.owner) fail_('owner_required');
    if (!prior) return snapshot_(records,member);
    if (prior.version !== input.version) fail_('card_changed');
    sheet.deleteRow(record.row);
    return snapshot_(records.filter(entry => entry !== record),member);
  }
  if (action==='vote') {
    if (!prior) fail_('not_found');
    if (typeof input.vote!=='boolean') fail_('invalid_vote');
    const votes=new Set(prior.votes);
    if (input.vote) votes.add(member.id);
    else votes.delete(member.id);
    const wantComments = {...prior.wantComments};
    const hasComment = prior.type==='おでかけ' && typeof input.comment==='string';
    if (!input.vote || hasComment) delete wantComments[member.id];
    const comment = hasComment ? input.comment.trim().slice(0,120) : '';
    if (input.vote && comment) wantComments[member.id] = {name:member.name || '',text:comment};
    const newVote = input.vote && votes.size!==prior.votes.length;
    if (votes.size!==prior.votes.length || hasComment) write_(sheet,records,{kind:'card',item:{...prior,votes:[...votes],wantComments,lastWantedAt:newVote && prior.type==='おでかけ' ? new Date().toISOString() : prior.lastWantedAt}},record);
  } else {
    if ((prior?.version??null)!==(input.item.version??null)) fail_('card_changed');
    if (!prior && records.filter(record=>record.data.kind==='card').length>=500) fail_('card_limit');
    write_(sheet,records,{kind:'card',item:cleanCard_(input.item,prior)},record);
  }
  return snapshot_(records,member);
}

function cleanUrl_(value, optional=false, httpsOnly=false) {
  if (optional && !value) return '';
  const pattern=httpsOnly?/^https:\/\/[^\s/@?#]+(?:[/?#]|$)/i:/^https?:\/\/[^\s/@?#]+(?:[/?#]|$)/i;
  if (typeof value!=='string'||value.length>2500||/[\s\\]/.test(value)||!pattern.test(value)) fail_('invalid_url');
  return value;
}
function cleanDate_(value) { return typeof value==='string'&&/^\d{4}-\d\d-\d\d$/.test(value)?value:''; }
function cardText_(value, previous, limit) {
  return typeof value === 'string' ? value.trim().slice(0,limit) : previous || '';
}
const OUTING_POINTS_ = {"海外旅行":12,"国内宿泊":5,"実家泊":3,"日帰り遠出":3,"体験":2,"近場イベント・施設":2,"近場の公園":1};
function wishlistBudgetPoints(price) {
  if (!Number.isSafeInteger(price) || price < 0 || price > 999999999) return null;
  return [[1000,1],[3000,2],[10000,3],[30000,5],[50000,8]].find(([limit]) => price <= limit)?.[1] ?? 10;
}
function validWishlistPoints_(value) {
  return Number.isInteger(value) && value >= 0 && value <= 100;
}
function validPurchaseDay_(value) {
  const day = cleanDate_(value);
  if (!day) return '';
  const date = new Date(day+'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0,10) === day &&
    day <= Utilities.formatDate(new Date(),'Asia/Tokyo','yyyy-MM-dd') ? day : '';
}
function cleanCard_(item, prior) {
  if (typeof item.title!=='string'||!item.title.trim()||!Object.hasOwn(GROUPS,item.type)||!(GROUPS[item.type].includes(item.category) || (prior?.type === item.type && prior.category === item.category))) fail_('invalid_card');
  const wishlist = item.type === 'ほしいもの';
  const previousWish = prior?.type === 'ほしいもの' ? prior : null;
  const price = wishlist && Number.isSafeInteger(item.price) && item.price >= 0 && item.price <= 999999999 ? item.price : null;
  const manualPoints = item.wishlistPointsManual === true && validWishlistPoints_(item.points) ? item.points
    : item.wishlistPointsManual === false ? null
    : previousWish?.wishlistPointsManual && validWishlistPoints_(previousWish.points) ? previousWish.points : null;
  const purchasedOn = wishlist ? (item.purchasedOn === undefined ? previousWish?.purchasedOn || '' : validPurchaseDay_(item.purchasedOn)) : undefined;
  if (wishlist && item.purchasedOn && !purchasedOn) fail_('invalid_purchase_date');
  return {
    id:item.id,title:item.title.trim().slice(0,120),url:cleanUrl_(item.url,true),type:item.type,category:item.category,
    labels:Array.isArray(item.labels)?item.labels.filter(x=>typeof x==='string').slice(0,20).map(x=>x.slice(0,60)):[],
    price,purchasedOn,wishlistPointsManual:wishlist ? manualPoints !== null : undefined,
    endsOn:item.type==='おでかけ' ? calendarDay_(item.endsOn === undefined ? prior?.endsOn : item.endsOn) : undefined,
    date:cleanDate_(item.date),added:prior?.added||new Date().toISOString(),
    imageUrl:cleanUrl_(item.imageUrl,true,true),
    extraImageUrls:Array.isArray(item.extraImageUrls) ? item.extraImageUrls.slice(0,4).map(url=>cleanUrl_(url,true,true)).filter(Boolean) : prior?.extraImageUrls || [],
    titleEn:cardText_(item.titleEn,prior?.titleEn,120),
    noteJa:cardText_(item.noteJa,prior?.noteJa,500),
    noteEn:cardText_(item.noteEn,prior?.noteEn,500),
    outingPlace:item.type==='おでかけ' ? cardText_(item.outingPlace,prior?.outingPlace,120) : '',
    travelMinutes:Number.isInteger(item.travelMinutes)&&item.travelMinutes>=0&&item.travelMinutes<=100000?item.travelMinutes:null,
    visitStatus:['candidate','planned','visited'].includes(item.visitStatus)?item.visitStatus:undefined,
    regular:item.type==='おでかけ' && (typeof item.regular==='boolean' ? item.regular : Boolean(prior?.regular)),
    recurringSourceId:prior?.recurringSourceId || (typeof item.recurringSourceId==='string' && /^[a-f\d-]{36}$/i.test(item.recurringSourceId) ? item.recurringSourceId : undefined),
    points:item.type==='おでかけ' ? (Number.isInteger(item.points) && item.points>=0 && item.points<=100 ? item.points : prior?.points ?? OUTING_POINTS_[item.category] ?? 0) : wishlist ? manualPoints ?? wishlistBudgetPoints(price) : undefined,
    wantComments:prior?.wantComments,
    lastWantedAt:prior?.lastWantedAt,
    visitedOn:cleanDate_(item.visitedOn),version:(prior?.version||0)+1,votes:prior?.votes||[]
  };
}
const PREVIEW_HOSTS_ = new Set([
  'www.jalan.net','travel.rakuten.co.jp','www.ikyu.com','www.jtb.co.jp','paipunokemuri.com',
  'www.amazon.co.jp','amazon.co.jp','www.amazon.com','amazon.com',
  'item.rakuten.co.jp','product.rakuten.co.jp',
  'jp.shein.com','www.shein.com','m.shein.com','shein.com',
  'ja.aliexpress.com','www.aliexpress.com','m.aliexpress.com','aliexpress.com'
]);
function previewHost_(url) {
  const match = typeof url === 'string' && url.match(/^https:\/\/([^/?#]+)(?:[/?#]|$)/i);
  return match ? match[1].toLowerCase() : '';
}
function resolveRedirect_(current, location) {
  const loc = String(location || '').trim();
  if (!loc || loc.length > 2500 || /[\s\\]/.test(loc)) return '';
  if (/^https:\/\//i.test(loc)) return loc.split('#')[0];
  if (/^http:\/\//i.test(loc)) return '';
  const origin = 'https://' + previewHost_(current);
  if (loc.startsWith('//')) return ('https:' + loc).split('#')[0];
  if (loc.startsWith('/')) return origin + loc.split('#')[0];
  const path = current.slice(origin.length).split(/[?#]/)[0];
  const dir = path.slice(0, path.lastIndexOf('/') + 1) || '/';
  return origin + dir + loc.split('#')[0];
}
function previewMeta_(url) {
  if (typeof url !== 'string' || url.length > 1800 || /[\s\\#]/.test(url)) return {imageUrl:''};
  if (!PREVIEW_HOSTS_.has(previewHost_(url))) return {imageUrl:''};
  const cache = CacheService.getScriptCache();
  const key = 'ogpmeta-v2:' + hash_(url);
  const cached = cache.get(key);
  if (cached !== null) { try { return JSON.parse(cached); } catch { return {imageUrl:''}; } }
  let meta = {imageUrl:'',title:'',description:''};
  try {
    let current = url;
    for (let hop = 0; hop < 5; hop++) {
      const response = UrlFetchApp.fetch(current,{followRedirects:false,muteHttpExceptions:true,
        headers:{'User-Agent':'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36','Accept-Language':'ja,en;q=0.8'}});
      const code = response.getResponseCode();
      if (code >= 300 && code < 400) {
        const headers = response.getHeaders();
        const next = resolveRedirect_(current, headers['Location'] || headers['location']);
        if (!next || !PREVIEW_HOSTS_.has(previewHost_(next))) break;
        current = next;
        continue;
      }
      if (code === 200) {
        meta = ogMeta_(previewHtml_(response, previewHost_(current)).slice(0,200000),'https://' + previewHost_(current));
      }
      break;
    }
  } catch {}
  const result = {imageUrl:meta.imageUrl || ''};
  if (meta.title) result.title = meta.title;
  if (meta.description) result.description = meta.description;
  cache.put(key,JSON.stringify(result),result.imageUrl ? 21600 : 300);
  return result;
}
function previewHtml_(response, host) {
  const headers = response.getHeaders();
  const contentType = String(headers['Content-Type'] || headers['content-type'] || '');
  const html = response.getContentText();
  const declared = (contentType.match(/charset\s*=\s*["']?([\w-]+)/i) ||
    html.slice(0,16000).match(/<meta\b[^>]*\bcharset\s*=\s*["']?([\w-]+)/i))?.[1]?.toLowerCase();
  const encodings = {'euc-jp':'EUC-JP','shift_jis':'Windows-31J','shift-jis':'Windows-31J','windows-31j':'Windows-31J','cp932':'Windows-31J'};
  const charset = encodings[declared] ||
    (!declared && /^(item|product)\.rakuten\.co\.jp$/.test(host) && html.includes('\uFFFD') ? 'EUC-JP' : '');
  return charset ? response.getContentText(charset) : html;
}
function cleanMetaText_(value) {
  const decoded = String(value)
    .replace(/&#x([0-9a-f]+);/gi, (_,h) => String.fromCodePoint(parseInt(h,16)))
    .replace(/&#(\d+);/g, (_,d) => String.fromCodePoint(parseInt(d,10)))
    .replace(/&quot;/gi,'"').replace(/&apos;|&#39;/gi,"'")
    .replace(/&lt;/gi,'<').replace(/&gt;/gi,'>')
    .replace(/&amp;/gi,'&');
  return decoded.replace(/\s+/g,' ').trim().slice(0,300);
}
function ogMeta_(html,origin) {
  const head = html.split(/<\/head\s*>/i,1)[0];
  const meta = {imageUrl:'',title:'',description:''};
  for (const tag of head.match(/<meta\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi) || []) {
    const attrs = Object.create(null);
    for (const m of tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
      attrs[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4];
    }
    const key = (attrs.property || attrs.name || '').toLowerCase();
    const content = (attrs.content || '').trim();
    if (!content) continue;
    if (!meta.imageUrl && /^og:image(?::(?:secure_url|url))?$/.test(key)) {
      let value = content.replace(/&(?:amp|#38|#x26);/gi,'&');
      if (value.startsWith('//')) value = 'https:' + value;
      else if (value.startsWith('/')) value = origin + value;
      if (value.length <= 2500 && /^https:\/\/[^\s/@?#]+[\/]/i.test(value) && !/[\s\\<>]/.test(value)) meta.imageUrl = value;
    } else if (!meta.title && key === 'og:title') {
      meta.title = cleanMetaText_(content);
    } else if (!meta.description && (key === 'og:description' || key === 'description')) {
      meta.description = cleanMetaText_(content);
    }
  }
  if (!meta.title) {
    const titleTag = head.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (titleTag) meta.title = cleanMetaText_(titleTag[1]);
  }
  return meta;
}
// END OF Code.gs

function outingPointsMigrationReport() {
  migrateOutingPoints_(false);
}
function applyOutingPointsMigration() {
  migrateOutingPoints_(true);
}
function migrateOutingPoints_(apply) {
  const lock=LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sheet=sheet_();
    const records=readRecords_(sheet);
    const report=[];
    for (const record of records) {
      if (record.data.kind!=='card' || record.data.item.type!=='おでかけ') continue;
      const item=record.data.item;
      const updated=outingsMigrationItem_(item);
      if (!updated) continue;
      report.push({title:item.title,from:item.category,to:updated.category,points:updated.points,pointLabelsRemoved:item.labels.length-updated.labels.length});
      if (apply) write_(sheet,records,{...record.data,item:updated},record);
    }
    if (apply) SpreadsheetApp.flush();
    console.log(JSON.stringify({apply,count:report.length,cards:report}));
  } finally { lock.releaseLock(); }
}
function outingsMigrationItem_(item) {
  const rules=[
    ['海外旅行',/ソウル.*(?:パッケージ|3泊)|Seoul Package Trip/i],
    ['国内宿泊',/パイプのけむり|大野屋|亀の井|ニューフジヤ|ザ.?ランタン.*大宮|伊東園ホテル|The Lantown|Itoen Hotel/i],
    ['体験',/ガラス体験|サンドブラスト|フュージング|Sandblasting Workshop|Glass Fusing Workshop/i],
    ['日帰り遠出',/ポーラ美術館|ガラスの森美術館|彫刻の森美術館|伊豆ぐらんぱる公園|姫の沢公園|Pola Museum|Hakone Glass|Open.Air Museum|Izu Granpal|Himenosawa Park/i],
    ['近場イベント・施設',/東京メガイルミ|ギャラクシティ|鉄道ふれあいフェア|Tokyo Mega Illumi|Galaxcity|Omiya Train Fair/i],
    ['近場の公園',/舎人公園|北鹿浜公園|Toneri Park|Kitakashihama Park/i]
  ];
  const oldLabels=item.labels || [];
  const pointLabel=/^\s*(\d{1,3})\s*pt\s*$/i;
  const match=oldLabels.map(label=>label.match(pointLabel)).find(label=>label && Number(label[1])<=100);
  const labels=match ? oldLabels.filter(label=>!pointLabel.test(label)) : oldLabels;
  const keep=item.category==='買い物' || item.category==='カフェ・ごはん' || /^https?:\/\/(?:[^/]+\.)?(?:instagram\.com|threads\.(?:net|com)|tiktok\.com|youtube\.com|youtu\.be|x\.com|twitter\.com|facebook\.com|pinterest\.[a-z.]+)(?:[/?#]|$)/i.test(item.url || '');
  const category=keep ? item.category : rules.find(([,pattern])=>pattern.test(item.title || ''))?.[0] || item.category;
  const points=match ? Number(match[1]) : item.points ?? OUTING_POINTS_[category];
  if (category===item.category && labels===oldLabels && points===item.points) return null;
  return {...item,category,points,labels,version:(item.version||0)+1};
}

function applyRegularOutingMigration() {
  const lock=LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sheet=sheet_();
    const records=readRecords_(sheet);
    let count=0;
    for (const record of records) {
      const item=record.data.item;
      if (record.data.kind!=='card' || item.type!=='おでかけ' || !item.labels?.includes('定番')) continue;
      const updated={...item,regular:true,labels:item.labels.filter(label=>label!=='定番'),version:(item.version||0)+1};
      write_(sheet,records,{...record.data,item:updated},record);
      count++;
    }
    SpreadsheetApp.flush();
    console.log('Regular outings migrated: '+count);
  } finally { lock.releaseLock(); }
}

function wishlistMigrationItem_(item) {
  if (item.type !== 'ほしいもの') return null;
  const labels = item.labels || [];
  const pointLabel = /^\s*(\d{1,3})\s*pt\s*$/i;
  const pointsFromLabel = label => Number(label.match(pointLabel)?.[1]);
  const labelPoints = labels.map(pointsFromLabel).find(validWishlistPoints_);
  const manual = (item.wishlistPointsManual === true && validWishlistPoints_(item.points)) || labelPoints !== undefined;
  const points = item.wishlistPointsManual === true && validWishlistPoints_(item.points)
    ? item.points : labelPoints ?? wishlistBudgetPoints(item.price);
  const remaining = labels.filter(label => !validWishlistPoints_(pointsFromLabel(label)));
  if (points === (item.points ?? null) && manual === Boolean(item.wishlistPointsManual) && remaining.length === labels.length) return null;
  return {...item,points,wishlistPointsManual:manual,labels:remaining,version:(item.version || 0)+1};
}

function applyWishlistPointsMigration() {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sheet = sheet_();
    const records = readRecords_(sheet);
    let migrated = 0;
    let labelsRemoved = 0;
    for (const record of records) {
      if (record.data.kind !== 'card') continue;
      const item = wishlistMigrationItem_(record.data.item);
      if (!item) continue;
      labelsRemoved += (record.data.item.labels || []).length - item.labels.length;
      write_(sheet,records,{...record.data,item},record);
      migrated++;
    }
    SpreadsheetApp.flush();
    console.log(JSON.stringify({migrated,labelsRemoved}));
  } finally { lock.releaseLock(); }
}

function calendarDay_(value) {
  const day = cleanDate_(value);
  const parsed = new Date(day+'T00:00:00Z');
  return day && Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0,10)===day ? day : '';
}
function applyOutingEndDatesMigration() {
  const dates = [
    [/チームラボ.*浜離宮|teamlab.*hama/i,'2026-12-24'],
    [/ヨルノヨ|yorunoyo/i,'2026-12-30'],
    [/midtown\s+christmas\s+2026/i,'2026-12-25'],
    [/さがみ湖.*イルミリオン|sagamiko.*illum/i,'2027-05-09'],
    [/東京メガイルミ|tokyo mega illumi/i,'2027-01-10']
  ];
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sheet = sheet_();
    const records = readRecords_(sheet);
    const matched = new Set();
    let migrated = 0;
    for (const record of records) {
      const {kind,item} = record.data;
      if (kind !== 'card' || item.type !== 'おでかけ') continue;
      const match = dates.find(([pattern]) => pattern.test(item.title || '') || pattern.test(item.titleEn || ''));
      if (!match) continue;
      matched.add(match[1]);
      if (item.endsOn) continue;
      write_(sheet,records,{...record.data,item:{...item,endsOn:match[1],version:(item.version || 0)+1}},record);
      migrated++;
    }
    SpreadsheetApp.flush();
    console.log(JSON.stringify({migrated,matched:matched.size}));
  } finally { lock.releaseLock(); }
}

const KONDO_IMAGE_BUCKET_ = 'kondo-card-images';
const KONDO_IMAGE_LIMIT_ = 2 * 1024 * 1024;
const KONDO_IMAGE_SOURCES_ = new Set([
  'https://kamenoi-hotels.com/atami/common/img/ogp/ogp.webp',
  'https://www.itoenhotel.com/images/ogp.jpg'
]);
function cardStorage_() {
  const props = PropertiesService.getScriptProperties();
  const base = props.getProperty('KONDO_STORAGE_URL');
  const key = props.getProperty('KONDO_STORAGE_SECRET');
  return /^https:\/\/[a-z0-9]+\.supabase\.co$/.test(base || '') &&
    /^sb_secret_[\w-]+$/.test(key || '') ? {base,key} : null;
}
function imageType_(bytes) {
  const at = index => bytes[index] & 255;
  if (bytes.length >= 8 && [137,80,78,71,13,10,26,10].every((value,index)=>at(index)===value)) return ['image/png','png'];
  if (bytes.length >= 3 && at(0)===255 && at(1)===216 && at(2)===255) return ['image/jpeg','jpg'];
  if (bytes.length >= 12 && [82,73,70,70].every((value,index)=>at(index)===value) &&
      [87,69,66,80].every((value,index)=>at(index+8)===value)) return ['image/webp','webp'];
  fail_('image_type');
}
function cardImage_(input) {
  const {session,action} = input;
  if (!validSecret_(session)) fail_('membership_required');
  const sessionHash = hash_(session);
  if (!readRecords_(sheet_()).some(({data})=>data.kind==='member'&&data.tokenHash===sessionHash)) fail_('membership_required');
  const config = cardStorage_();
  if (!config) fail_('image_storage_not_configured');
  const root = config.base+'/storage/v1';
  const headers = {apikey:config.key};
  if (action==='readImage') {
    const path = input.path;
    if (typeof path!=='string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.(?:jpg|png|webp)$/.test(path)) fail_('invalid_image_path');
    const response = UrlFetchApp.fetch(root+'/object/sign/'+KONDO_IMAGE_BUCKET_+'/'+path,{
      method:'post',contentType:'application/json',headers,followRedirects:false,muteHttpExceptions:true,
      payload:JSON.stringify({expiresIn:300})
    });
    if (response.getResponseCode()!==200) fail_('image_read_failed');
    const signed = JSON.parse(response.getContentText()).signedURL;
    if (typeof signed!=='string'||!signed.startsWith('/object/sign/'+KONDO_IMAGE_BUCKET_+'/'+path+'?')) fail_('image_read_failed');
    return {url:root+signed};
  }
  let bytes;
  if (input.source) {
    if (!KONDO_IMAGE_SOURCES_.has(input.source)) fail_('image_source_unsupported');
    const response = UrlFetchApp.fetch(input.source,{followRedirects:false,muteHttpExceptions:true});
    if (response.getResponseCode()!==200) fail_('image_fetch_failed');
    bytes=response.getContent();
  } else {
    if (typeof input.data!=='string' || !input.data || input.data.length>2796204 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(input.data)) fail_('image_size');
    try { bytes=Utilities.base64Decode(input.data); } catch { fail_('image_type'); }
  }
  if (!bytes.length || bytes.length>KONDO_IMAGE_LIMIT_) fail_('image_size');
  const [mime,extension]=imageType_(bytes);
  const path=Utilities.getUuid()+'.'+extension;
  const response=UrlFetchApp.fetch(root+'/object/'+KONDO_IMAGE_BUCKET_+'/'+path,{
    method:'post',headers,contentType:mime,payload:bytes,followRedirects:false,muteHttpExceptions:true
  });
  if (response.getResponseCode()<200||response.getResponseCode()>=300) fail_('image_upload_failed');
  return {reference:'https://kondo-storage.invalid/'+path};
}
