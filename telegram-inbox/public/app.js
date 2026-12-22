const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));
}

const FALLBACK_LANGUAGES = [
  ["zh-CN", "中文（简体）"], ["zh-TW", "中文（繁体）"], ["en", "英语"], ["ja", "日语"],
  ["ko", "韩语"], ["vi", "越南语"], ["th", "泰语"], ["id", "印尼语"],
  ["ms", "马来语"], ["tl", "菲律宾语"], ["km", "高棉语"], ["my", "缅甸语"],
  ["lo", "老挝语"], ["hi", "印地语"], ["bn", "孟加拉语"], ["ur", "乌尔都语"],
  ["ta", "泰米尔语"], ["te", "泰卢固语"], ["ml", "马拉雅拉姆语"], ["ne", "尼泊尔语"],
  ["si", "僧伽罗语"], ["ar", "阿拉伯语"], ["fa", "波斯语"], ["he", "希伯来语"],
  ["tr", "土耳其语"], ["ru", "俄语"], ["uk", "乌克兰语"], ["kk", "哈萨克语"],
  ["uz", "乌兹别克语"], ["az", "阿塞拜疆语"], ["ka", "格鲁吉亚语"], ["hy", "亚美尼亚语"],
  ["mn", "蒙古语"], ["de", "德语"], ["fr", "法语"], ["es", "西班牙语"],
  ["pt", "葡萄牙语"], ["it", "意大利语"], ["nl", "荷兰语"], ["pl", "波兰语"],
  ["cs", "捷克语"], ["sk", "斯洛伐克语"], ["hu", "匈牙利语"], ["ro", "罗马尼亚语"],
  ["bg", "保加利亚语"], ["sr", "塞尔维亚语"], ["hr", "克罗地亚语"], ["el", "希腊语"],
  ["sv", "瑞典语"], ["da", "丹麦语"], ["no", "挪威语"], ["fi", "芬兰语"],
  ["lt", "立陶宛语"], ["lv", "拉脱维亚语"], ["et", "爱沙尼亚语"], ["sw", "斯瓦希里语"],
  ["af", "南非荷兰语"]
];
const LANGUAGE_LABELS = Object.fromEntries(FALLBACK_LANGUAGES);

// 套餐档位：客服席位（含管理员 1 席）+ 5 个统计员
const PLAN_TIER_CHOICES = [5, 10, 15, 20, 25, 30, 40, 50, 60, 70, 80, 90, 100];

const THEMES = [
  { id: "sunset", name: "夕阳橙", desc: "落日暖橙 · 默认", colors: ["#ff9a4d", "#ef6a3d", "#2a1720"] },
  { id: "ember", name: "熔岩红", desc: "炭火与赤铜", colors: ["#ff6a45", "#c52f32", "#241012"] },
  { id: "forest", name: "森林绿", desc: "深林与薄荷", colors: ["#65d6a0", "#25845c", "#0e1d16"] },
  { id: "sakura", name: "夜樱粉", desc: "夜色与樱花", colors: ["#ff9fc4", "#c24b7d", "#21121c"] },
  { id: "ocean", name: "深海蓝", desc: "冷冽科技蓝", colors: ["#32d3ee", "#0b7fbe", "#071523"] },
  { id: "paper", name: "暖纸白", desc: "奶油纸张 · 明亮", colors: ["#f4b277", "#d96a2b", "#fff7ee"] }
];

const AI_MODE_LABELS = {
  off: "关闭",
  suggest: "只生成建议",
  auto: "自动回复",
  first: "仅首次接待",
  after_hours: "非工作时间"
};

function aiModeLabel(code) {
  return AI_MODE_LABELS[code] || "自动回复";
}

/* ---------- 客户地区 / 当地时间 ---------- */
// 语言先给一个默认地区，WhatsApp 有手机号时以号段为准（更准）
const LANGUAGE_REGIONS = {
  lo: { country: "老挝", tz: "Asia/Vientiane" },
  th: { country: "泰国", tz: "Asia/Bangkok" },
  vi: { country: "越南", tz: "Asia/Ho_Chi_Minh" },
  km: { country: "柬埔寨", tz: "Asia/Phnom_Penh" },
  my: { country: "缅甸", tz: "Asia/Yangon" },
  ms: { country: "马来西亚", tz: "Asia/Kuala_Lumpur" },
  id: { country: "印尼", tz: "Asia/Jakarta" },
  tl: { country: "菲律宾", tz: "Asia/Manila" },
  fil: { country: "菲律宾", tz: "Asia/Manila" },
  zh: { country: "中国", tz: "Asia/Shanghai" },
  ja: { country: "日本", tz: "Asia/Tokyo" },
  ko: { country: "韩国", tz: "Asia/Seoul" },
  hi: { country: "印度", tz: "Asia/Kolkata" },
  bn: { country: "孟加拉", tz: "Asia/Dhaka" },
  ne: { country: "尼泊尔", tz: "Asia/Kathmandu" },
  si: { country: "斯里兰卡", tz: "Asia/Colombo" },
  ur: { country: "巴基斯坦", tz: "Asia/Karachi" },
  ar: { country: "中东（阿拉伯语区）", tz: "Asia/Dubai" },
  fa: { country: "伊朗", tz: "Asia/Tehran" },
  tr: { country: "土耳其", tz: "Europe/Istanbul" },
  ru: { country: "俄罗斯", tz: "Europe/Moscow" },
  de: { country: "德国", tz: "Europe/Berlin" },
  fr: { country: "法国", tz: "Europe/Paris" },
  es: { country: "西班牙语区", tz: "Europe/Madrid" },
  pt: { country: "葡语区", tz: "America/Sao_Paulo" },
  en: { country: "英语区", tz: "" }
};

// 同一种语言跨好几个国家时，光看语言猜不出客户在哪，这里列出可能的国家和时区（靠前的先显示）
const LANGUAGE_REGION_CANDIDATES = {
  // 西语：西班牙 + 拉美，靠语言完全分不出来
  es: [
    ["墨西哥", "America/Mexico_City"], ["哥伦比亚", "America/Bogota"], ["西班牙", "Europe/Madrid"],
    ["秘鲁", "America/Lima"], ["阿根廷", "America/Argentina/Buenos_Aires"], ["委内瑞拉", "America/Caracas"],
    ["智利", "America/Santiago"], ["厄瓜多尔", "America/Guayaquil"], ["玻利维亚", "America/La_Paz"],
    ["危地马拉", "America/Guatemala"], ["古巴", "America/Havana"], ["多米尼加", "America/Santo_Domingo"],
    ["巴拉圭", "America/Asuncion"], ["乌拉圭", "America/Montevideo"], ["美国", "America/New_York"],
    ["巴拿马", "America/Panama"], ["哥斯达黎加", "America/Costa_Rica"], ["洪都拉斯", "America/Tegucigalpa"],
    ["萨尔瓦多", "America/El_Salvador"], ["尼加拉瓜", "America/Managua"]
  ],
  en: [
    ["美国", "America/New_York"], ["英国", "Europe/London"], ["加拿大", "America/Toronto"],
    ["澳大利亚", "Australia/Sydney"], ["菲律宾", "Asia/Manila"], ["印度", "Asia/Kolkata"],
    ["尼日利亚", "Africa/Lagos"], ["南非", "Africa/Johannesburg"], ["新加坡", "Asia/Singapore"]
  ],
  pt: [
    ["巴西", "America/Sao_Paulo"], ["葡萄牙", "Europe/Lisbon"],
    ["安哥拉", "Africa/Luanda"], ["莫桑比克", "Africa/Maputo"]
  ],
  ar: [
    ["沙特", "Asia/Riyadh"], ["埃及", "Africa/Cairo"], ["阿联酋", "Asia/Dubai"],
    ["阿尔及利亚", "Africa/Algiers"], ["摩洛哥", "Africa/Casablanca"], ["伊拉克", "Asia/Baghdad"],
    ["约旦", "Asia/Amman"], ["科威特", "Asia/Kuwait"]
  ],
  fr: [
    ["法国", "Europe/Paris"], ["加拿大", "America/Toronto"], ["比利时", "Europe/Brussels"],
    ["瑞士", "Europe/Zurich"], ["塞内加尔", "Africa/Dakar"], ["科特迪瓦", "Africa/Abidjan"],
    ["摩洛哥", "Africa/Casablanca"], ["刚果（金）", "Africa/Kinshasa"]
  ],
  zh: [
    ["中国", "Asia/Shanghai"], ["中国台湾", "Asia/Taipei"], ["中国香港", "Asia/Hong_Kong"],
    ["新加坡", "Asia/Singapore"], ["马来西亚", "Asia/Kuala_Lumpur"]
  ],
  de: [["德国", "Europe/Berlin"], ["奥地利", "Europe/Vienna"], ["瑞士", "Europe/Zurich"]],
  it: [["意大利", "Europe/Rome"], ["瑞士", "Europe/Zurich"]],
  ru: [
    ["俄罗斯", "Europe/Moscow"], ["哈萨克斯坦", "Asia/Almaty"],
    ["白俄罗斯", "Europe/Minsk"], ["吉尔吉斯斯坦", "Asia/Bishkek"]
  ],
  ms: [["马来西亚", "Asia/Kuala_Lumpur"], ["文莱", "Asia/Brunei"], ["新加坡", "Asia/Singapore"]],
  sw: [["肯尼亚", "Africa/Nairobi"], ["坦桑尼亚", "Africa/Dar_es_Salaam"]],
  fa: [["伊朗", "Asia/Tehran"], ["阿富汗", "Asia/Kabul"]],
  ur: [["巴基斯坦", "Asia/Karachi"], ["印度", "Asia/Kolkata"]]
};

// 号段表按长度倒序排，匹配时取最长前缀
const PHONE_REGIONS = [
  { code: "852", country: "中国香港", tz: "Asia/Hong_Kong" },
  { code: "853", country: "中国澳门", tz: "Asia/Macau" },
  { code: "855", country: "柬埔寨", tz: "Asia/Phnom_Penh" },
  { code: "856", country: "老挝", tz: "Asia/Vientiane" },
  { code: "880", country: "孟加拉", tz: "Asia/Dhaka" },
  { code: "886", country: "中国台湾", tz: "Asia/Taipei" },
  { code: "960", country: "马尔代夫", tz: "Indian/Maldives" },
  { code: "966", country: "沙特", tz: "Asia/Riyadh" },
  { code: "971", country: "阿联酋", tz: "Asia/Dubai" },
  { code: "972", country: "以色列", tz: "Asia/Jerusalem" },
  { code: "977", country: "尼泊尔", tz: "Asia/Kathmandu" },
  { code: "998", country: "乌兹别克斯坦", tz: "Asia/Tashkent" },
  { code: "20", country: "埃及", tz: "Africa/Cairo" },
  { code: "27", country: "南非", tz: "Africa/Johannesburg" },
  { code: "31", country: "荷兰", tz: "Europe/Amsterdam" },
  { code: "33", country: "法国", tz: "Europe/Paris" },
  { code: "34", country: "西班牙", tz: "Europe/Madrid" },
  { code: "39", country: "意大利", tz: "Europe/Rome" },
  { code: "44", country: "英国", tz: "Europe/London" },
  { code: "49", country: "德国", tz: "Europe/Berlin" },
  // 拉美：语言都是西语，靠号段才分得清是哪个国家、哪个时区
  { code: "501", country: "伯利兹", tz: "America/Belize" },
  { code: "502", country: "危地马拉", tz: "America/Guatemala" },
  { code: "503", country: "萨尔瓦多", tz: "America/El_Salvador" },
  { code: "504", country: "洪都拉斯", tz: "America/Tegucigalpa" },
  { code: "505", country: "尼加拉瓜", tz: "America/Managua" },
  { code: "506", country: "哥斯达黎加", tz: "America/Costa_Rica" },
  { code: "507", country: "巴拿马", tz: "America/Panama" },
  { code: "509", country: "海地", tz: "America/Port-au-Prince" },
  { code: "51", country: "秘鲁", tz: "America/Lima" },
  { code: "53", country: "古巴", tz: "America/Havana" },
  { code: "54", country: "阿根廷", tz: "America/Argentina/Buenos_Aires" },
  { code: "56", country: "智利", tz: "America/Santiago" },
  { code: "57", country: "哥伦比亚", tz: "America/Bogota" },
  { code: "58", country: "委内瑞拉", tz: "America/Caracas" },
  { code: "591", country: "玻利维亚", tz: "America/La_Paz" },
  { code: "592", country: "圭亚那", tz: "America/Guyana" },
  { code: "593", country: "厄瓜多尔", tz: "America/Guayaquil" },
  { code: "595", country: "巴拉圭", tz: "America/Asuncion" },
  { code: "597", country: "苏里南", tz: "America/Paramaribo" },
  { code: "598", country: "乌拉圭", tz: "America/Montevideo" },
  { code: "1809", country: "多米尼加", tz: "America/Santo_Domingo" },
  { code: "1829", country: "多米尼加", tz: "America/Santo_Domingo" },
  { code: "1849", country: "多米尼加", tz: "America/Santo_Domingo" },
  { code: "52", country: "墨西哥", tz: "America/Mexico_City" },
  { code: "55", country: "巴西", tz: "America/Sao_Paulo" },
  { code: "60", country: "马来西亚", tz: "Asia/Kuala_Lumpur" },
  { code: "61", country: "澳大利亚", tz: "Australia/Sydney" },
  { code: "62", country: "印尼", tz: "Asia/Jakarta" },
  { code: "63", country: "菲律宾", tz: "Asia/Manila" },
  { code: "64", country: "新西兰", tz: "Pacific/Auckland" },
  { code: "65", country: "新加坡", tz: "Asia/Singapore" },
  { code: "66", country: "泰国", tz: "Asia/Bangkok" },
  { code: "81", country: "日本", tz: "Asia/Tokyo" },
  { code: "82", country: "韩国", tz: "Asia/Seoul" },
  { code: "84", country: "越南", tz: "Asia/Ho_Chi_Minh" },
  { code: "86", country: "中国", tz: "Asia/Shanghai" },
  { code: "90", country: "土耳其", tz: "Europe/Istanbul" },
  { code: "91", country: "印度", tz: "Asia/Kolkata" },
  { code: "92", country: "巴基斯坦", tz: "Asia/Karachi" },
  { code: "94", country: "斯里兰卡", tz: "Asia/Colombo" },
  { code: "95", country: "缅甸", tz: "Asia/Yangon" },
  { code: "98", country: "伊朗", tz: "Asia/Tehran" },
  { code: "7", country: "俄罗斯", tz: "Europe/Moscow" },
  { code: "1", country: "美国 / 加拿大", tz: "America/New_York" }
].sort((a, b) => b.code.length - a.code.length);

function regionFromPhone(chatId) {
  const raw = String(chatId || "");
  // @lid 是 WhatsApp 的隐私 ID（waweb:24:35742784995411@lid），里面不是手机号，
  // 硬取数字会把号段认错，只能退回按语言猜
  if (/@lid$/i.test(raw)) return null;
  const tail = raw.split("@")[0].split(":").pop().replace(/^\+/, "");
  if (!/^\d{8,15}$/.test(tail)) return null;
  const hit = PHONE_REGIONS.find(item => tail.startsWith(item.code));
  return hit ? { country: hit.country, tz: hit.tz, source: "phone" } : null;
}

// 语言代码自带地区时（zh-CN、es-PE、pt-BR），国家是确定的，不用猜
const REGION_CODE_PLACES = {
  "zh-cn": ["中国", "Asia/Shanghai"],
  "zh-tw": ["中国台湾", "Asia/Taipei"],
  "zh-hk": ["中国香港", "Asia/Hong_Kong"],
  "en-us": ["美国", "America/New_York"],
  "en-gb": ["英国", "Europe/London"],
  "en-au": ["澳大利亚", "Australia/Sydney"],
  "es-es": ["西班牙", "Europe/Madrid"],
  "es-pe": ["秘鲁", "America/Lima"],
  "es-mx": ["墨西哥", "America/Mexico_City"],
  "es-ar": ["阿根廷", "America/Argentina/Buenos_Aires"],
  "es-co": ["哥伦比亚", "America/Bogota"],
  "pt-br": ["巴西", "America/Sao_Paulo"],
  "pt-pt": ["葡萄牙", "Europe/Lisbon"]
};

function customerRegion(conversation) {
  if (!conversation) return null;
  if (String(conversation.channel || "").startsWith("whatsapp")) {
    const byPhone = regionFromPhone(conversation.chatId);
    if (byPhone) return byPhone;
  }
  // 账号上设了「这条线接哪个国家」就按它算（手机号拿不到时才轮到它）
  const accountRegion = conversation.accountRegion;
  if (accountRegion && accountRegion.tz) {
    return { country: accountRegion.country || "", tz: accountRegion.tz, source: "account" };
  }
  // 账号没设就看本组设的地区（组长自己设的）
  const groupRegion = conversation.groupRegion;
  if (groupRegion && groupRegion.tz) {
    return { country: groupRegion.country || "", tz: groupRegion.tz, source: "group" };
  }
  const code = String(conversation.detectedLanguage || "").toLowerCase();
  const exact = REGION_CODE_PLACES[code];
  if (exact) return { country: exact[0], tz: exact[1], source: "code" };
  const hit = LANGUAGE_REGIONS[code] || LANGUAGE_REGIONS[code.split("-")[0]];
  if (hit) return { country: hit.country, tz: hit.tz, source: "language" };
  return null;
}

function formatLocalTime(tz, date = new Date()) {
  if (!tz) return "";
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false
    }).format(date);
  } catch {
    return "";
  }
}

function utcOffsetLabel(tz, date = new Date()) {
  if (!tz) return "";
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "shortOffset" }).formatToParts(date);
    const name = parts.find(part => part.type === "timeZoneName")?.value || "";
    return name.replace("GMT", "UTC");
  } catch {
    return "";
  }
}

// 一种语言跨多个国家时，列出可能的国家和它们此刻的当地时间
function languageCandidates(conversation) {
  const raw = String(conversation?.detectedLanguage || "").toLowerCase();
  if (raw.includes("-")) return []; // zh-CN / es-PE 这种带地区码的已经能定国家
  const list = LANGUAGE_REGION_CANDIDATES[raw] || LANGUAGE_REGION_CANDIDATES[raw.split("-")[0]];
  if (!Array.isArray(list) || list.length < 2) return [];
  return list.map(([country, tz]) => ({ country, tz }));
}

// 客户语言 + 所在地区 + 客户当地时间，例如：老挝语 · 老挝 UTC+7 · 当地 20:35
// 分不清国家的语言（西语、英语这种）就列出几个可能的国家和当地时间
function customerClockText(conversation, options = {}) {
  const withTime = options.withTime !== false;
  const language = conversation?.detectedLanguage ? languageName(conversation.detectedLanguage) : "";
  const region = customerRegion(conversation);
  if (!region) return language ? `客户语言：${language}` : "";
  if (region.source === "language") {
    const candidates = languageCandidates(conversation);
    if (candidates.length > 1) {
      const head = candidates
        .slice(0, 3)
        .map(item => `${item.country} ${formatLocalTime(item.tz)}`.trim())
        .join(" / ");
      return `客户语言：${language || "未识别"} · 可能是 ${head} 等 ${candidates.length} 国`;
    }
  }
  const offset = utcOffsetLabel(region.tz);
  const local = formatLocalTime(region.tz);
  const place = [region.country, offset].filter(Boolean).join(" ");
  return `客户语言：${language || "未识别"} · ${place}${local && withTime ? ` · 当地 ${local}` : ""}`;
}

function customerClockTitle(conversation) {
  const region = customerRegion(conversation);
  if (!region) return "客户语言由入站消息自动识别";
  if (region.source === "phone") return "地区和时区按客户手机号段推算，当地时间为此刻客户那边的时间";
  if (region.source === "code") return "地区按客户语言代码里的地区推算，当地时间为此刻客户那边的时间";
  if (region.source === "account") return "地区按这个渠道账号的默认地区算（在「渠道账号」里可以改），当地时间为此刻客户那边的时间";
  if (region.source === "group") return "地区按本组的默认地区算（组长在「团队」里可以改），当地时间为此刻客户那边的时间";
  const candidates = languageCandidates(conversation);
  if (candidates.length > 1) {
    const lines = candidates.map(item => `${item.country} ${formatLocalTime(item.tz)}（${utcOffsetLabel(item.tz)}）`);
    return ["同一种语言在好几个国家通用，从文字判断不出客户在哪。可能是（当地时间）：", ...lines].join("\n");
  }
  return "地区按客户语言推算，当地时间为此刻客户那边的时间；客户用 WhatsApp 时按手机号段更准";
}

// 头部大字时钟：能定到一个国家才显示，语言跨多国时不瞎猜
function updateCustomerClock(conversation) {
  if (!conversation) return;
  const region = customerRegion(conversation);
  const candidates = region && region.source === "language" ? languageCandidates(conversation) : [];
  const single = Boolean(region) && candidates.length <= 1;

  const big = $("#customerClockBig");
  if (big) {
    if (single) {
      big.hidden = false;
      big.title = customerClockTitle(conversation);
      $("#customerClockPlace").textContent = [region.country, utcOffsetLabel(region.tz)].filter(Boolean).join(" · ");
      $("#customerClockTime").textContent = formatLocalTime(region.tz);
    } else {
      big.hidden = true;
      big.title = "";
    }
  }

  const badge = $("#chatLanguage");
  if (!badge) return;
  const text = customerClockText(conversation, { withTime: !single });
  if (text) {
    badge.hidden = false;
    badge.textContent = text;
    badge.title = customerClockTitle(conversation);
  } else {
    badge.hidden = true;
    badge.textContent = "";
  }
}

function refreshCustomerClock() {
  updateCustomerClock(state.active);
}

function languageName(code) {
  if (!code) return "";
  const normalized = String(code).replace("_", "-");
  return LANGUAGE_LABELS[normalized] || LANGUAGE_LABELS[normalized.split("-")[0]] || normalized;
}

// 用过的语言排前面：最近/最常用的一眼就能选到，剩下的保持原来的顺序
function orderedLanguages(languages, recent) {
  const list = Array.isArray(languages) ? languages : [];
  const byCode = new Map(list.map(item => [item.code, item]));
  const head = [];
  for (const code of Array.isArray(recent) ? recent : []) {
    const item = byCode.get(code);
    if (item && !head.includes(item)) head.push(item);
  }
  return [...head, ...list.filter(item => !head.includes(item))];
}

function rememberRecentLanguage(code) {
  if (!code || !state.translate) return;
  const current = Array.isArray(state.translate.recentLanguages) ? state.translate.recentLanguages : [];
  state.translate.recentLanguages = [code, ...current.filter(item => item !== code)].slice(0, 6);
}

function currentTheme() {
  return document.documentElement.dataset.theme || "sunset";
}

function applyTheme(themeId, { persist = true } = {}) {
  const theme = THEMES.find(item => item.id === themeId) || THEMES[0];
  document.documentElement.dataset.theme = theme.id;
  if (persist) {
    try { localStorage.setItem("cs-theme", theme.id); } catch {}
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = theme.colors[0];
  const scheme = document.querySelector('meta[name="color-scheme"]');
  if (scheme) scheme.content = theme.id === "paper" ? "light" : "dark";
  renderThemeGrid();
}

function renderThemeGrid() {
  const grid = $("#themeGrid");
  if (!grid) return;
  const active = currentTheme();
  const activeTheme = THEMES.find(item => item.id === active) || THEMES[0];
  const summary = $("#appearanceSummary");
  if (summary) summary.textContent = `${activeTheme.name} · ${activeTheme.desc}`;
  grid.replaceChildren();
  for (const theme of THEMES) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "theme-option" + (theme.id === active ? " active" : "");
    button.dataset.theme = theme.id;
    button.setAttribute("aria-pressed", String(theme.id === active));

    const swatch = document.createElement("span");
    swatch.className = "theme-swatch";
    swatch.style.background = `linear-gradient(135deg, ${theme.colors.join(", ")})`;

    const copy = document.createElement("span");
    copy.className = "theme-copy";
    const name = document.createElement("strong");
    name.textContent = theme.name;
    const desc = document.createElement("small");
    desc.textContent = theme.desc;
    copy.append(name, desc);

    const check = document.createElement("span");
    check.className = "theme-check";
    check.textContent = theme.id === active ? "✓" : "";

    button.append(swatch, copy, check);
    button.addEventListener("click", () => {
      applyTheme(theme.id);
      showToast(`已切换为${theme.name}`, "success");
    });
    grid.appendChild(button);
  }
}

function openAppearanceModal() {
  renderThemeGrid();
  renderSoundGrid();
  $("#appearanceModal").hidden = false;
}

const state = {
  me: null,
  users: [],
  teamUsers: [],
  conversations: [],
  counts: {},
  activeId: null,
  active: null,
  messages: [],
  hasMore: false,
  accountStatus: new Map(),
  messageCache: new Map(),
  // 谁正在回复哪个会话：conversationId -> [{userId, displayName, until}]
  typing: new Map(),
  generatedInvites: new Map(),
  openInviteGroups: new Set(),
  poolAccounts: [],
  filters: { scope: "all", status: "all", q: "" },
  mode: "shared",
  cannedReplies: [],
  cannedOwnerId: null,
  cannedOwners: [],
  cannedEditable: true,
  cannedOwnerName: "",
  cannedAsset: null,
  // 快捷回复里的配图：先挂在输入框上方，按发送时和文字一起发
  pendingMedia: null,
  assets: [],
  comments: [],
  commentsOpen: false,
  mentionIndex: 0,
  editingCannedId: null,
  customerTags: [],
  customerDirty: false,
  stats: null,
  statsDays: 7,
  teamDaily: null,
  sidebarStats: null,
  leads: null,
  leadTimer: null,
  sidebarTimer: null,
  viewerDays: 1,
  translate: { configured: false, source: "none", languages: [], recentLanguages: [], defaultTarget: "zh-CN" },
  contact: { visible: false, enabled: false, telegram: "", wechat: "", note: "", qr: "" },
  groupReplyLanguage: "auto",
  assignment: { enabled: false, strategy: "least_active", maxActive: 1 },
  channels: { telegram: null, whatsapp: null, whatsappWeb: null, translate: null, ai: null, autoReply: null },
  // 自动回复的全局状态：顶栏和各面板上的快捷开关都读这一份
  autoReply: null,
  admin: { system: null, users: [], audit: null, backups: [], diagnostics: null, security: null, tab: "overview" },
  whatsappWebPollTimer: null,
  ai: {
    configured: false,
    globalEnabled: false,
    allowed: false,
    enabled: false,
    mode: "auto",
    reason: "not_configured",
    modes: []
  },
  aiPrefs: null,
  aiSuggestion: null,
  related: { auto: [], linked: [] },
  relatedFor: null,
  telegramConfigured: false,
  whatsappConfigured: false,
  whatsappWebConfigured: false,
  supportImage: null,
  supportImageBlob: null,
  supportImagePreviewUrl: "",
  supportImageHotspots: [],
  supportHotspotMode: null,
  supportHotspotDrag: null,
  supportImageDirty: false,
  shareCards: [],
  eventSource: null,
  sseConnected: false,
  fallbackTimer: null,
  refreshTimer: null,
  searchTimer: null,
  threadToken: 0,
  sending: false,
  drafts: new Map(),
  uploading: false,
  reading: null,
  composing: false,
  expiring: false,
  alerts: new Map(),
  alertsDismissed: false,
  bulkSelect: false,
  bulkSelected: new Set()
};

class ApiError extends Error {
  constructor(message, status = 0, data = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.data = data;
  }
}

async function api(path, options = {}) {
  const init = { credentials: "same-origin", ...options };
  if (init.body && typeof init.body === "object") {
    init.headers = { "content-type": "application/json", ...(init.headers || {}) };
    init.body = JSON.stringify(init.body);
  }

  let response;
  try {
    response = await fetch(path, init);
  } catch {
    throw new ApiError("无法连接服务器，请检查服务是否运行");
  }

  const text = await response.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { error: text.slice(0, 200) };
  }

  if (!response.ok) {
    if (data.planExpired) showPlanExpired(data.error);
    if (response.status === 401 && state.me) handleSessionExpired();
    throw new ApiError(data.error || `请求失败（${response.status}）`, response.status, data);
  }
  return data;
}

let toastTimer = null;
function showToast(message, type = "") {
  const toast = $("#toast");
  toast.textContent = message;
  toast.className = "toast" + (type ? " " + type : "");
  toast.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.hidden = true;
  }, 3200);
}

function setConnection(mode) {
  const el = $("#connectionStatus");
  if (!el) return;
  el.classList.remove("online", "offline");
  if (mode === "online") {
    el.classList.add("online");
    el.querySelector("span").textContent = "实时连接";
  } else if (mode === "offline") {
    el.classList.add("offline");
    el.querySelector("span").textContent = "轮询模式";
  } else {
    el.querySelector("span").textContent = "连接中";
  }
}

function showPlanExpired(message) {
  let overlay = document.getElementById("planExpiredOverlay");
  if (!overlay) {
    overlay = document.createElement("div");
    overlay.id = "planExpiredOverlay";
    overlay.className = "plan-expired";
    document.body.appendChild(overlay);
  }
  overlay.hidden = false;
  overlay.innerHTML = `
    <div class="plan-expired-card">
      <strong>本组服务已到期</strong>
      <p>${escapeHtml(message || "本组服务已到期，请联系超级管理员续期")}</p>
      <p class="channel-note">续期后重新登录即可继续使用，历史会话和客户资料都还在。</p>
      <button class="primary" type="button">退出登录</button>
    </div>`;
  overlay.querySelector("button").addEventListener("click", async () => {
    overlay.hidden = true;
    await logout();
  });
}

function handleSessionExpired() {
  if (state.expiring) return;
  state.expiring = true;
  showToast("登录已过期，请重新登录", "error");
  showLogin();
  setTimeout(() => { state.expiring = false; }, 1200);
}

function setLoginError(message) {
  const error = $("#loginError");
  error.textContent = message || "";
  error.hidden = !message;
}

function applyMe(user) {
  state.me = user;
  if (user && user.groupReplyLanguage !== undefined) {
    state.groupReplyLanguage = user.groupReplyLanguage || "auto";
  }
  renderAcceptingButton();
}

// 顶栏「暂停接待」：客服自己去吃饭不用等管理员来点
function canToggleAccepting() {
  const role = state.me?.role;
  return Boolean(state.me?.active) && ["agent", "admin", "super_admin"].includes(role);
}

function renderAcceptingButton() {
  const btn = $("#acceptingBtn");
  if (!btn) return;
  const visible = canToggleAccepting();
  btn.hidden = !visible;
  if (!visible) return;
  const paused = state.me.accepting === false;
  btn.classList.toggle("paused", paused);
  btn.textContent = paused ? "恢复接待" : "暂停接待";
  btn.title = paused
    ? "你现在暂停接待，客户不会自动派给你；点一下恢复"
    : "暂停接待：自动派单不会派给你，手上已接的客户不受影响";
}

async function toggleAccepting() {
  const paused = state.me?.accepting === false;
  const btn = $("#acceptingBtn");
  if (btn) btn.disabled = true;
  try {
    const data = await api("/api/me/accepting", { method: "POST", body: { accepting: paused } });
    applyMe({ ...state.me, ...data.user });
    showToast(paused ? "已恢复接待，客户会重新派给你" : "已暂停接待，客户不会派给你了", "success");
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function boot() {
  await loadSiteContact();
  try {
    const health = await api("/api/health");
    state.telegramConfigured = Boolean(health.telegramConfigured);
    state.whatsappConfigured = Boolean(health.whatsappConfigured);
    state.whatsappWebConfigured = Boolean(health.whatsappWebConfigured && health.whatsappWebRunning);
    const data = await api("/api/auth/me");
    applyMe(data.user);
    state.agentLimit = Number(data.agentLimit) || 5;
    state.plan = data.plan || null;
    await enterInbox();
  } catch (error) {
    if (error.status !== 401) setLoginError(error.message);
    showLogin();
  }
}

async function enterInbox() {
  if (state.me.role === "viewer") {
    showViewer();
    await loadViewerStats();
    return;
  }
  showInbox();
  renderContactEntries();
  ensureNotificationPermission();
  updateSoundButton();
  if (isGroupLeaderUser()) await loadUsers();
  await Promise.all([
    loadTranslateConfig(),
    // 输入框打 / 要用到话术列表，进页面先悄悄拉一份
    loadCannedReplies().catch(() => {}),
    loadAiPreferences(),
    loadConversations(),
    loadSidebarStats(),
    loadLeadStats(),
    // 组内接待上限要用来算"谁还能接"，进页面就先拿到，别等打开团队弹窗
    (state.me.groupId ? loadGroups() : Promise.resolve()).catch(() => {})
  ]);
  $("#soundBtn")?.addEventListener("click", () => {
    const off = notificationSoundId() === "off";
    setNotificationSound(off ? lastAudibleSoundId() : "off");
  });
  for (const gesture of ["pointerdown", "keydown", "touchstart"]) {
    document.addEventListener(gesture, unlockNotificationAudio, { capture: true, passive: true });
  }
  connectRealtime();
  startFallbackPolling();
  loadAlerts();
  refreshAccountStatus();
  refreshPresence();
  loadAutoReplyState();
  if (!state.accountStatusTimer) {
    state.accountStatusTimer = setInterval(refreshAccountStatus, 60000);
  }
  // SSE 上下线事件是即时的，这里兜底一次：断线重连或心跳清掉僵尸连接后能纠回来
  if (!state.presenceTimer) {
    state.presenceTimer = setInterval(refreshPresence, 45000);
  }
  if (!state.customerClockTimer) {
    state.customerClockTimer = setInterval(refreshCustomerClock, 30000);
  }
}

function roleLabel(role) {
  return { super_admin: "超级管理员", admin: "管理员", agent: "客服", viewer: "统计员" }[role] || role;
}

function isSuperAdminUser() {
  return state.me?.role === "super_admin";
}

function isAdminUser() {
  return state.me?.role === "admin" || isSuperAdminUser();
}

// 组长级权限：本组管理员、客服、统计员一视同仁（上号、派单）；超管只做配置
function isGroupLeaderUser() {
  return ["super_admin", "admin", "agent", "viewer"].includes(state.me?.role);
}

function applyRoleScope() {
  const isAdmin = isAdminUser();
  for (const tab of $$(".scope-tab")) {
    if (tab.dataset.scope === "mine") continue;
    tab.hidden = !isAdmin;
  }
  document.querySelector(".scope-tabs")?.classList.toggle("agent", !isAdmin);
  const screenReset = $("#screenReset");
  if (screenReset) screenReset.hidden = !isAdmin;
  // 删除会话只有超管能做，组长连按钮都不显示
  const superAdmin = isSuperAdminUser();
  const cleanOldBtn = $("#cleanOldBtn");
  if (cleanOldBtn) cleanOldBtn.hidden = !superAdmin;
  const wipeAllBtn = $("#wipeAllBtn");
  if (wipeAllBtn) wipeAllBtn.hidden = !superAdmin;
  const bulkDeleteBtn = $("#bulkSelectDelete");
  if (bulkDeleteBtn) bulkDeleteBtn.hidden = !superAdmin;
  // 勾选就是为批量删除准备的，别的角色留着只会点了没反应
  const selectBtn = $("#toggleSelectBtn");
  if (selectBtn) selectBtn.hidden = !superAdmin;
  if (!superAdmin && state.bulkSelect) exitBulkSelect();
  if (!isAdmin && state.filters.scope !== "mine") state.filters.scope = "mine";
  $$(".scope-tab").forEach(tab => tab.classList.toggle("active", tab.dataset.scope === state.filters.scope));
}

const SIDEBAR_FILTERS_KEY = "ailis.sidebarFilters";

function sidebarFiltersOpen() {
  try {
    return localStorage.getItem(SIDEBAR_FILTERS_KEY) === "1";
  } catch {
    return false;
  }
}

// 收件箱标题到第一条会话之间原来隔了 300px 控件，列表被挤得很短；
// 默认收起，点「筛选」才铺开，状态记在 localStorage
function applySidebarFilters() {
  const open = sidebarFiltersOpen();
  const panel = $("#sidebarFilters");
  if (panel) panel.hidden = !open;
  const button = $("#sidebarFiltersBtn");
  if (button) {
    button.setAttribute("aria-expanded", open ? "true" : "false");
    button.classList.toggle("open", open);
  }
  renderSidebarFilterChip();
}

function toggleSidebarFilters(force) {
  const open = force === undefined ? !sidebarFiltersOpen() : !!force;
  try {
    localStorage.setItem(SIDEBAR_FILTERS_KEY, open ? "1" : "0");
  } catch {}
  applySidebarFilters();
}

// 收起来也得知道"现在筛着什么"，否则列表少了东西看不出原因
function renderSidebarFilterChip(visibleCount) {
  const chip = $("#sidebarFilterChip");
  if (!chip) return;
  const parts = [];
  if (state.filters.q) parts.push(`搜索「${state.filters.q}」`);
  const scope = { mine: "我的", unassigned: "未分配" }[state.filters.scope];
  if (scope) parts.push(scope);
  const filterKey = quickFilter();
  if (filterKey !== "all") {
    const found = QUICK_FILTERS.find(item => item.key === filterKey);
    if (found) parts.push(found.label);
  }
  const dot = $("#sidebarFiltersDot");
  if (dot) dot.hidden = !parts.length;
  chip.hidden = !parts.length || sidebarFiltersOpen();
  if (chip.hidden) return;
  const count = Number.isFinite(visibleCount) ? ` · ${visibleCount} 条` : "";
  chip.textContent = `正在筛选：${parts.join(" · ")}${count}`;
  chip.title = "点这里展开筛选";
}

let viewerBoardOpened = false;

function showViewer() {
  stopRealtime();
  stopFallbackPolling();
  $("#loginView").hidden = true;
  $("#inboxView").hidden = true;
  $("#viewerView").hidden = false;
  $("#viewerUser").textContent = `${state.me.displayName} · 统计员`;
  $("#viewerRange").value = String(state.viewerDays || 1);
  document.title = "ailis · 只读看板";
  // 统计员只看大屏：登录后直接铺满，页面上不给别的入口
  document.body.classList.add("viewer-only");
  $("#screenLogout").hidden = false;
  if (!viewerBoardOpened && typeof openScreenBoard === "function") {
    viewerBoardOpened = true;
    openScreenBoard();
  }
}

function showInbox() {
  $("#loginView").hidden = true;
  $("#viewerView").hidden = true;
  $("#inboxView").hidden = false;
  $("#currentUser").textContent = `${state.me.displayName} · ${roleLabel(state.me.role)}`;
  $("#accountsBtn").hidden = !isGroupLeaderUser();
  $("#adminBtn").hidden = !isSuperAdminUser();
  $("#teamBtn").hidden = !isAdminUser() || isSuperAdminUser();
  // 超管已经按管理员分段，按日分组对超管不生效，别留一个点了没反应的开关
  const dayGroupBtn = $("#dayGroupBtn");
  if (dayGroupBtn) dayGroupBtn.hidden = isSuperAdminUser();
  $("#bulkBar").hidden = !isAdminUser();
  applySidebarFilters();
  // 管理员在「团队」里改密码，客服没有团队弹窗，顶栏留一个入口
  $("#passwordBtn").hidden = isAdminUser();
  $("#aiBtn").hidden = state.me.role === "viewer";
  state.mode = "shared";
  applyRoleScope();
  renderTelegramState();
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, ch => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[ch]));
}

async function loadMe() {
  try {
    const data = await api("/api/auth/me");
    applyMe(data.user);
    state.agentLimit = Number(data.agentLimit) || 5;
    state.plan = data.plan || null;
    renderTeamPlan();
    renderAgentQuota();
  } catch {}
}

async function loadSiteContact() {
  try {
    const data = await api("/api/site/contact");
    state.contact = { ...state.contact, ...(data.contact || {}) };
  } catch {}
  renderContactEntries();
}

function renderContactEntries() {
  const contact = state.contact || {};
  const loginBtn = $("#loginContactBtn");
  if (loginBtn) loginBtn.hidden = !contact.visible;
  const landingBtn = $("#landingContactBtn");
  if (landingBtn) landingBtn.hidden = !contact.visible;
  renderPlanChip();
  const planContact = $("#teamPlanContact");
  if (planContact) {
    const show = Boolean(contact.visible && state.plan?.tier && isAdminUser());
    planContact.hidden = !show;
    if (show) {
      planContact.innerHTML = `续费或加席位：<button class="link-button" type="button" data-open-contact>联系平台</button>`;
    }
  }
}

// 组长看得到本组套餐，到期前能直接找到续费入口；超管不需要
function renderPlanChip() {
  const chip = $("#planChipBtn");
  if (!chip) return;
  const plan = state.plan;
  const show = Boolean(isAdminUser() && !isSuperAdminUser() && plan?.tier);
  chip.hidden = !show;
  if (!show) return;
  const days = Number(plan.daysLeft);
  const text = plan.expired ? "套餐已到期" : Number.isFinite(days) ? `套餐剩 ${days} 天` : "套餐";
  chip.textContent = text;
  chip.classList.toggle("warn", Boolean(plan.expired) || (Number.isFinite(days) && days <= 7));
}

function openPlanChip() {
  if (state.contact?.visible) return openContactModal();
  const plan = state.plan;
  const text = plan?.expired ? "套餐已到期" : `套餐剩 ${Number(plan?.daysLeft) || 0} 天`;
  showToast(`${text}，请联系超级管理员续费`, "info");
}

function openContactModal() {
  const contact = state.contact || {};
  const qr = $("#contactQr");
  const qrSrc = contact.qrImage || contact.qr;
  if (qr) {
    qr.hidden = !qrSrc;
    if (qrSrc) qr.src = qrSrc;
  }
  const telegramRow = $("#contactTelegramRow");
  if (telegramRow) {
    telegramRow.hidden = !contact.telegram;
    if (contact.telegram) $("#contactTelegram").textContent = contact.telegram;
  }
  const wechatRow = $("#contactWechatRow");
  if (wechatRow) {
    wechatRow.hidden = !contact.wechat;
    if (contact.wechat) $("#contactWechat").textContent = contact.wechat;
  }
  const note = $("#contactNote");
  if (note) {
    note.hidden = !contact.note;
    note.textContent = contact.note || "";
  }
  $("#contactModal").hidden = false;
}

function planSummaryText(plan) {
  if (!plan || !plan.tier) return "";
  const expiry = plan.expiresAt
    ? (plan.expired
      ? `已于 ${String(plan.expiresAt).slice(0, 10)} 到期`
      : `${String(plan.expiresAt).slice(0, 10)} 到期，剩 ${plan.daysLeft} 天`)
    : "长期有效";
  return `本组套餐：${plan.seats} 个客服席位（含管理员 1 席，可建 ${plan.agentLimit} 个客服）+ ${plan.viewerLimit} 个统计员；${expiry}`;
}

function renderTeamPlan() {
  const el = document.getElementById("teamPlanLine");
  if (!el) return;
  const text = planSummaryText(state.plan);
  el.textContent = text;
  el.hidden = !text;
  renderContactEntries();
}

async function logout() {
  try {
    await api("/api/auth/logout", { method: "POST" });
  } catch {}
  showLogin();
}

function openRegisterForm(code = "") {
  $("#loginForm").hidden = true;
  $("#registerForm").hidden = false;
  setLoginError("");
  const codeInput = $("#registerCode");
  if (code) codeInput.value = code;
  (code ? $("#registerUsername") : codeInput).focus();
}

function applyInviteFromUrl() {
  if (state.inviteHandled) return;
  state.inviteHandled = true;
  const params = new URLSearchParams(location.search);
  const code = String(params.get("invite") || params.get("code") || "").trim().toUpperCase();
  if (!code) return;
  openRegisterForm(code);
}

function showLogin() {
  document.body.classList.remove("viewer-only");
  const screenLogout = $("#screenLogout");
  if (screenLogout) screenLogout.hidden = true;
  stopRealtime();
  stopFallbackPolling();
  state.me = null;
  state.activeId = null;
  state.active = null;
  state.messages = [];
  state.messageCache.clear();
  state.conversations = [];
  state.counts = {};
  state.filters = { scope: "all", status: "all", q: "" };
  state.aiSuggestion = null;
  state.aiPrefs = null;
  updateTaskbarBadge(0);
  state.sending = false;
  state.uploading = false;
  document.body.classList.remove("mobile-chat-open");
  $("#inboxView").hidden = true;
  $("#viewerView").hidden = true;
  $("#loginView").hidden = false;
  applyInviteFromUrl();
  $("#channelsModal").hidden = true;
  $("#accountsModal").hidden = true;
  state.mode = "shared";
  $("#teamModal").hidden = true;
  $("#adminModal").hidden = true;
  $("#passwordModal").hidden = true;
  $("#cannedModal").hidden = true;
  $("#statsModal").hidden = true;
  $("#loginTotpWrap").hidden = true;
  $("#loginTotp").value = "";
  $("#customerPanel").hidden = true;
  state.stats = null;
  state.sidebarStats = null;
  state.viewerDays = 1;
  state.translate = { configured: false, source: "none", languages: [], recentLanguages: [], defaultTarget: "zh-CN" };
  state.channels = { telegram: null, whatsapp: null, whatsappWeb: null, translate: null, ai: null };
  state.cannedReplies = [];
  state.editingCannedId = null;
  state.customerTags = [];
  state.customerDirty = false;
  $("#chatPanel").hidden = true;
  $("#chatEmpty").hidden = false;
  renderAiSuggestion();
  document.title = "ailis · 多渠道收件箱";
  setTimeout(() => $("#loginUsername")?.focus(), 50);
}

async function loadUsers() {
  const data = await api(`/api/users${isAdminUser() ? "?includeInactive=1" : ""}`);
  state.users = data.users.filter(user => user.active);
  renderBulkAssignBar();
  if (state.active) renderChatHeader();
}

function canBulkAssign() {
  // 派单只给超管和组长，后端同口径（/api/auth/me 里的 canDispatch）
  if (typeof state.me?.canDispatch === "boolean") return state.me.canDispatch;
  return ["super_admin", "admin"].includes(state.me?.role);
}

function bulkAssignAgents() {
  const myGroup = state.me?.role === "super_admin" ? null : Number(state.me?.groupId || 0) || null;
  const pool = (state.users || [])
    .filter(user => user.active !== false)
    .filter(user => (user.groupId ? Number(user.groupId) : null) === myGroup);
  const agents = pool.filter(user => user.role === "agent");
  // 本组一个能接单的客服都没有（全停用）时，一键派单退给本组管理员，后端同口径
  return agents.length ? agents : pool.filter(user => user.role === "admin");
}

// 一键派单只派「未回 + 没人接」的会话，按钮上的数字得按同一个口径
function bulkAssignCount() {
  const counts = state.counts || {};
  return Number(counts.unassignedOpen ?? counts.unassigned ?? 0);
}

function renderBulkAssignBar() {
  const bar = $("#bulkAssignBar");
  if (!bar) return;
  if (!canBulkAssign()) {
    bar.hidden = true;
    return;
  }
  const count = bulkAssignCount();
  const agents = bulkAssignAgents();
  bar.hidden = false;
  $("#bulkAssignCount").textContent = String(count);
  $("#bulkAssignBtn").disabled = count === 0 || !agents.length;
  $("#bulkAssignBtn").title = !agents.length
    ? "本组没有启用中的客服或管理员"
    : count
      ? `把 ${count} 个未派单的会话按规则分给客服`
      : "现在没有未派单的会话";
  $("#bulkAssignLoads").textContent = agents.length
    ? `${agents.slice(0, 5).map(user => `${user.displayName} ${Number(user.activeConversationCount || 0)}`).join(" · ")}${agents.length > 5 ? " …" : ""}`
    : "暂无可派客服";
}

function openBulkAssignMenu(anchorEl) {
  closeAssignMenu();
  const count = bulkAssignCount();
  const agents = bulkAssignAgents();

  const menu = document.createElement("div");
  menu.className = "assign-menu";
  menu.setAttribute("role", "menu");

  const title = document.createElement("div");
  title.className = "assign-menu-title";
  title.textContent = `把 ${count} 个未派单会话派出去`;
  menu.appendChild(title);

  for (const user of agents) {
    const cap = userCapacity(user);
    const row = document.createElement("div");
    row.className = "assign-menu-load-line";
    const dot = user.online ? "🟢 " : "⚪ ";
    row.textContent = `${dot}${user.displayName} 手上 ${Number(user.activeConversationCount || 0)}${cap ? `/${cap}` : ""}`;
    menu.appendChild(row);
  }

  const rules = [
    { strategy: "round_robin", label: "轮流派", hint: "一个接一个轮着给，最公平" },
    { strategy: "least_active", label: "手上最少优先", hint: "谁手上未结束的会话最少给谁" },
    { strategy: "least_backlog", label: "未读积压最少", hint: "会话数和未读数一起算，谁最闲给谁" }
  ];
  for (const rule of rules) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "assign-menu-item";
    button.disabled = !agents.length || count === 0;
    const name = document.createElement("span");
    name.textContent = rule.label;
    const hint = document.createElement("span");
    hint.className = "assign-menu-load";
    hint.textContent = rule.hint;
    button.append(name, hint);
    button.addEventListener("click", () => {
      closeAssignMenu();
      void bulkAssign(rule.strategy);
    });
    menu.appendChild(button);
  }

  document.body.appendChild(menu);
  positionAssignMenu(menu, anchorEl);
}

async function bulkAssign(strategy) {
  const count = bulkAssignCount();
  try {
    const data = await api("/api/conversations/bulk-assign", {
      method: "POST",
      body: { strategy }
    });
    const assigned = data.assigned || [];
    const skipped = data.skipped || [];
    if (!assigned.length) {
      const agents = bulkAssignAgents();
      showToast(skipped.length
        ? (agents.length
          ? `${skipped.length} 个会话没派出去：本组客服都满员了`
          : `${skipped.length} 个会话没派出去：本组没有启用中的客服或管理员`)
        : "现在没有未派单的会话", "error");
      return;
    }
    const tally = new Map();
    for (const item of assigned) {
      tally.set(item.agentName, (tally.get(item.agentName) || 0) + 1);
    }
    const summary = [...tally.entries()].map(([name, n]) => `${name} ${n}`).join("、");
    const tail = skipped.length ? `，${skipped.length} 个没派出去（客服满员）` : "";
    showToast(`已派 ${assigned.length}/${count} 个：${summary}${tail}`);
    await loadConversations({ silent: true });
    scheduleUsersRefresh();
    scheduleSidebarStats();
  } catch (error) {
    showToast(error.message || "派单失败", "error");
  }
}

async function loadAiPreferences() {
  if (!state.me || state.me.role === "viewer") return;
  try {
    const data = await api("/api/ai/preferences");
    state.ai = data.ai || state.ai;
    state.aiPrefs = data.ai || null;
  } catch {
    state.ai = {
      configured: false,
      globalEnabled: false,
      allowed: false,
      enabled: false,
      mode: "auto",
      reason: "not_configured",
      modes: []
    };
  }
  if (state.active) renderChatHeader();
}

async function loadTranslateConfig() {
  if (!state.me || state.me.role === "viewer") return;
  try {
    const data = await api("/api/translate/config");
    state.translate = data.translate || state.translate;
    for (const item of state.translate.languages || []) {
      if (item?.code) LANGUAGE_LABELS[item.code] = item.label || item.code;
    }
  } catch {
    state.translate = { configured: false, source: "none", languages: [], recentLanguages: [], defaultTarget: "zh-CN" };
  }
  if (state.active) renderChatHeader();
}

async function loadConversations(options = {}) {
  const params = new URLSearchParams({
    scope: state.filters.scope,
    status: state.filters.status,
    mode: state.mode,
    limit: "50"
  });
  if (state.filters.q) params.set("q", state.filters.q);

  try {
    const data = await api(`/api/conversations?${params.toString()}`);
    state.conversations = data.items;
    state.counts = data.counts || {};
    state.slaMinutes = Number(data.slaMinutes || 0);
    renderConversationList();
    renderCounts();
    scheduleSidebarStats();
    checkFollowUpDue();

    if (state.activeId) {
      const active = data.items.find(item => item.id === state.activeId);
      if (active) {
        state.active = active;
        renderChatHeader();
      } else {
        state.threadToken += 1;
        state.activeId = null;
        state.active = null;
        state.messages = [];
        document.body.classList.remove("mobile-chat-open");
        renderChatHeader();
        renderMessages();
      }
    }
    if (!state.activeId && data.items.length && window.innerWidth > 760) {
      selectConversation(data.items[0].id);
    }
  } catch (error) {
    if (!options.silent && error.status !== 401) showToast(error.message, "error");
  }
}

// 顶栏在线人数：谁开着收件箱算谁在线，自己（含超管）也在里面；暂停接待的不算在线，单独标出来
function renderOnlineChip(payload) {
  const chip = $("#onlineChip");
  if (!chip) return;
  const users = Array.isArray(payload?.users) ? payload.users : [];
  const paused = Array.isArray(payload?.paused) ? payload.paused : [];
  const count = Number.isFinite(Number(payload?.count)) ? Number(payload.count) : users.length;
  const text = $("#onlineChipText");
  if (text) text.textContent = `在线 ${count}`;
  const pausedEl = $("#onlineChipPaused");
  if (pausedEl) {
    pausedEl.textContent = paused.length ? `· 暂停 ${paused.length}` : "";
    pausedEl.hidden = paused.length === 0;
  }
  chip.classList.toggle("idle", count === 0);
  const names = users.map(user => user.displayName || user.username).filter(Boolean);
  const pausedNames = paused.map(user => user.displayName || user.username).filter(Boolean);
  const parts = [];
  if (names.length) parts.push(`在线 ${count} 人：${names.join("、")}`);
  if (pausedNames.length) parts.push(`暂停接待 ${paused.length} 人：${pausedNames.join("、")}`);
  chip.title = parts.length ? parts.join("；") : "现在没有客服在线";
}

async function refreshPresence() {
  try {
    renderOnlineChip(await api("/api/presence"));
  } catch {}
}

function renderCounts() {
  const counts = state.counts || {};
  if ($("#filterUnread")) $("#filterUnread").textContent = counts.unread ?? 0;
  if ($("#filterPending")) $("#filterPending").textContent = counts.unanswered ?? 0;
  if ($("#filterTimeout")) $("#filterTimeout").textContent = counts.overdue ?? 0;
  if ($("#filterFollowUp")) $("#filterFollowUp").textContent = counts.followUpDue ?? 0;
  document.querySelectorAll(".quick-filters .quick-filter").forEach(button => {
    const value = button.dataset.filter === "unread" ? counts.unread
      : button.dataset.filter === "pending" ? counts.unanswered
        : button.dataset.filter === "timeout" ? counts.overdue
          : button.dataset.filter === "followup" ? counts.followUpDue
            : 0;
    button.classList.toggle("hot", Number(value || 0) > 0);
  });

  $("#countMine").textContent = state.counts.mine ?? 0;
  $("#countUnassigned").textContent = state.counts.unassigned ?? 0;
  $("#countAll").textContent = state.counts.all ?? 0;

  renderBulkAssignBar();

  const total = state.counts.all ?? 0;
  const open = state.counts.open ?? 0;
  $("#inboxSubtitle").textContent = total
    ? (isAdminUser()
      ? `${total} 个会话 · ${open} 个未回`
      : `${total} 个分配给我的会话 · ${open} 个未回`)
    : (isAdminUser()
      ? "全部渠道会话会集中显示在这里"
      : `暂无分配给我的会话`);
}

function conversationTime(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  const now = new Date();
  if (isSameDay(date, now)) return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (isSameDay(date, yesterday)) return "昨天";
  if (now.getTime() - date.getTime() < 7 * 86400000) {
    return "周" + ["日", "一", "二", "三", "四", "五", "六"][date.getDay()];
  }
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

function conversationTeam(conversation) {
  const groupId = Number(conversation.groupId || 0);
  if (!groupId) return { key: "none", order: Number.MAX_SAFE_INTEGER, name: "未分组" };
  // 超管看全站，按「管理员」归段：同一个人带多个组也合成一段
  if (isSuperAdminUser()) {
    const leaderId = Number(conversation.groupLeaderId || 0);
    if (leaderId) {
      return {
        key: `leader-${leaderId}`,
        order: leaderId,
        name: conversation.groupLeaderName || conversation.groupLeaderUsername || `管理员 ${leaderId}`
      };
    }
    return {
      key: `group-${groupId}`,
      order: 100000 + groupId,
      name: `${conversation.groupName || `分组 ${groupId}`}（暂无管理员）`
    };
  }
  return { key: String(groupId), order: groupId, name: conversation.groupName || `分组 ${groupId}` };
}

function buildConversationItem(conversation) {
  // 用 div 而不是 button：行内要放"派单"按钮，button 里不能再套 button
  const item = document.createElement("div");
  const selected = conversation.id === state.activeId;
  item.className = "conversation-item" + (selected ? " active" : "");
  item.dataset.conversationId = String(conversation.id);
  item.setAttribute("role", "button");
  item.setAttribute("tabindex", "0");
  item.setAttribute("aria-current", selected ? "true" : "false");
  item.addEventListener("click", () => selectConversation(conversation.id));
  item.addEventListener("keydown", event => {
    if (event.target !== item) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      selectConversation(conversation.id);
    }
  });

  const avatar = document.createElement("div");
  avatar.className = "avatar";
  avatar.style.setProperty("--hue", hueFor(conversation.title));
  avatar.textContent = initials(conversation.title);

  // 勾选模式下每行前加一个复选框；点击复选框不会触发打开会话（事件委托到行）
  if (state.bulkSelect) {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = "bulk-check";
    box.checked = state.bulkSelected.has(conversation.id);
    box.setAttribute("aria-label", `勾选 ${conversation.title || "这个会话"}`);
    box.addEventListener("click", event => event.stopPropagation());
    box.addEventListener("change", event => {
      event.stopPropagation();
      toggleConversationSelected(conversation.id);
    });
    item.prepend(box);
    if (box.checked) item.classList.add("bulk-selected");
  }

  const main = document.createElement("div");
  main.className = "conversation-main";

  const top = document.createElement("div");
  top.className = "conversation-top";
  const title = document.createElement("strong");
  title.textContent = conversation.title || "未命名会话";
  const time = document.createElement("time");
  time.textContent = conversationTime(conversation.lastMessageAt);
  const typingChip = document.createElement("span");
  typingChip.className = "typing-chip";
  typingChip.dataset.typingChip = "";
  typingChip.hidden = true;
  top.append(title, typingChip, time);

  const preview = document.createElement("div");
  preview.className = "conversation-preview" + (conversation.unreadCount ? " unread" : "");
  preview.textContent =
    (conversation.lastMessageDirection === "out" ? "你：" : "") +
    (conversation.lastMessagePreview || "暂无消息");

  const meta = document.createElement("div");
  meta.className = "conversation-meta";
  const channel = document.createElement("span");
  channel.className = "channel-chip " + (conversation.channel || "telegram");
  channel.textContent = channelLabel(conversation.channel);
  channel.title = conversation.accountId
    ? `${channelLabel(conversation.channel)} · ${conversation.accountLabel || conversation.accountName || "渠道账号"}`
    : `客户渠道：${channelLabel(conversation.channel)}`;
  channel.setAttribute("aria-label", channel.title);
  meta.appendChild(channel);
  if (conversation.accountId) {
    const account = document.createElement("span");
    account.className = "assignee-chip";
    account.textContent = conversation.accountLabel || conversation.accountName || "渠道账号";
    account.title = "客户进来的账号";
    meta.appendChild(account);
  }
  // 组长直接在这一行派单，不用先点开会话
  const canAssignHere = canBulkAssign() && !(isSuperAdminUser() && conversation.groupId);
  if (canAssignHere) {
    const assignBtn = document.createElement("button");
    assignBtn.type = "button";
    assignBtn.className = "assign-chip" + (conversation.assigneeName ? "" : " empty");
    assignBtn.textContent = conversation.assigneeName ? `${conversation.assigneeName} ▾` : "派单 ▾";
    assignBtn.title = "直接把这个客户派给组里的客服";
    assignBtn.addEventListener("click", event => {
      event.stopPropagation();
      openAssignMenu(conversation, assignBtn);
    });
    meta.appendChild(assignBtn);
  } else if (conversation.assigneeName) {
    const assignee = document.createElement("span");
    assignee.className = "assignee-chip";
    assignee.textContent = conversation.assigneeName;
    meta.appendChild(assignee);
  }
  if (conversation.duplicate) {
    const dup = document.createElement("span");
    dup.className = "duplicate-chip";
    dup.textContent = `重复 ×${conversation.duplicateAccounts || conversation.duplicateCount || 2}`;
    dup.title = `同一个客户在 ${conversation.duplicateAccounts || conversation.duplicateCount} 个号上都开了会话`;
    meta.appendChild(dup);
  }
  if (conversation.followUpAt) {
    const due = conversationFollowUpDue(conversation);
    const chip = document.createElement("span");
    chip.className = "followup-chip" + (due ? " due" : "");
    chip.textContent = `⏰ ${followUpShort(conversation.followUpAt)}`;
    chip.title = conversation.followUpNote || "跟进提醒";
    meta.appendChild(chip);
  }
  const status = document.createElement("span");
  status.className = "status-chip " + conversation.status;
  status.textContent = statusLabel(conversation.status);
  meta.appendChild(status);

  const tags = Array.isArray(conversation.tags) ? conversation.tags : [];
  for (const tag of tags.slice(0, 2)) {
    const chip = document.createElement("span");
    chip.className = "tag-chip small";
    chip.textContent = tag;
    meta.appendChild(chip);
  }
  if (tags.length > 2) {
    const more = document.createElement("span");
    more.className = "tag-chip small";
    more.textContent = "+" + (tags.length - 2);
    meta.appendChild(more);
  }

  main.append(top, preview, meta);

  item.append(avatar, main);

  if (conversation.unreadCount > 0) {
    const unread = document.createElement("span");
    unread.className = "unread-badge";
    unread.textContent = conversation.unreadCount > 99 ? "99+" : String(conversation.unreadCount);
    item.appendChild(unread);
  }

  return item;
}

let assignMenuEl = null;

function closeAssignMenu() {
  if (!assignMenuEl) return;
  assignMenuEl.remove();
  assignMenuEl = null;
  document.removeEventListener("click", onAssignMenuClick);
  document.removeEventListener("keydown", onAssignMenuKey);
  window.removeEventListener("resize", closeAssignMenu);
  window.removeEventListener("scroll", onAssignMenuScroll, true);
}

function onAssignMenuKey(event) {
  if (event.key === "Escape") closeAssignMenu();
}

// 菜单自己的点击不要先关掉菜单：等在菜单项的处理跑完再关，
// 否则元素在点击过程中被移除，自动化工具会报 "not attached to the DOM"
function onAssignMenuClick(event) {
  if (assignMenuEl && assignMenuEl.contains(event.target)) return;
  closeAssignMenu();
}

function onAssignMenuScroll(event) {
  if (assignMenuEl && assignMenuEl.contains(event.target)) return;
  closeAssignMenu();
}

// 左侧列表里的派单浮层：直接看到每个客服手上几个客户，满了置灰
function openAssignMenu(conversation, anchorEl) {
  closeAssignMenu();
  const conversationGroup = conversation.groupId ? Number(conversation.groupId) : null;
  const agents = (state.users || [])
    .filter(user => user.active !== false)
    .filter(user => !["viewer", "super_admin"].includes(user.role))
    .filter(user => (user.groupId ? Number(user.groupId) : null) === conversationGroup);

  const menu = document.createElement("div");
  menu.className = "assign-menu";
  menu.setAttribute("role", "menu");

  const title = document.createElement("div");
  title.className = "assign-menu-title";
  title.textContent = `派给谁 · ${conversation.title || "这个客户"}`;
  menu.appendChild(title);

  if (!agents.length) {
    const empty = document.createElement("div");
    empty.className = "assign-menu-empty";
    empty.textContent = "本组还没有可派单的客服";
    menu.appendChild(empty);
  }

  for (const user of agents) {
    const cap = userCapacity(user);
    const load = Number(user.activeConversationCount || 0);
    const full = Boolean(cap) && load >= cap && user.id !== conversation.assigneeId;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "assign-menu-item" + (user.id === conversation.assigneeId ? " current" : "");
    button.disabled = full;
    const name = document.createElement("span");
    name.textContent = user.displayName + (user.id === state.me?.id ? "（我）" : "");
    const loadTag = document.createElement("span");
    loadTag.className = "assign-menu-load";
    loadTag.textContent = full ? `已满 ${load}/${cap}` : `接待 ${load}${cap ? `/${cap}` : ""}`;
    button.append(name, loadTag);
    button.addEventListener("click", () => {
      closeAssignMenu();
      assignConversationTo(conversation.id, user.id);
    });
    menu.appendChild(button);
  }

  if (conversation.assigneeId) {
    const clear = document.createElement("button");
    clear.type = "button";
    clear.className = "assign-menu-item clear";
    clear.textContent = "取消分配";
    clear.addEventListener("click", () => {
      closeAssignMenu();
      assignConversationTo(conversation.id, null);
    });
    menu.appendChild(clear);
  }

  document.body.appendChild(menu);
  positionAssignMenu(menu, anchorEl);
}

function positionAssignMenu(menu, anchorEl) {
  const rect = anchorEl.getBoundingClientRect();
  const menuRect = menu.getBoundingClientRect();
  const below = rect.bottom + 6;
  const top = below + menuRect.height > window.innerHeight - 8
    ? Math.max(8, rect.top - menuRect.height - 6)
    : below;
  const left = Math.min(Math.max(8, rect.left), window.innerWidth - menuRect.width - 8);
  menu.style.top = `${top}px`;
  menu.style.left = `${left}px`;
  assignMenuEl = menu;

  // 等当前这次点击走完再挂"点外面关闭"，否则刚打开就被自己关掉
  setTimeout(() => {
    document.addEventListener("click", onAssignMenuClick);
    document.addEventListener("keydown", onAssignMenuKey);
  }, 0);
  window.addEventListener("resize", closeAssignMenu);
  window.addEventListener("scroll", onAssignMenuScroll, true);
}

async function assignConversationTo(conversationId, assigneeId) {
  try {
    const data = await api(`/api/conversations/${conversationId}`, {
      method: "PATCH",
      body: { assigneeId }
    });
    upsertConversation(data.conversation);
    if (state.activeId === conversationId) {
      state.active = data.conversation;
      renderChatHeader();
    }
    renderConversationList();
    scheduleSidebarStats();
    // 不能只靠 SSE 兜底：连接断了（代理断流、休眠唤醒）时这里不主动刷，
    // 侧栏的未分配数和每个人的接待数就会一直停在派单前
    scheduleRefresh();
    scheduleUsersRefresh();
    const name = data.conversation?.assigneeName;
    showToast(assigneeId ? `已派给 ${name || "客服"}` : "已取消分配", "success");
  } catch (error) {
    showToast(error.message, "error");
  }
}

const COLLAPSED_TEAMS_KEY = "ailis.collapsedTeams";

function collapsedTeams() {
  if (!state.collapsedTeams) {
    try {
      const raw = JSON.parse(localStorage.getItem(COLLAPSED_TEAMS_KEY) || "[]");
      state.collapsedTeams = new Set(Array.isArray(raw) ? raw : []);
    } catch {
      state.collapsedTeams = new Set();
    }
  }
  return state.collapsedTeams;
}

function persistCollapsedTeams() {
  try {
    localStorage.setItem(COLLAPSED_TEAMS_KEY, JSON.stringify([...collapsedTeams()]));
  } catch {}
}

function toggleConversationTeam(key) {
  const teams = collapsedTeams();
  if (teams.has(key)) teams.delete(key);
  else teams.add(key);
  persistCollapsedTeams();
  const collapsed = teams.has(key);
  const head = document.querySelector(`#conversationList .conversation-team[data-team-key="${CSS.escape(key)}"]`);
  const body = document.querySelector(`#conversationList .conversation-team-body[data-team-key="${CSS.escape(key)}"]`);
  if (body) body.hidden = collapsed;
  if (head) {
    head.classList.toggle("collapsed", collapsed);
    head.setAttribute("aria-expanded", collapsed ? "false" : "true");
  }
}

// 合并同一帧内的多次重绘；后台标签页 rAF 会被暂停，用定时器兜底
function scheduleFrame(callback, delay = 0) {
  let done = false;
  const run = () => {
    if (done) return;
    done = true;
    callback();
  };
  if (delay > 0) {
    setTimeout(run, delay);
    return;
  }
  requestAnimationFrame(run);
  setTimeout(run, 120);
}

let listRenderQueued = false;
let listRenderedAt = 0;

// 消息密集时最多 5 次/秒重绘左侧列表，避免每个事件都重建 50 个节点
function renderConversationList() {
  if (listRenderQueued) return;
  listRenderQueued = true;
  const delay = Math.max(0, 200 - (Date.now() - listRenderedAt));
  scheduleFrame(() => {
    listRenderQueued = false;
    listRenderedAt = Date.now();
    renderConversationListNow();
  }, delay);
}

// 轮询和实时事件会频繁触发重绘。这里复用行节点，只有内容变了才重建，
// 否则每次刷新都换掉整批 DOM：点击会落空（元素在按下和抬起之间被替换），
// 自动化工具也会报 "Element is not attached to the DOM"。
function conversationSignature(conversation) {
  return JSON.stringify([
    conversation.title, conversation.channel, conversation.accountId, conversation.accountLabel,
    conversation.accountName, conversation.lastMessageAt, conversation.lastMessagePreview,
    conversation.lastMessageDirection, conversation.unreadCount, conversation.status,
    conversation.assigneeId, conversation.assigneeName, conversation.groupId,
    conversation.duplicate, conversation.duplicateAccounts, conversation.duplicateCount,
    conversation.tags, conversation.followUpAt, conversation.followUpNote
  ]);
}

const conversationNodeCache = new Map();
const teamSectionCache = new Map();
const daySectionCache = new Map();
const COLLAPSED_DAYS_KEY = "ailis.collapsedDays";
const DAY_GROUP_KEY = "ailis.dayGrouping";
const DAY_SECTIONS = [
  { key: "today", name: "今日", order: 0 },
  { key: "yesterday", name: "昨日", order: 1 },
  { key: "older", name: "更早", order: 2 }
];

function conversationItemNode(conversation) {
  const key = String(conversation.id);
  const signature = conversationSignature(conversation);
  const cached = conversationNodeCache.get(key);
  if (cached && cached.dataset.signature === signature) return cached;
  const node = buildConversationItem(conversation);
  node.dataset.signature = signature;
  conversationNodeCache.set(key, node);
  return node;
}

// 组长可以自己决定要不要按天分组：昨日的会话收进「昨日」，不跟今天的混在一起
function dayGroupingOn() {
  if (state.dayGrouping === undefined) {
    try {
      const raw = localStorage.getItem(DAY_GROUP_KEY);
      state.dayGrouping = raw === null ? true : raw === "1";
    } catch {
      state.dayGrouping = true;
    }
  }
  return state.dayGrouping;
}

function toggleDayGrouping() {
  state.dayGrouping = !dayGroupingOn();
  try {
    localStorage.setItem(DAY_GROUP_KEY, state.dayGrouping ? "1" : "0");
  } catch {}
  syncDayGroupButton();
  renderConversationList();
}

function syncDayGroupButton() {
  const button = $("#dayGroupBtn");
  if (!button) return;
  const on = dayGroupingOn();
  button.classList.toggle("active", on);
  button.setAttribute("aria-pressed", on ? "true" : "false");
  button.textContent = on ? "按日分组 · 开" : "按日分组 · 关";
}

function collapsedDays() {
  if (!state.collapsedDays) {
    try {
      const raw = JSON.parse(localStorage.getItem(COLLAPSED_DAYS_KEY) || '["older"]');
      state.collapsedDays = new Set(Array.isArray(raw) ? raw : ["older"]);
    } catch {
      state.collapsedDays = new Set(["older"]);
    }
  }
  return state.collapsedDays;
}

function persistCollapsedDays() {
  try {
    localStorage.setItem(COLLAPSED_DAYS_KEY, JSON.stringify([...collapsedDays()]));
  } catch {}
}

function toggleDaySection(key) {
  const days = collapsedDays();
  if (days.has(key)) days.delete(key);
  else days.add(key);
  persistCollapsedDays();
  const collapsed = days.has(key);
  const head = document.querySelector(`#conversationList .conversation-day[data-day-key="${CSS.escape(key)}"]`);
  const body = document.querySelector(`#conversationList .conversation-day-body[data-day-key="${CSS.escape(key)}"]`);
  if (body) body.hidden = collapsed;
  if (head) {
    head.classList.toggle("collapsed", collapsed);
    head.setAttribute("aria-expanded", collapsed ? "false" : "true");
    head.title = collapsed ? `展开「${section.name}」` : `收起「${section.name}」`;
  }
}

function localDayKey(value) {
  const date = value ? new Date(value) : new Date();
  if (Number.isNaN(date.getTime())) return "";
  const pad = number => String(number).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// 按「最后活跃时间」分天：昨天聊过、今天又来的会话算今天的
// 会话在列表里的位置只看客户最后一条消息：客服回复不会把会话顶到最上面
function conversationSortStamp(conversation) {
  return conversation.lastInboundAt
    || conversation.lastMessageAt
    || conversation.updatedAt
    || conversation.createdAt;
}

function conversationDay(conversation) {
  const stamp = conversationSortStamp(conversation);
  const key = localDayKey(stamp);
  const today = localDayKey(new Date());
  const yesterdayDate = new Date();
  yesterdayDate.setDate(yesterdayDate.getDate() - 1);
  const yesterday = localDayKey(yesterdayDate);
  if (key === today) return DAY_SECTIONS[0];
  if (key === yesterday) return DAY_SECTIONS[1];
  return DAY_SECTIONS[2];
}

function daySectionNodes(section) {
  let entry = daySectionCache.get(section.key);
  if (!entry) {
    const head = document.createElement("button");
    head.type = "button";
    head.className = "conversation-day";
    head.dataset.dayKey = section.key;
    head.addEventListener("click", () => toggleDaySection(section.key));
    const chevron = document.createElement("span");
    chevron.className = "conversation-day-chevron";
    chevron.setAttribute("aria-hidden", "true");
    chevron.textContent = "▾";
    const name = document.createElement("span");
    name.className = "conversation-day-name";
    name.textContent = section.name;
    const badge = document.createElement("span");
    badge.className = "conversation-day-count";
    head.append(chevron, name, badge);

    const body = document.createElement("div");
    body.className = "conversation-day-body";
    body.dataset.dayKey = section.key;

    entry = { head, body };
    daySectionCache.set(section.key, entry);
  }

  const { head, body } = entry;
  const collapsed = collapsedDays().has(section.key);
  head.classList.toggle("collapsed", collapsed);
  head.setAttribute("aria-expanded", collapsed ? "false" : "true");
  head.title = collapsed ? `展开「${section.name}」` : `收起「${section.name}」`;
  const unread = section.items.reduce((sum, item) => sum + Number(item.unreadCount || 0), 0);
  head.querySelector(".conversation-day-count").textContent = unread
    ? `${section.items.length} · 未读 ${unread}`
    : String(section.items.length);
  head.classList.toggle("has-unread", unread > 0);
  body.hidden = collapsed;
  return entry;
}

function teamSectionNodes(section) {
  let entry = teamSectionCache.get(section.key);
  if (!entry) {
    const head = document.createElement("button");
    head.type = "button";
    head.className = "conversation-team";
    head.dataset.teamKey = section.key;
    head.addEventListener("click", () => toggleConversationTeam(section.key));
    const chevron = document.createElement("span");
    chevron.className = "conversation-team-chevron";
    chevron.setAttribute("aria-hidden", "true");
    chevron.textContent = "▾";
    const name = document.createElement("span");
    name.className = "conversation-team-name";
    const badge = document.createElement("span");
    badge.className = "conversation-team-count";
    head.append(chevron, name, badge);

    const body = document.createElement("div");
    body.className = "conversation-team-body";
    body.dataset.teamKey = section.key;

    entry = { head, body };
    teamSectionCache.set(section.key, entry);
  }

  const { head, body } = entry;
  const collapsed = collapsedTeams().has(section.key);
  head.classList.toggle("collapsed", collapsed);
  head.setAttribute("aria-expanded", collapsed ? "false" : "true");
  head.title = collapsed ? "展开这一组" : "收起这一组";
  head.querySelector(".conversation-team-name").textContent = section.name;
  const unread = section.items.reduce((sum, item) => sum + Number(item.unreadCount || 0), 0);
  head.querySelector(".conversation-team-count").textContent =
    unread ? `${section.items.length} · ${unread} 未读` : String(section.items.length);
  body.hidden = collapsed;
  return entry;
}

function syncChildren(container, nodes) {
  const current = [...container.children];
  if (current.length === nodes.length && current.every((node, index) => node === nodes[index])) return;
  container.replaceChildren(...nodes);
}

function pruneConversationCaches(alive) {
  for (const key of [...conversationNodeCache.keys()]) {
    if (!alive.has(key)) conversationNodeCache.delete(key);
  }
  const teamKeys = new Set(
    [...document.querySelectorAll("#conversationList .conversation-team")].map(node => node.dataset.teamKey)
  );
  for (const key of [...teamSectionCache.keys()]) {
    if (!teamKeys.has(key)) teamSectionCache.delete(key);
  }
}

const QUICK_FILTER_KEY = "ailis.quickFilter";
const QUICK_FILTERS = [
  { key: "all", label: "全部" },
  { key: "unread", label: "未读" },
  { key: "pending", label: "未回" },
  { key: "timeout", label: "超时" },
  { key: "followup", label: "待跟进" }
];

function quickFilter() {
  if (state.quickFilter === undefined) {
    try {
      state.quickFilter = localStorage.getItem(QUICK_FILTER_KEY) || "all";
    } catch {
      state.quickFilter = "all";
    }
    if (!QUICK_FILTERS.some(item => item.key === state.quickFilter)) state.quickFilter = "all";
  }
  return state.quickFilter;
}

function quickFilterLabel() {
  const found = QUICK_FILTERS.find(item => item.key === quickFilter());
  return found ? found.label : "全部";
}

function setQuickFilter(key) {
  state.quickFilter = key;
  try {
    localStorage.setItem(QUICK_FILTER_KEY, key);
  } catch {}
  syncQuickFilters();
  toggleSidebarFilters(false);
  renderConversationList();
}

function syncQuickFilters() {
  const current = quickFilter();
  document.querySelectorAll(".quick-filters .quick-filter").forEach(button => {
    const active = button.dataset.filter === current;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", active ? "true" : "false");
  });
}

function conversationIsUnread(conversation) {
  return Number(conversation.unreadCount || 0) > 0;
}

function conversationIsPending(conversation) {
  return conversation.status === "open" && conversation.lastMessageDirection === "in";
}

function conversationFollowUpDue(conversation) {
  if (!conversation.followUpAt || conversation.status === "closed") return false;
  return new Date(conversation.followUpAt).getTime() <= Date.now();
}

// 派了单但超过 SLA 还没人回 —— 最容易丢客户的，单独拎出来
function conversationIsOverdue(conversation) {
  const sla = Number(state.slaMinutes || 0);
  if (!sla || !conversation.assignedAt || conversation.firstResponseAt) return false;
  return Date.now() - new Date(conversation.assignedAt).getTime() > sla * 60000;
}

function visibleConversations() {
  const items = state.conversations || [];
  switch (quickFilter()) {
    case "unread":
      return items.filter(conversationIsUnread);
    case "pending":
      return items.filter(conversationIsPending);
    case "timeout":
      return items.filter(conversationIsOverdue);
    case "followup":
      return items.filter(conversationFollowUpDue);
    default:
      return items;
  }
}

// 未读永远在最上面：分成「未读」和其余两组，各自按最后消息时间倒序
function splitUnreadFirst(items) {
  const byTime = (a, b) =>
    Date.parse(conversationSortStamp(b) || 0) - Date.parse(conversationSortStamp(a) || 0);
  const unread = [];
  const rest = [];
  for (const item of items) (conversationIsUnread(item) ? unread : rest).push(item);
  unread.sort(byTime);
  rest.sort(byTime);
  return { unread, rest };
}

const UNREAD_SECTION_KEY = "unread";

function unreadSectionNodes(unread) {
  const { head, body } = daySectionNodes({ key: UNREAD_SECTION_KEY, name: "未读", order: -1, items: unread });
  head.dataset.unreadSection = "1";
  const total = unread.reduce((sum, item) => sum + Number(item.unreadCount || 0), 0);
  head.querySelector(".conversation-day-count").textContent = `${total} 条未读`;
  return [head, body];
}

function renderConversationListNow() {
  const list = $("#conversationList");
  const alive = new Set();
  const items = visibleConversations();
  // 已经在「未读」筛选里时就不用再单独开一段未读分组，直接把未读铺开
  const pinUnread = quickFilter() !== "unread";
  const split = splitUnreadFirst(items);
  const pinnedUnread = pinUnread ? split.unread : [];
  const rest = pinUnread ? split.rest : items;
  const unreadNodes = pinnedUnread.length ? unreadSectionNodes(pinnedUnread) : [];
  renderSidebarFilterChip(items.length);

  if (!state.conversations.length) {
    list.replaceChildren();
    conversationNodeCache.clear();
    teamSectionCache.clear();
    $("#listEmpty").hidden = false;
    $("#listEmptyText").textContent = state.filters.q
      ? "没有找到匹配的会话，试试其他关键词。"
      : state.me.role === "agent"
        ? "管理员分配会话后，会显示在这里。"
        : (state.telegramConfigured || state.whatsappConfigured || state.whatsappWebConfigured)
          ? "在 Telegram 或 WhatsApp 里给客户发一条消息，就会出现在这里。"
          : "配置 TELEGRAM_BOT_TOKEN 或 WHATSAPP_*，或在顶栏「上号」里添加账号，消息会出现在这里。";
    updateDocumentTitle();
    return;
  }

  if (!items.length) {
    list.replaceChildren();
    conversationNodeCache.clear();
    teamSectionCache.clear();
    $("#listEmpty").hidden = false;
    $("#listEmptyText").textContent = `没有符合「${quickFilterLabel()}」的会话，点上面的「全部」看所有会话。`;
    updateDocumentTitle();
    return;
  }

  $("#listEmpty").hidden = true;

  const itemNodes = rows => rows.map(conversation => {
    alive.add(String(conversation.id));
    return conversationItemNode(conversation);
  });

  if (unreadNodes.length) syncChildren(unreadNodes[1], itemNodes(pinnedUnread));

  const teams = new Map();
  for (const conversation of rest) {
    const team = conversationTeam(conversation);
    if (!teams.has(team.key)) teams.set(team.key, { ...team, items: [] });
    teams.get(team.key).items.push(conversation);
  }
  const multiTeam = teams.size > 1;

  // 超管：每个管理员一段，点标题折叠；不再按天分组
  if (isSuperAdminUser()) {
    const nodes = [...unreadNodes];
    for (const section of [...teams.values()].sort((a, b) => a.order - b.order)) {
      const { head, body } = teamSectionNodes(section);
      syncChildren(body, itemNodes(section.items));
      nodes.push(head, body);
    }
    syncChildren(list, nodes);
    pruneConversationCaches(alive);
    updateConversationSelection();
    updateDocumentTitle();
    return;
  }

  if (isAdminUser() && dayGroupingOn()) {
    const days = new Map();
    for (const conversation of rest) {
      const day = conversationDay(conversation);
      if (!days.has(day.key)) days.set(day.key, { ...day, items: [] });
      days.get(day.key).items.push(conversation);
    }
    const nodes = [...unreadNodes];
    for (const section of [...days.values()].sort((a, b) => a.order - b.order)) {
      const { head, body } = daySectionNodes(section);
      if (multiTeam) {
        const rows = [];
        for (const team of [...teams.values()].sort((a, b) => a.order - b.order)) {
          const items = section.items.filter(item => conversationTeam(item).key === team.key);
          if (!items.length) continue;
          const divider = document.createElement("div");
          divider.className = "conversation-team-divider";
          divider.textContent = team.name;
          rows.push(divider, ...itemNodes(items));
        }
        syncChildren(body, rows);
      } else {
        syncChildren(body, itemNodes(section.items));
      }
      nodes.push(head, body);
    }
    syncChildren(list, nodes);
    pruneConversationCaches(alive);
    updateConversationSelection();
    updateDocumentTitle();
    return;
  }

  if (isAdminUser() && multiTeam) {
    const sections = [...teams.values()].sort((a, b) => a.order - b.order);
    const nodes = [...unreadNodes];
    for (const section of sections) {
      const { head, body } = teamSectionNodes(section);
      syncChildren(body, itemNodes(section.items));
      nodes.push(head, body);
    }
    syncChildren(list, nodes);
    pruneConversationCaches(alive);
    updateConversationSelection();
    updateDocumentTitle();
    return;
  }

  syncChildren(list, [...unreadNodes, ...itemNodes(rest)]);
  pruneConversationCaches(alive);
  updateConversationSelection();
  updateDocumentTitle();
}

function updateConversationSelection() {
  const activeId = String(state.activeId ?? "");
  document.querySelectorAll("#conversationList .conversation-item").forEach(item => {
    const selected = item.dataset.conversationId === activeId;
    item.classList.toggle("active", selected);
    item.setAttribute("aria-current", selected ? "true" : "false");
  });
  syncTypingIndicators();
}

// ===== 谁正在回复这个客户 =====
// 列表行和聊天标题都闪一下，提醒别两个人同时回同一个客户
const TYPING_TTL = 12000;
const TYPING_PING_GAP = 4000;

function typingNamesFor(conversationId) {
  const list = state.typing.get(Number(conversationId)) || [];
  const now = Date.now();
  const names = [];
  for (const entry of list) {
    if (entry.until <= now) continue;
    if (!names.includes(entry.displayName)) names.push(entry.displayName);
  }
  return names;
}

function syncTypingIndicators() {
  document.querySelectorAll("#conversationList .conversation-item").forEach(item => {
    const names = typingNamesFor(item.dataset.conversationId);
    const chip = item.querySelector("[data-typing-chip]");
    item.classList.toggle("is-typing", names.length > 0);
    if (!chip) return;
    chip.hidden = !names.length;
    chip.textContent = names.length ? `${names.join("、")} 正在回复` : "";
  });

  const banner = $("#typingBanner");
  if (banner) {
    const names = state.activeId ? typingNamesFor(state.activeId) : [];
    banner.hidden = !names.length;
    if (names.length) {
      banner.textContent = `${names.join("、")} 正在回复这个客户，别重复回`;
      banner.title = "同事正在输入框里写这条回复；要接手先跟 TA 说一声";
    }
  }
}

function applyTypingEvent(event) {
  const conversationId = Number(event.conversationId);
  const userId = Number(event.userId);
  if (!conversationId || !userId) return;
  if (userId === Number(state.me?.id)) return;
  const list = state.typing.get(conversationId) || [];
  const index = list.findIndex(entry => entry.userId === userId);
  if (event.typing) {
    const entry = {
      userId,
      displayName: event.displayName || "同事",
      until: Number(event.until) || Date.now() + TYPING_TTL
    };
    if (index >= 0) list[index] = entry;
    else list.push(entry);
    state.typing.set(conversationId, list);
  } else if (index >= 0) {
    list.splice(index, 1);
    if (!list.length) state.typing.delete(conversationId);
  }
  syncTypingIndicators();
}

// 本地也按 until 清一遍：漏收事件时不会一直闪
setInterval(() => {
  if (!state.typing.size) return;
  const now = Date.now();
  let changed = false;
  for (const [conversationId, list] of state.typing) {
    const alive = list.filter(entry => entry.until > now);
    if (alive.length === list.length) continue;
    changed = true;
    if (alive.length) state.typing.set(conversationId, alive);
    else state.typing.delete(conversationId);
  }
  if (changed) syncTypingIndicators();
}, 2000).unref?.();

const typingPing = { conversationId: null, lastSentAt: 0, announced: false };

function pingTyping() {
  const conversationId = Number(state.activeId);
  if (!conversationId || !state.active) return;
  const now = Date.now();
  if (typingPing.conversationId === conversationId && now - typingPing.lastSentAt < TYPING_PING_GAP) return;
  typingPing.conversationId = conversationId;
  typingPing.lastSentAt = now;
  typingPing.announced = true;
  api(`/api/conversations/${conversationId}/typing`, { method: "POST", body: { typing: true } })
    .catch(() => { typingPing.announced = false; });
}

function stopTyping(conversationId = typingPing.conversationId) {
  const id = Number(conversationId);
  const announced = typingPing.announced && typingPing.conversationId === id;
  if (typingPing.conversationId === id) {
    typingPing.conversationId = null;
    typingPing.lastSentAt = 0;
    typingPing.announced = false;
  }
  if (!id || !announced) return;
  api(`/api/conversations/${id}/typing`, { method: "POST", body: { typing: false } }).catch(() => {});
}

function updateTaskbarBadge(unread) {
  try {
    window.ailisDesktop?.setUnreadCount?.(unread);
  } catch {}
}

function updateDocumentTitle() {
  const unread = state.conversations.reduce((sum, item) => sum + Number(item.unreadCount || 0), 0);
  document.title = unread
    ? `(${unread}) ailis · 统一收件箱`
    : "ailis · 统一收件箱";
  updateTaskbarBadge(unread);
}

function upsertConversation(conversation) {
  const index = state.conversations.findIndex(item => item.id === conversation.id);
  if (index >= 0) state.conversations[index] = conversation;
  else state.conversations.push(conversation);

  state.conversations.sort((a, b) => {
    const left = new Date(conversationSortStamp(a) || 0).getTime();
    const right = new Date(conversationSortStamp(b) || 0).getTime();
    return right - left;
  });

  if (state.activeId === conversation.id) state.active = conversation;
}

function rememberThread(id, messages = state.messages, hasMore = state.hasMore) {
  if (!id) return;
  state.messageCache.delete(id);
  state.messageCache.set(id, { messages: messages.slice(), hasMore });
  while (state.messageCache.size > 20) {
    state.messageCache.delete(state.messageCache.keys().next().value);
  }
}

function forgetThread(id) {
  if (id) state.messageCache.delete(id);
}

function mergeMessage(list, message) {
  const original = message.meta?.originalText || message.body;
  const optimisticIndex = list.findIndex(item =>
    item.optimistic && item.direction === "out" && item.body === original
  );
  if (optimisticIndex >= 0) list.splice(optimisticIndex, 1);

  const index = list.findIndex(item => item.id === message.id);
  if (index >= 0) list[index] = message;
  else list.push(message);
  list.sort((a, b) => {
    return new Date(a.createdAt || 0) - new Date(b.createdAt || 0) || a.id - b.id;
  });
}

function draftFor(conversationId) {
  return (conversationId && state.drafts.get(conversationId)) || "";
}

function storeDraft(conversationId) {
  if (!conversationId) return;
  const value = $("#messageInput").value;
  if (value.trim()) state.drafts.set(conversationId, value);
  else state.drafts.delete(conversationId);
}

// 切换会话时恢复草稿。用户如果在切换的空档里已经打了字，就别用草稿把它盖掉。
function restoreDraft(conversationId, previousId) {
  const input = $("#messageInput");
  const previousDraft = draftFor(previousId);
  const untouched = !input.value.trim() || input.value === previousDraft;
  if (!untouched) {
    updateCharCount();
    autoResize(input);
    return;
  }
  input.value = draftFor(conversationId);
  updateCharCount();
  autoResize(input);
}

// 边打边存：切换会话时即使有别的重绘插进来，草稿也不会丢
let draftTimer = 0;

function scheduleDraftSave() {
  const id = state.activeId;
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    if (state.activeId !== id) return;
    storeDraft(id);
  }, 400);
}

function dropOptimisticMessage(id, conversationId) {
  const matches = item => item.optimistic && item.id === id;
  if (state.activeId === conversationId) state.messages = state.messages.filter(item => !matches(item));
  const cached = state.messageCache.get(conversationId);
  if (cached) cached.messages = cached.messages.filter(item => !matches(item));
}

async function selectConversation(id) {
  if (!id) return;
  // 勾选模式下点击会话行 = 勾选/取消，而不是打开会话
  if (state.bulkSelect) {
    toggleConversationSelected(id);
    return;
  }
  if (state.activeId === id) {
    updateConversationSelection();
    document.body.classList.add("mobile-chat-open");
    $("#chatEmpty").hidden = true;
    $("#chatPanel").hidden = false;
    renderChatHeader();
    // 再点一次同一个会话，回到最新一条
    pinChatToBottom();
    loadAiSuggestion(id);
    markRead(id);
    return;
  }

  stopTyping();

  if (state.activeId && state.messages.length) {
    rememberThread(state.activeId);
  }

  const previousId = state.activeId;
  storeDraft(previousId);
  clearTimeout(draftTimer);
  const token = ++state.threadToken;
  state.activeId = id;
  restoreDraft(id, previousId);
  clearComposerMedia();
  updateConversationSelection();
  state.active = state.conversations.find(item => item.id === id) || null;
  const cached = state.messageCache.get(id);
  state.messages = cached ? cached.messages.slice() : [];
  state.hasMore = cached ? cached.hasMore : false;
  state.customerDirty = false;
  state.customerTags = [...(state.active?.tags || [])];
  state.aiSuggestion = null;
  renderAiSuggestion();

  document.body.classList.add("mobile-chat-open");
  $("#chatEmpty").hidden = true;
  $("#chatPanel").hidden = false;
  state.comments = [];
  renderComments();
  if (commentsPanelOpen()) loadComments();
  renderChatHeader();
  renderMessages({ scrollToBottom: Boolean(cached) });

  let detailFailed = false;
  const detailPromise = state.active
    ? Promise.resolve()
    : api(`/api/conversations/${id}`).then(data => {
      if (token !== state.threadToken) return;
      state.active = data.conversation;
      upsertConversation(data.conversation);
      renderChatHeader();
    }).catch(error => {
      if (token !== state.threadToken) return;
      detailFailed = true;
      state.activeId = null;
      state.active = null;
      renderChatHeader();
      showToast(error.message, "error");
    });

  const messagesPromise = loadMessages(id, token);
  loadAiSuggestion(id, token);

  await detailPromise;
  if (token !== state.threadToken || detailFailed) return;
  markRead(id);
  await messagesPromise;
}

async function loadMessages(id, token) {
  try {
    const data = await api(`/api/conversations/${id}/messages?limit=50`);
    if (state.activeId !== id || token !== state.threadToken) return;
    state.messages = data.messages;
    state.hasMore = data.hasMore;
    rememberThread(id, data.messages, data.hasMore);
    renderMessages({ scrollToBottom: true });
  } catch (error) {
    if (token === state.threadToken && error.status !== 401) {
      showToast(error.message, "error");
    }
  }
}

async function loadMoreMessages() {
  if (!state.activeId || !state.messages.length) return;
  const id = state.activeId;
  const token = state.threadToken;
  const before = state.messages[0].createdAt;
  const button = $("#loadMoreBtn");
  button.disabled = true;

  try {
    const data = await api(
      `/api/conversations/${id}/messages?limit=50&before=${encodeURIComponent(before)}`
    );
    if (state.activeId !== id || token !== state.threadToken) return;

    const list = $("#messageList");
    const previousHeight = list.scrollHeight;
    const previousTop = list.scrollTop;
    const existing = new Set(state.messages.map(message => message.id));
    const older = data.messages.filter(message => !existing.has(message.id));

    state.messages = [...older, ...state.messages];
    state.hasMore = data.hasMore;
    rememberThread(id, state.messages, state.hasMore);
    // 同步重绘后再量高度：renderMessages() 是下一帧才执行，
    // 那时候量到的高度还是旧的，恢复位置会算成 0，视图直接跳到顶部
    renderMessagesNow();
    const behavior = list.style.scrollBehavior;
    list.style.scrollBehavior = "auto";
    list.scrollTop = previousTop + (list.scrollHeight - previousHeight);
    list.style.scrollBehavior = behavior;
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    button.disabled = false;
  }
}

let messagesRenderQueued = false;
let messagesPendingScroll = false;
let chatPinnedToBottom = true;

// 图片是懒加载的，加载完才撑开高度。只要用户还停在底部就继续贴底，
// 否则打开会话后会停在聊天记录的中间。
// .message-list 带 scroll-behavior: smooth，直接赋值 scrollTop 会走动画：
// 图片陆续加载时目标高度一直在变，动画被打断就停在半路。贴底必须瞬间完成。
// 我们自己设的 scrollTop，用来区分"程序贴底"和"用户手动滚"
let lastPinnedTop = -1;

function jumpToBottom(list) {
  const previous = list.style.scrollBehavior;
  list.style.scrollBehavior = "auto";
  list.scrollTop = list.scrollHeight;
  list.style.scrollBehavior = previous;
  lastPinnedTop = list.scrollTop;
}

function syncJumpLatest() {
  const button = $("#jumpLatestBtn");
  if (!button) return;
  button.hidden = isNearBottom();
}

function keepChatPinned() {
  if (!chatPinnedToBottom) return;
  const list = $("#messageList");
  if (!list) return;
  jumpToBottom(list);
}

// 打开会话后图片、字体、布局还会继续把内容撑高，单次贴底会被撑开停在半路。
// 这里在 1.5 秒内每帧补一次贴底；用户自己滚走就停手。
let settleRaf = 0;
let settleUntil = 0;
let lastPinnedHeight = -1;

function pinChatToBottom(list = $("#messageList")) {
  if (!list) return;
  chatPinnedToBottom = true;
  lastPinnedHeight = -1;
  jumpToBottom(list);
  settleUntil = performance.now() + 1500;
  if (!settleRaf) settleRaf = requestAnimationFrame(settlePin);
}

// 内容还在长高（图片陆续解码）就一直补，长高停下来再多补一帧就收手
function settlePin() {
  settleRaf = 0;
  const list = $("#messageList");
  if (!list || !list.isConnected || !chatPinnedToBottom) return;
  const userMoved = Math.abs(list.scrollTop - lastPinnedTop) > 8;
  if (userMoved && !isNearBottom()) {
    chatPinnedToBottom = false;
    return;
  }
  jumpToBottom(list);
  syncJumpLatest();
  const growing = list.scrollHeight !== lastPinnedHeight;
  lastPinnedHeight = list.scrollHeight;
  if (growing || performance.now() < settleUntil) settleRaf = requestAnimationFrame(settlePin);
}

function renderMessages(options = {}) {
  if (options.scrollToBottom) messagesPendingScroll = true;
  if (messagesRenderQueued) return;
  messagesRenderQueued = true;
  scheduleFrame(() => {
    messagesRenderQueued = false;
    const scrollToBottom = messagesPendingScroll;
    messagesPendingScroll = false;
    renderMessagesNow({ scrollToBottom });
  });
}

function renderMessagesNow(options = {}) {
  const list = $("#messageList");
  if (!list) return;

  const wasNearBottom = isNearBottom();
  list.replaceChildren();

  if (!state.messages.length) {
    const empty = document.createElement("div");
    empty.className = "message-list-empty";
    empty.textContent = "还没有消息";
    list.appendChild(empty);
  }

  let lastDay = "";
  for (const message of state.messages) {
    const day = dayKey(message.createdAt);
    if (day !== lastDay) {
      lastDay = day;
      const separator = document.createElement("div");
      separator.className = "date-separator";
      const label = document.createElement("span");
      label.textContent = dayLabel(message.createdAt);
      separator.appendChild(label);
      list.appendChild(separator);
    }
    list.appendChild(buildMessageRow(message));
  }

  $("#loadMoreWrap").hidden = !state.hasMore;
  $("#loadMoreBtn").disabled = false;

  if (options.scrollToBottom || wasNearBottom) {
    pinChatToBottom(list);
  }
  syncJumpLatest();
}

function buildMessageRow(message) {
  const out = message.direction === "out";
  const row = document.createElement("div");
  row.className = "message-row " + (out ? "out" : "in") + (message.optimistic ? " pending" : "");

  if (!out) {
    const avatar = document.createElement("div");
    avatar.className = "message-avatar";
    avatar.style.setProperty("--hue", hueFor(message.senderName));
    avatar.textContent = initials(message.senderName);
    row.appendChild(avatar);
  }

  const stack = document.createElement("div");
  stack.className = "message-stack";

  const autoReply = out && Boolean(message.meta?.autoReply);
  if (autoReply) row.classList.add("auto-reply");

  if (!out) {
    const sender = document.createElement("div");
    sender.className = "message-sender";
    sender.textContent = message.senderName || "联系人";
    stack.appendChild(sender);
  } else if (autoReply) {
    // 客服回来要一眼看出这条是系统自动发的，不是自己回的
    const tag = document.createElement("div");
    tag.className = "message-sender auto-reply-tag";
    tag.textContent = "自动回复";
    tag.title = "系统自动发的，客户还在等真人回复";
    stack.appendChild(tag);
  }

  const bubble = document.createElement("div");
  bubble.className = "bubble";
  appendMessageContent(bubble, message);
  appendTranslationNote(bubble, message);

  const time = document.createElement("div");
  time.className = "message-time";
  time.textContent = messageTime(message.createdAt);
  if (out) {
    const status = message.deliveryStatus || "sent";
    const delivery = document.createElement("span");
    delivery.className = "delivery-status " + status;
    delivery.textContent = deliveryStatusIcon(status);
    delivery.title = status === "failed" ? "发送失败，点击重发" : deliveryStatusLabel(status);
    delivery.setAttribute("aria-label", deliveryStatusLabel(status));
    if (status === "failed") {
      delivery.classList.add("clickable");
      delivery.addEventListener("click", () => retryMessage(message.id, delivery));
    }
    time.appendChild(delivery);
  }

  stack.append(bubble, time);

  if (!message.optimistic) {
    const actions = document.createElement("div");
    actions.className = "message-actions";
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "message-action";
    remove.dataset.messageAction = "delete";
    remove.dataset.messageId = String(message.id);
    remove.dataset.direction = message.direction;
    remove.textContent = out ? "撤回" : "删除";
    remove.title = out ? "撤回这条消息" : "删除对方这条消息";
    actions.appendChild(remove);
    stack.appendChild(actions);
  }

  row.appendChild(stack);
  return row;
}

function isImageMimeType(value) {
  return /^image\//i.test(String(value || "").split(";")[0].trim());
}

function isImageMedia(meta) {
  return isImageMimeType(meta.mimeType) ||
    /\.(avif|bmp|gif|jpe?g|png|webp)$/i.test(String(meta.fileName || ""));
}

function openImageViewer(source, { alt = "图片", fileName = "" } = {}) {
  if (!source) return;
  const viewer = $("#imageViewer");
  const image = $("#imageViewerImage");
  const download = $("#imageViewerDownload");
  const title = $("#imageViewerTitle");
  if (!viewer || !image || !download || !title) return;
  image.src = source;
  image.alt = alt;
  title.textContent = fileName || alt || "图片预览";
  download.href = source;
  download.download = fileName || "image";
  viewer.hidden = false;
  document.body.classList.add("image-viewer-open");
}

function closeImageViewer() {
  const viewer = $("#imageViewer");
  const image = $("#imageViewerImage");
  if (!viewer) return;
  viewer.hidden = true;
  if (image) image.removeAttribute("src");
  document.body.classList.remove("image-viewer-open");
}

function withCacheBust(source) {
  const separator = source.includes("?") ? "&" : "?";
  return `${source}${separator}retry=${Date.now()}`;
}

function appendImagePreview(bubble, source, { alt = "图片", fileName = "" } = {}) {
  const image = document.createElement("img");
  image.className = "message-media";
  image.loading = "lazy";
  image.decoding = "async";
  image.alt = alt;
  image.src = source;

  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "media-retry";
  retry.textContent = "图片加载失败，点击重试";
  retry.hidden = true;

  let autoRetried = false;
  image.addEventListener("error", () => {
    // 首次失败先自动重试一次（服务端到 Telegram 的连接会抖），仍然失败才交给用户。
    if (!autoRetried) {
      autoRetried = true;
      image.src = withCacheBust(source);
      return;
    }
    image.hidden = true;
    retry.hidden = false;
  });
  image.addEventListener("load", () => {
    image.hidden = false;
    retry.hidden = true;
    keepChatPinned();
  });
  retry.addEventListener("click", () => {
    retry.hidden = true;
    image.hidden = false;
    image.src = withCacheBust(source);
  });
  image.addEventListener("click", () => openImageViewer(image.src, { alt, fileName }));

  bubble.append(image, retry);
  return image;
}

function appendMessageContent(bubble, message) {
  const type = message.type || "text";
  const meta = message.meta || {};
  const body = String(message.body || "");
  const mediaUrl = `/api/messages/${encodeURIComponent(message.id)}/media`;
  const channel = state.active?.channel || "telegram";
  const previewUrl = message.optimistic && typeof meta.previewUrl === "string" ? meta.previewUrl : "";
  const mediaSource = previewUrl || mediaUrl;
  const canProxyMedia =
    Boolean(previewUrl) ||
    (channel === "telegram" && state.telegramConfigured) ||
    (channel === "whatsapp_web" && Boolean(meta.localFile)) ||
    (channel === "facebook" && Boolean(meta.localFile));

  if (type === "photo") {
    if (canProxyMedia) {
      const alt =
        meta.fileName ||
        (channel === "whatsapp_web" ? "WhatsApp 图片" : channel === "facebook" ? "Facebook 图片" : "Telegram 图片");
      appendImagePreview(bubble, mediaSource, { alt, fileName: meta.fileName || "" });
    } else {
      bubble.appendChild(document.createTextNode("[图片]"));
    }
    if (body && body !== "[图片]") appendCaption(bubble, body);
    return;
  }

  if (type === "document") {
    if (canProxyMedia && isImageMedia(meta)) {
      const alt = meta.fileName || "图片文件";
      appendImagePreview(bubble, mediaSource, { alt, fileName: meta.fileName || "" });
      const download = document.createElement("a");
      download.className = "file-link";
      download.href = mediaSource;
      download.download = meta.fileName || "image";
      download.textContent = "下载原图";
      bubble.appendChild(download);
    } else {
      appendFileCard(bubble, meta, canProxyMedia ? mediaSource : "");
    }
    if (body && !body.startsWith("[文件]")) appendCaption(bubble, body);
    return;
  }

  if (type === "voice" || type === "audio") {
    if (canProxyMedia) {
      const audio = document.createElement("audio");
      audio.className = "audio-player";
      audio.controls = true;
      audio.preload = "none";
      audio.src = mediaSource;
      bubble.appendChild(audio);
    } else {
      bubble.appendChild(document.createTextNode(body || "[语音]"));
    }
    if (body && !body.startsWith("[语音]") && !body.startsWith("[音频]")) appendCaption(bubble, body);
    return;
  }

  if (type === "video" || type === "video_note") {
    if (canProxyMedia) {
      const video = document.createElement("video");
      video.className = "video-player";
      video.controls = true;
      video.preload = "metadata";
      video.src = mediaSource;
      bubble.appendChild(video);
    } else {
      bubble.appendChild(document.createTextNode(body || "[视频]"));
    }
    if (body && !body.startsWith("[视频]")) appendCaption(bubble, body);
    return;
  }

  if (type === "sticker") {
    if (canProxyMedia) {
      appendImagePreview(bubble, mediaSource, { alt: "贴纸", fileName: "sticker.webp" });
    } else {
      bubble.appendChild(document.createTextNode(body || "[贴纸]"));
    }
    return;
  }

  bubble.appendChild(document.createTextNode(body || "（空消息）"));
}

const APK_MIME = "application/vnd.android.package-archive";

function fileCardIcon(meta) {
  const extension = String(meta.fileName || "").split(".").pop().toLowerCase();
  if (["apk", "apks", "xapk"].includes(extension)) return "📦";
  if (["zip", "rar", "7z", "tar", "gz"].includes(extension)) return "🗜️";
  if (["pdf"].includes(extension)) return "📕";
  if (["doc", "docx", "txt", "csv", "xls", "xlsx"].includes(extension)) return "📄";
  return "📎";
}

function appendFileCard(bubble, meta, href) {
  const card = document.createElement("div");
  card.className = "file-card";

  const icon = document.createElement("span");
  icon.className = "file-card-icon";
  icon.textContent = fileCardIcon(meta);

  const info = document.createElement("span");
  info.className = "file-card-info";
  const name = document.createElement("strong");
  name.textContent = meta.fileName || "文件";
  info.appendChild(name);

  const extension = String(meta.fileName || "").split(".").pop().toLowerCase();
  const details = [];
  if (meta.fileSize) details.push(formatBytes(meta.fileSize));
  if (["apk", "apks", "xapk"].includes(extension) || String(meta.mimeType || "") === APK_MIME) {
    details.push("安卓安装包");
  }
  if (details.length) {
    const sub = document.createElement("small");
    sub.textContent = details.join(" · ");
    info.appendChild(sub);
  }

  card.append(icon, info);

  if (href) {
    const link = document.createElement("a");
    link.className = "file-card-download";
    link.href = href;
    link.download = meta.fileName || "file";
    link.textContent = "下载";
    card.appendChild(link);
  }

  bubble.appendChild(card);
  return card;
}

function appendCaption(bubble, text) {
  const caption = document.createElement("div");
  caption.className = "message-caption";
  caption.textContent = text;
  bubble.appendChild(caption);
}

function appendTranslationNote(bubble, message) {
  const meta = message.meta || {};
  if (message.translatedBody) {
    const note = document.createElement("div");
    note.className = "message-translation";
    const label = document.createElement("span");
    label.className = "message-translation-label";
    label.textContent = `译文 · ${languageName(message.translationLanguage)}`;
    const text = document.createElement("p");
    text.textContent = message.translatedBody;
    note.append(label, text);
    bubble.appendChild(note);
  } else if (message.direction === "out" && meta.translated && meta.originalText) {
    const note = document.createElement("div");
    note.className = "message-translation out";
    const label = document.createElement("span");
    label.className = "message-translation-label";
    label.textContent = `原文 · ${languageName(meta.sourceLanguage)}`;
    const text = document.createElement("p");
    text.textContent = meta.originalText;
    note.append(label, text);
    bubble.appendChild(note);
  }
}

function renderChatHeader() {
  const conversation = state.active;
  if (!conversation) {
    $("#chatPanel").hidden = true;
    $("#chatEmpty").hidden = false;
    return;
  }

  $("#chatEmpty").hidden = true;
  $("#chatPanel").hidden = false;

  const avatar = $("#chatAvatar");
  avatar.style.setProperty("--hue", hueFor(conversation.title));
  avatar.textContent = initials(conversation.title);

  $("#chatTitle").textContent = conversation.title || "未命名会话";
  const typeLabel = conversation.chatType === "private" ? "私聊" : "群聊";
  const displayId = String(conversation.chatId || "")
    .replace(/^wa:/, "")
    .replace(/^waweb:\d+:/, "")
    .replace(/^mtproto:\d+:/, "");
  $("#chatSubtitle").textContent =
    channelLabel(conversation.channel) +
    (conversation.accountId ? ` · ${conversation.accountLabel || conversation.accountName || "渠道账号"}` : "") + " · " +
    (conversation.username ? "@" + conversation.username + " · " : "") +
    typeLabel + " · ID " + displayId;

  updateCustomerClock(conversation);

  const aiState = $("#chatAiState");
  if (aiState) {
    if (!conversation.assigneeId) {
      aiState.hidden = true;
      aiState.textContent = "";
    } else {
      let label = "AI 未配置";
      let tone = "off";
      if (state.ai?.configured && !state.ai.globalEnabled) {
        label = "AI 总开关关闭";
      } else if (state.ai?.configured && !conversation.assigneeAiAllowed) {
        label = "AI 未授权";
      } else if (state.ai?.configured && !conversation.assigneeAiEnabled) {
        label = "AI 已关闭";
      } else if (state.ai?.configured) {
        label = `AI ${aiModeLabel(conversation.assigneeAiMode)}`;
        tone = conversation.assigneeAiMode === "suggest" ? "suggest" : "on";
      }
      aiState.hidden = false;
      aiState.className = "chat-ai-state " + tone;
      aiState.textContent = label;
      aiState.title = conversation.assigneeId === state.me?.id
        ? "点击打开我的 AI 设置"
        : "该会话负责客服的 AI 状态";
    }
  }

  const unread = Number(conversation.unreadCount || 0);
  const readState = $("#chatReadState");
  readState.hidden = false;
  readState.className = "chat-read-state " + (unread ? "unread" : "read");
  readState.textContent = unread ? `未读 ${unread}` : "已读";
  $("#deleteConversationBtn").hidden = !isSuperAdminUser();
  renderConversationStatus(conversation);
  renderAssigneeOptions(conversation);
  renderReplyLanguageOptions(conversation);
  renderTelegramState();
  renderCustomerPanel();
}

function renderConversationStatus(conversation) {
  const closed = conversation.status === "closed";
  const pending = conversation.status === "pending";
  const badge = $("#chatStatusState");
  badge.hidden = !(closed || pending);
  badge.className = "chat-status-state " + (closed ? "closed" : "pending");
  badge.textContent = closed ? "已关闭" : "跟进中";
}

// 客服改语言 = 改这个客户的默认语言，写进会话，别的客服和 AI 都跟着用
async function changeReplyLanguage() {
  const conversation = state.active;
  const select = $("#replyLanguage");
  if (!conversation || !select) return;
  const value = select.value;
  const replyLanguage = value === "auto" ? "" : value;
  select.disabled = true;
  try {
    const data = await api(`/api/conversations/${conversation.id}`, {
      method: "PATCH",
      body: { replyLanguage }
    });
    if (data?.conversation) Object.assign(conversation, data.conversation);
    rememberRecentLanguage(replyLanguage);
    renderReplyLanguageOptions(conversation);
    showToast(
      replyLanguage
        ? `已把这位客户的语言设为${languageName(replyLanguage)}，之后默认用它回复`
        : "已改为跟随客户语言",
      "success"
    );
  } catch (error) {
    renderReplyLanguageOptions(conversation);
    showToast(error.message, "error");
  } finally {
    select.disabled = state.uploading;
  }
}

function renderReplyLanguageOptions(conversation) {
  const wrap = $("#replyLanguageWrap");
  const select = $("#replyLanguage");
  const hint = $("#translateHint");
  const configured = Boolean(state.translate?.configured);
  if (!wrap || !select) return;
  wrap.hidden = !configured;
  hint.hidden = configured;
  if (!configured) return;

  const detected = conversation.detectedLanguage;
  const groupDefault = state.groupReplyLanguage && state.groupReplyLanguage !== "auto"
    ? state.groupReplyLanguage
    : "";
  // 客服手动改过就听客服的，否则用本组默认，再否则跟随客户第一句的语言
  const previous = conversation.replyLanguage || groupDefault || "auto";
  select.replaceChildren();

  const auto = document.createElement("option");
  auto.value = "auto";
  auto.textContent = detected ? `跟随客户（${languageName(detected)}）` : "跟随客户（自动识别）";
  select.appendChild(auto);

  const languages = orderedLanguages(
    (state.translate.languages || []).length
      ? state.translate.languages
      : FALLBACK_LANGUAGES.map(([code, label]) => ({ code, label })),
    state.translate.recentLanguages
  );
  for (const item of languages) {
    const option = document.createElement("option");
    option.value = item.code;
    option.textContent = item.label;
    select.appendChild(option);
  }
  select.value = [...select.options].some(option => option.value === previous) ? previous : "auto";
  select.disabled = state.uploading;
}

function renderAssigneeOptions(conversation) {
  const select = $("#assigneeSelect");
  select.replaceChildren();

  const addOption = (value, label, disabled = false) => {
    const option = document.createElement("option");
    option.value = value === null ? "" : String(value);
    option.textContent = label;
    option.disabled = disabled;
    select.appendChild(option);
  };

  // 超管也排班接客户，任何组的会话都能派
  const canAssign = canBulkAssign();
  select.disabled = !canAssign;
  $("#assigneeHint").hidden = true;

  const quick = $("#assigneeQuickBtn");
  if (quick) quick.hidden = !canAssign;

  if (canAssign) {
    addOption(null, "未分配");
    // 候选：这个会话所属组的客服和组长，外加超管（超管没有分组，跨组接单）。
    // 每个名字后面带当前接待量，满了就置灰，省得派完才报错
    const conversationGroup = conversation.groupId ? Number(conversation.groupId) : null;
    for (const user of state.users) {
      if (user.role === "viewer") continue;
      const userGroup = user.groupId ? Number(user.groupId) : null;
      if (user.role !== "super_admin" && userGroup !== conversationGroup) continue;
      const cap = userCapacity(user);
      const load = Number(user.activeConversationCount || 0);
      const full = cap > 0 && load >= cap && user.id !== conversation.assigneeId;
      addOption(
        user.id,
        `${user.displayName}（接待 ${load}${cap > 0 ? `/${cap}` : " · 不限"}）${user.accepting === false ? " 暂不接待" : ""}${full ? " 已满" : ""}`,
        full
      );
    }
    if (
      conversation.assigneeId &&
      !state.users.some(user =>
        user.id === conversation.assigneeId &&
        user.role !== "viewer" &&
        (user.role === "super_admin" || (user.groupId ? Number(user.groupId) : null) === conversationGroup)
      )
    ) {
      addOption(conversation.assigneeId, (conversation.assigneeName || "已停用客服") + "（不可分配）", true);
    }
  } else {
    addOption(
      conversation.assigneeId || null,
      conversation.assigneeId
        ? (conversation.assigneeId === state.me?.id ? "我" : (conversation.assigneeName || "其他客服"))
        : "未分配",
      true
    );
  }

  select.value = conversation.assigneeId ? String(conversation.assigneeId) : "";

  const claim = $("#claimBtn");
  claim.hidden = true;
}

function channelLabel(channel) {
  if (channel === "whatsapp") return "WhatsApp";
  if (channel === "whatsapp_web") return "WhatsApp 账号";
  if (channel === "telegram_user") return "Telegram 账号";
  if (channel === "facebook") return "Facebook 账号";
  return "Telegram";
}

// 只有被指定的客服能回话，组长也一样；超管是兜底角色，任何会话都能直接插话
function replyLockReason() {
  const conversation = state.active;
  if (!conversation) return "";
  if (isSuperAdminUser()) return "";
  if (conversation.assigneeId && conversation.assigneeId === state.me?.id) return "";
  if (!conversation.assigneeId) return "该会话还没有分配给客服，先分配再回复";
  const who = conversation.assigneeName || conversation.assigneeUsername || "其他客服";
  return `该会话已分配给 ${who}，只有 TA 可以回复`;
}

function activeChannelConfigured() {
  if (state.active?.accountId) {
    const account = state.accountStatus?.get(state.active.accountId);
    if (account && account.running === false) return false;
    return true;
  }
  const channel = state.active?.channel || "telegram";
  if (channel === "whatsapp") return state.whatsappConfigured;
  if (channel === "whatsapp_web") return state.whatsappWebConfigured;
  return state.telegramConfigured;
}

const ATTACHABLE_CHANNELS = ["telegram", "telegram_user", "whatsapp_web"];

function canAttachInConversation(conversation) {
  if (!conversation) return false;
  if (conversation.accountId) return true;
  return ATTACHABLE_CHANNELS.includes(conversation.channel || "telegram");
}

async function refreshAccountStatus() {
  try {
    const data = await api("/api/accounts");
    const map = new Map();
    for (const account of data.accounts || []) {
      map.set(account.id, { running: Boolean(account.status?.running), error: account.status?.error || "" });
    }
    state.accountStatus = map;
    renderTelegramState();
  } catch {}
}

function renderTelegramState() {
  const channel = state.active?.channel || "telegram";
  const configured = activeChannelConfigured();
  const label = channelLabel(channel);
  $("#telegramWarning").hidden = configured;
  $("#setupHint").hidden = configured;
  const activeAccount = state.active?.accountId ? state.accountStatus?.get(state.active.accountId) : null;
  $("#telegramWarning").textContent = state.active?.accountId
    ? channel === "facebook"
      ? `Facebook 已掉线${activeAccount?.error ? `（${activeAccount.error.slice(0, 60)}…）` : ""}：现在发出去的消息会先存下来，账号恢复后自动补发。请管理员在「渠道账号」里重新导入 cookie。`
      : "该渠道账号未连接，回复可能失败。请联系管理员在「管理 → 账号与渠道」里检查登录状态。"
    : channel === "whatsapp"
      ? "未配置 WhatsApp 凭据，当前只能查看本地数据，无法发送回复。请让管理员在「管理 → 账号与渠道 → 渠道配置」里配置。"
      : channel === "whatsapp_web"
        ? "该渠道账号未连接，回复可能失败。请联系管理员在顶栏「上号」里重新扫码或上传登录状态。"
        : channel === "telegram_user"
          ? "该渠道账号未连接，回复可能失败。请联系管理员在顶栏「上号」里重新扫码或上传登录状态。"
          : "未配置 Telegram Bot Token，当前只能查看本地数据，无法发送回复。请让管理员在「管理 → 账号与渠道 → 渠道配置」里配置。";

  const input = $("#messageInput");
  const send = $("#sendBtn");
  const attach = $("#attachBtn");
  const canAttach = canAttachInConversation(state.active);
  const lock = replyLockReason();
  input.disabled = !configured || Boolean(lock);
  send.disabled = !configured || Boolean(lock) || state.uploading;
  if (attach) {
    attach.hidden = !canAttach;
    attach.disabled = !configured || Boolean(lock) || state.uploading;
  }
  input.placeholder = lock || (configured
    ? "输入回复，Enter 发送，Shift + Enter 换行"
    : `未配置 ${label} 凭据，暂时无法发送`);
  const hint = $("#composerHint");
  if (hint) {
    hint.textContent = lock
      ? "只有被指定的客服可以回复"
      : canAttach
        ? "Enter 发送 · Shift + Enter 换行 · 可粘贴或拖入文件"
        : "Enter 发送 · Shift + Enter 换行";
  }
}

async function updateConversation(payload, successMessage = "会话已更新") {
  if (!state.active) return;
  try {
    const data = await api(`/api/conversations/${state.active.id}`, {
      method: "PATCH",
      body: payload
    });
    state.active = data.conversation;
    upsertConversation(data.conversation);
    renderChatHeader();
    renderConversationList();
    scheduleSidebarStats();
    scheduleRefresh();
    scheduleUsersRefresh();
    showToast(successMessage, "success");
  } catch (error) {
    showToast(error.message, "error");
    renderChatHeader();
  }
}

async function deleteActiveConversation() {
  const conversation = state.active;
  if (!conversation || !isAdminUser()) return;
  const title = conversation.title || "未命名会话";
  const confirmed = window.confirm(
    `确定删除「${title}」吗？\n\n` +
    "只会删除工作台里的会话和消息，不会删除客户手机上的聊天记录。\n" +
    "删除后无法恢复；客户之后发新消息会创建新会话。"
  );
  if (!confirmed) return;

  const button = $("#deleteConversationBtn");
  button.disabled = true;
  try {
    await api(`/api/conversations/${conversation.id}`, { method: "DELETE" });
    state.threadToken += 1;
    forgetThread(conversation.id);
    state.activeId = null;
    state.active = null;
    state.messages = [];
    document.body.classList.remove("mobile-chat-open");
    await loadConversations({ silent: true });
    renderChatHeader();
    renderMessages();
    showToast("会话已删除", "success");
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    button.disabled = false;
  }
}

// ===== 组长工作台：勾选批量删除 + 一键清理昨日之前 =====

// 本地时区"昨天"的日期串（yyyy-mm-dd），比当天 0 点更早的会话都属于"昨日之前"
function yesterdayDate() {
  const date = new Date();
  date.setDate(date.getDate() - 1);
  const pad = n => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function exitBulkSelect() {
  state.bulkSelect = false;
  state.bulkSelected.clear();
  conversationNodeCache.clear();
  teamSectionCache.clear();
  renderBulkSelectFooter();
  renderConversationList();
}

function toggleBulkSelect() {
  state.bulkSelect = !state.bulkSelect;
  if (!state.bulkSelect) state.bulkSelected.clear();
  // 勾选态变了要重建行（行内是否加复选框由 state.bulkSelect 决定）
  conversationNodeCache.clear();
  teamSectionCache.clear();
  renderBulkSelectFooter();
  renderConversationList();
}

function toggleConversationSelected(id) {
  if (state.bulkSelected.has(id)) state.bulkSelected.delete(id);
  else state.bulkSelected.add(id);
  renderBulkSelectFooter();
  updateConversationItemSelected(id);
}

function toggleSelectAll() {
  const items = visibleConversations();
  const allSelected = items.length > 0 && items.every(item => state.bulkSelected.has(item.id));
  for (const item of items) {
    if (allSelected) state.bulkSelected.delete(item.id);
    else state.bulkSelected.add(item.id);
  }
  for (const item of items) updateConversationItemSelected(item.id);
  renderBulkSelectFooter();
}

function renderBulkSelectFooter() {
  const footer = $("#bulkSelectFooter");
  const count = state.bulkSelected.size;
  $("#bulkSelectCount").textContent = `已选 ${count} 个`;
  footer.hidden = !state.bulkSelect;
  $("#bulkSelectDelete").disabled = count === 0;
  const allBtn = $("#bulkSelectAll");
  if (allBtn) {
    const total = state.bulkSelect ? visibleConversations().length : 0;
    allBtn.hidden = !state.bulkSelect;
    allBtn.disabled = total === 0;
    allBtn.textContent = total > 0 && count >= total ? "取消全选" : "全选";
  }
  $("#bulkBar").classList.toggle("active", state.bulkSelect);
  const toggle = $("#toggleSelectBtn");
  toggle.textContent = state.bulkSelect ? "取消勾选" : "勾选删除";
  toggle.title = state.bulkSelect ? "退出勾选模式" : "进入勾选模式，批量删除客户会话";
}

function updateConversationItemSelected(id) {
  const item = document.querySelector(`#conversationList .conversation-item[data-conversation-id="${CSS.escape(String(id))}"]`);
  if (!item) return;
  const box = item.querySelector(".bulk-check");
  if (box) box.checked = state.bulkSelected.has(id);
  item.classList.toggle("bulk-selected", state.bulkSelected.has(id));
}

function cleanOldConversations() {
  if (!isSuperAdminUser()) {
    showToast("只有超级管理员可以删除会话", "error");
    return;
  }
  const beforeDate = yesterdayDate();
  const confirmed = window.confirm(
    `删除「${beforeDate}」之前创建的所有会话吗？\n\n` +
    "只会删除工作台里的会话和消息，不会删除客户手机上的聊天记录。\n" +
    "删除后无法恢复。"
  );
  if (!confirmed) return;
  bulkDelete({ beforeDate });
}

function wipeAllConversations() {
  if (!isSuperAdminUser()) {
    showToast("只有超级管理员可以删除会话", "error");
    return;
  }
  const total = state.conversations.length;
  const confirmed = window.confirm(
    `删除工作台里的全部会话吗？${total ? `（当前列表 ${total} 个）` : ""}\n\n` +
    "所有客户会话、聊天记录、内部备注都会从工作台消失。\n" +
    "客户手机上的聊天记录不受影响，但工作台里删了就找不回来。\n" +
    "删过的客户不会因为 WhatsApp 重连、重新同步又冒出来；只有他再发新消息才会重新进来。"
  );
  if (!confirmed) return;
  if (!window.confirm("最后确认一次：真的删除全部会话？删完客户列表是空的。")) return;
  bulkDelete({ all: true });
}

function deleteBulkSelected() {
  if (!isSuperAdminUser()) {
    showToast("只有超级管理员可以删除会话", "error");
    return;
  }
  const ids = [...state.bulkSelected];
  if (!ids.length) return;
  const confirmed = window.confirm(
    `确定删除选中的 ${ids.length} 个会话吗？\n\n删除后无法恢复，重连同步也不会再把这些老会话导回来。`
  );
  if (!confirmed) return;
  bulkDelete({ ids });
}

async function bulkDelete(payload) {
  const button = $("#bulkSelectDelete");
  const cleanBtn = $("#cleanOldBtn");
  button.disabled = true;
  cleanBtn.disabled = true;
  try {
    const data = await api("/api/conversations/bulk-delete", { method: "POST", body: payload });
    // 服务端已逐条广播 conversation.removed，前端会实时移除；再拉一次列表兜底
    if (state.bulkSelect) exitBulkSelect();
    await loadConversations({ silent: true });
    if (state.activeId && !state.conversations.some(item => item.id === state.activeId)) {
      state.threadToken += 1;
      forgetThread(state.activeId);
      state.activeId = null;
      state.active = null;
      state.messages = [];
      document.body.classList.remove("mobile-chat-open");
      renderChatHeader();
      renderMessages();
    }
    showToast(`已删除 ${data.deleted} 个会话`, "success");
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    button.disabled = false;
    cleanBtn.disabled = false;
  }
}

async function markRead(id, options = {}) {
  const conversation = state.conversations.find(item => item.id === id) ||
    (state.activeId === id ? state.active : null);
  if (!conversation || !conversation.unreadCount || state.reading === id) return;
  state.reading = id;
  try {
    await api(`/api/conversations/${id}/read`, { method: "POST" });
    conversation.unreadCount = 0;
    if (state.activeId === id && state.active) state.active.unreadCount = 0;
    renderConversationList();
    if (state.activeId === id) renderChatHeader();
    scheduleSidebarStats();
  } catch (error) {
    if (!options.silent && error.status !== 401) showToast(error.message, "error");
  } finally {
    state.reading = null;
  }
}

function connectRealtime() {
  stopRealtime();
  setConnection("connecting");
  try {
    const source = new EventSource("/api/events");
    state.eventSource = source;
    source.onopen = () => {
      state.sseConnected = true;
      setConnection("online");
    };
    source.onerror = () => {
      state.sseConnected = false;
      setConnection("offline");
    };
    source.onmessage = event => {
      try {
        handleRealtime(JSON.parse(event.data));
      } catch {}
    };
  } catch {
    setConnection("offline");
  }
}

function stopRealtime() {
  if (state.eventSource) {
    state.eventSource.close();
    state.eventSource = null;
  }
  state.sseConnected = false;
}

function startFallbackPolling() {
  stopFallbackPolling();
  state.fallbackTimer = setInterval(() => {
    if (state.sseConnected) return;
    loadConversations({ silent: true });
    scheduleUsersRefresh();
    if (state.activeId) refreshActiveThread();
  }, 10000);
}

function stopFallbackPolling() {
  if (state.fallbackTimer) clearInterval(state.fallbackTimer);
  state.fallbackTimer = null;
}

const SOUND_PREF_KEY = "ailis.notificationSound";
const SOUND_LAST_KEY = "ailis.notificationSoundLast";
const SOUND_ID_KEY = "ailis.notificationSoundId";
const SOUND_OPTIONS = [
  { id: "chime", name: "叮咚", desc: "经典双音，清楚不刺耳", file: "/sounds/chime.wav", icon: "♪" },
  { id: "bright", name: "清脆", desc: "高音三连，忙碌时更明显", file: "/sounds/bright.wav", icon: "♫" },
  { id: "soft", name: "柔和", desc: "低音轻提示，安静环境更合适", file: "/sounds/soft.wav", icon: "♩" },
  { id: "off", name: "关闭", desc: "不播放提示音", file: "", icon: "✕" }
];
const notificationAudios = new Map();

function notificationSoundId() {
  try {
    const saved = localStorage.getItem(SOUND_ID_KEY);
    if (saved && SOUND_OPTIONS.some(option => option.id === saved)) return saved;
    if (localStorage.getItem(SOUND_PREF_KEY) === "off") return "off";
  } catch {}
  return "chime";
}

function lastAudibleSoundId() {
  try {
    const saved = localStorage.getItem(SOUND_LAST_KEY);
    if (saved && SOUND_OPTIONS.some(option => option.id === saved && option.file)) return saved;
  } catch {}
  return "chime";
}

function notificationSoundOption(id = notificationSoundId()) {
  return SOUND_OPTIONS.find(option => option.id === id) || SOUND_OPTIONS[0];
}

function notificationSoundEnabled() {
  return notificationSoundId() !== "off";
}

function updateSoundButton() {
  const option = notificationSoundOption();
  const summary = $("#soundSummary");
  if (summary) {
    summary.textContent = option.id === "off"
      ? "当前：静音。选一个铃声后，新消息会响；浏览器拦截自动播放时点一下选项即可解锁。"
      : `当前：${option.name}。点选项即可试听，设置只保存在当前设备。`;
  }
  const button = $("#soundBtn");
  if (button) {
    const enabled = option.id !== "off";
    button.classList.toggle("muted", !enabled);
    button.textContent = enabled ? "🔔" : "🔕";
    button.title = enabled ? `新消息提示音：${option.name}（点一下静音）` : "提示音已关闭（点一下打开）";
  }
}

function notificationAudio(option) {
  let audio = notificationAudios.get(option.id);
  if (!audio) {
    audio = new Audio(option.file);
    audio.preload = "auto";
    audio.volume = 0.7;
    notificationAudios.set(option.id, audio);
  }
  return audio;
}

// 浏览器要求「用户先动过页面」才允许自动播放。刷新后如果一直没点，提示音会被
// 静默拦掉（以前 catch 掉就什么都看不出来），所以第一次点击/按键时先静音播一遍解锁。
let audioUnlocked = false;
let audioBlockedNotified = false;

function unlockNotificationAudio() {
  if (audioUnlocked) return;
  audioUnlocked = true;
  for (const option of SOUND_OPTIONS) {
    if (!option.file) continue;
    const audio = notificationAudio(option);
    const wasMuted = audio.muted;
    audio.muted = true;
    audio.play().then(() => {
      audio.pause();
      audio.currentTime = 0;
      audio.muted = wasMuted;
    }).catch(() => {
      audio.muted = wasMuted;
      audioUnlocked = false;
    });
  }
}

// 掉线告警比新消息更要紧：固定用「清脆」那个，连响两下，不受消息静音开关影响
let alertAudio = null;
function playAlertSound() {
  try {
    if (!alertAudio) {
      alertAudio = new Audio("/sounds/bright.wav");
      alertAudio.preload = "auto";
      alertAudio.volume = 1;
    }
    alertAudio.currentTime = 0;
    alertAudio.play().catch(() => {});
    setTimeout(() => {
      try {
        alertAudio.currentTime = 0;
        alertAudio.play().catch(() => {});
      } catch {}
    }, 900);
  } catch {}
}

function playNotificationSound(id = notificationSoundId()) {
  const option = notificationSoundOption(id);
  if (!option.file) return;
  try {
    const audio = notificationAudio(option);
    audio.currentTime = 0;
    audio.play().catch(error => {
      if (error?.name !== "NotAllowedError" || audioBlockedNotified) return;
      audioBlockedNotified = true;
      showToast("浏览器拦了提示音：点一下页面任意位置就恢复", "info");
    });
  } catch {}
}

function setNotificationSound(id) {
  const option = notificationSoundOption(id);
  try {
    localStorage.setItem(SOUND_ID_KEY, option.id);
    localStorage.setItem(SOUND_PREF_KEY, option.id === "off" ? "off" : "on");
    if (option.file) localStorage.setItem(SOUND_LAST_KEY, option.id);
  } catch {}
  updateSoundButton();
  renderSoundGrid();
  if (option.id !== "off") playNotificationSound(option.id);
  showToast(option.id === "off" ? "新消息提示音已关闭" : `提示音已切换为${option.name}`, "success");
}

function renderSoundGrid() {
  const grid = $("#soundGrid");
  if (!grid) return;
  grid.replaceChildren();
  const active = notificationSoundId();
  for (const option of SOUND_OPTIONS) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "theme-option" + (option.id === active ? " active" : "");
    button.setAttribute("aria-pressed", String(option.id === active));

    const swatch = document.createElement("span");
    swatch.className = "theme-swatch sound-swatch";
    swatch.textContent = option.icon;

    const copy = document.createElement("span");
    copy.className = "theme-copy";
    const name = document.createElement("strong");
    name.textContent = option.name;
    const desc = document.createElement("small");
    desc.textContent = option.desc;
    copy.append(name, desc);

    const check = document.createElement("span");
    check.className = "theme-check";
    check.textContent = option.id === active ? "✓" : "";

    button.append(swatch, copy, check);
    button.addEventListener("click", () => setNotificationSound(option.id));
    grid.appendChild(button);
  }
}

function flashTaskbar() {
  try {
    window.ailisDesktop?.flashFrame?.();
  } catch {}
}

async function ensureNotificationPermission() {
  if (!("Notification" in window)) return;
  if (Notification.permission !== "default") return;
  try {
    await Notification.requestPermission();
  } catch {}
}

function alertIncomingMessage(event) {
  // 历史补录（重连后 WhatsApp 补推的老消息）不响铃不弹窗，免得一片乱响
  if (event.message?.meta?.history) return;
  const focused = !document.hidden && document.hasFocus();
  const active = state.activeId === event.message?.conversationId;
  if (focused && active) return;
  if (!focused) {
    flashTaskbar();
    notifyIncomingMessage(event);
  }
  playNotificationSound();
}

function notifyIncomingMessage(event) {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  if (!document.hidden && document.hasFocus()) return;
  const message = event.message;
  const conversation = event.conversation
    || state.conversations.find(item => item.id === message?.conversationId);
  if (!conversation) return;
  const text = String(message?.body || "").trim() || "收到一条新消息";
  const body = text.length > 120 ? `${text.slice(0, 120)}…` : text;
  const notification = new Notification(conversation.title || "新客户消息", {
    body,
    icon: "/agent-icon.png",
    tag: `conversation-${conversation.id}`,
    renotify: true
  });
  notification.onclick = () => {
    window.ailisDesktop?.showWindow?.();
    window.focus();
    selectConversation(conversation.id);
    notification.close();
  };
}

function hasAccountAlert() {
  for (const key of state.alerts.keys()) {
    if (String(key).startsWith("account:")) return true;
  }
  return false;
}

function renderAlerts() {
  const banner = $("#alertBanner");
  const text = $("#alertBannerText");
  if (!banner || !text) return;
  const action = $("#alertBannerAction");
  const items = [...state.alerts.values()];
  if (!items.length || state.alertsDismissed) {
    banner.hidden = true;
    text.replaceChildren();
    if (action) action.hidden = true;
    return;
  }
  if (action) action.hidden = !hasAccountAlert() || !isGroupLeaderUser();
  text.replaceChildren(...items.map(alert => {
    const span = document.createElement("span");
    span.textContent = alert.message;
    return span;
  }));
  banner.hidden = false;
}

async function loadAlerts() {
  try {
    const data = await api("/api/alerts");
    state.alerts = new Map((data.alerts || []).map(alert => [alert.key, alert]));
    renderAlerts();
  } catch {}
}

function handleRealtime(event) {
  if (!event || !event.type) return;

  if (event.type === "alert.raised") {
    state.alerts.set(event.alert.key, event.alert);
    renderAlerts();
    showToast(`渠道告警：${event.alert.message}`, "error");
    playAlertSound();
    return;
  }

  if (event.type === "alert.cleared") {
    if (state.alerts.delete(event.key)) renderAlerts();
    return;
  }

  if (event.type === "stats.reset") {
    state.statsReset = event.reset || null;
    renderStatsReset(state.statsReset);
    scheduleSidebarStats();
    if (!$("#statsModal").hidden) loadStats();
    return;
  }

  if (event.type === "comment.created") {
    const mine = Array.isArray(event.mentions) && event.mentions.includes(state.me?.id);
    if (state.activeId === event.conversationId) {
      if (!state.comments.some(item => item.id === event.comment.id)) {
        state.comments.push(event.comment);
        renderComments();
      }
    }
    if (mine) {
      playNotificationSound();
      showToast(`💬 ${event.comment.userName} 在「${event.conversationTitle || "会话"}」里 @ 了你：${String(event.comment.body).slice(0, 40)}`, "info");
      if ("Notification" in window && Notification.permission === "granted") {
        new Notification(`${event.comment.userName} @ 了你`, {
          body: String(event.comment.body).slice(0, 120),
          tag: `comment-${event.comment.id}`
        });
      }
    }
    return;
  }

  if (event.type === "dispatch.escalated") {
    showToast(`⏰ 会话「${event.title}」超时没人回复，已转给 ${event.assigneeName}`, "error");
    scheduleRefresh();
    scheduleSidebarStats();
    return;
  }

  if (event.type === "conversation.removed") {
    state.conversations = state.conversations.filter(item => item.id !== event.conversationId);
    forgetThread(event.conversationId);
    if (state.activeId === event.conversationId) {
      state.threadToken += 1;
      state.activeId = null;
      state.active = null;
      state.messages = [];
      document.body.classList.remove("mobile-chat-open");
      renderChatHeader();
      renderMessages();
    }
    renderConversationList();
    scheduleSidebarStats();
    scheduleUsersRefresh();
    return;
  }

  if (event.type === "ai.preferences_updated") {
    if (event.user?.id === state.me?.id) {
      state.me = { ...state.me, ...event.user };
      loadAiPreferences();
      if (state.active) renderChatHeader();
    }
    return;
  }

  if (event.conversation) {
    upsertConversation(event.conversation);
    if (state.activeId === event.conversation.id) state.active = event.conversation;
  }

  if (event.type === "ai.suggestion") {
    if (state.activeId === event.conversation?.id) {
      state.aiSuggestion = event.suggestion || null;
      renderAiSuggestion();
      showToast("AI 已生成回复建议", "success");
    }
    renderConversationList();
    return;
  }

  if (event.type === "ai.error") {
    if (state.activeId === event.conversation?.id) {
      showToast(`AI 自动回复失败：${event.error || "请稍后重试"}`, "error");
    }
    return;
  }

  if (event.type === "presence") {
    renderOnlineChip(event);
    loadAutoReplyState();
    return;
  }

  if (event.type === "auto-reply") {
    state.autoReply = event.autoReply || state.autoReply;
    if (state.channels.autoReply) state.channels.autoReply = event.autoReply || state.channels.autoReply;
    renderAutoReplyToggles();
    if ($("#autoReplyForm") && !$("#channelsModal")?.hidden) renderAutoReplySettings();
    return;
  }

  if (event.type === "conversation.typing") {
    applyTypingEvent(event);
    return;
  }

  if (event.type === "ai.replied") {
    return;
  }

  // WhatsApp 重连后补推的消息：不响铃，但要告诉客服"这几条是之前漏收的"
  if (event.type === "waweb.backfill") {
    const who = event.label || "WhatsApp 个人号";
    showToast(`${who}补推了 ${event.count} 条之前漏收的消息，已标未读`);
    return;
  }

  if (event.type === "message.created" || event.type === "message.updated") {
    if (event.type === "message.created" && event.message?.direction === "in") {
      alertIncomingMessage(event);
    }
    // 同事刚把这条回了，而我在同一个会话里已经写了字：先提醒，别白写
    if (
      event.type === "message.created"
      && event.message?.direction === "out"
      && Number(event.message.senderId) !== Number(state.me?.id)
      && event.message.senderId
      && state.activeId === event.conversation?.id
      && $("#messageInput").value.trim()
    ) {
      const who = event.message.senderName || "同事";
      showToast(`${who} 刚回了这条，你正在写的内容可能重复了`, "error");
    }
    // 之前只重渲染列表却没更新会话数据：侧栏要等下一次全量刷新才显示新消息，看起来就是"收消息慢"
    if (event.conversation) upsertConversation(event.conversation);
    if (event.message && state.activeId === event.conversation?.id) {
      const nearBottom = isNearBottom();
      upsertMessage(event.message);
      renderMessages({ scrollToBottom: nearBottom });
      if (document.visibilityState === "visible") markRead(state.activeId, { silent: true });
    }
    renderConversationList();
    scheduleChatHeader();
    scheduleSidebarStats();
    return;
  }

  if (event.type === "message.deleted") {
    if (state.activeId === event.conversationId) {
      state.messages = state.messages.filter(message => message.id !== event.messageId);
      renderMessages();
    }
    renderConversationList();
    if (state.activeId === event.conversationId) renderChatHeader();
    scheduleSidebarStats();
    return;
  }

  if (event.type === "message.status" && event.message) {
    if (state.activeId === event.message.conversationId) {
      upsertMessage(event.message);
      renderMessages();
    }
    return;
  }

  if (event.type === "conversation.created" || event.type === "conversation.updated") {
    renderConversationList();
    if (state.activeId === event.conversation?.id) renderChatHeader();
    scheduleSidebarStats();
    scheduleRefresh();
    scheduleUsersRefresh();
    return;
  }

  if (event.type === "conversation.read" || event.type === "conversation.unread") {
    const conversation = state.conversations.find(item => item.id === event.conversationId);
    const unread = Number(event.unreadCount || 0);
    if (conversation) conversation.unreadCount = unread;
    if (state.activeId === event.conversationId && state.active) state.active.unreadCount = unread;
    renderConversationList();
    if (state.activeId === event.conversationId) renderChatHeader();
    scheduleSidebarStats();
  }
}

let headerRenderKey = "";

function scheduleChatHeader() {
  const conversation = state.active;
  if (!conversation) return;
  const key = [
    conversation.id,
    conversation.unreadCount,
    conversation.status,
    conversation.assigneeId || conversation.assigneeName || "",
    conversation.accountId || ""
  ].join("|");
  if (key === headerRenderKey) return;
  headerRenderKey = key;
  scheduleFrame(() => renderChatHeader());
}

function upsertMessage(message) {
  mergeMessage(state.messages, message);
  const cached = state.messageCache.get(message.conversationId);
  if (cached && state.activeId !== message.conversationId) {
    mergeMessage(cached.messages, message);
  }
}

function scheduleRefresh() {
  if (state.refreshTimer) clearTimeout(state.refreshTimer);
  state.refreshTimer = setTimeout(() => {
    loadConversations({ silent: true });
  }, 600);
}

// 派单/改状态会让每个客服的"接待 N"变，但 conversations 接口不包含这个数，
// 不重新拉 /api/users 的话下拉和团队卡片会一直显示派单前的旧数字
function scheduleUsersRefresh() {
  if (!isGroupLeaderUser()) return;
  if (state.usersTimer) clearTimeout(state.usersTimer);
  state.usersTimer = setTimeout(() => {
    loadUsers().catch(() => {});
    const team = $("#teamModal");
    if (team && !team.hidden) loadTeamUsers().catch(() => {});
  }, 400);
}

async function refreshActiveThread() {
  if (!state.activeId) return;
  const id = state.activeId;
  const token = state.threadToken;
  try {
    const data = await api(`/api/conversations/${id}/messages?limit=50`);
    if (state.activeId !== id || token !== state.threadToken) return;

    const existing = new Map(state.messages.map(message => [message.id, message]));
    let added = 0;
    for (const message of data.messages) {
      if (!existing.has(message.id)) added++;
      existing.set(message.id, message);
    }
    if (!added) return;

    state.messages = [...existing.values()].sort((a, b) => {
      return new Date(a.createdAt || 0) - new Date(b.createdAt || 0) || a.id - b.id;
    });
    if (state.messages.length <= data.messages.length) state.hasMore = data.hasMore;
    rememberThread(id, state.messages, state.hasMore);
    const nearBottom = isNearBottom();
    renderMessages({ scrollToBottom: nearBottom });
    markRead(id, { silent: true });
  } catch {}
}

async function removeMessage(messageId, direction) {
  const label = direction === "out" ? "撤回" : "删除";
  if (!window.confirm(`确定${label}这条消息？`)) return;
  try {
    const data = await api(`/api/messages/${encodeURIComponent(messageId)}`, {
      method: "DELETE",
      body: { remote: true }
    });
    state.messages = state.messages.filter(message => message.id !== Number(messageId));
    if (data.conversation) {
      state.active = data.conversation;
      upsertConversation(data.conversation);
    }
    renderMessages();
    renderConversationList();
    renderChatHeader();
    showToast(
      data.remote ? "消息已撤回" : `已从本地删除${data.warning ? "：" + data.warning : ""}`,
      data.remote ? "success" : ""
    );
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function sendMessage(options = {}) {
  const confirmDuplicate = options?.confirmDuplicate === true;
  // 不再等上一条的回执：慢的是渠道 ack（翻译 + 回执），客服连发几条不该被挡住
  if (!state.active || state.uploading) return;
  const input = $("#messageInput");
  const text = input.value.trim();

  // 快捷回复带的图片：文字当说明，和图片一起发出去，一条搞定
  if (state.pendingMedia) {
    const media = state.pendingMedia;
    clearComposerMedia();
    input.value = "";
    updateCharCount();
    autoResize(input);
    const sent = await uploadAttachment(media.file, text);
    if (!sent) {
      // 没发出去就把字和图都还回去，别让客服重打
      input.value = text;
      updateCharCount();
      autoResize(input);
      stageComposerMedia(media.file);
    }
    return;
  }

  if (!text) return;
  const conversation = state.active;
  const conversationId = conversation.id;
  const channel = conversation.channel || "telegram";
  const lock = replyLockReason();
  if (lock) {
    showToast(lock, "error");
    return;
  }
  if (!activeChannelConfigured()) {
    showToast(conversation.accountId
      ? "该渠道账号未连接，请联系管理员检查登录状态"
      : `未配置 ${channelLabel(channel)} 凭据，无法发送`, "error");
    return;
  }

  const targetLanguage = state.translate?.configured
    ? ($("#replyLanguage")?.value || "auto")
    : "auto";
  const tempId = `pending-${Date.now()}-${Math.random().toString(36).slice(2)}`;

  const button = $("#sendBtn");

  state.messages.push({
    id: tempId,
    conversationId,
    direction: "out",
    senderId: state.me?.id,
    senderName: state.me?.displayName || state.me?.username || "我",
    body: text,
    type: "text",
    meta: {},
    deliveryStatus: "sending",
    createdAt: new Date().toISOString(),
    optimistic: true
  });
  renderMessages({ scrollToBottom: true });
  input.value = "";
  state.drafts.delete(conversationId);
  updateCharCount();
  autoResize(input);
  input.focus();
  stopTyping(conversationId);

  try {
    let data;
    try {
      data = await api(`/api/conversations/${conversationId}/messages`, {
        method: "POST",
        body: { text, targetLanguage, confirmDuplicate }
      });
    } catch (error) {
      // 别人 30 秒内刚回过这条：先问一句，确认了才带上 confirmDuplicate 重发
      if (error?.status === 409 && error.data?.conflict) {
        dropOptimisticMessage(tempId, conversationId);
        if (state.activeId === conversationId) renderMessages({ scrollToBottom: true });
        input.value = text;
        updateCharCount();
        autoResize(input);
        const conflict = error.data.conflict;
        const seconds = Math.max(1, Math.round((Date.now() - Date.parse(conflict.createdAt)) / 1000));
        const preview = String(conflict.preview || "").trim();
        const again = window.confirm(
          `${conflict.senderName} ${seconds} 秒前刚回过这条${preview ? `：\n「${preview}」` : ""}\n\n` +
          "你这条还要发吗？确认后照常发出去。"
        );
        // 字留在输入框里，交给重发那一轮去清空；万一又失败，catch 还会把字放回来
        if (again) await sendMessage({ confirmDuplicate: true });
        return;
      }
      throw error;
    }
    dropOptimisticMessage(tempId, conversationId);

    if (state.activeId === conversationId) {
      state.active = data.conversation;
      upsertConversation(data.conversation);
      upsertMessage(data.message);
      renderMessages({ scrollToBottom: true });
      renderChatHeader();
      renderConversationList();
      scheduleSidebarStats();
    } else {
      upsertConversation(data.conversation);
      const cached = state.messageCache.get(conversationId);
      if (cached) mergeMessage(cached.messages, data.message);
      renderConversationList();
    }
    if (data.queued) {
      showToast("Facebook 掉线，消息已保存，恢复后自动补发", "error");
      refreshAccountStatus();
    } else {
      showToast("已发送", "success");
    }
  } catch (error) {
    dropOptimisticMessage(tempId, conversationId);
    if (!input.value.trim()) {
      input.value = text;
      updateCharCount();
      autoResize(input);
    }
    if (state.activeId === conversationId) renderMessages();
    showToast(error.message, "error");
  } finally {
    button.textContent = "发送";
    button.disabled = !activeChannelConfigured() || state.uploading;
    input.focus();
  }
}

function stageComposerMedia(file) {
  clearComposerMedia();
  if (!file) return;
  state.pendingMedia = {
    file,
    url: URL.createObjectURL(file),
    name: file.name || "图片"
  };
  renderComposerPending();
}

function clearComposerMedia() {
  if (state.pendingMedia?.url) URL.revokeObjectURL(state.pendingMedia.url);
  state.pendingMedia = null;
  renderComposerPending();
}

function renderComposerPending() {
  const box = $("#composerPending");
  if (!box) return;
  const media = state.pendingMedia;
  box.hidden = !media;
  if (!media) return;
  $("#composerPendingThumb").src = media.url;
  $("#composerPendingName").textContent = media.name;
}

function attachmentMessageType(file) {
  const mimeType = String(file.type || "").toLowerCase();
  if (mimeType.startsWith("image/")) return "photo";
  if (mimeType.startsWith("video/")) return "video";
  if (mimeType.startsWith("audio/")) return "audio";
  const extension = String(file.name || "").split(".").pop().toLowerCase();
  if (["png", "jpg", "jpeg", "gif", "webp", "bmp", "avif"].includes(extension)) return "photo";
  if (["mp3", "wav", "ogg", "m4a", "aac", "opus"].includes(extension)) return "audio";
  if (["mp4", "webm", "mov", "m4v"].includes(extension)) return "video";
  return "document";
}

async function uploadAttachment(file, captionOverride, options = {}) {
  if (!state.active || !file || state.uploading) return false;
  const confirmDuplicate = options?.confirmDuplicate === true;
  let retryAfterConfirm = false;
  const conversation = state.active;
  const conversationId = conversation.id;
  const channel = conversation.channel || "telegram";
  const lock = replyLockReason();
  if (lock) {
    showToast(lock, "error");
    return false;
  }
  if (!canAttachInConversation(conversation)) {
    showToast("当前渠道暂不支持出站附件", "error");
    return false;
  }
  if (!activeChannelConfigured()) {
    showToast(`${channelLabel(channel)} 未连接，无法发送附件`, "error");
    return false;
  }
  if (file.size > 50 * 1024 * 1024) {
    showToast("文件不能超过 50MB", "error");
    return false;
  }
  const extension = String(file.name || "").split(".").pop().toLowerCase();
  if (["apk", "apks", "xapk"].includes(extension) &&
    !window.confirm(`确定发送安卓安装包？\n${file.name}（${formatBytes(file.size)}）\n客户在手机上点开即可安装。`)) {
    return false;
  }
  const captionInput = $("#messageInput");
  const fromOverride = captionOverride !== undefined;
  const caption = String(fromOverride ? captionOverride : captionInput.value).trim();
  if (caption.length > 1024) {
    showToast("附件说明不能超过 1024 个字符", "error");
    return false;
  }

  const targetLanguage = state.translate?.configured
    ? ($("#replyLanguage")?.value || "auto")
    : "auto";
  const type = attachmentMessageType(file);
  const placeholder = { photo: "[图片]", video: "[视频]", audio: "[语音]", document: "[文件]" }[type];
  const body = caption || (type === "document" && file.name ? `[文件] ${file.name}` : placeholder);
  const tempId = `pending-media-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const previewUrl = URL.createObjectURL(file);
  const button = $("#attachBtn");

  state.uploading = true;
  state.messages.push({
    id: tempId,
    conversationId,
    direction: "out",
    senderId: state.me?.id,
    senderName: state.me?.displayName || state.me?.username || "我",
    body,
    type,
    meta: {
      fileName: file.name || "file",
      mimeType: file.type || "application/octet-stream",
      previewUrl,
      uploadSize: file.size
    },
    deliveryStatus: "sending",
    createdAt: new Date().toISOString(),
    optimistic: true
  });
  renderMessages({ scrollToBottom: true });
  if (!fromOverride) {
    captionInput.value = "";
    updateCharCount();
    autoResize(captionInput);
  }
  button.disabled = true;
  button.textContent = "上传中…";
  renderTelegramState();

  try {
    const response = await fetch(`/api/conversations/${conversationId}/media`, {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "content-type": "application/octet-stream",
        "x-file-name": encodeURIComponent(file.name || "file"),
        "x-file-type": file.type || "application/octet-stream",
        "x-caption": encodeURIComponent(caption),
        "x-target-language": targetLanguage,
        "x-confirm-duplicate": confirmDuplicate ? "1" : "0"
      },
      body: file
    });
    const text = await response.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { error: text.slice(0, 200) };
    }
    if (!response.ok) {
      if (response.status === 401 && state.me) handleSessionExpired();
      // 撞车拦截：别人刚回过这条，先问一句，确认了才重发
      if (response.status === 409 && !confirmDuplicate) {
        const conflict = data.conflict || {};
        const preview = conflict.preview ? `\n「${conflict.preview}」` : "";
        const who = conflict.senderName || "同事";
        const message = `${data.error || `${who} 刚回过这条`}：${preview}\n\n你这条还要发吗？确认后照常发出去。`;
        retryAfterConfirm = window.confirm(message);
      }
      throw new ApiError(data.error || `上传失败（${response.status}）`, response.status);
    }

    dropOptimisticMessage(tempId, conversationId);
    if (state.activeId === conversationId) {
      state.active = data.conversation;
      upsertConversation(data.conversation);
      upsertMessage(data.message);
      renderMessages({ scrollToBottom: true });
      renderChatHeader();
      renderConversationList();
      scheduleSidebarStats();
    } else {
      upsertConversation(data.conversation);
      const cached = state.messageCache.get(conversationId);
      if (cached) mergeMessage(cached.messages, data.message);
      renderConversationList();
    }
    showToast("附件已发送", "success");
    return true;
  } catch (error) {
    dropOptimisticMessage(tempId, conversationId);
    if (state.activeId === conversationId) renderMessages();
    if (!retryAfterConfirm) {
      if (!fromOverride && state.activeId === conversationId && !captionInput.value.trim()) {
        captionInput.value = caption;
        updateCharCount();
        autoResize(captionInput);
      }
      showToast(error.message, "error");
    }
  } finally {
    URL.revokeObjectURL(previewUrl);
    state.uploading = false;
    $("#fileInput").value = "";
    button.textContent = "附件";
    renderTelegramState();
  }

  if (retryAfterConfirm) return uploadAttachment(file, captionOverride, { confirmDuplicate: true });
  return false;
}

/* ---------- Sidebar stats ---------- */
function scheduleSidebarStats() {
  scheduleLeadStats();
  if (!state.me || state.me.role === "viewer") return;
  if (state.sidebarTimer) clearTimeout(state.sidebarTimer);
  state.sidebarTimer = setTimeout(loadSidebarStats, 500);
}

function scheduleLeadStats() {
  if (!state.me) return;
  if (state.leadTimer) clearTimeout(state.leadTimer);
  state.leadTimer = setTimeout(loadLeadStats, 500);
}

async function loadLeadStats() {
  if (!state.me) return;
  try {
    const data = await api("/api/stats/leads?days=1");
    state.leads = data.leads;
    renderLeadStats();
  } catch {}
}

function renderLeadStats() {
  const leads = state.leads;
  if (!leads) return;
  $("#leadsDuplicate").textContent = Number(leads.duplicate || 0).toLocaleString("zh-CN");
  $("#leadsValid").textContent = Number(leads.valid || 0).toLocaleString("zh-CN");
  renderIncomingStat();
}

// 「进人」按客户去重：昨天来过的人今天再来，只记重复，不再算一次入客
function renderIncomingStat() {
  const leads = state.leads;
  const deduped = leads && Number.isFinite(Number(leads.valid)) ? Number(leads.valid) : null;
  const fallback = Number(state.sidebarStats?.totals?.newConversations || 0);
  const value = deduped === null ? fallback : deduped;
  const text = value.toLocaleString("zh-CN");
  if ($("#sidebarIncoming")) $("#sidebarIncoming").textContent = text;
  if ($("#sumIncoming")) $("#sumIncoming").textContent = text;
}

async function loadSidebarStats() {
  if (!state.me || state.me.role === "viewer") {
    const details = $("#sidebarStatsDetails");
    if (details) details.hidden = true;
    return;
  }
  try {
    const [data, groups] = await Promise.all([
      api("/api/stats?days=1"),
      isAdminUser() ? api("/api/stats/groups?days=1").catch(() => null) : Promise.resolve(null)
    ]);
    state.sidebarStats = data.stats;
    state.sidebarGroupStats = groups?.groups || [];
    renderSidebarStats();
  } catch {}
}

function renderSidebarStats() {
  const stats = state.sidebarStats;
  if (!stats) return;
  const isAdmin = isAdminUser();
  const agents = (isAdmin
    ? stats.agents.slice()
    : stats.agents.filter(agent => agent.id === state.me.id))
    .sort((a, b) => b.newConversations - a.newConversations || b.assigned - a.assigned);

  const own = agents[0] || {};
  const summary = isAdmin ? stats.totals : own;
  const unread = Number(summary.unread || 0);
  const open = Number(summary.open || 0);
  const slaBreaches = Number(summary.slaBreaches || 0);

  renderIncomingStat();
  $("#sidebarActive").textContent = Number(summary.assigned || 0).toLocaleString("zh-CN");
  $("#sidebarUnread").textContent = unread.toLocaleString("zh-CN");
  $("#sidebarUnread").classList.toggle("danger", unread > 0);
  $("#sidebarOpen").textContent = open.toLocaleString("zh-CN");
  $("#sidebarOpen").classList.toggle("danger", open > 0);
  $("#sidebarFirstResponse").textContent = formatMinutes(summary.avgFirstResponseMinutes);
  $("#sidebarSla").textContent = slaBreaches.toLocaleString("zh-CN");
  $("#sidebarSla").classList.toggle("danger", slaBreaches > 0);
  $("#sidebarStatsHint").textContent = isAdmin ? "全团队 · 今日（12:00 起）" : "我的 · 今日（12:00 起）";
  $("#sidebarStatsSummaryLabel").textContent = isAdmin ? "今日统计 · 全团队" : "今日统计 · 我的";

  $("#sumOpen").textContent = open.toLocaleString("zh-CN");
  $("#sumFirst").textContent = formatMinutes(summary.avgFirstResponseMinutes);
  $("#sidebarStats").classList.toggle("agent", !isAdmin);

  renderSidebarGroupRows();

  const rows = $("#sidebarAgentRows");
  rows.replaceChildren();
  for (const agent of agents) {
    const row = document.createElement("div");
    row.className = "sidebar-agent-row";
    const name = document.createElement("strong");
    name.textContent = agent.displayName;
    const value = document.createElement("span");
    value.textContent = `进人 ${agent.newConversations} · 接待 ${agent.assigned} · 未回 ${agent.open}`;
    row.append(name, value);
    rows.appendChild(row);
  }
}

function renderSidebarGroupRows() {
  const block = $("#sidebarGroupBlock");
  const rows = $("#sidebarGroupRows");
  if (!block || !rows) return;
  const groups = isAdminUser() ? state.sidebarGroupStats || [] : [];
  rows.replaceChildren();
  block.hidden = groups.length < 2;
  if (block.hidden) return;
  for (const group of groups) {
    const totals = group.totals || {};
    const row = document.createElement("div");
    row.className = "sidebar-group-row";
    const name = document.createElement("strong");
    name.textContent = group.groupName;
    const value = document.createElement("span");
    value.textContent = `进 ${Number(totals.newConversations || 0)} · 待 ${Number(totals.open || 0)} · 重复 ${Number(group.duplicates || 0)} · 首响 ${formatMinutes(totals.avgFirstResponseMinutes)}`;
    row.append(name, value);
    rows.appendChild(row);
  }
}

/* ---------- Stats ---------- */
async function openStatsModal() {
  const isAdmin = isAdminUser();
  $("#statsTitle").textContent = isAdmin ? "统计看板" : "我的数据";
  $("#statsSubtitle").textContent = isAdmin
    ? "会话、消息和客服工作量概览。"
    : "仅显示分配给我的会话和消息。";
  $("#statsWorkloadLabel").textContent = isAdmin ? "客服工作量" : "我的工作量";
  $("#statsDailyLabel").textContent = isAdmin ? "每日进人 / 有效聊天" : "我的每日进人 / 有效聊天";
  $("#statsExport").textContent = isAdmin ? "导出 CSV" : "导出我的 CSV";
  const resetBtn = $("#statsReset");
  if (resetBtn) resetBtn.hidden = !isAdmin;
  $("#statsTeamSummary").hidden = !isAdmin;
  $("#statsGroupSection").hidden = !isAdmin;
  $("#statsDuplicates").hidden = !isAdmin;
  $("#statsModal").hidden = false;
  $("#statsRange").value = String(state.statsDays || 7);
  await loadStats();
}

// 手动重置后提示"今天从几点开始算"，免得组长以为数据丢了。
function renderStatsReset(reset) {
  const hint = $("#statsResetHint");
  if (!hint) return;
  if (!reset?.resetAt) {
    hint.hidden = true;
    hint.textContent = "";
    return;
  }
  const at = new Date(reset.resetAt);
  const time = Number.isNaN(at.getTime())
    ? ""
    : at.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  const scope = reset.scope === "group" ? "本组" : "全站";
  hint.hidden = false;
  hint.textContent = `${scope}今日统计已重置：${time}${reset.byName ? ` · ${reset.byName}` : ""} 起重新计数，历史数据不受影响。`;
}

// 组长把本组今天的统计清零重来；超管是重置全站。
async function resetTodayStats(button) {
  const scopeText = isSuperAdminUser() ? "全站（所有分组）" : "本组";
  const ok = window.confirm(
    `确定把${scopeText}今天的统计清零重来吗？\n\n`
    + "只会把「今天」的计数从现在重新开始：消息和会话一条都不删，昨天的数据也不受影响。"
  );
  if (!ok) return;
  if (button) button.disabled = true;
  try {
    const data = await api("/api/stats/reset", { method: "POST", body: {} });
    renderStatsReset(data.reset);
    showToast("已重置今日统计", "success");
    if (!$("#statsModal").hidden) await loadStats();
    scheduleSidebarStats();
    if (!$("#screenBoard").hidden && typeof loadScreenBoard === "function") {
      await loadScreenBoard({ silent: true });
    }
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    if (button) button.disabled = false;
  }
}

function statsResetSuffix(reset) {
  if (!reset?.resetAt) return "";
  const at = new Date(reset.resetAt);
  const time = Number.isNaN(at.getTime())
    ? ""
    : at.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  return time ? ` · 今日统计 ${time} 起重新计数` : " · 今日统计已重置";
}

async function loadStats() {
  const days = Number($("#statsRange").value) || 7;
  try {
    const [data, team, groups] = await Promise.all([
      api(`/api/stats?days=${days}`),
      api(`/api/stats/team-daily?days=${days}`),
      isAdminUser() ? api(`/api/stats/groups?days=${days}`).catch(() => null) : Promise.resolve(null)
    ]);
    state.stats = data.stats;
    state.statsReset = data.reset || null;
    renderStatsReset(state.statsReset);
    state.teamDaily = team.stats;
    state.groupStats = groups?.groups || [];
    state.statsDays = days;
    renderStats();
    renderTeamDaily();
    void loadDuplicatePanel();
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function openAccountQr(accountId, label, handle = "") {
  const modal = $("#accountQrModal");
  if (!modal) return;
  $("#accountQrTitle").textContent = label ? `扫码添加 ${label}` : "扫码添加账号";
  const image = $("#accountQrImage");
  image.removeAttribute("src");
  image.hidden = true;
  $("#accountQrManual").hidden = true;
  $("#accountQrLink").textContent = "生成中…";
  state.accountQrUrl = "";
  state.accountQrTarget = { id: accountId, label };
  modal.hidden = false;
  const query = handle ? `?handle=${encodeURIComponent(handle)}` : "";
  try {
    const data = await api(`/api/accounts/${accountId}/add-link${query}`);
    image.src = data.qrDataUrl;
    image.hidden = false;
    $("#accountQrLink").textContent = data.url;
    state.accountQrUrl = data.url;
  } catch (error) {
    $("#accountQrLink").textContent = error.message;
    if (error?.data?.needHandle) {
      const input = $("#accountQrHandle");
      input.value = handle;
      input.placeholder = String(error.data.channel || "").startsWith("whatsapp")
        ? "输入手机号，例如 8613800000000"
        : "输入这个号在平台上的用户名，例如 alex_lee";
      $("#accountQrManual").hidden = false;
      input.focus();
    }
  }
}

async function loadViewerAccounts() {
  const tbody = $("#viewerAccountRows");
  if (!tbody) return;
  let data;
  try {
    data = await api("/api/stats/screen");
  } catch {
    return;
  }
  const rows = data.rows || [];
  tbody.replaceChildren();
  if (!rows.length) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 9;
    cell.className = "stats-empty";
    cell.textContent = data.groupName === "全站"
      ? "你的账号还没加入分组，先让管理员把你加到分组，再来看推广账号。"
      : "本组还没有挂账号，找组长把号挂到分组后再看。";
    row.appendChild(cell);
    tbody.appendChild(row);
    return;
  }
  for (const account of rows) {
    const row = document.createElement("tr");
    const nameCell = document.createElement("td");
    nameCell.className = "agent-cell";
    const name = document.createElement("button");
    name.type = "button";
    name.className = "account-link";
    name.title = "生成加号二维码";
    name.textContent = account.username || account.nickname || account.label || `#${account.id}`;
    name.addEventListener("click", () => openAccountQr(account.id, name.textContent, account.username || ""));
    const copyValue = account.promoteUrl || account.username || "";
    if (copyValue) {
      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "mini-button";
      copyBtn.textContent = "复制";
      copyBtn.title = `复制 ${copyValue}`;
      copyBtn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(copyValue);
          copyBtn.textContent = "已复制";
          setTimeout(() => { copyBtn.textContent = "复制"; }, 1500);
        } catch {
          showToast("复制失败，点账号名出二维码", "error");
        }
      });
      nameCell.appendChild(copyBtn);
    }
    const channel = document.createElement("span");
    channel.textContent = [account.channelLabel, account.groupName].filter(Boolean).join(" · ");
    nameCell.append(name, channel);

    // 落地页：客户点开先看二维码再加好友，统计员直接复制去投广告
    const landingCell = document.createElement("td");
    landingCell.className = "landing-cell";
    if (account.landingUrl) {
      const short = account.landingUrl.replace(/^https?:\/\//, "");
      const link = document.createElement("span");
      link.className = "landing-short";
      link.textContent = short;
      link.title = account.landingUrl;
      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "mini-button";
      copyBtn.textContent = "复制";
      copyBtn.title = `复制 ${account.landingUrl}`;
      copyBtn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(account.landingUrl);
          copyBtn.textContent = "已复制";
          setTimeout(() => { copyBtn.textContent = "复制"; }, 1500);
        } catch {
          showToast("复制失败，请手动选中复制", "error");
        }
      });
      landingCell.append(copyBtn, link);
      if (!account.online) {
        landingCell.classList.add("is-idle");
        landingCell.title = "这个号还没上号，客户点开也加不上";
      }
    } else {
      landingCell.textContent = "—";
      landingCell.title = "这个号还没拿到可用的用户名";
    }
    row.appendChild(nameCell);
    row.appendChild(landingCell);

    const statusCell = document.createElement("td");
    statusCell.textContent = account.online
      ? (account.idle7d ? "在线（7 天没进人）" : "在线")
      : (account.loginRequired ? "待登录" : "离线");

    const values = [
      account.nickname || account.label || "—",
      account.groupName || "—",
      account.leadsToday,
      account.duplicateToday,
      account.leadsTotal,
      account.duplicateTotal
    ];
    for (const value of values) {
      const cell = document.createElement("td");
      cell.textContent = typeof value === "string" ? value : Number(value || 0).toLocaleString("zh-CN");
      row.appendChild(cell);
    }
    row.appendChild(statusCell);
    tbody.appendChild(row);
  }
}

async function loadViewerStats() {
  const days = Number($("#viewerRange").value) || 1;
  try {
    const [data, team] = await Promise.all([
      api(`/api/stats?days=${days}`),
      api(`/api/stats/team-daily?days=${days}`)
    ]);
    state.stats = data.stats;
    state.statsReset = data.reset || null;
    state.teamDaily = team.stats;
    state.viewerDays = days;
    renderStats();
    renderTeamDaily();
    void loadDuplicatePanel();
    void loadViewerAccounts();
    const resetSuffix = statsResetSuffix(state.statsReset);
    $("#viewerSubtitle").textContent = (days === 1
      ? "只读统计账号 · 今日数据 · 不显示客户会话内容。"
      : `只读统计账号 · 最近 ${days} 天 · 不显示客户会话内容。`) + resetSuffix;
    $("#viewerRangeHint").textContent = rangeLabel(days);
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function loadDuplicatePanel() {
  let data;
  try {
    data = await api("/api/duplicates");
  } catch {
    return;
  }
  const total = Number(data.total || 0);
  const conversationCount = Number(data.conversationCount || 0);
  const hint = total
    ? `共 ${total} 个客户、${conversationCount} 条会话 · 同一客户在本组多个号上出现`
    : "暂时没有重复客户 · 同一客户在本组多个号上出现时会自动列在这里";

  for (const [panelId, hintId, listId] of [
    ["#statsDuplicatePanel", "#statsDuplicateHint", "#statsDuplicateList"],
    ["#viewerDuplicatePanel", "#viewerDuplicateHint", "#viewerDuplicateList"]
  ]) {
    const panel = $(panelId);
    const list = $(listId);
    if (!panel || !list) continue;
    panel.hidden = false;
    const hintEl = $(hintId);
    if (hintEl) hintEl.textContent = hint;
    list.replaceChildren();

    if (!total) {
      const empty = document.createElement("p");
      empty.className = "admin-empty";
      empty.textContent = "暂时没有重复客户。";
      list.appendChild(empty);
      continue;
    }

    for (const entry of data.duplicates) {
      const card = document.createElement("div");
      card.className = "duplicate-card";

      const head = document.createElement("div");
      head.className = "duplicate-card-head";
      const name = document.createElement("strong");
      name.textContent = entry.name || entry.remoteId || "未知客户";
      head.appendChild(name);
      if (entry.username) {
        const username = document.createElement("span");
        username.className = "duplicate-username";
        username.textContent = "@" + entry.username;
        head.appendChild(username);
      }
      const badge = document.createElement("span");
      badge.className = "duplicate-chip";
      badge.textContent = `重复 ×${entry.accountCount}`;
      head.appendChild(badge);
      card.appendChild(head);

      const lines = document.createElement("div");
      lines.className = "duplicate-card-accounts";
      for (const account of entry.accounts) {
        const line = document.createElement("span");
        line.className = "duplicate-account";
        line.textContent = `${account.label} · ${statusLabel(account.status)} · ${conversationTime(account.lastMessageAt)}`;
        lines.appendChild(line);
      }
      card.appendChild(lines);
      list.appendChild(card);
    }
  }
}

function rangeLabel(days) {
  return Number(days) === 1 ? "今日" : `最近 ${days} 天`;
}

function formatMinutes(value) {
  if (value === null || value === undefined || value === "") return "—";
  const minutes = Number(value);
  if (!Number.isFinite(minutes)) return "—";
  if (minutes < 60) return `${minutes < 10 ? minutes.toFixed(1) : Math.round(minutes)} 分钟`;
  return `${(minutes / 60).toFixed(1)} 小时`;
}

function exportStatsCsv() {
  const days = state.stats?.rangeDays || state.viewerDays || 7;
  window.location.assign(`/api/stats/export.csv?days=${encodeURIComponent(days)}`);
}

function renderStats() {
  const stats = state.stats;
  if (!stats) return;
  const totals = stats.totals;

  const isAdmin = isAdminUser();
  const cards = [
    ["区间进人", totals.newConversations, rangeLabel(stats.rangeDays)],
    ["新分配", totals.newAssigned, "管理员分配"],
    ["当前接待", totals.assigned, "已分配会话"],
    ["未读消息", totals.unread, "客户未读"],
    ["收到消息", totals.messagesIn, "客户发来"],
    ["发出消息", totals.messagesOut, "客服回复"],
    ["未回", totals.open, "需要跟进"],
    ["未分配", totals.unassigned, "等待分配"],
    ["平均首响", formatMinutes(totals.avgFirstResponseMinutes), `SLA ${totals.slaTargetMinutes || 15} 分钟`],
    ["平均解决", formatMinutes(totals.avgResolutionMinutes), "已关闭会话"],
    ["SLA 超时", totals.slaBreaches, "需要优先处理"],
    ["SLA 达标率", `${totals.slaComplianceRate ?? 100}%`, "区间内新分配会话"],
    ["未回复会话", totals.unanswered, "最后一条是客户消息"]
  ].filter(([label]) => isAdmin || label !== "未分配");

  for (const cardBox of [$("#statsCards"), $("#viewerCards")]) {
    if (!cardBox) continue;
    cardBox.replaceChildren();
    cards.forEach(([label, value, hint], index) => {
      const item = document.createElement("div");
      item.className = "stats-card-item" + (index < 4 ? " primary" : "");
      const name = document.createElement("span");
      name.textContent = label;
      const number = document.createElement("strong");
      number.textContent = typeof value === "string" ? value : Number(value || 0).toLocaleString("zh-CN");
      const note = document.createElement("small");
      note.textContent = hint;
      item.append(name, number, note);
      cardBox.appendChild(item);
    });
  }

  const groupBody = $("#statsGroupRows");
  if (groupBody) {
    groupBody.replaceChildren();
    const groups = isAdmin ? state.groupStats || [] : [];
    if (!groups.length) {
      const row = document.createElement("tr");
      const cell = document.createElement("td");
      cell.colSpan = 10;
      cell.className = "stats-empty";
      cell.textContent = "还没有分组";
      row.appendChild(cell);
      groupBody.appendChild(row);
    }
    for (const group of groups) {
      const totals = group.totals || {};
      const row = document.createElement("tr");
      const nameCell = document.createElement("td");
      nameCell.className = "agent-cell";
      const name = document.createElement("strong");
      name.textContent = group.groupName;
      nameCell.appendChild(name);
      row.appendChild(nameCell);
      const values = [
        totals.newConversations,
        totals.newAssigned,
        totals.assigned,
        totals.open,
        totals.unread,
        group.duplicates || 0,
        totals.messagesIn,
        formatMinutes(totals.avgFirstResponseMinutes),
        totals.slaBreaches
      ];
      for (const value of values) {
        const cell = document.createElement("td");
        cell.textContent = typeof value === "string" ? value : Number(value || 0).toLocaleString("zh-CN");
        row.appendChild(cell);
      }
      groupBody.appendChild(row);
    }
  }

  const chart = $("#statsChart");
  if (chart) {
    chart.replaceChildren();
    const max = Math.max(
      1,
      ...stats.daily.flatMap(day => [Number(day.inbound || 0), Number(day.outbound || 0)])
    );
    for (const day of stats.daily) {
      const column = document.createElement("div");
      column.className = "chart-day";
      column.title = `${day.date}：收到 ${day.inbound}，发出 ${day.outbound}，新会话 ${day.newConversations}`;

      const bars = document.createElement("div");
      bars.className = "chart-bars";
      for (const [kind, value] of [["in", day.inbound], ["out", day.outbound]]) {
        const bar = document.createElement("i");
        bar.className = `chart-bar ${kind}`;
        bar.style.height = `${Math.max(2, Math.round((Number(value || 0) / max) * 100))}%`;
        bars.appendChild(bar);
      }

      const label = document.createElement("span");
      label.className = "chart-label";
      label.textContent = day.date.slice(5).replace("-", "/");
      column.append(bars, label);
      chart.appendChild(column);
    }
  }

  for (const tbody of [$("#statsAgentRows"), $("#viewerAgentRows")]) {
    if (!tbody) continue;
    tbody.replaceChildren();
    if (!stats.agents.length) {
      const row = document.createElement("tr");
      const cell = document.createElement("td");
      cell.colSpan = 12;
      cell.className = "stats-empty";
      cell.textContent = "暂无客服数据";
      row.appendChild(cell);
      tbody.appendChild(row);
      continue;
    }
    for (const agent of stats.agents) {
      const row = document.createElement("tr");
      const nameCell = document.createElement("td");
      nameCell.className = "agent-cell";
      const name = document.createElement("strong");
      name.textContent = agent.displayName;
      const username = document.createElement("span");
      username.textContent = "@" + agent.username + " · " + roleLabel(agent.role);
      nameCell.append(name, username);

      const values = [
        agent.newConversations,
        agent.newAssigned,
        agent.assigned,
        agent.open,
        agent.pending,
        agent.closed,
        agent.unread,
        agent.outbound,
        formatMinutes(agent.avgFirstResponseMinutes),
        formatMinutes(agent.avgResolutionMinutes),
        agent.slaBreaches
      ];
      row.appendChild(nameCell);
      for (const value of values) {
        const cell = document.createElement("td");
        cell.textContent = typeof value === "string" ? value : Number(value || 0).toLocaleString("zh-CN");
        row.appendChild(cell);
      }
      tbody.appendChild(row);
    }
  }
}

function renderTeamSummary(data) {
  for (const container of [$("#statsTeamSummary"), $("#viewerTeamSummary")]) {
    if (!container) continue;
    container.replaceChildren();
    const team = data.team;
    if (!team) continue;
    const cards = [
      ["团队进人", team.totalNewContacts, "区间内去重联系人"],
      ["活跃联系人", team.totalContacts, "进人 + 有效去重"],
      ["有效聊天", team.totalEffectiveContacts, "客户主动发过消息"],
      ["重复联系人", team.duplicateContacts, `重复率 ${team.duplicateRate}%`],
      ["有效聊天占比", `${team.effectiveRate}%`, "有效 / 活跃联系人"],
      ["活跃员工", `${team.activeEmployees}/${team.totalEmployees}`, `零接待 ${team.zeroContactEmployees}`],
      ["人均进人", team.avgNewPerEmployee, "团队平均值"],
      ["人均有效", team.avgEffectivePerEmployee, "团队平均值"],
      ["收到 / 发出", `${team.inbound} / ${team.outbound}`, "区间消息量"]
    ];
    for (const [label, value, noteText] of cards) {
      const item = document.createElement("div");
      item.className = "stats-card-item";
      const name = document.createElement("span");
      name.textContent = label;
      const number = document.createElement("strong");
      number.textContent = typeof value === "string" ? value : Number(value || 0).toLocaleString("zh-CN");
      const note = document.createElement("small");
      note.textContent = noteText;
      item.append(name, number, note);
      container.appendChild(item);
    }
  }
}

function renderTeamDaily() {
  const data = state.teamDaily;
  if (!data) return;
  const hint = $("#teamDailyHint");
  if (hint) hint.textContent = state.me.role === "agent" ? "仅统计我的会话" : (data.definition || "");
  renderTeamSummary(data);

  for (const [tableId, duplicateId] of [
    ["#statsTeamDaily", "#statsDuplicates"],
    ["#viewerTeamDaily", "#viewerDuplicates"]
  ]) {
    const wrap = $(tableId);
    const duplicateBox = $(duplicateId);
    if (!wrap) continue;
    wrap.replaceChildren();
    if (!data.users?.length || !data.daily?.length) {
      const empty = document.createElement("p");
      empty.className = "admin-empty";
      empty.textContent = "暂无员工统计数据";
      wrap.appendChild(empty);
      if (duplicateBox) duplicateBox.replaceChildren();
      continue;
    }

    const table = document.createElement("table");
    const thead = document.createElement("thead");
    const headRow = document.createElement("tr");
    const dateHead = document.createElement("th");
    dateHead.textContent = "日期";
    headRow.appendChild(dateHead);
    for (const user of data.users) {
      const th = document.createElement("th");
      th.textContent = user.displayName;
      th.title = "进人 / 有效 / 重复";
      headRow.appendChild(th);
    }
    thead.appendChild(headRow);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    for (const day of data.daily) {
      const row = document.createElement("tr");
      const dateCell = document.createElement("td");
      dateCell.className = "team-day";
      dateCell.textContent = day.date.slice(5).replace("-", "/");
      if (day.team) {
        const teamLine = document.createElement("small");
        const teamPrefix = state.me.role === "agent" ? "我" : "团队";
        teamLine.textContent = `${teamPrefix} 进${day.team.newContacts} · 有效${day.team.effectiveContacts} · 重复${day.team.duplicateContacts}`;
        dateCell.appendChild(teamLine);
      }
      row.appendChild(dateCell);
      for (const employee of day.employees) {
        const cell = document.createElement("td");
        const values = [
          ["进 " + employee.newContacts, employee.newContacts > 0],
          ["有效 " + employee.effectiveContacts, employee.effectiveContacts > 0],
          ["重 " + employee.duplicateContacts, employee.duplicateContacts > 0]
        ];
        for (const [text, active] of values) {
          const span = document.createElement("span");
          span.className = "team-count" +
            (active ? "" : " team-zero") +
            (text.startsWith("重 ") && active ? " dup" : "");
          span.textContent = text;
          cell.appendChild(span);
          cell.appendChild(document.createTextNode(" "));
        }
        row.appendChild(cell);
      }
      tbody.appendChild(row);
    }
    table.appendChild(tbody);
    wrap.appendChild(table);

    if (duplicateBox) {
      duplicateBox.replaceChildren();
      if (data.duplicates?.length) {
        for (const duplicate of data.duplicates) {
          const item = document.createElement("div");
          item.className = "duplicate-item";
          const name = document.createElement("strong");
          name.textContent = duplicate.contact;
          item.appendChild(name);
          const duplicateDays = duplicate.duplicateDays?.length || 0;
          item.appendChild(document.createTextNode(
            ` 同时出现在 ${duplicate.employeeNames.join("、")} 名下，涉及 ${duplicate.days.length} 天` +
            (duplicateDays ? `，其中 ${duplicateDays} 天同日重复` : "（跨天重复）")
          ));
          duplicateBox.appendChild(item);
        }
      } else {
        const none = document.createElement("p");
        none.className = "admin-empty";
        none.textContent = "没有发现跨员工重复联系人。";
        duplicateBox.appendChild(none);
      }
    }
  }
}

/* ---------- 跟进提醒 ---------- */
const FOLLOW_UP_SEEN_KEY = "ailis.followUpSeen";

function pad2(value) {
  return String(value).padStart(2, "0");
}

function toLocalInputValue(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function followUpShort(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const time = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  const today = new Date();
  const dayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const diffDays = Math.round((new Date(date.getFullYear(), date.getMonth(), date.getDate()) - dayStart) / 86400000);
  if (diffDays === 0) return `今天 ${time}`;
  if (diffDays === 1) return `明天 ${time}`;
  if (diffDays === -1) return `昨天 ${time}`;
  return `${date.getMonth() + 1}/${date.getDate()} ${time}`;
}

function renderFollowUpBlock(conversation) {
  const at = $("#followUpAt");
  const note = $("#followUpNote");
  const status = $("#followUpStatus");
  if (!at || !note || !status) return;
  if (document.activeElement !== at) at.value = conversation.followUpAt ? toLocalInputValue(conversation.followUpAt) : "";
  if (document.activeElement !== note) note.value = conversation.followUpNote || "";
  const due = conversationFollowUpDue(conversation);
  status.classList.toggle("due", due);
  status.textContent = conversation.followUpAt
    ? `${due ? "已到点：" : "已设置："}${followUpShort(conversation.followUpAt)}${conversation.followUpNote ? ` · ${conversation.followUpNote}` : ""}`
    : "还没设置跟进提醒";
}

async function saveFollowUp(value) {
  if (!state.active) return;
  try {
    const data = await api(`/api/conversations/${state.active.id}`, {
      method: "PATCH",
      body: { followUpAt: value, followUpNote: $("#followUpNote")?.value || "" }
    });
    state.active = data.conversation;
    const index = state.conversations.findIndex(item => item.id === data.conversation.id);
    if (index >= 0) state.conversations[index] = { ...state.conversations[index], ...data.conversation };
    renderFollowUpBlock(state.active);
    renderConversationList();
    showToast(value ? "已设置跟进提醒" : "已清除跟进提醒", "success");
  } catch (error) {
    showToast(error.message, "error");
  }
}

function followUpPresetValue(preset) {
  const now = new Date();
  if (preset === "2h") return new Date(now.getTime() + 2 * 3600 * 1000);
  if (preset === "tomorrow") {
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 10, 0, 0, 0);
    return tomorrow;
  }
  return new Date(now.getTime() + 3 * 24 * 3600 * 1000);
}

// 到点的跟进在本地弹一次，同一个提醒只提醒一次
function checkFollowUpDue() {
  const due = (state.conversations || []).filter(conversationFollowUpDue);
  if (!due.length) return;
  let seen = {};
  try {
    seen = JSON.parse(localStorage.getItem(FOLLOW_UP_SEEN_KEY) || "{}");
  } catch {
    seen = {};
  }
  const fresh = due.filter(item => seen[item.id] !== item.followUpAt);
  if (!fresh.length) return;
  for (const item of fresh) seen[item.id] = item.followUpAt;
  try {
    localStorage.setItem(FOLLOW_UP_SEEN_KEY, JSON.stringify(seen));
  } catch {}
  playNotificationSound();
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  for (const item of fresh.slice(0, 3)) {
    new Notification(`该跟进了：${item.title || "客户"}`, {
      body: item.followUpNote || "你设置的跟进提醒到点了",
      tag: `followup-${item.id}`,
      icon: "/agent-icon.png"
    });
  }
}

/* ---------- Customer profile ---------- */
function renderCustomerPanel() {
  const conversation = state.active;
  if (!conversation) return;

  if (!state.customerDirty) {
    state.customerTags = Array.isArray(conversation.tags) ? [...conversation.tags] : [];
    const notes = $("#customerNotes");
    if (notes && document.activeElement !== notes) notes.value = conversation.notes || "";
    const hint = $("#customerDirtyHint");
    if (hint) hint.textContent = "标签和备注仅团队可见";
  }

  renderFollowUpBlock(conversation);
  renderTagList();
  loadRelatedConversations(conversation.id);
}

/* ---------- 同一客户：别的号 / 别的渠道上的会话 ---------- */
async function loadRelatedConversations(conversationId) {
  const list = $("#relatedList");
  if (!list) return;
  if (state.relatedFor !== conversationId) {
    state.relatedFor = conversationId;
    state.related = { auto: [], linked: [] };
    list.replaceChildren();
  }
  try {
    const data = await api(`/api/conversations/${conversationId}/related`);
    if (state.active?.id !== conversationId) return;
    state.related = { auto: data.auto || [], linked: data.linked || [] };
    renderRelatedConversations();
  } catch {
    state.related = { auto: [], linked: [] };
    renderRelatedConversations();
  }
}

function relatedEntryLabel(item) {
  const name = item.title || item.username || `会话 ${item.id}`;
  const account = item.accountLabel ? ` · ${item.accountLabel}` : "";
  const when = item.lastMessageAt ? ` · ${conversationTime(item.lastMessageAt)}` : "";
  return `${name}${account}${when}`;
}

function renderRelatedConversations() {
  const list = $("#relatedList");
  if (!list || !state.active) return;
  const items = [
    ...state.related.auto.map(item => ({ ...item, manual: false })),
    ...state.related.linked.map(item => ({ ...item, manual: true }))
  ];
  list.replaceChildren();
  if (!items.length) {
    const empty = document.createElement("li");
    empty.className = "related-empty";
    empty.textContent = "暂时只有这一个会话";
    list.appendChild(empty);
  }
  for (const item of items) {
    const row = document.createElement("li");
    const channel = document.createElement("span");
    channel.className = "related-channel";
    channel.textContent = item.channel === "whatsapp" ? "WhatsApp" : item.channel === "facebook" ? "Facebook" : "Telegram";
    const name = document.createElement("span");
    name.className = "related-name";
    name.textContent = relatedEntryLabel(item);
    name.title = name.textContent;
    const actions = document.createElement("span");
    actions.className = "related-actions";
    const open = document.createElement("button");
    open.type = "button";
    open.className = "ghost";
    open.textContent = "打开";
    open.addEventListener("click", () => selectConversation(item.id));
    actions.appendChild(open);
    if (item.manual) {
      const unlink = document.createElement("button");
      unlink.type = "button";
      unlink.className = "ghost";
      unlink.textContent = "取消关联";
      unlink.addEventListener("click", () => unlinkConversation(item.id));
      actions.appendChild(unlink);
    }
    row.append(channel, name, actions);
    list.appendChild(row);
  }
  renderRelatedPicker(items);
}

function renderRelatedPicker(items) {
  const select = $("#relatedTarget");
  if (!select) return;
  const taken = new Set([state.active?.id, ...items.map(item => item.id)]);
  const options = (state.conversations || [])
    .filter(conversation => !taken.has(conversation.id))
    .slice(0, 60);
  select.replaceChildren();
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = options.length ? "选择要关联的会话…" : "没有可关联的会话";
  select.appendChild(placeholder);
  for (const conversation of options) {
    const option = document.createElement("option");
    option.value = String(conversation.id);
    const name = conversation.title || conversation.username || `会话 ${conversation.id}`;
    const account = conversation.accountLabel ? ` · ${conversation.accountLabel}` : "";
    option.textContent = `${name}${account}`;
    select.appendChild(option);
  }
}

async function linkConversation() {
  const select = $("#relatedTarget");
  const targetId = Number(select?.value);
  if (!state.active || !targetId) {
    showToast("先选一个会话", "error");
    return;
  }
  try {
    await api(`/api/conversations/${state.active.id}/links`, { method: "POST", body: { targetId } });
    showToast("已关联，以后在这个客户档案里都能看到", "success");
    await loadRelatedConversations(state.active.id);
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function unlinkConversation(targetId) {
  if (!state.active) return;
  try {
    await api(`/api/conversations/${state.active.id}/links/${targetId}`, { method: "DELETE" });
    await loadRelatedConversations(state.active.id);
  } catch (error) {
    showToast(error.message, "error");
  }
}

function renderTagList() {
  const list = $("#tagList");
  if (!list) return;
  list.replaceChildren();

  if (!state.customerTags.length) {
    const empty = document.createElement("span");
    empty.className = "tag-empty";
    empty.textContent = "还没有标签";
    list.appendChild(empty);
    return;
  }

  for (const tag of state.customerTags) {
    const chip = document.createElement("span");
    chip.className = "tag-chip";
    chip.append(document.createTextNode(tag));

    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "×";
    remove.setAttribute("aria-label", `移除标签 ${tag}`);
    remove.addEventListener("click", () => removeCustomerTag(tag));
    chip.appendChild(remove);
    list.appendChild(chip);
  }
}

function markCustomerDirty() {
  state.customerDirty = true;
  const hint = $("#customerDirtyHint");
  if (hint) hint.textContent = "有未保存的修改";
}

function addCustomerTag(raw) {
  const tag = String(raw || "").trim();
  if (!tag) return;
  if (tag.length > 20) return showToast("标签最多 20 个字符", "error");
  if (state.customerTags.length >= 8) return showToast("最多添加 8 个标签", "error");
  if (state.customerTags.includes(tag)) return showToast("这个标签已经存在", "error");

  state.customerTags.push(tag);
  markCustomerDirty();
  renderTagList();
  $("#tagInput").value = "";
}

function removeCustomerTag(tag) {
  state.customerTags = state.customerTags.filter(item => item !== tag);
  markCustomerDirty();
  renderTagList();
}

async function saveCustomerProfile() {
  if (!state.active) return;
  const button = $("#saveCustomerBtn");
  button.disabled = true;
  button.textContent = "保存中…";

  try {
    const data = await api(`/api/conversations/${state.active.id}`, {
      method: "PATCH",
      body: {
        tags: state.customerTags,
        notes: $("#customerNotes").value
      }
    });
    state.active = data.conversation;
    upsertConversation(data.conversation);
    state.customerDirty = false;
    renderChatHeader();
    renderConversationList();
    showToast("客户资料已保存", "success");
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    button.disabled = false;
    button.textContent = "保存资料";
  }
}

/* ---------- 内部备注（客户看不到） ---------- */
function commentsPanelOpen() {
  return state.commentsOpen === true;
}

async function toggleCommentsPanel() {
  const panel = $("#commentsPanel");
  if (!panel) return;
  state.commentsOpen = !commentsPanelOpen();
  panel.hidden = !state.commentsOpen;
  if (state.commentsOpen) await loadComments();
}

async function loadComments() {
  if (!state.active) return;
  try {
    const data = await api(`/api/conversations/${state.active.id}/comments`);
    state.comments = data.items || [];
    renderComments();
  } catch (error) {
    showToast(error.message, "error");
  }
}

function commentBodyNode(body) {
  const wrap = document.createElement("div");
  wrap.className = "comment-body";
  const text = String(body || "");
  // 把 @某人 高亮出来，方便一眼看到在叫谁
  const pattern = /(@[^\s@,，。:：;；!！?？、]{1,20})/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > last) wrap.appendChild(document.createTextNode(text.slice(last, match.index)));
    const span = document.createElement("span");
    span.className = "mention";
    span.textContent = match[0];
    wrap.appendChild(span);
    last = match.index + match[0].length;
  }
  if (last < text.length) wrap.appendChild(document.createTextNode(text.slice(last)));
  return wrap;
}

function renderComments() {
  const list = $("#commentsList");
  const count = $("#commentsCount");
  if (count) count.textContent = state.comments.length;
  if (!list) return;
  list.replaceChildren();
  if (!state.comments.length) {
    const empty = document.createElement("div");
    empty.className = "muted-hint";
    empty.textContent = "还没有内部备注。报价底线、客户脾气这些写在对话里，客户看不到。";
    list.appendChild(empty);
    return;
  }
  for (const comment of state.comments) {
    const item = document.createElement("div");
    item.className = "comment-item" + (comment.userId === state.me?.id ? " mine" : "");
    const meta = document.createElement("div");
    meta.className = "comment-meta";
    const who = document.createElement("strong");
    who.textContent = comment.userName || "同事";
    const when = document.createElement("span");
    when.textContent = formatDateTime(comment.createdAt);
    meta.append(who, when);
    item.append(meta, commentBodyNode(comment.body));
    list.appendChild(item);
  }
  list.scrollTop = list.scrollHeight;
}

function mentionCandidates(query) {
  const q = String(query || "").toLowerCase();
  const me = state.me?.id;
  return (state.users || [])
    .filter(user => user.id !== me && user.active !== false)
    .filter(user => !q
      || String(user.displayName || "").toLowerCase().includes(q)
      || String(user.username || "").toLowerCase().includes(q))
    .slice(0, 6);
}

function hideMentionPicker() {
  const picker = $("#mentionPicker");
  if (picker) picker.hidden = true;
  state.mentionQuery = null;
}

function renderMentionPicker() {
  const input = $("#commentInput");
  const picker = $("#mentionPicker");
  if (!input || !picker) return;
  const caret = input.selectionStart ?? input.value.length;
  const before = input.value.slice(0, caret);
  const match = before.match(/@([^\s@]{0,12})$/);
  if (!match) {
    hideMentionPicker();
    return;
  }
  const candidates = mentionCandidates(match[1]);
  state.mentionQuery = { start: caret - match[1].length - 1, query: match[1] };
  picker.replaceChildren();
  if (!candidates.length) {
    hideMentionPicker();
    return;
  }
  if (state.mentionIndex >= candidates.length) state.mentionIndex = 0;
  candidates.forEach((user, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = user.displayName || user.username;
    if (index === state.mentionIndex) button.style.background = "var(--ui-accent-soft)";
    button.addEventListener("mousedown", event => {
      event.preventDefault();
      insertMention(user);
    });
    picker.appendChild(button);
  });
  picker.hidden = false;
}

function insertMention(user) {
  const input = $("#commentInput");
  const token = state.mentionQuery;
  if (!input || !token) return;
  const name = user.displayName || user.username;
  const text = `@${name} `;
  input.value = input.value.slice(0, token.start) + text + input.value.slice(token.start + 1 + token.query.length);
  const caret = token.start + text.length;
  input.setSelectionRange(caret, caret);
  hideMentionPicker();
  input.focus();
}

async function submitComment(event) {
  event.preventDefault();
  if (!state.active) return;
  const input = $("#commentInput");
  const body = input.value.trim();
  if (!body) return;
  const button = event.target.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const data = await api(`/api/conversations/${state.active.id}/comments`, {
      method: "POST",
      body: { body }
    });
    state.comments.push(data.comment);
    input.value = "";
    hideMentionPicker();
    renderComments();
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    button.disabled = false;
  }
}

/* ---------- 素材库 ---------- */
async function openAssetsModal() {
  if (!state.active) {
    showToast("先选择一个会话", "error");
    return;
  }
  $("#assetsModal").hidden = false;
  await loadAssets();
}

async function loadAssets() {
  const grid = $("#assetsGrid");
  if (!grid) return;
  try {
    const data = await api("/api/assets");
    state.assets = data.items || [];
  } catch (error) {
    showToast(error.message, "error");
    return;
  }
  renderAssets();
}

function assetIcon(mime) {
  if (String(mime).startsWith("image/")) return "";
  if (mime === "application/pdf") return "📄";
  if (String(mime).includes("word")) return "📝";
  if (String(mime).includes("sheet") || String(mime).includes("excel")) return "📊";
  if (String(mime).includes("zip")) return "🗜️";
  if (String(mime).startsWith("video/")) return "🎬";
  return "📎";
}

function renderAssets() {
  const grid = $("#assetsGrid");
  if (!grid) return;
  grid.replaceChildren();
  if (!state.assets.length) {
    const empty = document.createElement("div");
    empty.className = "canned-empty";
    empty.textContent = "还没有素材。点「上传素材」把报价单、产品图存进来。";
    grid.appendChild(empty);
    return;
  }
  for (const asset of state.assets) {
    const item = document.createElement("div");
    item.className = "asset-item";
    item.title = `${asset.name} · ${formatBytes(asset.size)}`;
    const thumb = document.createElement("div");
    thumb.className = "asset-thumb";
    if (String(asset.mime).startsWith("image/")) {
      const img = document.createElement("img");
      img.src = asset.url;
      img.alt = asset.name;
      img.loading = "lazy";
      thumb.appendChild(img);
    } else {
      thumb.textContent = assetIcon(asset.mime);
    }
    const name = document.createElement("div");
    name.className = "asset-name";
    name.textContent = asset.name;
    item.append(thumb, name);
    item.addEventListener("click", () => sendAsset(asset));

    const canDelete = isAdminUser() || asset.uploadedBy === state.me.id;
    if (canDelete) {
      const del = document.createElement("button");
      del.type = "button";
      del.className = "asset-del";
      del.textContent = "×";
      del.title = "删除素材";
      del.addEventListener("click", async event => {
        event.stopPropagation();
        if (!window.confirm(`删除素材「${asset.name}」？`)) return;
        try {
          await api(`/api/assets/${asset.id}`, { method: "DELETE" });
          state.assets = state.assets.filter(row => row.id !== asset.id);
          renderAssets();
        } catch (error) {
          showToast(error.message, "error");
        }
      });
      item.appendChild(del);
    }
    grid.appendChild(item);
  }
}

async function sendAsset(asset) {
  try {
    const response = await fetch(asset.url, { credentials: "same-origin" });
    if (!response.ok) throw new Error("素材下载失败");
    const blob = await response.blob();
    $("#assetsModal").hidden = true;
    await uploadAttachment(new File([blob], asset.name, { type: asset.mime || blob.type }));
  } catch (error) {
    showToast(error.message || "素材发送失败", "error");
  }
}

async function uploadAssetFile(file) {
  if (!file) return;
  if (file.size > 12 * 1024 * 1024) {
    showToast("素材不能超过 12MB", "error");
    return;
  }
  const hint = $("#assetsHint");
  if (hint) hint.textContent = "上传中…";
  try {
    const response = await fetch(`/api/assets?name=${encodeURIComponent(file.name)}`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": file.type || "application/octet-stream" },
      body: file
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "上传失败");
    await loadAssets();
    showToast("素材已上传", "success");
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    if (hint) hint.textContent = "支持图片、PDF、Word、Excel、txt、zip、mp4，单个不超过 12MB";
  }
}

/* ---------- Canned replies ---------- */
const CANNED_VARIABLE_HELP = "{客户名} {账号} {客服} {日期}";

// 插入话术前把变量换成当前会话的真实信息
function applyCannedVariables(text, conversation = state.active) {
  const customer = conversation?.title || "亲";
  const account = conversation?.accountLabel || conversation?.accountName || "";
  const agent = state.me?.displayName || state.me?.username || "";
  const today = new Date();
  const date = `${today.getFullYear()}-${pad2(today.getMonth() + 1)}-${pad2(today.getDate())}`;
  return String(text || "")
    .replace(/\{客户名\}/g, customer)
    .replace(/\{账号\}/g, account)
    .replace(/\{客服\}/g, agent)
    .replace(/\{日期\}/g, date);
}

function cannedCategories() {
  const seen = new Set();
  for (const reply of state.cannedReplies) {
    if (reply.category) seen.add(reply.category);
  }
  return [...seen].sort((a, b) => a.localeCompare(b, "zh-CN"));
}

function renderCannedCategoryFilter() {
  const box = $("#cannedCategoryFilter");
  if (!box) return;
  const categories = cannedCategories();
  box.replaceChildren();
  if (!categories.length) return;
  const current = state.cannedCategory || "all";
  const make = (value, label) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.className = value === current ? "active" : "";
    button.addEventListener("click", () => {
      state.cannedCategory = value;
      renderCannedReplies();
    });
    return button;
  };
  box.append(make("all", "全部"), ...categories.map(name => make(name, name)));
}

/* ---------- 输入框里打 / 直接挑快捷回复 ---------- */
function slashQuery(input) {
  const caret = input.selectionStart ?? input.value.length;
  const before = input.value.slice(0, caret);
  const match = before.match(/(?:^|\n)\/([^\n]{0,20})$/);
  return match ? { query: match[1], start: caret - match[1].length - 1 } : null;
}

function slashMatches(query) {
  const q = query.trim().toLowerCase();
  return state.cannedReplies
    // 只发图的快捷回复没有文字可插，走「快捷回复 → 发图」
    .filter(reply => String(reply.content || "").trim())
    .filter(reply => !q
      || String(reply.title || "").toLowerCase().includes(q)
      || String(reply.category || "").toLowerCase().includes(q)
      || String(reply.content || "").toLowerCase().includes(q))
    .slice(0, 8);
}

function hideSlashPicker() {
  const picker = $("#slashPicker");
  if (picker) picker.hidden = true;
  state.slashIndex = 0;
  state.slashToken = null;
}

function renderSlashPicker() {
  const input = $("#messageInput");
  const picker = $("#slashPicker");
  if (!input || !picker) return;
  const found = slashQuery(input);
  if (!found) {
    hideSlashPicker();
    return;
  }
  const matches = slashMatches(found.query);
  state.slashToken = found;
  picker.replaceChildren();
  if (state.cannedOwnerId) {
    // 切到别人列表时标一句，免得把别人的话术当成自己的发出去
    const scope = document.createElement("div");
    scope.className = "slash-picker-scope";
    scope.textContent = `${state.cannedOwnerName || "这位客服"} 的快捷回复`;
    picker.appendChild(scope);
  }
  if (!matches.length) {
    const empty = document.createElement("div");
    empty.className = "slash-picker-empty";
    empty.textContent = "没有匹配的快捷回复，回车照常发送";
    picker.appendChild(empty);
    picker.hidden = false;
    return;
  }
  if (state.slashIndex >= matches.length) state.slashIndex = 0;
  matches.forEach((reply, index) => {
    const item = document.createElement("div");
    item.className = "slash-picker-item" + (index === state.slashIndex ? " active" : "");
    const title = document.createElement("strong");
    title.textContent = reply.title;
    const preview = document.createElement("span");
    preview.textContent = (reply.category ? `[${reply.category}] ` : "") + reply.content.replace(/\s+/g, " ").slice(0, 60);
    item.append(title, preview);
    item.addEventListener("mousedown", event => {
      event.preventDefault();
      insertSlashReply(reply);
    });
    picker.appendChild(item);
  });
  picker.hidden = false;
}

function insertSlashReply(reply) {
  const input = $("#messageInput");
  const token = state.slashToken;
  if (!input || !token) return;
  const text = applyCannedVariables(reply.content);
  input.value = input.value.slice(0, token.start) + text + input.value.slice(token.start + 1 + token.query.length);
  const caret = token.start + text.length;
  input.setSelectionRange(caret, caret);
  hideSlashPicker();
  updateCharCount();
  autoResize(input);
  scheduleDraftSave();
  input.focus();
}

async function openCannedModal() {
  $("#cannedModal").hidden = false;
  resetCannedForm();
  await loadAutoReplyState();
  renderAutoReplySettings();
  // 没选会话也能进来：自动回复的话术要能随时改
  if (!state.active) {
    renderCannedReplies();
    return;
  }
  await loadCannedReplies();
}

// 面板标题 / 表单可用性跟着「正在看谁」走
function renderCannedScope() {
  const viewing = Boolean(state.cannedOwnerId);
  const name = state.cannedOwnerName || "这位客服";
  const title = $("#cannedModalTitle");
  const hint = $("#cannedModalHint");
  const label = $("#cannedListLabel");
  if (title) title.textContent = viewing ? `${name} 的快捷回复` : "我的快捷回复";
  if (label) label.textContent = viewing ? `${name} 的已有回复` : "已有回复";
  if (hint) {
    hint.textContent = viewing
      ? (state.cannedEditable
        ? `你正在看 ${name} 的列表：可以改内容、调顺序，也可以替他新增一条。切回「我的快捷回复」才是你自己的。`
        : `你正在看 ${name} 的列表，只能查看和插入，改不了。`)
      : "只有你自己能看到，点一下插进输入框；带图的会把图片一起挂到输入框上方，按发送图片和文字一起走。用 ↑ ↓ 调顺序。";
  }
  const form = $("#cannedForm");
  if (form) {
    for (const field of form.querySelectorAll("input, textarea, button")) {
      if (field.id === "cannedCancel") continue;
      field.disabled = !state.cannedEditable;
    }
  }
  const formTitle = $("#cannedFormTitle");
  if (formTitle && !state.editingCannedId) {
    formTitle.textContent = viewing && state.cannedEditable ? `给 ${name} 新增快捷回复` : "新增快捷回复";
  }
}

function resetCannedForm() {
  state.editingCannedId = null;
  state.cannedAsset = null;
  $("#cannedForm").reset();
  $("#cannedFormTitle").textContent = "新增快捷回复";
  $("#cannedCancel").hidden = true;
  $("#cannedError").hidden = true;
  renderCannedImagePreview();
  renderCannedScope();
}

function renderCannedImagePreview() {
  const asset = state.cannedAsset;
  const preview = $("#cannedImagePreview");
  const thumb = $("#cannedImageThumb");
  const name = $("#cannedImageName");
  if (preview) preview.hidden = !asset;
  if (thumb) thumb.src = asset ? asset.url : "";
  if (name) name.textContent = asset ? (asset.name || "已选择图片") : "未选择";
}

async function pickCannedImage(file) {
  if (!file) return;
  if (!String(file.type || "").startsWith("image/")) {
    showToast("只能选图片", "error");
    return;
  }
  if (file.size > 12 * 1024 * 1024) {
    showToast("配图不能超过 12MB", "error");
    return;
  }
  const hint = $("#cannedImageHint");
  if (hint) hint.textContent = "上传中…";
  try {
    const response = await fetch(`/api/assets?name=${encodeURIComponent(file.name)}`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": file.type || "image/png" },
      body: file
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "上传失败");
    state.cannedAsset = data.asset || null;
    renderCannedImagePreview();
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    if (hint) hint.textContent = "配图存进素材库，发的时候和文字一起走，单张不超过 12MB。";
    const input = $("#cannedImageInput");
    if (input) input.value = "";
  }
}

async function loadCannedReplies(ownerId = state.cannedOwnerId) {
  const mine = !ownerId || Number(ownerId) === Number(state.me?.id);
  try {
    const data = await api(`/api/canned-replies${mine ? "" : `?owner=${ownerId}`}`);
    state.cannedReplies = data.items || [];
    state.cannedOwners = data.owners || [];
    state.cannedEditable = data.editable !== false;
    state.cannedOwnerId = mine ? null : Number(data.owner?.id || ownerId);
    state.cannedOwnerName = mine ? "" : (data.owner?.displayName || "");
    renderCannedOwnerPicker();
    renderCannedScope();
    renderCannedReplies();
  } catch (error) {
    showToast(error.message, "error");
  }
}

// 顶部「正在看」：超管能看到全部客服，组长只能看本组
function renderCannedOwnerPicker() {
  const row = $("#cannedOwnerRow");
  const select = $("#cannedOwner");
  if (!row || !select) return;
  const owners = state.cannedOwners || [];
  const canSwitch = owners.length > 1;
  row.hidden = !canSwitch;
  if (!canSwitch) {
    select.replaceChildren();
    return;
  }
  select.replaceChildren();
  const mineOption = document.createElement("option");
  mineOption.value = "me";
  const mineTotal = owners.find(item => Number(item.id) === Number(state.me?.id))?.total;
  mineOption.textContent = `我的快捷回复${Number.isInteger(mineTotal) ? `（${mineTotal} 条）` : ""}`;
  select.appendChild(mineOption);
  for (const owner of owners) {
    if (Number(owner.id) === Number(state.me?.id)) continue;
    const option = document.createElement("option");
    option.value = String(owner.id);
    option.textContent = `${owner.displayName}（${owner.total} 条）`;
    select.appendChild(option);
  }
  select.value = state.cannedOwnerId ? String(state.cannedOwnerId) : "me";
  row.classList.toggle("canned-viewing-other", Boolean(state.cannedOwnerId));
}

function renderCannedReplies() {
  const list = $("#cannedList");
  list.replaceChildren();
  renderCannedCategoryFilter();

  const category = state.cannedCategory || "all";
  const replies = category === "all"
    ? state.cannedReplies
    : state.cannedReplies.filter(reply => (reply.category || "") === category);

  if (!state.cannedReplies.length) {
    const empty = document.createElement("div");
    empty.className = "canned-empty";
    empty.textContent = state.cannedOwnerId
      ? `${state.cannedOwnerName || "这位客服"}还没有快捷回复。`
      : "还没有快捷回复。在右侧新增一条常用话术，之后点一下就能插进输入框。";
    list.appendChild(empty);
    return;
  }

  if (!replies.length) {
    const empty = document.createElement("div");
    empty.className = "canned-empty";
    empty.textContent = `「${category}」分类下还没有话术。`;
    list.appendChild(empty);
    return;
  }

  for (const reply of replies) {
    const item = document.createElement("div");
    item.className = "canned-item";
    const head = document.createElement("div");
    head.className = "canned-item-head";
    const title = document.createElement("strong");
    title.textContent = reply.title;
    const meta = document.createElement("span");
    if (reply.category) {
      const chip = document.createElement("em");
      chip.className = "canned-category-chip";
      chip.textContent = reply.category;
      meta.appendChild(chip);
    }
    head.append(title, meta);

    const order = document.createElement("div");
    order.className = "canned-order";
    order.hidden = !state.cannedEditable;
    const up = document.createElement("button");
    up.type = "button";
    up.className = "canned-order-btn";
    up.textContent = "↑";
    up.title = "上移";
    up.disabled = replies.indexOf(reply) === 0;
    up.addEventListener("click", event => {
      event.stopPropagation();
      moveCannedReply(reply, -1);
    });
    const down = document.createElement("button");
    down.type = "button";
    down.className = "canned-order-btn";
    down.textContent = "↓";
    down.title = "下移";
    down.disabled = replies.indexOf(reply) === replies.length - 1;
    down.addEventListener("click", event => {
      event.stopPropagation();
      moveCannedReply(reply, 1);
    });
    order.append(up, down);
    head.appendChild(order);

    if (reply.asset) {
      const thumb = document.createElement("img");
      thumb.className = "canned-item-thumb";
      thumb.src = reply.asset.url;
      thumb.alt = reply.asset.name || "配图";
      thumb.loading = "lazy";
      item.appendChild(thumb);
    }

    const content = document.createElement("p");
    content.textContent = reply.content || (reply.asset ? "（仅图片）" : "");

    const actions = document.createElement("div");
    actions.className = "canned-actions";

    if (reply.content) {
      const insert = document.createElement("button");
      insert.type = "button";
      insert.className = "mini-button";
      insert.textContent = "插入";
      if (reply.asset) insert.title = "文字和配图一起放进输入框，改完再发";
      insert.addEventListener("click", event => {
        event.stopPropagation();
        insertCannedReply(reply);
      });
      actions.appendChild(insert);
    }

    if (reply.asset) {
      const send = document.createElement("button");
      send.type = "button";
      send.className = "mini-button primary";
      send.textContent = "发图";
      send.title = "把图片和这段文字直接发给当前客户";
      send.addEventListener("click", () => sendCannedReply(reply, send));
      actions.appendChild(send);
    }

    if (state.cannedEditable) {
      const edit = document.createElement("button");
      edit.type = "button";
      edit.className = "mini-button";
      edit.textContent = "编辑";
      edit.addEventListener("click", event => {
        event.stopPropagation();
        editCannedReply(reply);
      });
      actions.appendChild(edit);

      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "mini-button danger";
      remove.textContent = "删除";
      remove.addEventListener("click", event => {
        event.stopPropagation();
        deleteCannedReply(reply);
      });
      actions.appendChild(remove);
    }

    // 整条都能点：点正文就直接插进当前会话的输入框
    if (reply.content) {
      item.classList.add("canned-item-clickable");
      item.title = "点击插入到当前会话";
      item.addEventListener("click", () => insertCannedReply(reply));
    }

    item.append(head, content, actions);
    list.appendChild(item);
  }
}

// 上移 / 下移：先在本地换位让手感即时，再整表写回；失败就重新拉一次，避免前后端顺序不一致。
async function moveCannedReply(reply, delta) {
  const next = state.cannedReplies.slice();
  const index = next.findIndex(item => item.id === reply.id);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= next.length) return;
  [next[index], next[target]] = [next[target], next[index]];
  state.cannedReplies = next;
  renderCannedReplies();
  try {
    const data = await api("/api/canned-replies/order", {
      method: "PUT",
      body: { ids: next.map(item => item.id), ownerId: state.cannedOwnerId || null }
    });
    state.cannedReplies = data.items || next;
    renderCannedReplies();
  } catch (error) {
    showToast(error.message, "error");
    await loadCannedReplies();
  }
}

async function insertCannedReply(reply) {
  if (!state.active) {
    showToast("先选择一个会话，再插入快捷回复", "error");
    return;
  }
  const input = $("#messageInput");
  const current = input.value.trimEnd();
  const text = applyCannedVariables(reply.content);
  input.value = current ? `${current}\n${text}` : text;
  const caret = input.value.length;
  input.setSelectionRange(caret, caret);
  updateCharCount();
  autoResize(input);
  scheduleDraftSave();
  $("#cannedModal").hidden = true;
  input.focus();
  if (!reply.asset) {
    showToast("已插入快捷回复", "success");
    return;
  }
  // 配图也挂到输入框上，客服改完文字按发送，图和字一起走
  try {
    const response = await fetch(reply.asset.url, { credentials: "same-origin" });
    if (!response.ok) throw new Error("配图下载失败");
    const blob = await response.blob();
    stageComposerMedia(new File([blob], reply.asset.name || "image.png", {
      type: reply.asset.mime || blob.type || "image/png"
    }));
    showToast("已插入，按发送图片和文字一起发出去", "success");
  } catch (error) {
    showToast(`文字已插入，配图没取到：${error.message}`, "error");
  }
}

async function sendCannedReply(reply, button) {
  if (!reply.asset) return;
  if (!state.active) {
    showToast("先选择一个会话", "error");
    return;
  }
  if (button) button.disabled = true;
  try {
    const response = await fetch(reply.asset.url, { credentials: "same-origin" });
    if (!response.ok) throw new Error("配图下载失败");
    const blob = await response.blob();
    const file = new File([blob], reply.asset.name || "image.png", {
      type: reply.asset.mime || blob.type || "image/png"
    });
    $("#cannedModal").hidden = true;
    await uploadAttachment(file, applyCannedVariables(reply.content));
  } catch (error) {
    showToast(error.message || "发送失败", "error");
  } finally {
    if (button) button.disabled = false;
  }
}

function editCannedReply(reply) {
  state.editingCannedId = reply.id;
  $("#cannedFormTitle").textContent = state.cannedOwnerId
    ? `编辑 ${state.cannedOwnerName || "这位客服"} 的快捷回复`
    : "编辑快捷回复";
  $("#cannedTitle").value = reply.title;
  $("#cannedContent").value = reply.content;
  if ($("#cannedCategory")) $("#cannedCategory").value = reply.category || "";
  state.cannedAsset = reply.asset || null;
  renderCannedImagePreview();
  $("#cannedCancel").hidden = false;
  $("#cannedError").hidden = true;
  $("#cannedTitle").focus();
}

async function saveCannedReply(event) {
  event.preventDefault();
  const errorBox = $("#cannedError");
  errorBox.hidden = true;
  const title = $("#cannedTitle").value.trim();
  const content = $("#cannedContent").value.trim();
  const asset = state.cannedAsset;

  if (!title || title.length > 40) {
    errorBox.textContent = "标题需为 1-40 个字符";
    errorBox.hidden = false;
    return;
  }
  if (!content && !asset) {
    errorBox.textContent = "文字和图片至少要有一样";
    errorBox.hidden = false;
    return;
  }
  if (content.length > 2000) {
    errorBox.textContent = "内容需为 1-2000 个字符";
    errorBox.hidden = false;
    return;
  }

  const editing = state.editingCannedId;
  const category = ($("#cannedCategory")?.value || "").trim();
  const button = event.target.querySelector('button[type="submit"]');
  button.disabled = true;

  try {
    const ownerId = state.cannedOwnerId || null;
    await api(editing ? `/api/canned-replies/${editing}` : "/api/canned-replies", {
      method: editing ? "PATCH" : "POST",
      body: { title, content, category, assetId: asset ? asset.id : null, ownerId }
    });
    showToast(editing ? "快捷回复已更新" : "快捷回复已创建", "success");
    resetCannedForm();
    await loadCannedReplies();
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.hidden = false;
  } finally {
    button.disabled = false;
  }
}

async function deleteCannedReply(reply) {
  if (!window.confirm(`确定删除快捷回复「${reply.title}」吗？`)) return;
  try {
    await api(`/api/canned-replies/${reply.id}`, { method: "DELETE" });
    if (state.editingCannedId === reply.id) resetCannedForm();
    showToast("快捷回复已删除", "success");
    await loadCannedReplies();
  } catch (error) {
    showToast(error.message, "error");
  }
}

/* ---------- Channels ---------- */
function setChannelError(elementId, message) {
  const box = $("#" + elementId);
  box.textContent = message || "";
  box.hidden = !message;
}

function renderTelegramSettings() {
  const settings = state.channels.telegram || {};
  const configured = Boolean(settings.configured);
  const bot = settings.bot;

  $("#channelDot").className = "channel-dot " + (configured ? "on" : "off");
  let text;
  if (!configured) {
    text = "未配置，填入 Token 后即可接收消息";
  } else if (bot) {
    text = "已连接";
    if (bot.username) text += ` @${bot.username}`;
    else if (bot.firstName) text += ` ${bot.firstName}`;
    if (bot.id) text += ` · ID ${bot.id}`;
    if (settings.source === "environment") text += " · 来自环境变量";
  } else {
    text = "已配置，但暂时无法连接 Telegram";
    if (settings.warning) text += `：${settings.warning}`;
  }
  $("#channelStatusText").textContent = text;
  $("#telegramClearBtn").hidden = !configured;
  $("#telegramTokenInput").placeholder = configured
    ? "已配置，留空保持不变"
    : "从 @BotFather 获取，例如 123456:ABC...";
}

function renderWhatsAppSettings() {
  const settings = state.channels.whatsapp || {};
  const configured = Boolean(settings.configured);
  const info = settings.info;

  $("#whatsappDot").className = "channel-dot " + (configured ? "on" : "off");
  let text;
  if (!configured) {
    text = "未配置，填写 Meta 凭据后启用";
  } else if (info) {
    text = "已连接";
    if (info.verifiedName) text += ` ${info.verifiedName}`;
    if (info.displayPhoneNumber) text += ` · ${info.displayPhoneNumber}`;
    if (settings.source === "environment") text += " · 来自环境变量";
    const missing = [];
    if (!settings.hasVerifyToken) missing.push("Verify Token");
    if (!settings.hasAppSecret) missing.push("App Secret");
    if (missing.length) text += ` · 缺少 ${missing.join("、")}`;
  } else {
    text = "已配置，但暂时无法连接 WhatsApp";
    if (settings.warning) text += `：${settings.warning}`;
  }
  $("#whatsappStatusText").textContent = text;
  $("#whatsappClearBtn").hidden = !configured;
  if (settings.phoneNumberId) $("#whatsappPhoneInput").value = settings.phoneNumberId;
  $("#whatsappTokenInput").placeholder = configured
    ? "已配置，留空保持不变"
    : "Meta 永久访问 Token";
  $("#whatsappVerifyInput").placeholder = settings.hasVerifyToken
    ? "已配置，留空保持不变"
    : "自定义校验串，与 Meta 后台填写一致";
  $("#whatsappSecretInput").placeholder = settings.hasAppSecret
    ? "已配置，留空保持不变"
    : "用于校验 X-Hub-Signature-256";
  $("#whatsappWebhookUrl").textContent = location.origin + "/webhook/whatsapp";
}

function renderWhatsAppWebSettings() {
  const settings = state.channels.whatsappWeb || {};
  const enabled = Boolean(settings.enabled);
  const configured = Boolean(settings.configured);
  const running = Boolean(settings.running);
  const loginInProgress = Boolean(settings.loginInProgress);
  const me = settings.me;

  $("#whatsappWebDot").className = "channel-dot " + (running ? "on" : "off");
  let text;
  if (!enabled) {
    text = "未启用，需要设置 WHATSAPP_WEB_ENABLED=true";
  } else if (running) {
    text = "已连接";
    if (me?.name) text += ` ${me.name}`;
    if (me?.phone) text += ` · ${me.phone}`;
  } else if (loginInProgress) {
    text = settings.qr ? "等待手机扫码…" : "正在生成二维码…";
  } else if (configured) {
    text = "已登录，等待重新连接";
  } else {
    text = "未登录，点击下方按钮生成二维码";
  }
  if (settings.error && !running) text += `：${settings.error}`;
  $("#whatsappWebStatusText").textContent = text;

  const loginBtn = $("#whatsappWebLoginBtn");
  loginBtn.hidden = running || loginInProgress;
  loginBtn.disabled = !enabled;
  loginBtn.textContent = configured ? "重新连接" : "生成登录二维码";

  const logoutBtn = $("#whatsappWebLogoutBtn");
  logoutBtn.hidden = !configured && !running && !loginInProgress;
  logoutBtn.disabled = !enabled;

  const qrWrap = $("#whatsappWebQrWrap");
  const qrImage = $("#whatsappWebQr");
  if (settings.qr) {
    qrImage.src = settings.qr;
    qrWrap.hidden = false;
  } else {
    qrImage.removeAttribute("src");
    qrWrap.hidden = true;
  }
}

function stopWhatsAppWebPolling() {
  if (state.whatsappWebPollTimer) {
    clearTimeout(state.whatsappWebPollTimer);
    state.whatsappWebPollTimer = null;
  }
}

async function refreshWhatsAppWebStatus() {
  const data = await api("/api/admin/whatsapp-web");
  state.channels.whatsappWeb = data.whatsappWeb;
  state.whatsappWebConfigured = Boolean(data.whatsappWeb.configured && data.whatsappWeb.running);
  renderWhatsAppWebSettings();
  renderTelegramState();
  return data.whatsappWeb;
}

function scheduleWhatsAppWebPoll() {
  stopWhatsAppWebPolling();
  const settings = state.channels.whatsappWeb;
  if (!settings?.loginInProgress) return;
  state.whatsappWebPollTimer = setTimeout(async () => {
    try {
      await refreshWhatsAppWebStatus();
    } catch (error) {
      setChannelError("whatsappWebError", error.message);
    }
    scheduleWhatsAppWebPoll();
  }, 2000);
}

async function beginWhatsAppWebLogin() {
  const button = $("#whatsappWebLoginBtn");
  button.disabled = true;
  button.textContent = "正在生成…";
  setChannelError("whatsappWebError", "");
  try {
    const data = await api("/api/admin/whatsapp-web/login", { method: "POST", body: {} });
    state.channels.whatsappWeb = data.whatsappWeb;
    state.whatsappWebConfigured = Boolean(data.whatsappWeb.configured && data.whatsappWeb.running);
    renderWhatsAppWebSettings();
    renderTelegramState();
    showToast("二维码已生成，请用手机 WhatsApp 扫描", "success");
    scheduleWhatsAppWebPoll();
  } catch (error) {
    setChannelError("whatsappWebError", error.message);
  } finally {
    button.disabled = false;
    renderWhatsAppWebSettings();
  }
}

async function logoutWhatsAppWeb() {
  if (!window.confirm("确定退出 WhatsApp 个人号？退出后需要重新扫码。")) return;
  const button = $("#whatsappWebLogoutBtn");
  button.disabled = true;
  setChannelError("whatsappWebError", "");
  stopWhatsAppWebPolling();
  try {
    const data = await api("/api/admin/whatsapp-web/logout", { method: "POST", body: {} });
    state.channels.whatsappWeb = data.whatsappWeb;
    state.whatsappWebConfigured = false;
    renderWhatsAppWebSettings();
    renderTelegramState();
    showToast("WhatsApp 个人号已退出", "success");
  } catch (error) {
    setChannelError("whatsappWebError", error.message);
  } finally {
    button.disabled = false;
  }
}

function renderTranslateSettings() {
  const settings = state.channels.translate || state.translate || {};
  const configured = Boolean(settings.configured);
  const provider = settings.provider || "google";
  const requiresKey = settings.requiresKey ?? provider === "google";
  $("#translateDot").className = "channel-dot " + (configured ? "on" : "off");
  $("#translateProvider").value = provider;
  let text;
  if (!configured) {
    text = "未配置，填写 Google Cloud Translation API Key 后启用";
  } else if (!requiresKey) {
    text = `已启用 · ${settings.providerLabel || "免费翻译通道"}`;
  } else {
    text = "已启用，会自动识别客户语言并翻译外文消息";
    if (settings.source === "environment") text += " · 来自环境变量";
    else if (settings.source === "database") text += " · 已保存到服务器";
  }
  $("#translateStatusText").textContent = text;
  $("#translateClearBtn").hidden = !settings.keyConfigured || settings.source === "environment";
  $("#translateKeyLabel").hidden = !requiresKey;
  $("#translateKeyHelp").hidden = !requiresKey;
  $("#translateKeyInput").disabled = !requiresKey;
  $("#translateSaveBtn").hidden = !requiresKey;
  $("#translateKeyInput").placeholder = settings.keyConfigured
    ? "已配置，留空保持不变"
    : requiresKey
      ? "AIza...（需要启用 Cloud Translation API）"
      : "当前通道无需 Key；切换官方 API 时再填写";
}

async function saveTranslateProvider() {
  const select = $("#translateProvider");
  const provider = select.value;
  if (!provider) return;
  select.disabled = true;
  setChannelError("translateError", "");
  try {
    const data = await api("/api/admin/translate", {
      method: "POST",
      body: { provider }
    });
    state.channels.translate = data.translate;
    state.translate = { ...state.translate, ...data.translate };
    renderChannelSettings();
    if (state.active) renderChatHeader();
    showToast(
      provider === "google"
        ? "已切换到官方翻译 API"
        : `已切换到 ${data.translate?.providerLabel || "免费翻译通道"}`,
      "success"
    );
  } catch (error) {
    setChannelError("translateError", error.message);
    renderTranslateSettings();
  } finally {
    select.disabled = false;
  }
}

function renderChannelSettings() {
  renderTelegramSettings();
  renderWhatsAppSettings();
  renderWhatsAppWebSettings();
  renderTranslateSettings();
  renderAiSettings();
  renderAutoReplySettings();
}

async function loadChannelSettings() {
  const [telegramResult, whatsappResult, whatsappWebResult, translateResult, aiResult, autoReplyResult] =
    await Promise.allSettled([
      api("/api/admin/telegram"),
      api("/api/admin/whatsapp"),
      api("/api/admin/whatsapp-web"),
      api("/api/admin/translate"),
      api("/api/admin/ai"),
      // 组长/客服也要能看自动回复状态和内容（只读），只有超管能改
      api("/api/auto-reply")
    ]);

  if (telegramResult.status === "fulfilled") {
    state.channels.telegram = telegramResult.value.telegram;
    state.telegramConfigured = Boolean(telegramResult.value.telegram.configured);
  } else {
    setChannelError("channelError", telegramResult.reason.message);
    $("#channelDot").className = "channel-dot off";
    $("#channelStatusText").textContent = "读取配置失败";
  }

  if (whatsappResult.status === "fulfilled") {
    state.channels.whatsapp = whatsappResult.value.whatsapp;
    state.whatsappConfigured = Boolean(whatsappResult.value.whatsapp.configured);
  } else {
    setChannelError("whatsappError", whatsappResult.reason.message);
    $("#whatsappDot").className = "channel-dot off";
    $("#whatsappStatusText").textContent = "读取配置失败";
  }

  if (whatsappWebResult.status === "fulfilled") {
    state.channels.whatsappWeb = whatsappWebResult.value.whatsappWeb;
    state.whatsappWebConfigured = Boolean(
      whatsappWebResult.value.whatsappWeb.configured && whatsappWebResult.value.whatsappWeb.running
    );
    scheduleWhatsAppWebPoll();
  } else {
    setChannelError("whatsappWebError", whatsappWebResult.reason.message);
    $("#whatsappWebDot").className = "channel-dot off";
    $("#whatsappWebStatusText").textContent = "读取配置失败";
  }

  if (translateResult.status === "fulfilled") {
    state.channels.translate = translateResult.value.translate;
    state.translate = { ...state.translate, ...translateResult.value.translate };
  } else {
    setChannelError("translateError", translateResult.reason.message);
    $("#translateDot").className = "channel-dot off";
    $("#translateStatusText").textContent = "读取配置失败";
  }

  if (aiResult.status === "fulfilled") {
    state.channels.ai = aiResult.value.ai;
  } else {
    setChannelError("aiError", aiResult.reason.message);
    $("#aiDot").className = "channel-dot off";
    $("#aiStatusText").textContent = "读取配置失败";
  }

  if (autoReplyResult.status === "fulfilled") {
    state.channels.autoReply = autoReplyResult.value.autoReply;
  } else {
    setChannelError("autoReplyError", autoReplyResult.reason.message);
    $("#autoReplyDot").className = "channel-dot off";
    $("#autoReplyStatusText").textContent = "读取配置失败";
  }

  renderChannelSettings();
  renderTelegramState();
}

function renderSupportLinksPreview(support = {}) {
  const lines = [];
  if (support.whatsappUrl) lines.push(`WhatsApp: ${support.whatsappUrl}`);
  if (support.telegramUrl) lines.push(`Telegram: ${support.telegramUrl}`);
  $("#supportLinksPreview").textContent = lines.length
    ? lines.join("  ·  ")
    : "当前未设置客户页跳转账号。";
}

async function loadSupportLinks() {
  setChannelError("supportLinksError", "");
  $("#supportLinksPreview").textContent = "正在读取当前账号…";
  try {
    const data = await api("/api/admin/support-links");
    const support = data.support || {};
    $("#supportWhatsappInput").value = support.whatsappNumber || "";
    $("#supportTelegramInput").value = support.telegramTarget || "";
    renderSupportLinksPreview(support);
  } catch (error) {
    setChannelError("supportLinksError", error.message);
    $("#supportLinksPreview").textContent = "读取失败";
  }
}

async function saveSupportLinks(event) {
  event.preventDefault();
  const button = $("#supportLinksSaveBtn");
  const payload = {
    whatsappNumber: $("#supportWhatsappInput").value.trim(),
    telegramTarget: $("#supportTelegramInput").value.trim()
  };
  button.disabled = true;
  button.textContent = "保存中…";
  setChannelError("supportLinksError", "");
  try {
    const data = await api("/api/admin/support-links", {
      method: "POST",
      body: payload
    });
    const support = data.support || {};
    $("#supportWhatsappInput").value = support.whatsappNumber || "";
    $("#supportTelegramInput").value = support.telegramTarget || "";
    renderSupportLinksPreview(support);
    if (state.supportImage?.imageUrl && !state.supportImageDirty) {
      state.supportImage.stale =
        state.supportImage.links?.whatsappUrl !== support.whatsappUrl ||
        state.supportImage.links?.telegramUrl !== support.telegramUrl;
      renderSupportImageState();
    }
    showToast("客户页账号已保存，立即生效", "success");
  } catch (error) {
    setChannelError("supportLinksError", error.message);
  } finally {
    button.disabled = false;
    button.textContent = "保存客户页账号";
  }
}

function supportLinksFromInputs() {
  const whatsappNumber = $("#supportWhatsappInput").value.replace(/\D/g, "");
  const telegramTarget = $("#supportTelegramInput").value.trim().replace(/^@+/, "");
  return {
    whatsappNumber,
    telegramTarget,
    whatsappUrl: whatsappNumber ? `https://wa.me/${whatsappNumber}` : "",
    telegramUrl: telegramTarget ? `https://t.me/${telegramTarget}` : ""
  };
}

function supportImageStatusText(image, hasPreview) {
  if (image?.stale) return "图片已生成，但跳转账号已变更，建议重新生成后保存";
  if (!hasPreview) return "尚未生成图片，客户页会显示默认海报";
  return image?.updatedAt
    ? `已生成 · ${new Date(image.updatedAt).toLocaleString("zh-CN")}`
    : "预览已生成，点击「保存跳转图」后生效";
}

function renderSupportImageHotspots() {
  const layer = $("#supportImageHotspots");
  if (!layer) return;
  layer.replaceChildren();
  for (const hotspot of state.supportImageHotspots) {
    const box = document.createElement("div");
    box.className = `support-hotspot ${hotspot.channel}`;
    box.style.left = `${hotspot.x}%`;
    box.style.top = `${hotspot.y}%`;
    box.style.width = `${hotspot.width}%`;
    box.style.height = `${hotspot.height}%`;
    box.textContent = hotspot.channel === "whatsapp" ? "WhatsApp" : "Telegram";
    layer.appendChild(box);
  }
  const drag = state.supportHotspotDrag;
  if (drag) {
    const box = document.createElement("div");
    box.className = `support-hotspot ${drag.channel} draft`;
    box.style.left = `${Math.min(drag.startX, drag.currentX)}%`;
    box.style.top = `${Math.min(drag.startY, drag.currentY)}%`;
    box.style.width = `${Math.abs(drag.currentX - drag.startX)}%`;
    box.style.height = `${Math.abs(drag.currentY - drag.startY)}%`;
    box.textContent = "松开确定";
    layer.appendChild(box);
  }
}

function renderSupportImageState() {
  const hasPreview = Boolean(state.supportImagePreviewUrl);
  const stage = $("#supportImageStage");
  if (stage) stage.hidden = !hasPreview;
  if (hasPreview) $("#supportImagePreview").src = state.supportImagePreviewUrl;
  $("#supportImageSaveBtn").disabled = !hasPreview || !state.supportImageHotspots.length;
  $("#supportImageDownloadBtn").disabled = !hasPreview;
  $("#supportImageDot").className = hasPreview ? "channel-dot on" : "channel-dot off";
  $("#supportImageStatusText").textContent = supportImageStatusText(state.supportImage, hasPreview);
  $("#supportImageHotspotHint").textContent = state.supportImageHotspots.length
    ? `已设置 ${state.supportImageHotspots.length} 个热区`
    : "未设置热区";
  $$("[data-hotspot-channel]").forEach(button => {
    button.classList.toggle("active", button.dataset.hotspotChannel === state.supportHotspotMode);
  });
  if (stage) stage.classList.toggle("drawing", Boolean(state.supportHotspotMode));
  renderSupportImageHotspots();
}

function setSupportImagePreview(blob, hotspots) {
  if (state.supportImagePreviewUrl) URL.revokeObjectURL(state.supportImagePreviewUrl);
  state.supportImageBlob = blob;
  state.supportImagePreviewUrl = URL.createObjectURL(blob);
  state.supportImageHotspots = (hotspots || []).map(item => ({ ...item }));
  state.supportHotspotMode = null;
  state.supportHotspotDrag = null;
  state.supportImageDirty = true;
  renderSupportImageState();
}

function resetSupportImageEditor() {
  if (state.supportImagePreviewUrl) URL.revokeObjectURL(state.supportImagePreviewUrl);
  state.supportImagePreviewUrl = "";
  state.supportImageBlob = null;
  state.supportImageHotspots = [];
  state.supportHotspotMode = null;
  state.supportHotspotDrag = null;
  state.supportImageDirty = false;
  renderSupportImageState();
}

async function loadSupportImage() {
  setChannelError("supportImageError", "");
  try {
    const data = await api("/api/admin/support-image");
    const image = data.image || {};
    state.supportImage = image;
    if (!image.imageUrl) {
      resetSupportImageEditor();
      state.supportImage = image;
      renderSupportImageState();
      return;
    }
    const response = await fetch(image.imageUrl, { credentials: "same-origin", cache: "no-store" });
    if (!response.ok) throw new Error(`读取跳转图片失败（${response.status}）`);
    const blob = await response.blob();
    setSupportImagePreview(blob, image.hotspots || []);
    state.supportImage = image;
    state.supportImageDirty = false;
    renderSupportImageState();
  } catch (error) {
    setChannelError("supportImageError", error.message);
    $("#supportImageStatusText").textContent = "读取跳转图片失败";
    $("#supportImageDot").className = "channel-dot off";
  }
}

function roundedCanvasRect(ctx, x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}

function fitCanvasText(ctx, text, maxWidth) {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let trimmed = String(text);
  while (trimmed.length > 1 && ctx.measureText(`${trimmed}…`).width > maxWidth) {
    trimmed = trimmed.slice(0, -1);
  }
  return `${trimmed}…`;
}

function drawSupportPanel(ctx, options) {
  const { y, label, tag, subtitle, target, color, iconBackground } = options;
  roundedCanvasRect(ctx, 84, y, 912, 340, 52);
  ctx.fillStyle = "#17131f";
  ctx.fill();
  ctx.strokeStyle = "#2e2737";
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(196, y + 170, 64, 0, Math.PI * 2);
  ctx.fillStyle = iconBackground;
  ctx.fill();
  ctx.fillStyle = color;
  ctx.font = "800 38px Arial, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(tag, 196, y + 174);

  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#f7f2ea";
  ctx.font = "800 42px Arial, sans-serif";
  ctx.fillText(label, 300, y + 132);
  ctx.fillStyle = "#a79eaa";
  ctx.font = "28px Arial, sans-serif";
  ctx.fillText(subtitle, 300, y + 184);
  ctx.fillStyle = color;
  ctx.font = "700 26px Arial, sans-serif";
  ctx.fillText("点击加好友", 300, y + 236);
  ctx.fillStyle = "#a79eaa";
  ctx.font = "24px Arial, sans-serif";
  ctx.fillText(fitCanvasText(ctx, target, 540), 300, y + 286);
  ctx.fillStyle = "#a79eaa";
  ctx.font = "54px Arial, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("→", 884, y + 188);
  ctx.textAlign = "left";
}

function generateSupportPoster(links) {
  return new Promise((resolve, reject) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1080;
    canvas.height = 1600;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      reject(new Error("浏览器不支持生成图片"));
      return;
    }

    const background = ctx.createRadialGradient(540, 40, 40, 540, 760, 1300);
    background.addColorStop(0, "#2a1f0b");
    background.addColorStop(1, "#0d0b10");
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, 1080, 1600);

    const card = ctx.createLinearGradient(0, 36, 0, 1564);
    card.addColorStop(0, "#211a29");
    card.addColorStop(1, "#18131e");
    roundedCanvasRect(ctx, 36, 36, 1008, 1528, 64);
    ctx.fillStyle = card;
    ctx.fill();
    ctx.strokeStyle = "#2c2533";
    ctx.lineWidth = 2;
    ctx.stroke();

    roundedCanvasRect(ctx, 92, 96, 196, 48, 24);
    ctx.fillStyle = "rgba(255,252,0,.12)";
    ctx.fill();
    ctx.beginPath();
    ctx.arc(122, 120, 8, 0, Math.PI * 2);
    ctx.fillStyle = "#fffc00";
    ctx.fill();
    ctx.fillStyle = "#fffc00";
    ctx.font = "800 22px Arial, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText("LET'S CHAT", 146, 123);

    ctx.fillStyle = "#f7f2ea";
    ctx.textBaseline = "alphabetic";
    ctx.font = "800 68px Arial, sans-serif";
    ctx.fillText("Want to video chat", 92, 246);
    ctx.fillText("with me?", 92, 322);
    ctx.fillStyle = "#a79eaa";
    ctx.font = "28px Arial, sans-serif";
    ctx.fillText("点击下方对应区域，直接打开聊天工具加好友", 92, 388);

    let y = 520;
    const hotspots = [];
    if (links.whatsappUrl) {
      drawSupportPanel(ctx, {
        y,
        label: "WhatsApp",
        tag: "WA",
        subtitle: "Open WhatsApp and tap Send",
        target: `wa.me/${links.whatsappNumber}`,
        color: "#25d366",
        iconBackground: "#123328"
      });
      hotspots.push({
        channel: "whatsapp",
        x: 7.778,
        y: Math.round((y / 1600) * 100 * 1000) / 1000,
        width: 84.444,
        height: 21.25
      });
      y += 390;
    }
    if (links.telegramUrl) {
      drawSupportPanel(ctx, {
        y,
        label: "Telegram",
        tag: "TG",
        subtitle: "Open Telegram and tap Start",
        target: `t.me/${links.telegramTarget}`,
        color: "#2aabee",
        iconBackground: "#102c3d"
      });
      hotspots.push({
        channel: "telegram",
        x: 7.778,
        y: Math.round((y / 1600) * 100 * 1000) / 1000,
        width: 84.444,
        height: 21.25
      });
    }
    if (!hotspots.length) {
      ctx.fillStyle = "#a79eaa";
      ctx.font = "28px Arial, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("Channels are being set up. Please try again later.", 540, 850);
      ctx.textAlign = "left";
    }

    ctx.fillStyle = "#7f7585";
    ctx.font = "24px Arial, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("如果无法跳转，请确认手机上已安装对应应用", 540, 1492);
    ctx.textAlign = "left";

    canvas.toBlob(blob => {
      if (blob) resolve({ blob, hotspots });
      else reject(new Error("生成图片失败"));
    }, "image/png");
  });
}

async function persistSupportInputs() {
  const inputLinks = supportLinksFromInputs();
  if (!inputLinks.whatsappUrl && !inputLinks.telegramUrl) {
    throw new Error("请先填写 WhatsApp 号码或 Telegram 用户名");
  }
  const saved = await api("/api/admin/support-links", {
    method: "POST",
    body: {
      whatsappNumber: inputLinks.whatsappNumber,
      telegramTarget: inputLinks.telegramTarget
    }
  });
  const links = saved.support || {};
  $("#supportWhatsappInput").value = links.whatsappNumber || "";
  $("#supportTelegramInput").value = links.telegramTarget || "";
  renderSupportLinksPreview(links);
  return links;
}

async function generateSupportImage() {
  setChannelError("supportImageError", "");
  const button = $("#supportImageGenerateBtn");
  button.disabled = true;
  button.textContent = "生成中…";
  try {
    const links = await persistSupportInputs();
    const generated = await generateSupportPoster(links);
    setSupportImagePreview(generated.blob, generated.hotspots);
    state.supportImage = { ...(state.supportImage || {}), stale: false, updatedAt: "" };
    renderSupportImageState();
    showToast("账号已保存，跳转图已生成；确认热区后点击保存", "success");
  } catch (err) {
    setChannelError("supportImageError", err.message);
  } finally {
    button.disabled = false;
    button.textContent = "生成默认跳转图";
  }
}

async function handleSupportImageFile(file) {
  if (!file) return;
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
    setChannelError("supportImageError", "只支持 PNG、JPEG 或 WebP 图片");
    return;
  }
  if (file.size > 10 * 1024 * 1024) {
    setChannelError("supportImageError", "图片不能超过 10MB");
    return;
  }
  setChannelError("supportImageError", "");
  setSupportImagePreview(file, []);
  state.supportImage = { ...(state.supportImage || {}), stale: false, updatedAt: "" };
  renderSupportImageState();
  showToast("图片已载入，请在图片上框选点击区域", "success");
}

function setSupportHotspotMode(channel) {
  if (!state.supportImagePreviewUrl) {
    showToast("请先生成或上传图片，再框选热区", "error");
    return;
  }
  state.supportHotspotMode = state.supportHotspotMode === channel ? null : channel;
  renderSupportImageState();
  $("#supportImageHotspotHint").textContent = state.supportHotspotMode
    ? "在图片上按住拖动，框选可点击区域"
    : (state.supportImageHotspots.length ? `已设置 ${state.supportImageHotspots.length} 个热区` : "未设置热区");
}

function supportStagePoint(event) {
  const stage = $("#supportImageStage");
  const rect = stage.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(100, ((event.clientX - rect.left) / rect.width) * 100)),
    y: Math.max(0, Math.min(100, ((event.clientY - rect.top) / rect.height) * 100))
  };
}

function startSupportHotspotDrag(event) {
  if (!state.supportHotspotMode || !state.supportImagePreviewUrl) return;
  event.preventDefault();
  const stage = $("#supportImageStage");
  const point = supportStagePoint(event);
  state.supportHotspotDrag = {
    channel: state.supportHotspotMode,
    startX: point.x,
    startY: point.y,
    currentX: point.x,
    currentY: point.y
  };
  try { stage.setPointerCapture(event.pointerId); } catch {}
  renderSupportImageHotspots();
}

function moveSupportHotspotDrag(event) {
  if (!state.supportHotspotDrag) return;
  event.preventDefault();
  const point = supportStagePoint(event);
  state.supportHotspotDrag.currentX = point.x;
  state.supportHotspotDrag.currentY = point.y;
  renderSupportImageHotspots();
}

function endSupportHotspotDrag(event) {
  const drag = state.supportHotspotDrag;
  if (!drag) return;
  event.preventDefault();
  const stage = $("#supportImageStage");
  try { stage.releasePointerCapture(event.pointerId); } catch {}
  state.supportHotspotDrag = null;
  const x = Math.min(drag.startX, drag.currentX);
  const y = Math.min(drag.startY, drag.currentY);
  const width = Math.abs(drag.currentX - drag.startX);
  const height = Math.abs(drag.currentY - drag.startY);
  if (width < 2 || height < 2) {
    renderSupportImageHotspots();
    showToast("框选区域太小，请重新拖动", "error");
    return;
  }
  state.supportImageHotspots = state.supportImageHotspots
    .filter(item => item.channel !== drag.channel)
    .concat({
      channel: drag.channel,
      x: Math.round(x * 1000) / 1000,
      y: Math.round(y * 1000) / 1000,
      width: Math.round(width * 1000) / 1000,
      height: Math.round(height * 1000) / 1000
    });
  state.supportHotspotMode = null;
  state.supportImageDirty = true;
  renderSupportImageState();
  showToast(`${drag.channel === "whatsapp" ? "WhatsApp" : "Telegram"} 热区已设置`, "success");
}

async function saveSupportImage() {
  if (!state.supportImageBlob) {
    setChannelError("supportImageError", "请先生成或上传图片");
    return;
  }
  if (!state.supportImageHotspots.length) {
    setChannelError("supportImageError", "请至少框选一个可点击区域");
    return;
  }
  const button = $("#supportImageSaveBtn");
  button.disabled = true;
  button.textContent = "保存中…";
  setChannelError("supportImageError", "");
  try {
    const response = await fetch("/api/admin/support-image", {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "content-type": state.supportImageBlob.type || "image/png",
        "x-hotspots": encodeURIComponent(JSON.stringify(state.supportImageHotspots))
      },
      body: state.supportImageBlob
    });
    const text = await response.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch { data = { error: text.slice(0, 200) }; }
    if (!response.ok) {
      if (response.status === 401 && state.me) handleSessionExpired();
      throw new ApiError(data.error || `保存失败（${response.status}）`, response.status);
    }
    state.supportImage = data.image || {};
    state.supportImageDirty = false;
    renderSupportImageState();
    showToast("客户跳转图已保存，客户页立即生效", "success");
  } catch (error) {
    setChannelError("supportImageError", error.message);
  } finally {
    button.disabled = !state.supportImagePreviewUrl || !state.supportImageHotspots.length;
    button.textContent = "保存跳转图";
  }
}

async function clearSupportImage() {
  if (!window.confirm("确定清除客户跳转图片？清除后客户页会恢复默认海报。")) return;
  const button = $("#supportImageClearBtn");
  button.disabled = true;
  setChannelError("supportImageError", "");
  try {
    const data = await api("/api/admin/support-image", { method: "DELETE" });
    state.supportImage = data.image || {};
    resetSupportImageEditor();
    showToast("客户跳转图片已清除", "success");
  } catch (error) {
    setChannelError("supportImageError", error.message);
  } finally {
    button.disabled = false;
  }
}

function downloadSupportImage() {
  if (!state.supportImagePreviewUrl) return;
  const extension = state.supportImageBlob?.type === "image/jpeg" ? "jpg" : "png";
  const link = document.createElement("a");
  link.href = state.supportImagePreviewUrl;
  link.download = `customer-jump.${extension}`;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function generateShareCardPoster(links, channel) {
  return new Promise((resolve, reject) => {
    const isWhatsApp = channel === "whatsapp";
    const label = isWhatsApp ? "WhatsApp" : "Telegram";
    const tag = isWhatsApp ? "WA" : "TG";
    const target = isWhatsApp
      ? `wa.me/${links.whatsappNumber || ""}`
      : `t.me/${links.telegramTarget || ""}`;
    const accent = isWhatsApp ? "#25d366" : "#2aabee";
    const iconBackground = isWhatsApp ? "#123328" : "#102c3d";
    const backgroundStart = isWhatsApp ? "#123126" : "#0d2c3c";

    const canvas = document.createElement("canvas");
    canvas.width = 1080;
    canvas.height = 1350;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      reject(new Error("浏览器不支持生成图片"));
      return;
    }

    const background = ctx.createRadialGradient(540, 50, 40, 540, 700, 1100);
    background.addColorStop(0, backgroundStart);
    background.addColorStop(1, "#0d0b10");
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, 1080, 1350);

    const card = ctx.createLinearGradient(0, 48, 0, 1302);
    card.addColorStop(0, "#211a29");
    card.addColorStop(1, "#17121c");
    roundedCanvasRect(ctx, 48, 48, 984, 1254, 64);
    ctx.fillStyle = card;
    ctx.fill();
    ctx.strokeStyle = "#332b3c";
    ctx.lineWidth = 2;
    ctx.stroke();

    roundedCanvasRect(ctx, 92, 92, 210, 48, 24);
    ctx.fillStyle = "rgba(255,255,255,.08)";
    ctx.fill();
    ctx.beginPath();
    ctx.arc(122, 116, 8, 0, Math.PI * 2);
    ctx.fillStyle = accent;
    ctx.fill();
    ctx.fillStyle = accent;
    ctx.font = "800 22px Arial, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText("SHARE CARD", 146, 119);

    ctx.beginPath();
    ctx.arc(540, 390, 126, 0, Math.PI * 2);
    ctx.fillStyle = iconBackground;
    ctx.fill();
    ctx.strokeStyle = accent;
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.fillStyle = accent;
    ctx.font = "800 68px Arial, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(tag, 540, 396);

    ctx.fillStyle = "#f7f2ea";
    ctx.font = "800 76px Arial, sans-serif";
    ctx.fillText(label, 540, 590);

    ctx.fillStyle = "#c9c0cf";
    ctx.font = "30px Arial, sans-serif";
    ctx.fillText("点击卡片，打开对应聊天工具加好友", 540, 660);

    ctx.fillStyle = accent;
    ctx.font = "26px Arial, sans-serif";
    ctx.fillText(fitCanvasText(ctx, target, 760), 540, 714);

    roundedCanvasRect(ctx, 190, 842, 700, 112, 56);
    ctx.fillStyle = accent;
    ctx.fill();
    ctx.fillStyle = isWhatsApp ? "#06341d" : "#062434";
    ctx.font = "800 34px Arial, sans-serif";
    ctx.fillText(`打开 ${label}`, 540, 900);

    ctx.fillStyle = "#8f8597";
    ctx.font = "24px Arial, sans-serif";
    ctx.fillText("点击本卡片预览即可跳转", 540, 1050);
    ctx.fillStyle = "#6f6578";
    ctx.font = "22px Arial, sans-serif";
    ctx.fillText("客服专用分享卡", 540, 1110);
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";

    canvas.toBlob(blob => {
      if (blob) resolve(blob);
      else reject(new Error("生成分享卡失败"));
    }, "image/png");
  });
}

async function loadShareCards() {
  setChannelError("shareCardError", "");
  try {
    const data = await api("/api/admin/share-cards");
    state.shareCards = Array.isArray(data.cards) ? data.cards : [];
    renderShareCards();
  } catch (error) {
    setChannelError("shareCardError", error.message);
  }
}

function shareCardUrl(card) {
  return `${window.location.origin}${card.sharePath}`;
}

function renderShareCardItems(list, cards, { canManage = true, emptyText = "还没有分享卡。保存账号后点上方按钮生成。" } = {}) {
  if (!list) return;
  list.replaceChildren();
  if (!cards.length) {
    const empty = document.createElement("div");
    empty.className = "share-card-empty";
    empty.textContent = emptyText;
    list.appendChild(empty);
    return;
  }

  for (const card of cards) {
    const item = document.createElement("div");
    item.className = "share-card-item";
    item.dataset.shareId = String(card.id);

    const thumb = document.createElement("img");
    thumb.className = "share-card-thumb";
    thumb.src = card.imageUrl;
    thumb.alt = card.title || "分享卡";
    thumb.loading = "lazy";

    const info = document.createElement("div");
    info.className = "share-card-info";
    const title = document.createElement("strong");
    title.textContent = card.title || `${card.channel === "whatsapp" ? "WhatsApp" : "Telegram"} 加好友`;
    const code = document.createElement("small");
    code.textContent = `分享码：${card.code} · 跳转：${card.targetUrl}`;
    const target = document.createElement("code");
    target.textContent = shareCardUrl(card);
    info.append(title, code, target);

    const actions = document.createElement("div");
    actions.className = "share-card-actions";
    const actionDefinitions = [
      ["copy", "复制链接"],
      ["preview", "预览"],
      ["qr", "二维码"]
    ];
    if (canManage) actionDefinitions.push(["delete", "删除"]);
    for (const [action, text] of actionDefinitions) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = action === "delete" ? "ghost danger" : "ghost";
      button.dataset.shareAction = action;
      button.textContent = text;
      actions.appendChild(button);
    }

    const qr = document.createElement("img");
    qr.className = "share-card-qr";
    qr.alt = `${card.title || "分享卡"}二维码`;
    qr.hidden = true;

    item.append(thumb, info, actions, qr);
    list.appendChild(item);
  }
}

function renderShareCards() {
  renderShareCardItems($("#shareCardList"), state.shareCards);
}

async function createShareCardFromAdmin(channel) {
  const isWhatsApp = channel === "whatsapp";
  const button = $(isWhatsApp ? "#shareCardWhatsappBtn" : "#shareCardTelegramBtn");
  setChannelError("shareCardError", "");
  button.disabled = true;
  button.textContent = "生成中…";
  try {
    const links = await persistSupportInputs();
    const target = isWhatsApp ? links.whatsappUrl : links.telegramUrl;
    if (!target) throw new Error(`请先填写 ${isWhatsApp ? "WhatsApp 号码" : "Telegram 用户名"}`);
    const blob = await generateShareCardPoster(links, channel);
    const response = await fetch("/api/admin/share-cards", {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "content-type": "image/png",
        "x-channel": channel
      },
      body: blob
    });
    const text = await response.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch { data = { error: text.slice(0, 200) }; }
    if (!response.ok) {
      if (response.status === 401 && state.me) handleSessionExpired();
      throw new ApiError(data.error || `生成失败（${response.status}）`, response.status);
    }
    await loadShareCards();
    showToast(`分享卡已生成，分享码：${data.card?.code || ""}`, "success");
  } catch (error) {
    setChannelError("shareCardError", error.message);
  } finally {
    button.disabled = false;
    button.textContent = isWhatsApp ? "生成 WhatsApp 分享卡" : "生成 Telegram 分享卡";
  }
}

async function copyShareCardLink(card) {
  const url = shareCardUrl(card);
  try {
    await navigator.clipboard.writeText(url);
    showToast("分享链接已复制", "success");
  } catch {
    const input = document.createElement("textarea");
    input.value = url;
    document.body.appendChild(input);
    input.select();
    try { document.execCommand("copy"); } catch {}
    input.remove();
    showToast("分享链接已复制", "success");
  }
}

async function handleShareCardAction(event) {
  const button = event.target.closest("[data-share-action]");
  if (!button) return;
  const item = button.closest("[data-share-id]");
  const card = state.shareCards.find(entry => String(entry.id) === item?.dataset.shareId);
  if (!card) return;
  const action = button.dataset.shareAction;

  if (action === "copy") {
    await copyShareCardLink(card);
    return;
  }
  if (action === "preview") {
    window.open(`${shareCardUrl(card)}?preview=1`, "_blank", "noopener");
    return;
  }
  if (action === "qr") {
    const image = item.querySelector(".share-card-qr");
    if (image?.src) {
      image.hidden = !image.hidden;
      return;
    }
    try {
      const data = await api(`/api/share-cards/${card.id}/qr`);
      if (image) {
        image.src = data.qrDataUrl;
        image.hidden = false;
      }
    } catch (error) {
      if (state.me?.role === "viewer") showToast(error.message, "error");
      else setChannelError("shareCardError", error.message);
    }
    return;
  }
  if (action === "delete") {
    if (!isAdminUser()) return;
    if (!window.confirm(`确定删除分享卡 ${card.code}？删除后链接会立即失效。`)) return;
    try {
      await api(`/api/admin/share-cards/${card.id}`, { method: "DELETE" });
      await loadShareCards();
      showToast("分享卡已删除", "success");
    } catch (error) {
      setChannelError("shareCardError", error.message);
    }
  }
}

async function openChannelsModal() {
  if (!isAdminUser()) return;
  stopWhatsAppWebPolling();
  // 从「管理 → 账号与渠道」打开时下面还压着管理弹层，抬一层保证看得见
  $("#channelsModal").classList.add("modal-stacked");
  $("#channelsModal").hidden = false;
  $("#telegramTokenInput").value = "";
  $("#whatsappTokenInput").value = "";
  $("#whatsappPhoneInput").value = "";
  $("#whatsappVerifyInput").value = "";
  $("#whatsappSecretInput").value = "";
  $("#translateKeyInput").value = "";
  $("#aiApiKey").value = "";
  $("#telegramClearBtn").hidden = true;
  $("#whatsappClearBtn").hidden = true;
  $("#translateClearBtn").hidden = true;
  $("#aiClearBtn").hidden = true;
  $("#channelDot").className = "channel-dot";
  $("#whatsappDot").className = "channel-dot";
  $("#whatsappWebDot").className = "channel-dot";
  $("#translateDot").className = "channel-dot";
  $("#aiDot").className = "channel-dot";
  $("#channelStatusText").textContent = "正在检查配置…";
  $("#whatsappStatusText").textContent = "正在检查配置…";
  $("#whatsappWebStatusText").textContent = "正在检查配置…";
  $("#whatsappWebQrWrap").hidden = true;
  $("#whatsappWebQr").removeAttribute("src");
  $("#translateStatusText").textContent = "正在检查配置…";
  $("#aiStatusText").textContent = "正在检查配置…";
  $("#autoReplyStatusText").textContent = "正在检查配置…";
  $("#autoReplyDot").className = "channel-dot";
  setChannelError("channelError", "");
  setChannelError("whatsappError", "");
  setChannelError("whatsappWebError", "");
  setChannelError("translateError", "");
  setChannelError("aiError", "");
  setChannelError("autoReplyError", "");
  setChannelError("shareCardError", "");
  await Promise.all([loadChannelSettings(), loadSupportLinks(), loadSupportImage(), loadShareCards()]);
}

async function saveTelegramToken(event) {
  event.preventDefault();
  const token = $("#telegramTokenInput").value.trim();
  if (!token) {
    setChannelError("channelError", "请输入 Telegram Bot Token");
    return;
  }

  const button = $("#telegramSaveBtn");
  button.disabled = true;
  button.textContent = "验证中…";
  setChannelError("channelError", "");

  try {
    const data = await api("/api/admin/telegram", {
      method: "POST",
      body: { token }
    });
    state.channels.telegram = data.telegram;
    state.telegramConfigured = Boolean(data.telegram.configured);
    $("#telegramTokenInput").value = "";
    renderChannelSettings();
    renderTelegramState();
    showToast("Telegram 已连接，开始接收消息", "success");
  } catch (error) {
    setChannelError("channelError", error.message);
  } finally {
    button.disabled = false;
    button.textContent = "保存并连接";
  }
}

async function clearTelegramToken() {
  if (!window.confirm("确定清除 Telegram Token？清除后将停止接收 Telegram 消息。")) return;

  const button = $("#telegramClearBtn");
  button.disabled = true;
  setChannelError("channelError", "");
  try {
    const data = await api("/api/admin/telegram", { method: "DELETE" });
    state.channels.telegram = data.telegram;
    state.telegramConfigured = false;
    renderChannelSettings();
    renderTelegramState();
    showToast("Telegram Token 已清除", "success");
  } catch (error) {
    setChannelError("channelError", error.message);
  } finally {
    button.disabled = false;
  }
}

async function saveWhatsAppCredentials(event) {
  event.preventDefault();
  const payload = {
    token: $("#whatsappTokenInput").value.trim(),
    phoneNumberId: $("#whatsappPhoneInput").value.trim(),
    verifyToken: $("#whatsappVerifyInput").value.trim(),
    appSecret: $("#whatsappSecretInput").value.trim()
  };
  if (!payload.phoneNumberId) {
    setChannelError("whatsappError", "请填写 WhatsApp Phone Number ID");
    return;
  }

  const button = $("#whatsappSaveBtn");
  button.disabled = true;
  button.textContent = "验证中…";
  setChannelError("whatsappError", "");

  try {
    const data = await api("/api/admin/whatsapp", {
      method: "POST",
      body: payload
    });
    state.channels.whatsapp = data.whatsapp;
    state.whatsappConfigured = Boolean(data.whatsapp.configured);
    $("#whatsappTokenInput").value = "";
    $("#whatsappVerifyInput").value = "";
    $("#whatsappSecretInput").value = "";
    renderChannelSettings();
    renderTelegramState();
    showToast("WhatsApp 配置已保存", "success");
  } catch (error) {
    setChannelError("whatsappError", error.message);
  } finally {
    button.disabled = false;
    button.textContent = "保存 WhatsApp 配置";
  }
}

async function clearWhatsAppCredentials() {
  if (!window.confirm("确定清除 WhatsApp 配置？清除后将停止收发 WhatsApp 消息。")) return;

  const button = $("#whatsappClearBtn");
  button.disabled = true;
  setChannelError("whatsappError", "");
  try {
    const data = await api("/api/admin/whatsapp", { method: "DELETE" });
    state.channels.whatsapp = data.whatsapp;
    state.whatsappConfigured = false;
    $("#whatsappPhoneInput").value = "";
    renderChannelSettings();
    renderTelegramState();
    showToast("WhatsApp 配置已清除", "success");
  } catch (error) {
    setChannelError("whatsappError", error.message);
  } finally {
    button.disabled = false;
  }
}

async function saveTranslateKey(event) {
  event.preventDefault();
  const provider = $("#translateProvider").value;
  if (provider !== "google") {
    setChannelError("translateError", "当前通道无需 API Key，可直接使用");
    return;
  }
  const apiKey = $("#translateKeyInput").value.trim();
  if (!apiKey) {
    setChannelError("translateError", "请输入 Google 翻译 API Key");
    return;
  }

  const button = $("#translateSaveBtn");
  button.disabled = true;
  button.textContent = "验证中…";
  setChannelError("translateError", "");

  try {
    const data = await api("/api/admin/translate", {
      method: "POST",
      body: { apiKey }
    });
    state.channels.translate = data.translate;
    state.translate = { ...state.translate, ...data.translate };
    $("#translateKeyInput").value = "";
    renderChannelSettings();
    showToast("Google 翻译已启用", "success");
  } catch (error) {
    setChannelError("translateError", error.message);
  } finally {
    button.disabled = false;
    button.textContent = "验证并保存";
  }
}

async function clearTranslateKey() {
  const requiresKey = state.channels.translate?.requiresKey ?? state.channels.translate?.provider === "google";
  const message = requiresKey
    ? "确定清除 Google 翻译 API Key？清除后将停止自动识别和翻译。"
    : "确定清除官方 Google 翻译 API Key？当前使用免费通道，清除后仍会继续翻译。";
  if (!window.confirm(message)) return;

  const button = $("#translateClearBtn");
  button.disabled = true;
  setChannelError("translateError", "");
  try {
    const data = await api("/api/admin/translate", { method: "DELETE" });
    state.channels.translate = data.translate;
    state.translate = { ...state.translate, ...data.translate };
    renderChannelSettings();
    if (state.active) renderChatHeader();
    showToast("Google 翻译 Key 已清除", "success");
  } catch (error) {
    setChannelError("translateError", error.message);
  } finally {
    button.disabled = false;
  }
}

/* ---------- AI settings ---------- */
const AI_PRESETS = {
  pollinations: { baseUrl: "https://text.pollinations.ai/openai", model: "openai" },
  ollama: { baseUrl: "http://127.0.0.1:11434/v1", model: "qwen2.5:3b" },
  openai: { baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  deepseek: { baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" },
  qwen: { baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-plus" },
  zhipu: { baseUrl: "https://open.bigmodel.cn/api/paas/v4", model: "glm-4-flash" }
};

function aiPresetKey(baseUrl) {
  const normalized = String(baseUrl || "").replace(/\/+$/, "");
  for (const [key, preset] of Object.entries(AI_PRESETS)) {
    if (preset.baseUrl.replace(/\/+$/, "") === normalized) return key;
  }
  return "custom";
}

function updateAiPresetHint() {
  const hint = $("#aiPresetHint");
  let host = "";
  try { host = new URL($("#aiBaseUrl").value.trim()).hostname.toLowerCase(); } catch {}
  if (host === "pollinations.ai" || host.endsWith(".pollinations.ai")) {
    hint.textContent = "免费公共接口无需 API Key，但约 45 秒只能请求 1 次，消息多时会排队。消息会发送到第三方服务，可能被记录或用于模型改进；仅建议测试，不要发送敏感客户信息。";
    hint.hidden = false;
  } else if (["localhost", "127.0.0.1", "0.0.0.0", "::1", "[::1]", "host.docker.internal"].includes(host)) {
    hint.textContent = "本地模型无需 API Key，但需要先运行 Ollama 等服务并下载模型。";
    hint.hidden = false;
  } else {
    hint.hidden = true;
    hint.textContent = "";
  }
}

function renderAiSettings() {
  const settings = state.channels.ai || {};
  const configured = Boolean(settings.configured);
  const keyless = Boolean(settings.keyless);
  $("#aiDot").className = "channel-dot " + (configured && settings.enabled ? "on" : "off");
  let text;
  if (!configured) {
    text = "未配置，填写接口地址和模型；需要鉴权的服务再填 API Key";
  } else if (settings.enabled) {
    text = `已启用 · ${settings.model || "模型未填写"}`;
    if (keyless) text += " · 免费接口（无需 Key）";
    else if (settings.source === "environment") text += " · 来自环境变量";
    else if (settings.source === "database") text += " · 已保存到服务器";
  } else {
    text = keyless ? "已配置免费接口，但总开关关闭" : "已配置，但总开关关闭";
  }
  $("#aiStatusText").textContent = text;
  $("#aiEnabled").checked = Boolean(settings.enabled);
  $("#aiBaseUrl").value = settings.baseUrl || "https://api.openai.com/v1";
  $("#aiModel").value = settings.model || "gpt-4o-mini";
  $("#aiDefaultMode").value = settings.defaultMode || "suggest";
  $("#aiSystemPrompt").value = settings.systemPrompt || "";
  $("#aiWorkStart").value = settings.workStart || "09:00";
  $("#aiWorkEnd").value = settings.workEnd || "18:00";
  $("#aiWorkTimezone").value = settings.workTimezone || "Asia/Shanghai";
  $("#aiIncludeGroups").checked = Boolean(settings.includeGroups);
  $("#aiDelayMs").value = Number(settings.delayMs ?? 1500);
  $("#aiPreset").value = aiPresetKey(settings.baseUrl);
  $("#aiApiKey").placeholder = keyless
    ? "无需 API Key，可留空"
    : settings.hasApiKey
      ? (settings.source === "environment" ? "已配置（来自环境变量）" : "已配置，留空保持不变")
      : "sk-...";
  $("#aiClearBtn").hidden = !settings.hasApiKey || settings.source === "environment";
  $("#aiTestBtn").disabled = !configured;
  updateAiPresetHint();
}

function applyAiPreset() {
  const preset = AI_PRESETS[$("#aiPreset").value];
  if (!preset) return;
  $("#aiBaseUrl").value = preset.baseUrl;
  $("#aiModel").value = preset.model;
  updateAiPresetHint();
}

async function saveAiSettings(event) {
  event.preventDefault();
  const button = $("#aiSaveBtn");
  button.disabled = true;
  button.textContent = "保存中…";
  setChannelError("aiError", "");
  try {
    const data = await api("/api/admin/ai", {
      method: "POST",
      body: {
        enabled: $("#aiEnabled").checked,
        baseUrl: $("#aiBaseUrl").value.trim(),
        apiKey: $("#aiApiKey").value.trim(),
        model: $("#aiModel").value.trim(),
        defaultMode: $("#aiDefaultMode").value,
        systemPrompt: $("#aiSystemPrompt").value.trim(),
        workStart: $("#aiWorkStart").value,
        workEnd: $("#aiWorkEnd").value,
        workTimezone: $("#aiWorkTimezone").value.trim(),
        includeGroups: $("#aiIncludeGroups").checked,
        delayMs: Number($("#aiDelayMs").value) || 0
      }
    });
    state.channels.ai = data.ai;
    $("#aiApiKey").value = "";
    renderAiSettings();
    await loadAiPreferences();
    if (state.active) renderChatHeader();
    showToast("AI 配置已保存", "success");
  } catch (error) {
    setChannelError("aiError", error.message);
  } finally {
    button.disabled = false;
    button.textContent = "保存 AI 配置";
  }
}

function renderAutoReplySettings() {
  const settings = state.autoReply || state.channels.autoReply || {};
  const on = Boolean(settings.active ?? settings.enabled);
  const reason = settings.reason ? ` · ${settings.reason}` : "";
  const dot = $("#autoReplyDot");
  if (dot) dot.className = "channel-dot " + (on ? "on" : "off");
  const statusText = $("#autoReplyStatusText");
  if (statusText) {
    statusText.textContent = on
      ? `正在自动回${reason} · ${settings.cooldownMinutes ?? 60} 分钟内同一客户只回一次`
      : `现在不回${reason}`;
  }

  // 员工在这里也能开关，省得再去顶栏找
  const quickBtn = $("#autoReplyQuickBtn");
  if (quickBtn) {
    quickBtn.hidden = !isStaffUser();
    quickBtn.textContent = on ? "关闭自动回复" : "开启自动回复";
    quickBtn.classList.toggle("danger", on);
    quickBtn.title = on ? `自动回复开着 · ${settings.reason || ""}。点一下关掉` : "点一下打开：客户发消息时自动回一句";
  }

  const form = $("#autoReplyForm");
  if (!form) return;
  $("#autoReplyEnabled").checked = Boolean(settings.enabled);
  const followBox = $("#autoReplyFollowPresence");
  if (followBox) followBox.checked = settings.followPresence !== false;
  $("#autoReplyTrigger").value = settings.trigger || "offline";
  $("#autoReplyText").value = settings.text || "";
  $("#autoReplyCooldown").value = String(settings.cooldownMinutes ?? 60);
  // 内容和触发条件只有超管能改，员工只能开关
  const canEdit = isSuperAdminUser();
  for (const id of ["autoReplyEnabled", "autoReplyTrigger", "autoReplyText", "autoReplyCooldown", "autoReplyFollowPresence"]) {
    const el = $(`#${id}`);
    if (el) el.disabled = !canEdit;
  }
  const saveBtn = $("#autoReplySaveBtn");
  if (saveBtn) {
    saveBtn.hidden = !canEdit;
    saveBtn.textContent = "保存自动回复";
  }
  const lockNote = $("#autoReplyLockNote");
  if (lockNote) lockNote.hidden = canEdit;
}

async function saveAutoReplySettings(event) {
  event.preventDefault();
  const button = $("#autoReplySaveBtn");
  button.disabled = true;
  button.textContent = "保存中…";
  setChannelError("autoReplyError", "");
  try {
    const data = await api("/api/admin/auto-reply", {
      method: "POST",
      body: {
        enabled: $("#autoReplyEnabled").checked,
        followPresence: Boolean($("#autoReplyFollowPresence")?.checked),
        trigger: $("#autoReplyTrigger").value,
        text: $("#autoReplyText").value,
        cooldownMinutes: Number($("#autoReplyCooldown").value) || 0
      }
    });
    state.channels.autoReply = data.autoReply;
    state.autoReply = data.autoReply;
    renderAutoReplySettings();
    renderAutoReplyToggles();
    showToast(data.autoReply.enabled ? "自动回复已开启" : "自动回复已关闭", "success");
  } catch (error) {
    setChannelError("autoReplyError", error.message);
  } finally {
    button.disabled = false;
    button.textContent = "保存自动回复";
  }
}

const AUTO_REPLY_TRIGGER_LABELS = {
  offline: "没有客服在线时",
  after_hours: "非工作时间",
  always: "每条新消息都回"
};

function isStaffUser() {
  return Boolean(state.me) && state.me.role !== "viewer";
}

async function loadAutoReplyState() {
  if (!isStaffUser()) {
    state.autoReply = null;
    renderAutoReplyToggles();
    return;
  }
  try {
    const data = await api("/api/auto-reply");
    state.autoReply = data.autoReply || null;
    state.autoReplyCanEdit = Boolean(data.canEdit);
  } catch {
    state.autoReply = null;
  }
  renderAutoReplyToggles();
}

function renderAutoReplyToggles() {
  const data = state.autoReply || state.channels.autoReply;
  const show = Boolean(isStaffUser() && data);
  const on = Boolean(data?.active);
  const auto = data?.source === "presence";
  for (const button of $$("[data-auto-reply-toggle]")) {
    button.hidden = !show;
    button.classList.toggle("on", on);
    button.classList.toggle("auto", auto);
    button.setAttribute("aria-pressed", on ? "true" : "false");
    const stateEl = button.querySelector(".ar-state");
    if (stateEl) stateEl.textContent = on ? "开" : "关";
    const reason = data?.reason || "";
    button.title = on
      ? `自动回复开着 · ${reason}。点一下关掉`
      : `自动回复关着 · ${reason}。点一下打开：客户发消息时自动回一句`;
  }
}

let autoReplyToggling = false;
async function toggleAutoReplyQuick() {
  if (autoReplyToggling) return;
  const current = state.autoReply || state.channels.autoReply;
  if (!current) {
    showToast("自动回复状态还没读出来，稍后再点一次", "error");
    return;
  }
  const next = !current.active;
  autoReplyToggling = true;
  for (const button of $$("[data-auto-reply-toggle]")) button.disabled = true;
  try {
    const data = await api("/api/auto-reply/switch", { method: "POST", body: { state: next ? "on" : "off" } });
    state.autoReply = data.autoReply;
    if (state.channels.autoReply) state.channels.autoReply = data.autoReply;
    showToast(next ? "自动回复已开启" : "自动回复已关闭", "success");
    if ($("#autoReplyForm")) renderAutoReplySettings();
  } catch (error) {
    showToast(error.message || "自动回复开关失败", "error");
  } finally {
    autoReplyToggling = false;
    for (const button of $$("[data-auto-reply-toggle]")) button.disabled = false;
    renderAutoReplyToggles();
  }
}

async function testAiConnection() {
  const button = $("#aiTestBtn");
  button.disabled = true;
  button.textContent = "测试中…";
  setChannelError("aiError", "");
  try {
    const data = await api("/api/admin/ai/test", { method: "POST" });
    showToast(`AI 连接成功：${String(data.test?.reply || "OK").slice(0, 40)}`, "success");
  } catch (error) {
    setChannelError("aiError", error.message);
  } finally {
    button.disabled = false;
    button.textContent = "测试连接";
  }
}

async function clearAiKey() {
  if (!window.confirm("确定清除 AI API Key？清除后会关闭 AI 总开关。")) return;
  const button = $("#aiClearBtn");
  button.disabled = true;
  setChannelError("aiError", "");
  try {
    const data = await api("/api/admin/ai", { method: "DELETE" });
    state.channels.ai = data.ai;
    renderAiSettings();
    await loadAiPreferences();
    if (state.active) renderChatHeader();
    showToast("AI API Key 已清除", "success");
  } catch (error) {
    setChannelError("aiError", error.message);
  } finally {
    button.disabled = false;
  }
}

/* ---------- My AI preferences ---------- */
async function loadAiUserPreferences() {
  try {
    const data = await api("/api/ai/preferences");
    state.ai = data.ai || state.ai;
    state.aiPrefs = data.ai || null;
    renderAiUserPreferences();
  } catch (error) {
    setChannelError("aiPrefsError", error.message);
  }
}

function renderAiUserPreferences() {
  const data = state.aiPrefs || state.ai || {};
  const usable = Boolean(data.configured && data.globalEnabled && data.allowed);
  $("#aiUserDot").className = "channel-dot " + (usable && data.enabled ? "on" : "off");
  let text;
  if (!data.configured) text = "管理员尚未配置 AI 服务";
  else if (!data.globalEnabled) text = "管理员已关闭 AI 总开关";
  else if (!data.allowed) text = "管理员尚未给你开通 AI 权限";
  else if (data.enabled) text = `已开启 · ${aiModeLabel(data.mode)}`;
  else text = "已关闭，可在下方开启";
  $("#aiUserStatusText").textContent = text;
  $("#aiUserEnabled").checked = Boolean(data.enabled);
  $("#aiUserEnabled").disabled = !usable;
  $("#aiUserMode").disabled = !usable || !data.enabled;
  $("#aiUserMode").value = data.mode || "auto";
  $("#aiPrefsSave").disabled = !usable;
  $("#openAiAdminBtn").hidden = !isSuperAdminUser();
  let hint = "保存后只影响分配给你的会话。";
  if (!data.allowed) hint = "请联系管理员在「团队」中给你开通 AI 权限。";
  else if (!data.configured) hint = "请联系管理员在「渠道 → AI 自动回复」中配置服务。";
  else if (!data.globalEnabled) hint = "管理员已关闭 AI 总开关，暂时无法使用。";
  $("#aiUserHint").textContent = hint;
}

async function openAiModal() {
  if (!state.me || state.me.role === "viewer") return;
  $("#aiModal").hidden = false;
  setChannelError("aiPrefsError", "");
  await loadAiUserPreferences();
}

async function saveAiUserPreferences(event) {
  event.preventDefault();
  const button = $("#aiPrefsSave");
  button.disabled = true;
  button.textContent = "保存中…";
  setChannelError("aiPrefsError", "");
  try {
    const data = await api("/api/ai/preferences", {
      method: "PATCH",
      body: {
        enabled: $("#aiUserEnabled").checked,
        mode: $("#aiUserMode").value
      }
    });
    state.ai = data.ai;
    state.aiPrefs = data.ai;
    renderAiUserPreferences();
    await loadConversations({ silent: true });
    if (state.active) renderChatHeader();
    showToast("我的 AI 设置已保存", "success");
  } catch (error) {
    setChannelError("aiPrefsError", error.message);
  } finally {
    button.disabled = false;
    button.textContent = "保存我的 AI 设置";
  }
}

/* ---------- AI suggestion ---------- */
async function loadAiSuggestion(conversationId, token = state.threadToken) {
  try {
    const data = await api(`/api/conversations/${conversationId}/ai-suggestion`);
    if (state.activeId !== conversationId || token !== state.threadToken) return;
    state.aiSuggestion = data.suggestion || null;
    renderAiSuggestion();
  } catch {
    if (state.activeId === conversationId) {
      state.aiSuggestion = null;
      renderAiSuggestion();
    }
  }
}

function renderAiSuggestion() {
  const panel = $("#aiSuggestion");
  if (!panel) return;
  const suggestion = state.aiSuggestion;
  if (!suggestion || !state.active || suggestion.conversationId !== state.active.id) {
    panel.hidden = true;
    $("#aiSuggestionText").textContent = "";
    $("#aiSuggestionMeta").textContent = "";
    return;
  }
  panel.hidden = false;
  $("#aiSuggestionText").textContent = suggestion.body;
  $("#aiSuggestionMeta").textContent = suggestion.model
    ? `${suggestion.model} · ${messageTime(suggestion.createdAt)}`
    : messageTime(suggestion.createdAt);
}

// 手动点「AI 草稿」：按当前对话现写一条，写完还能改
async function requestAiDraft() {
  if (!state.active) return;
  const button = $("#aiDraftBtn");
  if (button?.disabled) return;
  if (!state.ai?.configured) {
    showToast("AI 还没配置，先去「管理 → AI」填接口地址和 Key", "error");
    return;
  }
  const original = button.textContent;
  button.disabled = true;
  button.textContent = "生成中…";
  try {
    const data = await api(`/api/conversations/${state.active.id}/ai-draft`, { method: "POST" });
    if (data.suggestion) {
      state.aiSuggestion = data.suggestion;
      renderAiSuggestion();
      showToast("草稿写好了，改完再发", "success");
    }
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}

async function updateAiSuggestion(status) {
  if (!state.active || !state.aiSuggestion) return;
  const suggestion = state.aiSuggestion;
  try {
    await api(`/api/conversations/${state.active.id}/ai-suggestion/${suggestion.id}`, {
      method: "PATCH",
      body: { status }
    });
    state.aiSuggestion = null;
    renderAiSuggestion();
  } catch (error) {
    showToast(error.message, "error");
  }
}

function useAiSuggestion() {
  const suggestion = state.aiSuggestion;
  if (!suggestion) return;
  const input = $("#messageInput");
  input.value = suggestion.body;
  updateCharCount();
  autoResize(input);
  input.focus();
  updateAiSuggestion("used");
}

function dismissAiSuggestion() {
  updateAiSuggestion("dismissed");
}

/* ---------- Team ---------- */
async function openGroupsModal() {
  if (!isAdminUser()) return;
  $("#groupsModal").hidden = false;
  $("#createGroupError").hidden = true;
  $("#createGroupBox").hidden = !isSuperAdminUser();
  state.generatedInvites.clear();
  renderBuildStamp();
  if (isSuperAdminUser() && !(state.admin?.users || []).length) await loadAdminUsers();
  await loadGroupAccounts();
  await loadGroups();
}

async function loadGroups() {
  try {
    await ensureRegionsLoaded();
    const data = await api("/api/groups");
    state.groups = data.groups || [];
    renderGroups();
  } catch (error) {
    showToast(error.message, "error");
  }
}

function leaderOptions(group) {
  const users = (state.admin?.users || [])
    .filter(user => user.active && user.role !== "super_admin")
    .sort((a, b) => String(a.displayName || a.username).localeCompare(String(b.displayName || b.username), "zh"));
  if (!users.length) return `<option value="" disabled>还没有可设为管理员的账号</option>`;
  return users.map(user => {
    const label = `${user.displayName || user.username}（${user.username}${user.role === "admin" ? " · 管理员" : ""}）`;
    const selected = Number(user.id) === Number(group.leaderId) ? " selected" : "";
    return `<option value="${user.id}"${selected}>${escapeHtml(label)}</option>`;
  }).join("");
}

async function loadGroupAccounts() {
  try {
    const data = await api("/api/accounts");
    state.poolAccounts = data.accounts || [];
  } catch {
    state.poolAccounts = [];
  }
}

function accountChannelName(account) {
  if (account.channel === "whatsapp_web") return "WhatsApp 个人号";
  if (account.channel === "telegram_bot") return "Telegram Bot";
  if (account.channel === "facebook") return "Facebook";
  return "飞机号";
}

function groupAccountsHtml(group, canUnbind = false) {
  const bound = state.poolAccounts.filter(account => Number(account.groupId) === Number(group.id));
  const boundIds = new Set(bound.map(account => Number(account.id)));
  const options = state.poolAccounts
    .filter(account => !boundIds.has(Number(account.id)))
    .map(account => {
      const owner = account.groupName ? `（现在在 ${account.groupName}）` : "";
      return `<option value="${account.id}">${escapeHtml(`${accountChannelName(account)} · ${account.label || account.displayName || "账号"}${owner}`)}</option>`;
    })
    .join("");

  const rows = bound.length
    ? bound.map(account => `
        <div class="group-account">
          <span class="group-account-name">${escapeHtml(`${accountChannelName(account)} · ${account.label || account.displayName || "账号"}`)}</span>
          <span class="group-account-state">${escapeHtml(accountStatusLabel(account))}</span>
          ${canUnbind ? `<button class="link-button" type="button" data-group-action="unbind-account" data-account-id="${account.id}">解绑</button>` : ""}
        </div>`).join("")
    : `<div class="group-account-empty">这个组还没有接单号，客户进不来。在下面选一个号绑定。</div>`;

  const picker = state.poolAccounts.length
    ? `<div class="group-account-bind">
         <select data-group-account-select>${options || `<option value="">没有可绑定的号</option>`}</select>
         <button class="ghost" type="button" data-group-action="bind-account">绑定到本组</button>
       </div>`
    : `<div class="channel-note">还没有任何接单号。先去顶栏「上号」扫码挂一个飞机号。</div>`;

  return `<div class="group-accounts">
      ${rows}
      ${picker}
    </div>`;
}

function inviteBoxHtml(invite) {
  const inviteLink = `${location.origin}/app?invite=${encodeURIComponent(invite.code)}`;
  return `邀请码 <code>${escapeHtml(invite.code)}</code>
        <button class="link-button" type="button" data-copy-code="${escapeHtml(invite.code)}">复制邀请码</button>
        <button class="link-button" type="button" data-copy-code="${escapeHtml(inviteLink)}">复制直达链接</button>
        <div class="channel-note">直接把这个链接发给管理员，点开自动填好邀请码：<br><code>${escapeHtml(inviteLink)}</code></div>
        <span class="channel-note">${invite.asLeader
          ? "换管理员码：新注册的人自动接任管理员，原管理员降为普通客服。一次性使用。"
          : "一次性使用；生成新码会让这张码作废。"}</span>`;
}

function renderBuildStamp() {
  const target = document.querySelector("[data-build-stamp]");
  if (!target) return;
  const src = document.querySelector('script[src*="/app.js"]')?.getAttribute("src") || "";
  const version = new URLSearchParams(src.split("?")[1] || "").get("v") || "无版本号";
  target.textContent = version;
}

async function loadAdminPlans() {
  const box = $("#adminPlanList");
  if (!box) return;
  try {
    const data = await api("/api/groups");
    state.groups = data.groups || [];
    box.replaceChildren();
    if (!state.groups.length) {
      const empty = document.createElement("p");
      empty.className = "admin-empty";
      empty.textContent = isSuperAdminUser() ? "还没有分组，先建组再开通套餐。" : "你还没有被加入分组。";
      box.appendChild(empty);
      return;
    }
    for (const group of state.groups) {
      const plan = group.plan || {};
      const row = document.createElement("div");
      row.className = "admin-kv-row";
      const name = document.createElement("span");
      name.textContent = group.name;
      const value = document.createElement("strong");
      if (plan.tier) {
        const expires = String(plan.expiresAt || "").slice(0, 10);
        value.textContent = plan.expired
          ? `${plan.seats} 席 · 已到期 ${expires}`
          : `${plan.seats} 席 · 剩 ${plan.daysLeft} 天（${expires} 到期）`;
        if (plan.expired) value.className = "admin-plan-expired";
      } else {
        value.textContent = "未开通套餐";
      }
      row.append(name, value);
      box.appendChild(row);
    }
  } catch (error) {
    showToast(error.message, "error");
  }
}

function renderGroups() {
  const list = $("#groupList");
  if (!list) return;
  const groups = state.groups || [];
  if (!groups.length) {
    list.innerHTML = `<p class="channel-note">还没有分组。${isSuperAdminUser() ? "先创建分组，再生成邀请码发给管理员。" : "请联系超级管理员把你加入分组。"}</p>`;
    return;
  }
  const canManage = isSuperAdminUser();
  const openSections = new Set();
  for (const section of list.querySelectorAll("details.group-section[open]")) {
    openSections.add(`${section.closest(".group-card")?.dataset.groupId}:${section.dataset.section}`);
  }
  const openAttr = (groupId, name) => (openSections.has(`${groupId}:${name}`) ? " open" : "");

  list.innerHTML = groups.map(group => {
    const generatedInvite = state.generatedInvites.get(group.id) || null;
    const assignment = group.assignment || {};
    const plan = group.plan || {};
    const planTierOptions = PLAN_TIER_CHOICES.map(tier =>
      `<option value="${tier}"${Number(plan.tier) === tier ? " selected" : ""}>${tier} 客服 + 5 统计员</option>`
    ).join("");
    const boundCount = state.poolAccounts.filter(account => Number(account.groupId) === Number(group.id)).length;
    const strategyText = assignment.strategy === "round_robin" ? "轮询" : "当前接待最少";
    const planBadge = plan.tier
      ? (plan.expired
        ? `<span class="group-tag warn">已到期 ${escapeHtml(String(plan.expiresAt || "").slice(0, 10))}</span>`
        : `<span class="group-tag ok">剩 ${plan.daysLeft} 天</span>`)
      : `<span class="group-tag warn">未开通</span>`;
    const planSummary = plan.tier
      ? `${plan.agentLimit} 客服 · ${plan.viewerLimit} 统计员 · ${plan.expired ? "已到期" : `剩 ${plan.daysLeft} 天`}`
      : "未开通（按默认 5 个客服）";
    const planNote = plan.tier
      ? `本组可建 ${plan.agentLimit} 个客服 + ${plan.viewerLimit} 个统计员（管理员占 1 席），${escapeHtml(String(plan.expiresAt || "").slice(0, 10))} 到期。`
      : "未开通套餐时按旧上限（默认 5 个客服）执行。";
    const leaderText = group.leaderName ? escapeHtml(group.leaderName) : "待邀请";
    const assignHint = canManage
      ? "组内接待规则由本组组长设置，超级管理员只读。"
      : "超过上限时不能再派新客户；关闭会话不占名额。";
    return `
      <article class="group-card" data-group-id="${group.id}">
        <header class="group-card-head">
          <div class="group-card-title">
            <strong>${escapeHtml(group.name)}</strong>
            <span class="group-tag ${group.active ? "ok" : "warn"}">${group.active ? "启用" : "已停用"}</span>
            ${planBadge}
          </div>
          ${canManage ? `
          <div class="group-card-actions">
            <button class="ghost" type="button" data-group-action="toggle">${group.active ? "停用分组" : "启用分组"}</button>
            <button class="ghost danger" type="button" data-group-action="delete">删除分组</button>
          </div>` : ""}
        </header>
        <p class="group-card-meta">管理员 ${leaderText} · 成员 ${group.memberCount} · 客服 ${group.agentCount} · 接单号 ${boundCount}</p>
        ${canManage ? `
        <label class="group-region-row">本组地区
          <select data-group-region="${group.id}">${accountRegionOptions(group.defaultRegion)}</select>
        </label>` : ""}

        <details class="group-section" data-section="plan"${openAttr(group.id, "plan")}>
          <summary class="group-section-head">
            <span class="group-section-title">套餐与期限</span>
            <span class="group-section-badge">${planSummary}</span>
          </summary>
          <div class="group-section-body">
            ${canManage ? `
            <div class="group-field-row">
              <label class="group-field">档位
                <select data-group-plan-tier>
                  <option value="">未开通</option>
                  ${planTierOptions}
                </select>
              </label>
              <label class="group-field">到期日期
                <input type="date" data-group-plan-date value="${plan.expiresAt ? escapeHtml(String(plan.expiresAt).slice(0, 10)) : ""}">
              </label>
              <div class="group-field-actions">
                <button class="primary" type="button" data-group-action="save-plan">保存套餐</button>
                <button class="ghost" type="button" data-group-action="renew-plan">续 1 个月</button>
              </div>
            </div>` : ""}
            <p class="group-hint">${planNote}</p>
          </div>
        </details>

        ${canManage ? `
        <details class="group-section" data-section="leader"${openAttr(group.id, "leader")}>
          <summary class="group-section-head">
            <span class="group-section-title">管理员</span>
            <span class="group-section-badge">${leaderText}</span>
          </summary>
          <div class="group-section-body">
            <div class="group-field-row">
              <label class="group-field grow">指定管理员
                <select data-group-leader>
                  <option value="">（不设管理员）</option>
                  ${leaderOptions(group)}
                </select>
              </label>
              <div class="group-field-actions">
                <button class="ghost" type="button" data-group-action="set-leader">设为管理员</button>
              </div>
            </div>
            <p class="group-hint">直接把人提成管理员，不用发邀请码；原管理员自动降为客服。</p>
          </div>
        </details>` : ""}

        ${canManage || isAdminUser() ? `
        <details class="group-section" data-section="accounts"${openAttr(group.id, "accounts")}>
          <summary class="group-section-head">
            <span class="group-section-title">本组接单号</span>
            <span class="group-section-badge">${boundCount ? `${boundCount} 个号` : "还没绑号"}</span>
          </summary>
          <div class="group-section-body">
            <p class="group-hint">客户从这里进来，自动派给本组客服。</p>
            ${groupAccountsHtml(group, canManage)}
          </div>
        </details>` : ""}

        <details class="group-section" data-section="assignment"${openAttr(group.id, "assignment")}>
          <summary class="group-section-head">
            <span class="group-section-title">接待规则</span>
            <span class="group-section-badge">${assignment.enabled ? `${strategyText} · 每人 ${Number(assignment.maxActive) || 1} 个` : "未开启自动分配"}</span>
          </summary>
          <div class="group-section-body">
            <label class="checkline group-checkline">
              <input type="checkbox" data-group-field="enabled" ${assignment.enabled ? "checked" : ""}${canManage ? " disabled" : ""}>
              <span>新客户会话自动分配给本组客服</span>
            </label>
            <div class="group-field-row">
              <label class="group-field">分配策略
                <select data-group-field="strategy"${canManage ? " disabled" : ""}>
                  <option value="least_active" ${assignment.strategy === "least_active" ? "selected" : ""}>当前接待最少</option>
                  <option value="round_robin" ${assignment.strategy === "round_robin" ? "selected" : ""}>轮询</option>
                </select>
              </label>
              <label class="group-field narrow">每人上限
                <input type="number" min="1" max="50" step="1" data-group-field="maxActive" value="${Number(assignment.maxActive) || 1}"${canManage ? " disabled" : ""}>
              </label>
              ${canManage ? "" : `<div class="group-field-actions">
                <button class="ghost" type="button" data-group-action="save-assignment">保存规则</button>
              </div>`}
            </div>
            <p class="group-hint">${assignHint}</p>
          </div>
        </details>

        ${canManage ? `
        <details class="group-section" data-section="invite"${openAttr(group.id, "invite") || (state.openInviteGroups.has(group.id) ? " open" : "")}>
          <summary class="group-section-head">
            <span class="group-section-title">邀请码</span>
            <span class="group-section-badge">${generatedInvite ? "已生成，待使用" : "未生成"}</span>
          </summary>
          <div class="group-section-body">
            <div class="group-field-row">
              <div class="group-field-actions">
                <button class="ghost" type="button" data-group-action="invite">生成管理员邀请码</button>
                <button class="ghost" type="button" data-group-action="replace-leader">换管理员 / 重新发码</button>
              </div>
            </div>
            <div class="group-invite"${generatedInvite ? "" : " hidden"}>${generatedInvite ? inviteBoxHtml(generatedInvite) : ""}</div>
          </div>
        </details>` : ""}
      </article>`;
  }).join("");
}

async function handleGroupAction(button) {
  const card = button.closest("[data-group-id]");
  if (!card) return;
  const groupId = Number(card.dataset.groupId);
  const group = (state.groups || []).find(item => item.id === groupId);
  const action = button.dataset.groupAction;
  try {
    if (action === "invite" || action === "replace-leader") {
      const asLeader = action === "replace-leader";
      if (asLeader) {
        const currentLeader = group?.leaderName ? `当前管理员是「${group.leaderName}」` : "这个组还没有管理员";
        const ok = window.confirm(
          `${currentLeader}。\n生成「换管理员」邀请码后：\n· 之前的邀请码立即作废\n· 新管理员注册成功后自动接任\n· 原管理员降为普通客服并退出登录\n\n确定生成？`
        );
        if (!ok) return;
      }
      const data = await api(`/api/groups/${groupId}/invites`, { method: "POST", body: { asLeader } });
      state.generatedInvites.set(groupId, data.invite);
      state.openInviteGroups.add(groupId);
      showToast(asLeader ? "换管理员邀请码已生成" : "邀请码已生成", "success");
      await loadGroups();
      return;
    }
    if (action === "bind-account") {
      const select = card.querySelector("[data-group-account-select]");
      const accountId = select ? Number(select.value) : 0;
      if (!accountId) return;
      const account = (state.poolAccounts || []).find(item => Number(item.id) === accountId);
      const name = account ? `${accountChannelName(account)} · ${account.label || account.displayName || "账号"}` : "该账号";
      const move = account?.groupName ? `\n\n它现在挂在「${account.groupName}」，绑定后会转到本组，历史客户也会一起转过来。` : "";
      if (!window.confirm(`把「${name}」绑定到「${group?.name}」？${move}`)) return;
      await api(`/api/accounts/${accountId}`, { method: "PATCH", body: { groupId } });
      showToast(`已绑定：${name}`, "success");
      await Promise.all([loadGroupAccounts(), loadGroups()]);
      return;
    }
    if (action === "unbind-account") {
      const accountId = Number(button.dataset.accountId || 0);
      if (!accountId) return;
      const account = (state.poolAccounts || []).find(item => Number(item.id) === accountId);
      const name = account ? `${accountChannelName(account)} · ${account.label || account.displayName || "账号"}` : "该账号";
      if (!window.confirm(`把「${name}」从「${group?.name}」解绑？\n\n解绑后这个号进来的客户不再自动派给本组。`)) return;
      await api(`/api/accounts/${accountId}`, { method: "PATCH", body: { groupId: null } });
      showToast(`已解绑：${name}`, "success");
      await Promise.all([loadGroupAccounts(), loadGroups()]);
      return;
    }
    if (action === "set-leader") {
      const select = card.querySelector("[data-group-leader]");
      const raw = select ? select.value : "";
      const userId = raw ? Number(raw) : null;
      const target = userId ? (state.admin?.users || []).find(user => Number(user.id) === userId) : null;
      const targetName = target ? (target.displayName || target.username) : "";
      const message = userId
        ? `把「${targetName}」设为「${group?.name}」的管理员？\n\n· 他的角色会变成管理员\n· 原管理员（如有）降为普通客服并退出登录`
        : `取消「${group?.name}」的管理员设置？\n\n原管理员会降为普通客服并退出登录。`;
      if (!window.confirm(message)) return;
      await api(`/api/groups/${groupId}/leader`, { method: "POST", body: { userId } });
      showToast(userId ? `已设为管理员：${targetName}` : "已取消管理员", "success");
      await Promise.all([loadGroups(), isAdminUser() ? loadUsers() : Promise.resolve()]);
      return;
    }
    if (action === "save-plan") {
      const tierRaw = card.querySelector("[data-group-plan-tier]")?.value || "";
      const dateRaw = card.querySelector("[data-group-plan-date]")?.value || "";
      const tier = tierRaw ? Number(tierRaw) : null;
      const body = { tier };
      if (dateRaw) body.expiresAt = new Date(`${dateRaw}T23:59:59`).toISOString();
      else if (tier) body.months = 1;
      const label = tier ? `${tier} 个客服席位（含管理员）+ 5 个统计员` : "不开通套餐";
      if (!window.confirm(`把「${group?.name}」设为${label}？`)) return;
      await api(`/api/groups/${groupId}/plan`, { method: "PUT", body });
      showToast("套餐已更新", "success");
      await Promise.all([loadGroups(), loadMe()]);
      return;
    }
    if (action === "renew-plan") {
      if (!group?.plan?.tier) {
        showToast("先选好套餐档位并保存，再续期", "error");
        return;
      }
      await api(`/api/groups/${groupId}/plan`, { method: "PUT", body: { tier: group.plan.tier, months: 1 } });
      showToast("已续期 1 个月", "success");
      await loadGroups();
      return;
    }
    if (action === "delete") {
      if (!group) return;
      const agentCount = Number(group.agentCount) || 0;
      if (!window.confirm(`第 1 步 / 共 3 步：要删除分组「${group.name}」吗？`)) return;
      if (!window.confirm(`第 2 步 / 共 3 步：组内 ${agentCount} 个客服会变成「未分组」，历史会话和客户资料保留不删。继续？`)) return;
      const typed = window.prompt(`第 3 步 / 共 3 步：请输入分组名称「${group.name}」以确认删除`);
      if (typed === null) return;
      if (typed.trim() !== group.name) {
        window.alert("名称不一致，已取消删除。");
        return;
      }
      const data = await api(`/api/groups/${groupId}`, { method: "DELETE", body: { name: group.name } });
      showToast(`分组「${data.result.name}」已删除，${data.result.users} 个客服转为未分组`, "success");
      await Promise.all([loadGroups(), isAdminUser() ? loadUsers() : Promise.resolve()]);
      return;
    }
    if (action === "toggle") {
      await api(`/api/groups/${groupId}`, { method: "PATCH", body: { active: !group?.active } });
      await loadGroups();
      return;
    }
    if (action === "save-assignment") {
      const data = await api(`/api/groups/${groupId}/assignment`, {
        method: "PUT",
        body: {
          enabled: card.querySelector('[data-group-field="enabled"]').checked,
          strategy: card.querySelector('[data-group-field="strategy"]').value,
          maxActive: Number(card.querySelector('[data-group-field="maxActive"]').value) || 1
        }
      });
      if (group) group.assignment = data.assignment;
      showToast("分配规则已保存", "success");
    }
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function copyInviteCode(code) {
  try {
    await navigator.clipboard.writeText(code);
    showToast("邀请码已复制", "success");
  } catch {
    showToast(`邀请码：${code}`, "info");
  }
}

async function openTeamModal() {
  if (!isAdminUser()) return;
  $("#teamModal").hidden = false;
  $("#teamOpenGroups").hidden = isSuperAdminUser();
  $("#teamAutoFold").hidden = !isSuperAdminUser() && !state.me?.groupId;
  $("#teamAutoTitle").textContent = isSuperAdminUser() ? "平台默认自动分配" : "本组接待规则";
  $("#teamAutoScope").hidden = !isSuperAdminUser();
  renderGroupReplyLanguage();
  renderGroupRegion();
  $("#createUserError").hidden = true;
  setChannelError("assignmentError", "");
  const adminOption = $("#newRole")?.querySelector('option[value="admin"]');
  if (adminOption) adminOption.disabled = !isSuperAdminUser();
  renderTeamPlan();
  await Promise.all([
    loadTeamUsers(),
    loadAssignmentSettings(),
    (state.groups || []).length ? Promise.resolve() : loadGroups()
  ]);
  renderTeamUsers();
}

function renderGroupReplyLanguage() {
  const block = $("#teamLanguageFold");
  const select = $("#groupReplyLanguage");
  if (!block || !select) return;
  // 平台默认只对没有分组的会话生效，这个设置是分组级的
  block.hidden = isSuperAdminUser() || !state.me?.groupId;
  if (block.hidden) return;
  setChannelError("groupReplyLanguageError", "");

  const group = (state.groups || []).find(item => Number(item.id) === Number(state.me.groupId));
  const current = group?.defaultReplyLanguage || state.groupReplyLanguage || "auto";
  const languages = orderedLanguages(
    (state.translate?.languages || []).length
      ? state.translate.languages
      : FALLBACK_LANGUAGES.map(([code, label]) => ({ code, label })),
    state.translate?.recentLanguages
  );

  select.replaceChildren();
  const auto = document.createElement("option");
  auto.value = "auto";
  auto.textContent = "跟随客户（按客户说的语言回）";
  select.appendChild(auto);
  for (const item of languages) {
    const option = document.createElement("option");
    option.value = item.code;
    option.textContent = item.label;
    select.appendChild(option);
  }
  select.value = [...select.options].some(option => option.value === current) ? current : "auto";
  const meta = $("#teamLanguageMeta");
  if (meta) meta.textContent = select.selectedOptions[0]?.textContent || "跟随客户";
}

// 本组接哪个国家：组长自己设，客户没手机号时按它算当地时间
async function renderGroupRegion() {
  const block = $("#teamRegionFold");
  const select = $("#groupRegion");
  if (!block || !select) return;
  block.hidden = isSuperAdminUser() || !state.me?.groupId;
  if (block.hidden) return;
  setChannelError("groupRegionError", "");
  await ensureRegionsLoaded();

  const group = (state.groups || []).find(item => Number(item.id) === Number(state.me.groupId));
  const current = group?.defaultRegion || state.groupRegion || "";
  select.innerHTML = accountRegionOptions(current);
  select.value = [...select.options].some(option => option.value === current) ? current : "";
  const meta = $("#teamRegionMeta");
  if (meta) meta.textContent = select.selectedOptions[0]?.textContent || "未指定";
}

// 保存本组地区（组长面板和超管的分组卡片共用）
async function putGroupRegion(groupId, regionTz) {
  const data = await api(`/api/groups/${groupId}/region`, { method: "PUT", body: { region: regionTz } });
  const group = (state.groups || []).find(item => Number(item.id) === Number(groupId));
  if (group) group.defaultRegion = data.group?.defaultRegion || "";
  return data.group;
}

async function saveGroupRegion(event) {
  event.preventDefault();
  const groupId = state.me?.groupId;
  if (!groupId) return;
  const region = $("#groupRegion").value || "";
  try {
    const group = await putGroupRegion(groupId, region);
    state.groupRegion = group?.defaultRegion || "";
    showToast(state.groupRegion ? "本组地区已保存，客户当地时间按它算" : "本组地区已取消，改回按客户语言猜", "success");
    renderGroupRegion();
    await loadConversations({ silent: true });
  } catch (error) {
    setChannelError("groupRegionError", error.message);
  }
}

async function saveGroupReplyLanguage(event) {
  event.preventDefault();
  const groupId = state.me?.groupId;
  if (!groupId) return;
  const language = $("#groupReplyLanguage").value || "auto";
  try {
    const data = await api(`/api/groups/${groupId}/reply-language`, { method: "PUT", body: { language } });
    state.groupReplyLanguage = data.group?.defaultReplyLanguage || language;
    const group = (state.groups || []).find(item => Number(item.id) === Number(groupId));
    if (group) group.defaultReplyLanguage = state.groupReplyLanguage;
    showToast("本组默认回复语言已保存", "success");
    if (state.active) renderReplyLanguageOptions(state.active);
  } catch (error) {
    setChannelError("groupReplyLanguageError", error.message);
  }
}

async function loadAssignmentSettings() {
  if ($("#teamAutoFold").hidden) return;
  try {
    const groupId = assignmentScopeGroupId();
    const data = groupId
      ? await api(`/api/groups/${groupId}/assignment`)
      : await api("/api/admin/assignment");
    renderAssignmentSettings(data.assignment);
  } catch (error) {
    setChannelError("assignmentError", error.message);
  }
}

function renderAssignmentSettings(settings) {
  state.assignment = settings || state.assignment;
  state.assignment.rules = Array.isArray(state.assignment.rules) ? state.assignment.rules : [];
  $("#autoAssignEnabled").checked = Boolean(state.assignment.enabled);
  $("#autoAssignStrategy").value = state.assignment.strategy || "least_active";
  $("#autoAssignMax").value = Number(state.assignment.maxActive ?? 1);
  $("#autoAssignOnlineOnly").checked = Boolean(state.assignment.onlineOnly);
  $("#autoAssignEscalate").value = Number(state.assignment.escalateMinutes || 0);
  renderDispatchRules();
  renderTeamAutoMeta();
}

const STRATEGY_LABELS = {
  least_active: "当前接待最少",
  round_robin: "轮流",
  least_backlog: "未读积压最少"
};

function renderTeamAutoMeta() {
  const meta = $("#teamAutoMeta");
  if (!meta) return;
  const settings = state.assignment || {};
  if (!settings.enabled) {
    meta.textContent = "未开启";
    return;
  }
  const bits = [STRATEGY_LABELS[settings.strategy] || "当前接待最少"];
  bits.push(settings.onlineOnly ? "只派在线" : "不看在线");
  bits.push(Number(settings.maxActive) > 0 ? `每人上限 ${settings.maxActive}` : "不限接待数");
  if (Number(settings.escalateMinutes) > 0) bits.push(`${settings.escalateMinutes} 分钟超时升级`);
  meta.textContent = bits.join(" · ");
}

function dispatchRuleAgents() {
  const myGroup = assignmentScopeGroupId();
  return (state.teamUsers || state.users || [])
    .filter(user => user.active !== false && user.role === "agent")
    // 超管配的是全局默认，分组也会继承，所以候选列全站客服；组长只列本组
    .filter(user => myGroup === null || (user.groupId ? Number(user.groupId) : null) === myGroup);
}

function renderDispatchRules() {
  const list = $("#dispatchRuleList");
  const select = $("#dispatchRuleAgent");
  if (!list || !select) return;
  const agents = dispatchRuleAgents();
  const rules = state.assignment?.rules || [];

  select.innerHTML = "";
  if (!agents.length) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = "本组还没有客服";
    select.appendChild(option);
  }
  for (const user of agents) {
    const option = document.createElement("option");
    option.value = String(user.id);
    option.textContent = user.displayName;
    select.appendChild(option);
  }

  list.innerHTML = "";
  if (!rules.length) {
    const empty = document.createElement("li");
    empty.className = "dispatch-rule-empty";
    empty.textContent = "还没有规则，所有会话按上面的策略派。";
    list.appendChild(empty);
    return;
  }
  for (const [index, rule] of rules.entries()) {
    const item = document.createElement("li");
    item.className = "dispatch-rule-item";
    const agent = agents.find(user => Number(user.id) === Number(rule.agentId));
    const label = rule.channel ? `渠道 ${rule.channel}` : `标签「${rule.tag}」`;
    const text = document.createElement("span");
    text.textContent = `${label} → ${agent ? agent.displayName : `#${rule.agentId}（客服已停用）`}`;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "dispatch-rule-remove";
    remove.textContent = "删除";
    remove.addEventListener("click", () => {
      state.assignment.rules.splice(index, 1);
      renderDispatchRules();
    });
    item.append(text, remove);
    list.appendChild(item);
  }
}

function addDispatchRule() {
  const type = $("#dispatchRuleType").value;
  const value = $("#dispatchRuleValue").value.trim();
  const agentId = Number($("#dispatchRuleAgent").value);
  if (!value) {
    showToast("先填渠道或标签", "error");
    return;
  }
  if (!agentId) {
    showToast("先选一个客服", "error");
    return;
  }
  state.assignment.rules = state.assignment.rules || [];
  state.assignment.rules.push(type === "tag" ? { tag: value, agentId } : { channel: value, agentId });
  $("#dispatchRuleValue").value = "";
  renderDispatchRules();
}

function assignmentScopeGroupId() {
  return isSuperAdminUser() ? null : state.me?.groupId || null;
}

async function saveAssignmentSettings(event) {
  event.preventDefault();
  const button = $("#autoAssignSaveBtn");
  button.disabled = true;
  button.textContent = "保存中…";
  setChannelError("assignmentError", "");
  try {
    const groupId = assignmentScopeGroupId();
    const endpoint = groupId ? `/api/groups/${groupId}/assignment` : "/api/admin/assignment";
    const method = groupId ? "PUT" : "POST";
    const data = await api(endpoint, {
      method,
      body: {
        enabled: $("#autoAssignEnabled").checked,
        strategy: $("#autoAssignStrategy").value,
        maxActive: Number($("#autoAssignMax").value) || 0,
        onlineOnly: $("#autoAssignOnlineOnly").checked,
        escalateMinutes: Number($("#autoAssignEscalate").value) || 0,
        rules: state.assignment?.rules || []
      }
    });
    renderAssignmentSettings(data.assignment);
    showToast(data.assignment.enabled ? "自动分配已开启" : "自动分配已关闭", "success");
  } catch (error) {
    setChannelError("assignmentError", error.message);
  } finally {
    button.disabled = false;
    button.textContent = "保存自动分配";
  }
}

async function loadTeamUsers() {
  try {
    const data = await api("/api/users?includeInactive=1");
    state.teamUsers = data.users;
    renderTeamUsers();
  } catch (error) {
    showToast(error.message, "error");
  }
}

// 客服的接待上限：分组自己的规则优先，没配就回落到全局设置
function userCapacity(user) {
  // 服务端下发的 capacity 就是派单时真正拦截的上限，优先用它
  if (user?.capacity !== undefined && user?.capacity !== null) return Number(user.capacity) || 0;
  const groupId = user?.groupId ? Number(user.groupId) : null;
  const group = groupId ? (state.groups || []).find(item => Number(item.id) === groupId) : null;
  // 0 = 还没拿到规则，调用方只显示占用、不做拦截
  return Number(group?.assignment?.maxActive) || Number(state.assignment?.maxActive) || 0;
}

function renderTeamSummary() {
  const el = $("#teamSummary");
  if (!el) return;
  const members = state.teamUsers || [];
  const serviceable = members.filter(user => user.active && ["agent", "admin"].includes(user.role));
  const agents = serviceable.filter(user => user.accepting !== false);
  const paused = serviceable.length - agents.length;
  const busy = agents.reduce((sum, user) => sum + Number(user.activeConversationCount || 0), 0);
  const caps = agents.map(userCapacity);
  const cap = caps.every(Boolean) ? caps.reduce((sum, item) => sum + item, 0) : 0;
  const idle = agents.filter((user, index) => !caps[index] || Number(user.activeConversationCount || 0) < caps[index]).length;
  const unassigned = state.counts?.unassigned ?? 0;
  const pausedHint = paused ? ` · 暂不接待 ${paused} 人` : "";
  el.textContent = agents.length
    ? `可接待 ${agents.length} 人 · 接待中 ${cap ? `${busy}/${cap}` : busy}${cap ? "" : "（不限）"} · 空闲 ${idle} 人${pausedHint} · 未分配会话 ${unassigned}`
    : `还没有可接待的客服${pausedHint} · 未分配会话 ${unassigned}`;
}

function renderTeamUsers() {
  const list = $("#teamList");
  list.replaceChildren();
  renderTeamSummary();

  for (const user of state.teamUsers) {
    const row = document.createElement("div");
    row.className = "team-row" + (user.active ? "" : " inactive");

    const avatar = document.createElement("div");
    avatar.className = "avatar";
    avatar.style.setProperty("--hue", hueFor(user.displayName));
    avatar.textContent = initials(user.displayName);

    const info = document.createElement("div");
    info.className = "team-info";
    const name = document.createElement("strong");
    name.textContent = user.displayName + (user.id === state.me.id ? "（我）" : "");
    const username = document.createElement("span");
    username.textContent = "@" + user.username + " · " + roleLabel(user.role) + (user.active ? "" : " · 已停用");
    info.append(name, username);
    if (user.active && ["agent", "admin"].includes(user.role)) {
      const paused = user.accepting === false;
      const cap = userCapacity(user);
      const load = Number(user.activeConversationCount || 0);
      const full = cap > 0 && load >= cap;
      const badge = document.createElement("span");
      badge.className = "team-load" + (paused ? " paused" : full ? " full" : load ? "" : " idle");
      badge.textContent = paused
        ? `暂不接待 · 手上 ${load}`
        : full
          ? `已满 ${load}/${cap}`
          : `${load ? "接待中" : "空闲"} ${load}${cap > 0 ? `/${cap}` : " · 不限"}`;
      info.append(badge);
    }

    const controls = document.createElement("div");
    controls.className = "team-controls";

    const aiPermission = document.createElement("label");
    aiPermission.className = "ai-permission";
    aiPermission.title = "允许该员工使用 AI 助手";
    const aiPermissionBox = document.createElement("input");
    aiPermissionBox.type = "checkbox";
    aiPermissionBox.checked = ["admin", "super_admin"].includes(user.role) ? true : Boolean(user.aiAllowed);
    aiPermissionBox.disabled = ["admin", "super_admin"].includes(user.role) || !user.active;
    aiPermissionBox.addEventListener("change", () => {
      updateTeamUser(user.id, { aiAllowed: aiPermissionBox.checked });
    });
    aiPermission.append(aiPermissionBox, document.createTextNode("允许 AI"));

    const role = document.createElement("select");
    role.setAttribute("aria-label", "角色");
    role.innerHTML = '<option value="agent">客服</option><option value="viewer">统计员</option><option value="admin">管理员</option>';
    role.value = user.role;
    role.disabled = !user.active;
    const adminOption = role.querySelector('option[value="admin"]');
    if (adminOption) adminOption.disabled = !isSuperAdminUser();
    if (!isSuperAdminUser()) role.title = "管理员可以把成员设为客服或统计员";
    role.addEventListener("change", () => updateTeamUser(user.id, { role: role.value }));

    const pause = document.createElement("button");
    pause.type = "button";
    pause.className = "mini-button";
    pause.textContent = user.accepting === false ? "恢复接待" : "暂停接待";
    pause.title = "暂停后自动派单不会派给这位同事，手上已有的会话不动";
    pause.disabled = !user.active || user.role === "viewer";
    pause.addEventListener("click", () => updateTeamUser(user.id, { accepting: user.accepting === false }));

    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "mini-button" + (user.active ? " danger" : "");
    toggle.textContent = user.active ? "停用" : "启用";
    toggle.disabled = user.id === state.me.id;
    toggle.addEventListener("click", () => updateTeamUser(user.id, { active: !user.active }));

    const reset = document.createElement("button");
    reset.type = "button";
    reset.className = "mini-button";
    reset.textContent = "重置密码";
    reset.addEventListener("click", () => resetUserPassword(user));

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "mini-button danger";
    remove.textContent = "删除";
    remove.hidden = !isSuperAdminUser();
    remove.disabled = user.id === state.me.id;
    remove.addEventListener("click", () => deleteUserAccount(user));

    controls.append(aiPermission, role, pause, toggle, reset, remove);
    row.append(avatar, info, controls);
    list.appendChild(row);
  }
}

async function updateTeamUser(id, payload) {
  try {
    const data = await api(`/api/users/${id}`, { method: "PATCH", body: payload });
    if (data.user.id === state.me.id) {
      applyMe(data.user);
      $("#currentUser").textContent = `${state.me.displayName} · ${roleLabel(state.me.role)}`;
      $("#accountsBtn").hidden = !isGroupLeaderUser();
      $("#adminBtn").hidden = !isSuperAdminUser();
      $("#teamBtn").hidden = !isAdminUser() || isSuperAdminUser();
      if (state.me.role !== "admin") {
        $("#channelsModal").hidden = true;
        $("#accountsModal").hidden = true;
        $("#teamModal").hidden = true;
        $("#adminModal").hidden = true;
      }
      if (state.me.role === "viewer") {
        showToast("成员已更新", "success");
        await enterInbox();
        return;
      }
      applyRoleScope();
    }
    showToast("成员已更新", "success");
    await Promise.all([loadUsers(), loadTeamUsers(), loadAiPreferences()]);
    scheduleRefresh();
    if (state.active) renderChatHeader();
    if (!$("#aiModal").hidden) renderAiUserPreferences();
  } catch (error) {
    showToast(error.message, "error");
    await loadTeamUsers();
  }
}

async function resetUserPassword(user) {
  const password = window.prompt(`为 ${user.displayName} 设置新密码（至少 8 位）`);
  if (password === null) return;
  if (password.length < 8) {
    showToast("密码至少 8 位", "error");
    return;
  }
  try {
    await api(`/api/users/${user.id}/password`, { method: "POST", body: { password } });
    showToast("密码已重置", "success");
  } catch (error) {
    showToast(error.message, "error");
  }
}

/* ---------- Admin console ---------- */
const AUDIT_LABELS = {
  "auth.login": "管理员/员工登录",
  "auth.logout": "退出登录",
  "auth.password_changed": "修改密码",
  "user.created": "创建员工",
  "user.updated": "修改员工",
  "user.password_reset": "重置员工密码",
  "user.force_logout": "强制下线",
  "user.deleted": "删除员工账号",
  "account.created": "添加渠道账号",
  "account.login_started": "开始渠道账号登录",
  "account.relogin_started": "重新生成渠道账号二维码",
  "account.password_submitted": "提交渠道账号两步密码",
  "account.logged_out": "退出渠道账号",
  "account.removed": "删除渠道账号",
  "account.reconnected": "重连渠道账号",
  "message.recalled": "撤回消息",
  "message.deleted": "删除消息",
  "conversation.deleted": "删除会话",
  "support.links_updated": "修改客户页跳转账号",
  "support.image_updated": "生成客户跳转图片",
  "support.image_cleared": "清除客户跳转图片",
  "share_card.created": "生成客户分享卡",
  "share_card.deleted": "删除客户分享卡",
  "telegram.token_updated": "修改 Telegram 渠道",
  "telegram.token_cleared": "清除 Telegram 渠道",
  "telegram.token_tested": "测试 Telegram Token",
  "whatsapp.credentials_updated": "修改 WhatsApp 渠道",
  "whatsapp.credentials_cleared": "清除 WhatsApp 渠道",
  "whatsapp_web.login_started": "WhatsApp 账号扫码",
  "whatsapp_web.logged_out": "WhatsApp 账号退出",
  "whatsapp_web.reconnected": "WhatsApp 账号重连",
  "data.backup_created": "创建数据库备份",
  "data.backup_downloaded": "下载数据库备份",
  "data.conversations_exported": "导出会话 CSV",
  "data.messages_cleaned": "清理旧消息",
  "security.ip_allowlist_updated": "修改管理员 IP 白名单",
  "security.totp_setup_started": "生成两步验证密钥",
  "security.totp_enabled": "开启两步验证",
  "security.totp_disabled": "关闭两步验证"
};

function auditLabel(action) {
  return AUDIT_LABELS[action] || action;
}

function formatBytes(value) {
  const bytes = Number(value) || 0;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function formatUptime(seconds) {
  const total = Math.max(0, Number(seconds) || 0);
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (days) return `${days} 天 ${hours} 小时`;
  if (hours) return `${hours} 小时 ${minutes} 分钟`;
  return `${minutes} 分钟`;
}

function formatDateTime(iso) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return iso || "";
  return date.toLocaleString("zh-CN", { hour12: false });
}

function renderAdminCards(container, cards) {
  if (!container) return;
  container.replaceChildren();
  for (const [label, value, hint] of cards) {
    const item = document.createElement("div");
    item.className = "stats-card-item";
    const name = document.createElement("span");
    name.textContent = label;
    const number = document.createElement("strong");
    number.textContent = value;
    const note = document.createElement("small");
    note.textContent = hint || "";
    item.append(name, number, note);
    container.appendChild(item);
  }
}

const ADMIN_FOLD_STORE = "tg.admin.folds";

function readAdminFoldState() {
  try {
    return JSON.parse(localStorage.getItem(ADMIN_FOLD_STORE) || "{}") || {};
  } catch {
    return {};
  }
}

function saveAdminFoldState(key, open) {
  const all = readAdminFoldState();
  all[key] = open;
  try {
    localStorage.setItem(ADMIN_FOLD_STORE, JSON.stringify(all));
  } catch {}
}

function isAdminFoldStart(node) {
  if (node.classList.contains("admin-toolbar")) return true;
  if (node.classList.contains("admin-block")) return true;
  if (node.classList.contains("section-label")) return true;
  return node.tagName === "FORM" && Boolean(node.querySelector("h4"));
}

function buildAdminFold(panelKey, node, index) {
  const details = document.createElement("details");
  details.className = "admin-fold";
  details.dataset.foldKey = `${panelKey}|${index}`;

  const summary = document.createElement("summary");
  summary.className = "admin-fold-head";
  const text = document.createElement("div");
  text.className = "admin-fold-text";
  const title = document.createElement("span");
  title.className = "admin-fold-title";
  const desc = document.createElement("span");
  desc.className = "admin-fold-desc";
  const meta = document.createElement("span");
  meta.className = "admin-fold-meta";
  const actions = document.createElement("div");
  actions.className = "admin-fold-actions";
  const chevron = document.createElement("span");
  chevron.className = "admin-fold-chevron";
  chevron.textContent = "▸";
  const body = document.createElement("div");
  body.className = "admin-fold-body";

  const h4 = node.querySelector("h4");
  // 只把纯文字说明收进折叠头；带 <code>/<a>/按钮的段落留在正文里，否则里面的元素会一起丢掉
  const descNode = h4?.nextElementSibling;
  const p = descNode?.tagName === "P" && !descNode.children.length ? descNode : null;
  title.textContent = h4?.textContent.trim() || node.textContent.trim().slice(0, 24) || "更多";
  if (p) desc.textContent = p.textContent.trim();
  h4?.remove();
  p?.remove();

  if (node.classList.contains("admin-toolbar")) {
    for (const child of [...node.children]) {
      if (!child.textContent.trim() && !child.querySelector("button, input, select")) {
        child.remove();
        continue;
      }
      actions.appendChild(child);
    }
    node.remove();
  } else {
    body.appendChild(node);
  }

  text.append(title, desc, meta);
  summary.append(text, actions, chevron);
  details.append(summary, body);
  return details;
}

function initAdminFolds() {
  const saved = readAdminFoldState();
  for (const panel of $$(".admin-panel")) {
    if (panel.dataset.foldsReady === "1") continue;
    panel.dataset.foldsReady = "1";
    const panelKey = panel.dataset.adminPanel || "";
    let current = null;
    let index = 0;
    for (const node of [...panel.children]) {
      if (isAdminFoldStart(node)) {
        current = buildAdminFold(panelKey, node, index);
        index += 1;
        panel.appendChild(current);
      }
      if (current) current.querySelector(".admin-fold-body").appendChild(node);
    }
    [...panel.children]
      .filter(child => child.classList.contains("admin-fold"))
      .forEach((fold, order) => {
        const key = fold.dataset.foldKey;
        fold.open = key in saved ? Boolean(saved[key]) : order === 0;
        fold.addEventListener("toggle", () => saveAdminFoldState(key, fold.open));
      });
  }
  ensureAdminFoldBar();
}

function ensureAdminFoldBar() {
  const main = document.querySelector(".admin-main");
  const panels = main?.querySelector(".admin-panels");
  if (!main || !panels || main.querySelector(".admin-folds-bar")) return;
  const bar = document.createElement("div");
  bar.className = "admin-folds-bar";
  bar.innerHTML = `
    <span>功能较多，点标题展开或收起</span>
    <button type="button" class="mini-button" data-fold-all="open">全部展开</button>
    <button type="button" class="mini-button" data-fold-all="close">全部收起</button>`;
  bar.addEventListener("click", event => {
    const button = event.target.closest("[data-fold-all]");
    if (!button) return;
    const open = button.dataset.foldAll === "open";
    const panel = document.querySelector(".admin-panel:not([hidden])");
    if (!panel) return;
    for (const fold of panel.querySelectorAll(":scope > .admin-fold")) fold.open = open;
  });
  main.insertBefore(bar, panels);
}

function setAdminFoldMeta(panelKey, titlePrefix, value) {
  const panel = document.querySelector(`.admin-panel[data-admin-panel="${panelKey}"]`);
  if (!panel) return;
  for (const fold of panel.querySelectorAll(":scope > .admin-fold")) {
    const title = fold.querySelector(".admin-fold-title")?.textContent || "";
    if (!title.startsWith(titlePrefix)) continue;
    const meta = fold.querySelector(".admin-fold-meta");
    if (meta) meta.textContent = value || "";
    return;
  }
}

function applyAdminUserFilter() {
  const search = ($("#adminUserSearch")?.value || "").trim().toLowerCase();
  const role = $("#adminUserRoleFilter")?.value || "";
  const status = $("#adminUserStatusFilter")?.value || "";
  let shown = 0;
  for (const row of $$("#adminUserRows tr")) {
    const match = (!search || (row.dataset.search || "").includes(search))
      && (!role || row.dataset.role === role)
      && (!status || row.dataset.status === status);
    row.hidden = !match;
    if (match) shown += 1;
  }
  const empty = $("#adminUserEmpty");
  if (empty) empty.hidden = shown > 0 || !(state.admin.users || []).length;
}

function openAdminModal(tab = "overview") {
  if (!isAdminUser()) return;
  $("#adminModal").hidden = false;
  initAdminFolds();
  const superAdmin = isSuperAdminUser();
  $("#adminOpenPool").hidden = superAdmin;
  const subtitle = $("#adminSubtitle");
  if (subtitle) {
    subtitle.textContent = superAdmin
      ? "左边选一项，右边只看这一项。超级管理员只管配置、人和数据；上号由本组的人（组长、客服、统计员）在「上号」里做，客户分配也归本组。"
      : "左边选一项，右边只看这一项。加号上号请点顶栏「上号」，这里只管配置、人和数据。";
  }
  switchAdminTab(tab);
  loadAdminPlans();
}

function openAccountsModal() {
  if (!isGroupLeaderUser()) return;
  $("#accountsModal").hidden = false;
  const message = $("#accountsAddMessage");
  if (message) message.hidden = true;
  ensureGroupsLoaded().then(() => {
    renderAccountGroupSelect();
    if (isSuperAdminUser()) loadAdminChannels();
    else loadLeaderChannels();
  });
}

async function ensureRegionsLoaded() {
  if (state.regions) return state.regions;
  try {
    const data = await api("/api/regions");
    state.regions = data.regions || [];
  } catch {
    state.regions = [];
  }
  return state.regions;
}

// 这个号接哪个国家：客户没手机号（WhatsApp @lid / Telegram）时按它算时区
function accountRegionOptions(selectedTz) {
  const current = String(selectedTz || "");
  const options = ['<option value="">不指定（按客户语言猜）</option>'];
  for (const region of state.regions || []) {
    const offset = utcOffsetLabel(region.tz);
    const label = `${region.country}${offset ? `（${offset}）` : ""}`;
    options.push(
      `<option value="${escapeHtml(region.tz)}"${region.tz === current ? " selected" : ""}>${escapeHtml(label)}</option>`
    );
  }
  return options.join("");
}

function accountGroupOptions(selectedId) {
  // 本组成员只能上本组的号，归属分组固定成本组
  if (!isSuperAdminUser()) {
    const own = Number(state.me?.groupId) || 0;
    return own
      ? `<option value="${own}" selected>本组（自动归属）</option>`
      : `<option value="" selected>未加入分组</option>`;
  }
  const options = [`<option value="">不分组（超管可见）</option>`];
  for (const group of state.groups || []) {
    options.push(`<option value="${group.id}"${Number(selectedId) === group.id ? " selected" : ""}>${escapeHtml(group.name)}</option>`);
  }
  return options.join("");
}

function renderAccountGroupSelect() {
  const select = $("#accountsNewGroup");
  if (!select) return;
  const current = select.value;
  select.innerHTML = accountGroupOptions(current);
  select.disabled = !isSuperAdminUser();
  const hint = $("#accountsNewGroupHint");
  if (hint) {
    hint.textContent = isSuperAdminUser()
      ? "超级管理员可以替任意小组上号：选好归属分组，添加后这个号就归那个组，组长能在自己的「上号」里看到"
      : "组长、客服、统计员都能上号，添加后自动归到本组";
    hint.hidden = false;
  }
}

async function ensureGroupsLoaded() {
  if (state.groups) return;
  if (!isSuperAdminUser()) return;
  try {
    const data = await api("/api/groups");
    state.groups = data.groups || [];
  } catch {
    state.groups = [];
  }
}

async function changeAccountGroup(accountId, groupId) {
  try {
    await api(`/api/accounts/${accountId}`, { method: "PATCH", body: { groupId: Number(groupId) || null } });
    showToast("分组已更新，该账号的会话随之划入分组", "success");
    await loadAdminChannels();
  } catch (error) {
    showToast(error.message, "error");
    await loadAdminChannels();
  }
}

async function accountPoolAddAccount(event) {
  event.preventDefault();
  const message = $("#accountsAddMessage");
  message.hidden = true;
  const channel = $("#accountsNewChannel").value;
  const label = $("#accountsNewLabel").value.trim();
  const token = $("#accountsNewToken")?.value.trim() || "";
  const groupId = Number($("#accountsNewGroup")?.value || 0) || null;
  if (channel === "telegram_bot" && !token) {
    message.textContent = "请填写 Telegram Bot Token";
    message.hidden = false;
    return;
  }
  try {
    const data = await api("/api/accounts", { method: "POST", body: { channel, label, token, groupId } });
    if (channel === "telegram_bot") {
      await api(`/api/accounts/${data.account.id}/reconnect`, { method: "POST", body: {} });
      event.target.reset();
      toggleAccountsToken();
      showToast("Telegram Bot 已添加并启动", "success");
      await loadAdminChannels();
      return;
    }
    if (channel === "facebook") {
      event.target.reset();
      showToast("Facebook 账号已添加，请上传登录状态", "success");
      await loadAdminChannels();
      return;
    }
    await api(`/api/accounts/${data.account.id}/login`, { method: "POST", body: {} });
    event.target.reset();
    toggleAccountsToken();
    showToast("账号已添加，请用手机扫码登录", "success");
    await loadAdminChannels();
  } catch (error) {
    message.textContent = error.message;
    message.hidden = false;
    await loadAdminChannels();
  }
}

const ADMIN_TAB_HINTS = {
  overview: "运行概览：服务器、内存、磁盘、数据库是否正常，以及最近的错误。",
  channels: "账号与渠道：只看每个号在不在线、进来过多少客户；加号由本组的人在顶栏「上号」里做，客户分配也归本组。",
  employees: "员工与分组：新建客服/管理员/统计员账号；分组的套餐档位、到期日、续期点右上角「分组 / 套餐」。",
  data: "数据与备份：导出数据、立即备份、清理旧消息、支持链接等。",
  audit: "操作记录：谁在什么时候做了什么，出问题先查这里。",
  security: "安全设置：登录安全、IP 白名单、两步验证等，改动前请确认。",
  contact: "平台信息：登录页和续费提示上显示的联系方式，改完立即生效。"
};

function switchAdminTab(tab) {
  state.admin.tab = tab;
  const hint = $("#adminTabHint");
  if (hint) hint.textContent = ADMIN_TAB_HINTS[tab] || "";
  $$(".admin-tab").forEach(button => {
    button.classList.toggle("active", button.dataset.adminTab === tab);
  });
  $$(".admin-panel").forEach(panel => {
    panel.hidden = panel.dataset.adminPanel !== tab;
  });
  loadAdminPanel(tab);
}

async function loadAdminPanel(tab) {
  if (tab === "overview") return loadAdminSystem();
  if (tab === "employees") return loadAdminUsers();
  if (tab === "audit") return loadAdminAudit();
  if (tab === "data") return loadAdminData();
  if (tab === "channels") return loadAdminChannels();
  if (tab === "security") return loadAdminSecurity();
  if (tab === "contact") return loadAdminContact();
}

async function loadAdminSystem() {
  try {
    const data = await api("/api/admin/system");
    state.admin.system = data.system;
    renderAdminSystem();
  } catch (error) {
    showToast(error.message, "error");
  }
}

function renderAdminSystem() {
  const system = state.admin.system;
  if (!system) return;
  const channels = system.channels || {};
  const accounts = system.accounts || {};
  renderAdminCards($("#adminSystemCards"), [
    ["运行时间", formatUptime(system.uptimeSeconds), "Node 服务"],
    ["Node 版本", system.nodeVersion, system.platform],
    ["进程内存", formatBytes(system.memory?.rss), `堆 ${formatBytes(system.memory?.heapUsed)}`],
    ["磁盘", system.disk ? `${formatBytes(system.disk.used)} / ${formatBytes(system.disk.total)}` : "—", system.disk ? `剩余 ${formatBytes(system.disk.free)}` : "无法读取"],
    ["数据库", formatBytes(system.database?.size), `WAL ${formatBytes(system.database?.walSize)}`],
    ["渠道账号在线", `${accounts.online || 0} / ${accounts.total || 0}`, "已登录 / 已添加"],
    ["Telegram", channels.telegram?.configured ? "已配置" : "未配置", channels.telegram?.running ? "轮询中" : "未运行"],
    ["WhatsApp", channels.whatsapp?.configured ? "已配置" : "未配置", channels.whatsapp?.phoneNumberId || "Cloud API"],
    ["WhatsApp 账号", channels.whatsappWeb?.running ? "在线" : channels.whatsappWeb?.enabled ? "等待扫码" : "未启用", "Web 扫码"],
    ["最近错误", String((system.recentErrors || []).length), "最近 30 条"]
  ]);

  const summary = $("#adminAccountSummary");
  if (summary) {
    summary.replaceChildren();
    const rows = [
      ["绑定总数", String(accounts.total || 0)],
      ["在线数量", String(accounts.online || 0)],
      ...Object.entries(accounts.byChannel || {}).map(([channel, value]) =>
        [channel === "whatsapp_web" ? "WhatsApp" : "Telegram", `${value.online || 0} / ${value.total || 0}`]
      ),
      ...(accounts.errors || []).map(item => [
        `${item.label || item.ownerName || item.channel} 错误`,
        item.error
      ])
    ];
    for (const [label, value] of rows) {
      const row = document.createElement("div");
      row.className = "admin-kv-row";
      const key = document.createElement("span");
      key.textContent = label;
      const val = document.createElement("strong");
      val.textContent = value;
      row.append(key, val);
      summary.appendChild(row);
    }
  }

  const errors = $("#adminRecentErrors");
  if (errors) {
    errors.replaceChildren();
    if (!system.recentErrors?.length) {
      const empty = document.createElement("p");
      empty.className = "admin-empty";
      empty.textContent = "没有错误日志。";
      errors.appendChild(empty);
    } else {
      for (const item of system.recentErrors) {
        const row = document.createElement("div");
        row.className = "admin-log-item";
        const title = document.createElement("strong");
        title.textContent = formatDateTime(item.time);
        row.appendChild(title);
        row.appendChild(document.createTextNode(" " + item.message));
        if (item.meta) {
          const meta = document.createElement("div");
          meta.textContent = item.meta;
          row.appendChild(meta);
        }
        errors.appendChild(row);
      }
    }
  }
}

async function loadAdminUsers() {
  try {
    const [data] = await Promise.all([api("/api/users?includeInactive=1"), ensureGroupsLoaded()]);
    state.admin.users = data.users || [];
    renderAdminUsers();
    renderAdminGroupOptions();
  } catch (error) {
    showToast(error.message, "error");
  }
}

function renderAdminGroupOptions() {
  const select = $("#adminNewGroup");
  if (!select) return;
  const current = select.value;
  const groups = (state.groups || []).filter(group => group.active !== 0 && group.active !== false);
  select.innerHTML = `<option value="">（不分组）</option>` + groups
    .map(group => `<option value="${group.id}">${escapeHtml(group.name)}</option>`)
    .join("");
  if (current && [...select.options].some(option => option.value === current)) select.value = current;
}

function renderAgentQuota() {
  const box = $("#adminAgentQuota");
  if (!box) return;
  const limit = Number(state.agentLimit) || 5;
  if (isSuperAdminUser()) {
    box.hidden = true;
    return;
  }
  const mine = (state.admin.users || []).filter(user => user.role === "agent" && user.active);
  const roleSelect = $("#adminNewRole");
  if (roleSelect) {
    for (const option of [...roleSelect.options]) {
      option.hidden = option.value !== "agent";
      if (option.value !== "agent") option.disabled = true;
    }
    roleSelect.value = "agent";
  }
  box.hidden = false;
  const full = mine.length >= limit;
  box.className = `admin-quota${full ? " full" : ""}`;
  box.textContent = full
    ? `本组客服 ${mine.length} / ${limit}，已满。要再加客服，请联系超级管理员开通。`
    : `本组客服 ${mine.length} / ${limit}，还可以自己加 ${limit - mine.length} 个。`;
}

function renderAdminUsers() {
  const tbody = $("#adminUserRows");
  if (!tbody) return;
  renderAgentQuota();
  tbody.replaceChildren();
  for (const user of state.admin.users) {
    const row = document.createElement("tr");
    const nameCell = document.createElement("td");
    const name = document.createElement("strong");
    name.textContent = user.displayName + (user.id === state.me?.id ? "（我）" : "");
    const username = document.createElement("div");
    username.textContent = "@" + user.username;
    nameCell.append(name, username);

    const role = document.createElement("td");
    role.textContent = roleLabel(user.role);

    const status = document.createElement("td");
    status.innerHTML = `<span class="admin-status-pill ${user.active ? "on" : "off"}">${user.active ? "启用" : "停用"}</span>`;

    const activeConversations = document.createElement("td");
    activeConversations.textContent = String(user.activeConversationCount || 0);

    const accounts = document.createElement("td");
    accounts.textContent = String(user.accountCount || 0);

    const totp = document.createElement("td");
    totp.innerHTML = `<span class="admin-status-pill ${user.totpEnabled ? "on" : ""}">${user.totpEnabled ? "已开启" : "未开启"}</span>`;

    const actions = document.createElement("td");
    actions.className = "admin-actions";
    const reset = document.createElement("button");
    reset.className = "mini-button";
    reset.textContent = "重置密码";
    reset.dataset.adminUserAction = "reset";
    reset.dataset.userId = String(user.id);
    const toggle = document.createElement("button");
    toggle.className = "mini-button" + (user.active ? " danger" : "");
    toggle.textContent = user.active ? "停用" : "启用";
    toggle.dataset.adminUserAction = "toggle";
    toggle.dataset.userId = String(user.id);
    toggle.disabled = user.id === state.me?.id;
    const logout = document.createElement("button");
    logout.className = "mini-button";
    logout.textContent = "强制下线";
    logout.dataset.adminUserAction = "logout";
    logout.dataset.userId = String(user.id);
    logout.disabled = user.id === state.me?.id;
    const remove = document.createElement("button");
    remove.className = "mini-button danger";
    remove.textContent = "删除";
    remove.dataset.adminUserAction = "delete";
    remove.dataset.userId = String(user.id);
    remove.disabled = user.id === state.me?.id;
    actions.append(reset, toggle, logout, remove);

    row.append(nameCell, role, status, activeConversations, accounts, totp, actions);
    row.dataset.search = `${user.username} ${user.displayName || ""}`.toLowerCase();
    row.dataset.role = user.role || "";
    row.dataset.status = user.active ? "1" : "0";
    tbody.appendChild(row);
  }
  applyAdminUserFilter();
  setAdminFoldMeta("employees", "员工与分组", `${state.admin.users.length} 人`);
}

async function adminUserAction(action, userId) {
  const user = state.admin.users.find(item => item.id === userId);
  if (!user) return;
  if (action === "reset") {
    const password = window.prompt(`为 ${user.displayName} 设置新密码（至少 8 位）`);
    if (password === null) return;
    if (password.length < 8) return showToast("密码至少 8 位", "error");
    try {
      await api(`/api/users/${userId}/password`, { method: "POST", body: { password } });
      showToast("密码已重置", "success");
    } catch (error) {
      showToast(error.message, "error");
    }
    return;
  }
  if (action === "toggle") {
    try {
      await api(`/api/users/${userId}`, { method: "PATCH", body: { active: !user.active } });
      showToast(user.active ? "员工已停用" : "员工已启用", "success");
      await loadAdminUsers();
    } catch (error) {
      showToast(error.message, "error");
    }
    return;
  }
  if (action === "logout") {
    if (!window.confirm(`强制 ${user.displayName} 下线？`)) return;
    try {
      await api(`/api/users/${userId}/logout`, { method: "POST", body: {} });
      showToast("已强制下线", "success");
    } catch (error) {
      showToast(error.message, "error");
    }
    return;
  }
  if (action === "delete") await deleteUserAccount(user);
}

async function deleteUserAccount(user) {
  if (!user || user.id === state.me?.id) return;
  const confirmed = window.confirm(
    `确定删除 ${user.displayName}（@${user.username}）？\n\n` +
    "删除后该账号立即失效，无法恢复。\n" +
    "其接待中的会话和工单会变成未分配。\n" +
    "如果名下还有渠道账号，需要先到顶栏「上号」里处理。"
  );
  if (!confirmed) return;
  try {
    const result = await api(`/api/users/${user.id}`, { method: "DELETE" });
    const details = [];
    if (result.unassignedConversations) details.push(`释放 ${result.unassignedConversations} 个会话`);
    showToast(`已删除 @${user.username}${details.length ? "，" + details.join("，") : ""}`, "success");
    await Promise.all([loadAdminUsers(), loadTeamUsers()]);
    await loadConversations({ silent: true });
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function adminCreateUser(event) {
  event.preventDefault();
  const message = $("#adminUserMessage");
  message.hidden = true;
  try {
    await api("/api/users", {
      method: "POST",
      body: {
        username: $("#adminNewUsername").value,
        displayName: $("#adminNewDisplayName").value,
        password: $("#adminNewPassword").value,
        role: $("#adminNewRole").value,
        groupId: Number($("#adminNewGroup")?.value || 0) || null
      }
    });
    event.target.reset();
    showToast("员工账号已创建", "success");
    await loadAdminUsers();
  } catch (error) {
    message.textContent = error.message;
    message.hidden = false;
  }
}

async function loadAdminAudit() {
  try {
    const action = $("#adminAuditAction")?.value.trim() || "";
    const data = await api(`/api/admin/audit?limit=150&action=${encodeURIComponent(action)}`);
    state.admin.audit = data.audit;
    renderAdminAudit();
  } catch (error) {
    showToast(error.message, "error");
  }
}

function renderAdminAudit() {
  const box = $("#adminAuditList");
  if (!box) return;
  box.replaceChildren();
  const items = state.admin.audit?.items || [];
  if (!items.length) {
    const empty = document.createElement("p");
    empty.className = "admin-empty";
    empty.textContent = "没有审计记录。";
    box.appendChild(empty);
    return;
  }
  for (const item of items) {
    const row = document.createElement("div");
    row.className = "admin-audit-item";
    const title = document.createElement("strong");
    title.textContent = auditLabel(item.action);
    const code = document.createElement("code");
    code.textContent = item.action;
    const meta = document.createElement("div");
    meta.textContent = `${formatDateTime(item.createdAt)} · ${item.userName || "系统"}` +
      (item.targetType ? ` · ${item.targetType}#${item.targetId || ""}` : "");
    row.append(title, document.createTextNode(" "), code, meta);
    if (item.detail) {
      const detail = document.createElement("div");
      detail.textContent = String(item.detail).slice(0, 300);
      row.appendChild(detail);
    }
    box.appendChild(row);
  }
}

async function loadAdminData() {
  try {
    const [systemData, backupData] = await Promise.all([
      api("/api/admin/system"),
      api("/api/admin/backups")
    ]);
    state.admin.system = systemData.system;
    state.admin.backups = backupData.backups || [];
    renderAdminData();
  } catch (error) {
    showToast(error.message, "error");
  }
}

function renderAdminData() {
  const system = state.admin.system;
  const summary = $("#adminDataSummary");
  if (summary && system) {
    summary.replaceChildren();
    const rows = [
      ["数据库大小", formatBytes(system.database?.size)],
      ["WAL 大小", formatBytes(system.database?.walSize)],
      ["数据库路径", system.database?.path || "—"],
      ["磁盘剩余", system.disk ? formatBytes(system.disk.free) : "—"]
    ];
    for (const [label, value] of rows) {
      const row = document.createElement("div");
      row.className = "admin-kv-row";
      const key = document.createElement("span");
      key.textContent = label;
      const val = document.createElement("strong");
      val.textContent = value;
      row.append(key, val);
      summary.appendChild(row);
    }
  }

  const list = $("#adminBackupList");
  if (list) {
    list.replaceChildren();
    if (!state.admin.backups.length) {
      const empty = document.createElement("p");
      empty.className = "admin-empty";
      empty.textContent = "还没有备份。点击「立即备份」生成。";
      list.appendChild(empty);
    } else {
      for (const backup of state.admin.backups) {
        const row = document.createElement("div");
        row.className = "admin-backup-item";
        const name = document.createElement("strong");
        name.textContent = backup.name;
        const meta = document.createElement("div");
        meta.textContent = `${formatDateTime(backup.createdAt)} · ${formatBytes(backup.size)}`;
        const link = document.createElement("a");
        link.href = `/api/admin/backups/${encodeURIComponent(backup.name)}/download`;
        link.textContent = "下载";
        row.append(name, meta, link);
        list.appendChild(row);
      }
    }
  }
}

async function adminCreateBackup() {
  try {
    const data = await api("/api/admin/backups", { method: "POST", body: {} });
    showToast(`备份完成：${data.backup.name}`, "success");
    await loadAdminData();
  } catch (error) {
    showToast(error.message, "error");
  }
}

function adminExportConversations() {
  window.location.assign("/api/admin/export/conversations.csv");
}

async function adminCleanup(preview) {
  const result = $("#adminCleanupResult");
  const days = Number($("#adminCleanupDays").value) || 30;
  const confirmCode = $("#adminCleanupConfirm").value.trim();
  if (!preview) {
    if (confirmCode !== "CLEANUP") {
      result.textContent = "实际清理需要输入确认码 CLEANUP。";
      return;
    }
    if (!window.confirm(`确定删除 ${days} 天以前的旧消息？会话会保留，此操作不可恢复。`)) return;
  }
  try {
    const data = await api("/api/admin/data/cleanup", {
      method: "POST",
      body: { days, dryRun: preview, confirm: confirmCode }
    });
    const cleanup = data.cleanup;
    result.textContent = preview
      ? `预览：将删除 ${cleanup.wouldDelete} 条旧消息（保留最近 ${cleanup.days} 天）。`
      : `已删除 ${cleanup.deleted} 条旧消息。`;
    if (!preview) await loadAdminData();
  } catch (error) {
    result.textContent = error.message;
  }
}

let adminChannelPollTimer = null;
let leaderChannelPollTimer = null;

async function changeAccountRegion(id, regionTz) {
  try {
    await api(`/api/accounts/${id}`, { method: "PATCH", body: { defaultRegion: regionTz } });
    const region = (state.regions || []).find(item => item.tz === regionTz);
    showToast(region ? `这个号按${region.country}时区算` : "已取消默认地区", "success");
    // 会话里的地区是列表接口带的，重新拉一遍让角标当场跟着变
    await loadConversations({ silent: true });
    await (isSuperAdminUser() ? loadAdminChannels() : loadLeaderChannels());
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function loadAdminChannels() {
  if (!isSuperAdminUser()) return loadLeaderChannels();
  try {
    await ensureRegionsLoaded();
    const [diagData, userData] = await Promise.all([
      api("/api/admin/diagnostics"),
      api("/api/users")
    ]);
    state.admin.diagnostics = diagData.diagnostics;
    state.admin.users = userData.users || [];
    renderAdminDiagnostics();
    scheduleAdminChannelPoll();
  } catch (error) {
    showToast(error.message, "error");
  }
}

// 组长级只看本组账号，用 /api/accounts 渲染，不碰管理台诊断接口
async function loadLeaderChannels() {
  try {
    await ensureRegionsLoaded();
    const data = await api("/api/accounts");
    const accounts = data.accounts || [];
    renderChannelSummary(accounts);
    renderAccountCards(
      $("#accountsList"),
      accounts.filter(account => account.channel !== "telegram_bot"),
      [],
      "还没有挂账号。用左侧表单添加一个（Bot / 飞机号 / WhatsApp / Facebook）。"
    );
    if (leaderChannelPollTimer) clearTimeout(leaderChannelPollTimer);
    leaderChannelPollTimer = null;
    if (document.hidden) return;
    if (!accounts.some(account => account.status?.loginInProgress)) return;
    if (accounts.some(account => account.status?.passwordRequired)) return;
    leaderChannelPollTimer = setTimeout(() => {
      loadLeaderChannels().catch(() => {});
    }, 3000);
  } catch (error) {
    showToast(error.message, "error");
  }
}

function scheduleAdminChannelPoll() {
  if (adminChannelPollTimer) clearTimeout(adminChannelPollTimer);
  adminChannelPollTimer = null;
  if (document.hidden) return;
  const accounts = state.admin.diagnostics?.accounts || [];
  if (!accounts.some(account => account.status?.loginInProgress)) return;
  // 等用户输入两步验证密码时不要再轮询，否则输入框会被重渲染清空
  if (accounts.some(account => account.status?.passwordRequired)) return;
  adminChannelPollTimer = setTimeout(() => {
    loadAdminChannels().catch(() => {});
  }, 3000);
}

function accountStatusLabel(account) {
  const status = account.status || {};
  if (status.running) {
    const me = status.me || {};
    const name = me.name || me.username || "";
    return name ? `在线 · ${name}` : "在线";
  }
  if (status.passwordRequired) return "需要两步验证密码";
  if (status.loginInProgress) return status.qr ? "等待扫码" : "正在生成二维码…";
  if (status.error) return status.error;
  if (!account.available) return "渠道未启用";
  if (account.channel === "facebook" && status.loginRequired) return "未上传登录状态";
  return account.channel === "telegram_bot" ? "未启动" : "未登录";
}

// 两步验证密码输入框会被轮询重渲染冲掉，先记住用户已经敲进去的内容
const pendingAccountPasswords = new Map();

async function copyLandingUrl(account, button) {
  try {
    const data = await api(`/api/accounts/${account.id}/landing`);
    await navigator.clipboard.writeText(data.url);
    showToast("落地页已复制", "success");
    if (button) {
      const original = button.textContent;
      button.textContent = "已复制";
      setTimeout(() => { button.textContent = original; }, 1500);
    }
  } catch (error) {
    showToast(error.message || "生成落地页失败", "error");
  }
}

async function renameAccount(account) {
  const current = account.displayName || account.label || "";
  const next = window.prompt("这个号叫什么？（大屏、会话列表都会显示这个名字）", current);
  if (next === null) return;
  const label = next.trim();
  if (!label) {
    showToast("名字不能为空", "error");
    return;
  }
  try {
    await api(`/api/accounts/${account.id}`, { method: "PATCH", body: { label } });
    showToast("已改名", "success");
    await loadAdminChannels();
  } catch (error) {
    showToast(error.message, "error");
  }
}

// 卡上显示的可复制身份：优先主页链接，其次 @用户名 / 手机号
function accountHandleText(account) {
  const me = account.status?.me || {};
  if (me.url) return String(me.url).replace(/^https?:\/\/(www\.)?/, "");
  if (me.username) return `@${me.username}`;
  if (/^@/.test(account.label || "")) return account.label;
  if (account.channel === "facebook") return account.displayName || account.externalId || "";
  return account.externalId || "";
}

function renderAccountCards(container, accounts, overview, emptyText) {
  if (!container) return;
  container.replaceChildren();
  if (!accounts.length) {
    const empty = document.createElement("p");
    empty.className = "admin-empty";
    empty.textContent = emptyText;
    container.appendChild(empty);
    return;
  }
  for (const account of accounts) {
    const stats = overview.find(item => item.id === account.id) || {};
    const row = document.createElement("div");
    row.className = "admin-account-item";
    const title = document.createElement("strong");
    const channelName = account.channel === "whatsapp_web"
      ? "WhatsApp 个人号"
      : account.channel === "telegram_bot" ? "Telegram Bot"
        : account.channel === "facebook" ? "Facebook" : "Telegram 个人号";
    title.textContent = `${channelName} · ${account.displayName || account.label || "账号"}`;
    const status = document.createElement("div");
    const handle = accountHandleText(account);
    const bits = [accountStatusLabel(account), `${stats.conversationCount || 0} 个客户`];
    if (stats.unassignedCount) bits.push(`${stats.unassignedCount} 待分配`);
    if (stats.unreadCount) bits.push(`${stats.unreadCount} 条未读`);
    if (stats.lastMessageAt) bits.push(`最后 ${conversationTime(stats.lastMessageAt)}`);
    status.textContent = `${handle ? handle + " · " : ""}${bits.join(" · ")}`;
    if (account.status?.error) {
      const error = document.createElement("div");
      error.className = "admin-warning";
      error.textContent = account.status.error;
      status.appendChild(error);
    }
    row.append(title, status);
    if (state.groups?.length) {
      const groupLabel = document.createElement("label");
      groupLabel.className = "account-group-row";
      groupLabel.textContent = "分组 ";
      const select = document.createElement("select");
      select.className = "mini-select";
      select.dataset.accountGroup = String(account.id);
      select.innerHTML = accountGroupOptions(account.groupId);
      groupLabel.appendChild(select);
      row.appendChild(groupLabel);
    }
    const regionLabel = document.createElement("label");
    regionLabel.className = "account-group-row";
    regionLabel.textContent = "地区 ";
    regionLabel.title = "这条线接哪个国家：客户没手机号时按它算时区，会话里显示客户当地时间";
    const regionSelect = document.createElement("select");
    regionSelect.className = "mini-select";
    regionSelect.dataset.accountRegion = String(account.id);
    regionSelect.innerHTML = accountRegionOptions(account.defaultRegion);
    regionLabel.appendChild(regionSelect);
    row.appendChild(regionLabel);
    if (account.proxy) {
      const proxy = account.proxy;
      const proxyRow = document.createElement("div");
      proxyRow.className = "account-proxy-row";
      const proxyInput = document.createElement("input");
      proxyInput.type = "text";
      proxyInput.className = "account-proxy-input";
      proxyInput.dataset.accountProxy = String(account.id);
      proxyInput.autocomplete = "off";
      proxyInput.spellcheck = false;
      proxyInput.placeholder = proxy.configured
        ? `${proxy.masked}（留空保存表示不改）`
        : "代理地址，如 socks5://用户名:密码@1.2.3.4:1080";
      const proxySave = document.createElement("button");
      proxySave.type = "button";
      proxySave.className = "mini-button";
      proxySave.textContent = "保存代理";
      proxySave.dataset.accountProxySave = String(account.id);
      const proxyTest = document.createElement("button");
      proxyTest.type = "button";
      proxyTest.className = "mini-button";
      proxyTest.textContent = "测出口";
      proxyTest.dataset.accountProxyTest = String(account.id);
      proxyRow.append(proxyInput, proxySave, proxyTest);
      if (proxy.configured) {
        const proxyClear = document.createElement("button");
        proxyClear.type = "button";
        proxyClear.className = "mini-button danger";
        proxyClear.textContent = "清除";
        proxyClear.dataset.accountProxyClear = String(account.id);
        proxyRow.appendChild(proxyClear);
      }
      const proxyHint = document.createElement("span");
      proxyHint.className = "account-proxy-hint";
      proxyHint.dataset.accountProxyHint = String(account.id);
      proxyHint.textContent = proxy.configured
        ? `出口 ${proxy.ip || "未检测"}${proxy.country ? " · " + proxy.country : ""}`
        : "未设置代理 · 走服务器 IP";
      proxyRow.appendChild(proxyHint);
      row.appendChild(proxyRow);
    }
    if (account.status?.qr) {
      const qr = document.createElement("div");
      qr.className = "qr-wrap";
      qr.innerHTML = `<img src="${account.status.qr}" alt="登录二维码" width="240" height="240"><p>用手机 ${account.channel === "whatsapp_web" ? "WhatsApp" : "Telegram"} 扫码登录。</p>`;
      row.appendChild(qr);
    }
    if (account.status?.pairingCode?.code) {
      const pairing = document.createElement("div");
      pairing.className = "pairing-code";
      pairing.innerHTML = `<p>手机号配对码</p><strong>${escapeHtml(account.status.pairingCode.code)}</strong>
        <p>手机 WhatsApp → 设置 → 已连接的设备 → 用手机号连接 → 输入这 8 位（几分钟内有效）。</p>`;
      row.appendChild(pairing);
    }
    if (account.status?.passwordRequired) {
      const form = document.createElement("form");
      form.className = "channel-form account-password";
      form.dataset.adminPasswordForm = String(account.id);
      form.innerHTML = `<label>两步验证密码${account.status.passwordHint ? `（提示：${escapeHtml(account.status.passwordHint)}）` : ""}
        <input type="password" name="password" autocomplete="current-password" required></label>
        <div class="channel-actions"><button class="primary" type="submit">提交密码</button></div>`;
      row.appendChild(form);
      const input = form.querySelector('input[name="password"]');
      const saved = pendingAccountPasswords.get(String(account.id));
      if (saved) input.value = saved;
      input.addEventListener("input", () => {
        pendingAccountPasswords.set(String(account.id), input.value);
      });
    }
    if (account.channel === "facebook" && account.available) {
      const upload = document.createElement("label");
      upload.className = "mini-button";
      upload.textContent = "上传登录状态";
      const input = document.createElement("input");
      input.type = "file";
      input.accept = ".json,application/json";
      input.hidden = true;
      input.dataset.sessionUpload = String(account.id);
      upload.appendChild(input);
      row.appendChild(upload);
      const paste = document.createElement("button");
      paste.className = "mini-button";
      paste.textContent = "粘贴登录状态";
      paste.dataset.sessionPaste = String(account.id);
      paste.dataset.sessionPasteLabel = "Facebook";
      row.appendChild(paste);
    }
    const actions = document.createElement("div");
    actions.className = "admin-actions";
    const qrAction = document.createElement("button");
    qrAction.type = "button";
    qrAction.className = "mini-button";
    qrAction.textContent = "加号二维码";
    qrAction.title = "生成让客户加这个号的二维码，可复制链接";
    qrAction.addEventListener("click", () =>
      openAccountQr(account.id, account.displayName || account.label || "", account.status?.me?.username || "")
    );
    actions.appendChild(qrAction);
    const renameAction = document.createElement("button");
    renameAction.type = "button";
    renameAction.className = "mini-button";
    renameAction.textContent = "改名";
    renameAction.title = "抓不到平台昵称时，自己起个认得出来的名字";
    renameAction.addEventListener("click", () => renameAccount(account));
    actions.appendChild(renameAction);
    const landingAction = document.createElement("button");
    landingAction.type = "button";
    landingAction.className = "mini-button";
    landingAction.textContent = "落地页";
    landingAction.title = "复制这个号的落地页地址，客户点开看二维码再加好友";
    landingAction.addEventListener("click", () => copyLandingUrl(account, landingAction));
    actions.appendChild(landingAction);
    const addAction = (label, action, danger = false) => {
      const button = document.createElement("button");
      button.className = "mini-button" + (danger ? " danger" : "");
      button.textContent = label;
      button.dataset.adminAccountAction = action;
      button.dataset.accountId = String(account.id);
      actions.appendChild(button);
    };
    if (account.channel === "telegram_bot") {
      addAction(account.status?.running ? "重连" : "启动", "reconnect");
    } else if (account.channel === "facebook") {
      // Facebook 只能上传登录状态，没有二维码
      addAction("重连", "reconnect");
    } else {
      if (!account.status?.running) {
        addAction(account.status?.loginInProgress ? "刷新二维码" : "扫码登录", account.status?.loginInProgress ? "relogin" : "login");
        if (account.channel === "whatsapp_web") addAction("手机号配对", "pairing");
      }
      addAction("重连", "reconnect");
    }
    if (account.status?.running) addAction("断开", "logout", true);
    addAction("删除", "remove", true);
    row.appendChild(actions);
    container.appendChild(row);
  }
}

function channelSummaryCards(accounts) {
  const groups = [
    { key: "telegram_bot", label: "Telegram Bot" },
    { key: "telegram_user", label: "飞机号" },
    { key: "whatsapp_web", label: "WhatsApp 个人号" },
    { key: "facebook", label: "Facebook 号" }
  ];
  return groups.map(group => {
    const list = accounts.filter(account => account.channel === group.key);
    const online = list.filter(account => account.status?.running).length;
    const waiting = list.filter(account => !account.status?.running && !account.status?.error).length;
    const broken = list.filter(account => account.status?.error).length;
    const tone = broken ? "bad" : list.length && online === list.length ? "good" : list.length ? "warn" : "";
    const detail = !list.length
      ? "还没有账号"
      : `${online} 在线${waiting ? ` · ${waiting} 待登录` : ""}${broken ? ` · ${broken} 需处理` : ""}`;
    return `
      <div class="admin-channel-card ${tone}">
        <span class="admin-channel-card-label">${escapeHtml(group.label)}</span>
        <strong>${list.length}</strong>
        <span class="admin-channel-card-detail">${escapeHtml(detail)}</span>
      </div>
    `;
  }).join("");
}

function renderChannelSummary(accounts) {
  const html = channelSummaryCards(accounts);
  for (const selector of ["#adminChannelSummary", "#accountsPoolSummary"]) {
    const box = $(selector);
    if (box) box.innerHTML = html;
  }
}

function renderAdminDiagnostics() {
  const data = state.admin.diagnostics;
  const box = $("#adminDiagnostics");
  if (!data || !box) return;
  renderChannelSummary(data.accounts || []);
  const botAccounts = (data.accounts || []).filter(account => account.channel === "telegram_bot");
  const botsOnline = botAccounts.filter(account => account.status?.running).length;
  const rows = [
    ["Telegram Bot", botAccounts.length ? true : data.telegram?.configured,
      botAccounts.length ? botsOnline > 0 : data.telegram?.running,
      botAccounts.length
        ? `渠道账号池 · ${botAccounts.length} 个 Bot（${botsOnline} 在线）`
        : (data.telegram?.bot ? `@${data.telegram.bot.username || data.telegram.bot.id}` : "未配置"),
      botAccounts.length ? null : data.telegram?.warning],
    ["WhatsApp Cloud API", data.whatsapp?.configured, data.whatsapp?.configured,
      data.whatsapp?.info?.displayPhoneNumber || data.whatsapp?.phoneNumberId || "未配置",
      data.whatsapp?.warning]
  ];
  box.innerHTML = rows.map(([label, configured, running, detail, warning]) => `
    <div class="admin-diag-row">
      <div>
        <strong>${escapeHtml(label)}</strong>
        <div>${escapeHtml(detail || "")}</div>
        ${warning ? `<div class="admin-warning">${escapeHtml(warning)}</div>` : ""}
      </div>
      <span class="admin-status-pill ${running ? "on" : configured ? "" : "off"}">
        ${running ? "在线" : configured ? "已配置" : "未配置"}
      </span>
    </div>
  `).join("");

  const accounts = data.accounts || [];
  const overview = data.accountOverview || [];
  renderAccountCards(
    $("#adminDiagnosticAccounts"),
    accounts,
    overview,
    isSuperAdminUser()
      ? "还没有任何账号。账号由各分组组长在「上号」里添加。"
      : "还没有挂任何账号。点右上角「去上号」添加 Bot、飞机号、WhatsApp 或 Facebook。"
  );
  const onlineCount = accounts.filter(account => account.status?.running).length;
  setAdminFoldMeta("channels", "每个号的状态", `${accounts.length} 个号 · ${onlineCount} 在线`);
  setAdminFoldMeta("channels", "账号与渠道", `${accounts.length} 个号`);
  renderAccountCards(
    $("#accountsList"),
    accounts.filter(account => account.channel !== "telegram_bot"),
    overview,
    "还没有挂账号。用左侧表单添加一个（Bot / 飞机号 / WhatsApp / Facebook）。"
  );
}

function toggleAccountsToken() {
  const channel = $("#accountsNewChannel")?.value;
  const wrap = $("#accountsNewTokenWrap");
  const input = $("#accountsNewToken");
  const batch = $("#accountsBatchWrap");
  const isBot = channel === "telegram_bot";
  if (wrap && input) {
    wrap.hidden = !isBot;
    input.required = isBot;
    if (!isBot) input.value = "";
  }
  if (batch) batch.hidden = !isBot;
}

async function adminBatchAddBots(event) {
  event.preventDefault();
  const message = $("#adminBatchBotMessage");
  const submit = event.target.querySelector('button[type="submit"]');
  const raw = $("#adminBatchBotTokens").value;
  const entries = [];
  const seen = new Set();
  for (const [index, line] of raw.split(/\r?\n/).entries()) {
    const text = line.trim();
    if (!text || text.startsWith("#")) continue;
    const match = text.match(/^(\S+)(?:\s+(.+))?$/);
    if (!match) continue;
    const token = match[1];
    const label = (match[2] || "").trim();
    if (seen.has(token)) {
      entries.push({ line: index + 1, token, label, error: "Token 重复" });
      continue;
    }
    seen.add(token);
    entries.push({ line: index + 1, token, label });
  }
  if (!entries.length) {
    message.textContent = "请先粘贴至少一个 Bot Token，每行一个。";
    message.className = "batch-result has-error";
    message.hidden = false;
    return;
  }
  if (entries.length > 20) {
    message.textContent = `一次最多添加 20 个，当前有 ${entries.length} 个，请分几次添加。`;
    message.className = "batch-result has-error";
    message.hidden = false;
    return;
  }

  // 超管批量上号也要落到选中的分组里，组长这边后端会强制成本组
  const groupId = Number($("#accountsNewGroup")?.value || 0) || null;
  submit.disabled = true;
  message.hidden = false;
  message.className = "batch-result";
  const results = [];
  let added = 0;
  let failed = 0;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    message.textContent = `正在添加 ${i + 1}/${entries.length}…\n${results.join("\n")}`;
    if (entry.error) {
      entry.failed = true;
      results.push(`第 ${entry.line} 行：${entry.error}`);
      failed += 1;
      continue;
    }
    try {
      const data = await api("/api/accounts", {
        method: "POST",
        body: { channel: "telegram_bot", label: entry.label, token: entry.token, groupId }
      });
      added += 1;
      try {
        await api(`/api/accounts/${data.account.id}/reconnect`, { method: "POST", body: {} });
        results.push(`第 ${entry.line} 行：已添加并启动（${data.account.label}）`);
      } catch (error) {
        results.push(`第 ${entry.line} 行：已添加，但启动失败：${error.message}`);
      }
    } catch (error) {
      entry.failed = true;
      failed += 1;
      results.push(`第 ${entry.line} 行：${error.message}`);
    }
  }
  message.textContent = `完成：已添加 ${added} 个，失败 ${failed} 个。\n${results.join("\n")}`;
  message.className = "batch-result" + (failed ? " has-error" : " is-success");
  submit.disabled = false;
  if (failed) {
    $("#adminBatchBotTokens").value = entries
      .filter(entry => entry.failed)
      .map(entry => `${entry.token}${entry.label ? " " + entry.label : ""}`)
      .join("\n");
  } else {
    event.target.reset();
  }
  await loadAdminChannels();
}

function accountProxyHint(accountId, text, isError = false) {
  const hint = document.querySelector(`[data-account-proxy-hint="${accountId}"]`);
  if (!hint) return;
  hint.textContent = text;
  hint.classList.toggle("has-error", Boolean(isError));
}

async function saveAccountProxy(accountId) {
  const input = document.querySelector(`input[data-account-proxy="${accountId}"]`);
  const value = String(input?.value || "").trim();
  if (!value) {
    showToast("代理地址是空的；要取消代理请点「清除」", "error");
    return;
  }
  try {
    const data = await api(`/api/accounts/${accountId}`, { method: "PATCH", body: { proxyUrl: value } });
    if (input) input.value = "";
    const account = data.account;
    const masked = account?.proxy?.masked || "";
    if (input && masked) input.placeholder = `${masked}（留空保存表示不改）`;
    showToast("代理已保存，这个号会断开重连走新出口", "success");
    accountProxyHint(accountId, "已保存，正在重连…");
    await refreshAccountLists();
  } catch (error) {
    showToast(error.message, "error");
    accountProxyHint(accountId, error.message, true);
  }
}

async function testAccountProxy(accountId) {
  const input = document.querySelector(`input[data-account-proxy="${accountId}"]`);
  const typed = String(input?.value || "").trim();
  accountProxyHint(accountId, "正在测出口…");
  try {
    const data = await api(`/api/accounts/${accountId}/proxy-test`, {
      method: "POST",
      body: typed ? { proxyUrl: typed } : {}
    });
    if (!data.ok) {
      accountProxyHint(accountId, data.error || "代理不可用", true);
      showToast(data.error || "代理不可用", "error");
      return;
    }
    const where = [data.city, data.country].filter(Boolean).join(" · ");
    accountProxyHint(accountId, `出口 ${data.ip}${where ? " · " + where : ""}（${data.latencyMs}ms）`);
    showToast(`代理可用：出口 ${data.ip}${where ? "（" + where + "）" : ""}`, "success");
  } catch (error) {
    accountProxyHint(accountId, error.message, true);
    showToast(error.message, "error");
  }
}

async function clearAccountProxy(accountId) {
  if (!window.confirm("清除后这个号会改走服务器 IP，确定？")) return;
  try {
    await api(`/api/accounts/${accountId}`, { method: "PATCH", body: { proxyUrl: null } });
    showToast("代理已清除，这个号会断开重连走服务器 IP", "success");
    await refreshAccountLists();
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function refreshAccountLists() {
  if (isSuperAdminUser()) await loadAdminChannels();
  else await loadLeaderChannels();
}

async function adminAccountAction(action, accountId) {
  if (!accountId) return;
  const confirmText = action === "relogin"
    ? "重新生成二维码会先断开当前登录，确定继续？"
    : action === "pairing"
      ? "会先断开当前连接，再用这个号的手机号生成配对码，确定继续？"
    : action === "remove"
      ? "删除后需要重新添加；这个号下面的会话和聊天记录也会一起删掉。确定继续？"
      : action === "reconnect"
        ? "确定重新连接这个账号？"
        : action === "login"
          ? ""
          : "确定断开这个账号？";
  if (confirmText && !window.confirm(confirmText)) return;
  try {
    if (action === "remove") {
      try {
        await api(`/api/accounts/${accountId}`, { method: "DELETE" });
        showToast("渠道账号已删除", "success");
      } catch (error) {
        // 号下面还有会话：后端不让直接删，问一句要不要连会话一起删
        if (error?.status !== 409) throw error;
        if (!window.confirm(`${error.message}\n\n连这些会话和聊天记录一起删除？删了就找不回来了。`)) return;
        const result = await api(`/api/accounts/${accountId}?withConversations=1`, { method: "DELETE" });
        showToast(`渠道账号已删除，同时删掉 ${result.removedConversations || 0} 个会话`, "success");
      }
    } else if (action === "pairing") {
      const data = await api(`/api/accounts/${accountId}/pairing-code`, { method: "POST", body: {} });
      showToast(`配对码 ${data.code}，手机上输入这 8 位`, "success");
    } else {
      const path = action === "login" ? "login"
        : action === "relogin" ? "relogin"
          : action === "reconnect" ? "reconnect" : "logout";
      await api(`/api/accounts/${accountId}/${path}`, { method: "POST", body: {} });
      showToast(action === "login" || action === "relogin" ? "二维码已生成"
        : action === "reconnect" ? "渠道账号已重连" : "渠道账号已断开", "success");
    }
    await loadAdminChannels();
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function adminUploadChannelSession(accountId, file) {
  try {
    const text = await file.text();
    const storageState = JSON.parse(text);
    await api(`/api/accounts/${accountId}/session`, { method: "POST", body: { storageState } });
    showToast("登录状态已上传，正在连接账号", "success");
    await loadAdminChannels();
  } catch (error) {
    showToast(error?.message || "上传失败，请确认文件是本机登录生成的 storage-state.json", "error");
  }
}

function openPasteSession(accountId, channelLabel) {
  state.pasteSessionAccount = accountId;
  $("#pasteSessionHint").textContent =
    `在你自己电脑的 Chrome 里登录 ${channelLabel} 网页版，用 Cookie-Editor 导出 JSON 后粘贴到这里。` +
    "导出后别再点退出登录，也别在别的设备上重复登录同一个号（会把这边踢下线）；" +
    "服务器在新加坡，导出时用香港/新加坡的线路最稳，国内直连的 cookie 容易触发异地验证。";
  $("#pasteSessionText").value = "";
  $("#pasteSessionError").hidden = true;
  $("#pasteSessionModal").hidden = false;
  $("#pasteSessionText").focus();
}

async function submitPastedSession() {
  const error = $("#pasteSessionError");
  const raw = $("#pasteSessionText").value.trim();
  if (!raw) {
    error.textContent = "先粘贴登录状态内容";
    error.hidden = false;
    return;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    error.textContent = "不是合法的 JSON，检查是否完整复制了导出内容";
    error.hidden = false;
    return;
  }
  const accountId = state.pasteSessionAccount;
  if (!accountId) return;
  const button = $("#pasteSessionSave");
  button.disabled = true;
  try {
    await api(`/api/accounts/${accountId}/session`, { method: "POST", body: { storageState: parsed } });
    $("#pasteSessionModal").hidden = true;
    showToast("登录状态已保存，正在连接账号", "success");
    await loadAdminChannels();
  } catch (err) {
    error.textContent = err?.message || "保存失败";
    error.hidden = false;
  } finally {
    button.disabled = false;
  }
}

async function adminSubmitAccountPassword(accountId, password) {
  try {
    await api(`/api/accounts/${accountId}/password`, { method: "POST", body: { password } });
    pendingAccountPasswords.delete(String(accountId));
    showToast("两步验证密码已提交", "success");
    await loadAdminChannels();
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function loadAdminSecurity() {
  try {
    const data = await api("/api/admin/security");
    state.admin.security = data.security;
    renderAdminSecurity();
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function loadAdminContact() {
  try {
    const data = await api("/api/admin/contact");
    state.admin.contact = data.contact;
    renderAdminContact();
  } catch (error) {
    showToast(error.message, "error");
  }
}

function renderAdminContact() {
  const contact = state.admin.contact;
  if (!contact) return;
  $("#adminContactEnabled").checked = Boolean(contact.enabled);
  $("#adminContactTelegram").value = contact.telegram || "";
  $("#adminContactWechat").value = contact.wechat || "";
  $("#adminContactNote").value = contact.note || "";
  $("#adminContactQr").value = contact.qr || "";
}

async function saveAdminContact(event) {
  event.preventDefault();
  const message = $("#adminContactMessage");
  message.hidden = true;
  try {
    const data = await api("/api/admin/contact", {
      method: "PUT",
      body: {
        enabled: $("#adminContactEnabled").checked,
        telegram: $("#adminContactTelegram").value.trim(),
        wechat: $("#adminContactWechat").value.trim(),
        note: $("#adminContactNote").value.trim(),
        qr: $("#adminContactQr").value.trim()
      }
    });
    state.admin.contact = data.contact;
    state.contact = { ...state.contact, ...data.contact };
    renderAdminContact();
    renderContactEntries();
    showToast("平台信息已保存", "success");
  } catch (error) {
    message.textContent = error.message;
    message.hidden = false;
  }
}

function renderAdminSecurity() {
  const security = state.admin.security;
  if (!security) return;
  $("#adminCurrentIp").textContent = security.currentIp || "—";
  $("#adminIpAllowlist").value = (security.ipAllowlist || []).join("\n");
  $("#adminTotpStatus").textContent = security.totpEnabled
    ? "两步验证已开启。登录时需要输入验证器中的 6 位验证码。"
    : security.totpPending
      ? "已生成密钥，但还没有完成验证。"
      : "两步验证未开启。";
  $("#adminTotpSetup").disabled = Boolean(security.totpEnabled);
  $("#adminTotpEnableForm").hidden = !security.totpPending;
  $("#adminTotpDisableForm").hidden = !security.totpEnabled;
  if (!security.totpPending) $("#adminTotpSetupResult").hidden = true;
}

async function adminIpSave() {
  const message = $("#adminIpMessage");
  try {
    const data = await api("/api/admin/security/ip-allowlist", {
      method: "POST",
      body: { allowlist: $("#adminIpAllowlist").value }
    });
    message.textContent = data.ipAllowlist.length
      ? `已保存 ${data.ipAllowlist.length} 条规则。`
      : "白名单已清空，不再限制管理员 IP。";
    showToast("IP 白名单已保存", "success");
    await loadAdminSecurity();
  } catch (error) {
    message.textContent = error.message;
  }
}

async function adminTotpSetup() {
  const message = $("#adminTotpMessage");
  try {
    const data = await api("/api/admin/security/totp/setup", { method: "POST", body: {} });
    state.admin.totpSetup = data;
    $("#adminTotpSetupResult").hidden = false;
    $("#adminTotpSecret").textContent = data.secret;
    $("#adminTotpOtpauth").value = data.otpauth;
    $("#adminTotpEnableForm").hidden = false;
    message.textContent = "请把密钥加入验证器，然后输入验证码开启。";
  } catch (error) {
    message.textContent = error.message;
  }
}

async function adminTotpEnable(event) {
  event.preventDefault();
  const message = $("#adminTotpMessage");
  try {
    await api("/api/admin/security/totp/enable", {
      method: "POST",
      body: { code: $("#adminTotpEnableCode").value.trim() }
    });
    message.textContent = "两步验证已开启。";
    showToast("两步验证已开启", "success");
    $("#adminTotpSetupResult").hidden = true;
    await loadAdminSecurity();
  } catch (error) {
    message.textContent = error.message;
  }
}

async function adminTotpDisable(event) {
  event.preventDefault();
  const message = $("#adminTotpMessage");
  try {
    await api("/api/admin/security/totp/disable", {
      method: "POST",
      body: {
        password: $("#adminTotpDisablePassword").value,
        code: $("#adminTotpDisableCode").value.trim()
      }
    });
    message.textContent = "两步验证已关闭。";
    showToast("两步验证已关闭", "success");
    event.target.reset();
    await loadAdminSecurity();
  } catch (error) {
    message.textContent = error.message;
  }
}

/* ---------- Helpers ---------- */
function isSameDay(left, right) {
  return left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate();
}

function dayKey(iso) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

function dayLabel(iso) {
  const date = new Date(iso);
  const now = new Date();
  if (isSameDay(date, now)) return "今天";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (isSameDay(date, yesterday)) return "昨天";
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

function messageTime(iso) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function pad(value) {
  return String(value).padStart(2, "0");
}

function isNearBottom() {
  const list = $("#messageList");
  if (!list) return true;
  return list.scrollHeight - list.scrollTop - list.clientHeight < 120;
}

function initials(name) {
  const value = String(name || "?").trim();
  if (!value) return "?";
  const parts = value.split(/\s+/).filter(Boolean);
  if (parts.length > 1) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return Array.from(value).slice(0, 2).join("").toUpperCase();
}

function hueFor(value) {
  let hash = 0;
  for (const char of String(value || "")) hash = (hash * 31 + char.charCodeAt(0)) % 360;
  return hash;
}

function statusLabel(status) {
  return { open: "进行中", pending: "跟进中", closed: "已关闭" }[status] || status;
}

async function retryMessage(messageId, element) {
  if (!messageId || element?.dataset.busy === "1") return;
  if (element) {
    element.dataset.busy = "1";
    element.textContent = "…";
  }
  try {
    const data = await api(`/api/messages/${messageId}/retry`, { method: "POST" });
    upsertMessage(data.message);
    if (state.activeId) renderMessages();
    showToast("已重发", "success");
  } catch (error) {
    if (element) element.textContent = "!";
    showToast(error.message, "error");
  } finally {
    if (element) delete element.dataset.busy;
  }
}

function deliveryStatusLabel(status) {
  return {
    sending: "发送中",
    sent: "已发送",
    delivered: "已送达",
    read: "对方已读",
    failed: "发送失败"
  }[status] || "";
}

function deliveryStatusIcon(status) {
  return { sending: "…", sent: "✓", delivered: "✓", read: "✓✓", failed: "!" }[status] || "✓";
}

function updateCharCount() {
  const input = $("#messageInput");
  $("#charCount").textContent = `${input.value.length} / 4096`;
}

function autoResize(element) {
  element.style.height = "auto";
  element.style.height = Math.min(element.scrollHeight, 150) + "px";
}

function clipboardFile(event) {
  const data = event.clipboardData;
  if (!data) return null;
  for (const item of Array.from(data.items || [])) {
    if (item.kind !== "file") continue;
    const file = item.getAsFile();
    if (file) return file;
  }
  return Array.from(data.files || [])[0] || null;
}

function pastedFileName(file) {
  if (file.name) return file.name;
  const mimeType = String(file.type || "");
  const ext = (mimeType.split("/")[1] || "bin").replace("jpeg", "jpg").replace(/\+.*$/, "");
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
  return `${mimeType.startsWith("image/") ? "粘贴图片" : "粘贴文件"}-${stamp}.${ext}`;
}

function handlePastedFile(event) {
  const file = clipboardFile(event);
  if (!file) return;
  const target = event.target;
  if (target instanceof HTMLElement) {
    if (target.closest(".modal")) return;
    if (target.closest("input, textarea") && target.id !== "messageInput") return;
  }
  if (!state.active) {
    showToast("请先打开一个会话，再粘贴文件", "error");
    return;
  }
  event.preventDefault();
  void uploadAttachment(new File([file], pastedFileName(file), {
    type: file.type || "application/octet-stream"
  }));
}

function bindChatFileDrop() {
  const panel = $("#chatPanel");
  if (!panel) return;
  let depth = 0;
  const hasFiles = event => Array.from(event.dataTransfer?.types || []).includes("Files");
  const clear = () => {
    depth = 0;
    panel.classList.remove("drag-over");
  };
  panel.addEventListener("dragenter", event => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    depth += 1;
    panel.classList.add("drag-over");
  });
  panel.addEventListener("dragover", event => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  });
  panel.addEventListener("dragleave", event => {
    if (!hasFiles(event)) return;
    depth = Math.max(0, depth - 1);
    if (!depth) panel.classList.remove("drag-over");
  });
  panel.addEventListener("drop", event => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    clear();
    const files = Array.from(event.dataTransfer?.files || []);
    if (files.length) void sendDroppedFiles(files);
  });
}

async function sendDroppedFiles(files) {
  for (const file of files) {
    // 一次只发一个：等上一个传完再发下一个，避免并发覆盖 state.uploading
    for (let waited = 0; state.uploading; waited += 100) {
      if (waited > 120000) {
        showToast("上一个文件还在发送，稍后再拖一次", "error");
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    await uploadAttachment(file);
  }
}

/* ---------- Events ---------- */
function bindEvents() {
  $("#loginForm").addEventListener("submit", async event => {
    event.preventDefault();
    const button = $("#loginButton");
    button.disabled = true;
    setLoginError("");
    try {
      const data = await api("/api/auth/login", {
        method: "POST",
        body: {
          username: $("#loginUsername").value,
          password: $("#loginPassword").value,
          totpCode: $("#loginTotp").value
        }
      });
      applyMe(data.user);
      $("#loginForm").reset();
      $("#loginTotpWrap").hidden = true;
      await enterInbox();
    } catch (error) {
      if (error.data?.totpRequired) {
        $("#loginTotpWrap").hidden = false;
        $("#loginTotp").focus();
      }
      setLoginError(error.message);
    } finally {
      button.disabled = false;
    }
  });

  $("#logoutBtn").addEventListener("click", logout);
  $("#alertBannerClose")?.addEventListener("click", () => {
    state.alertsDismissed = true;
    renderAlerts();
  });
  document.addEventListener("pointerdown", () => {
    if (state.me) ensureNotificationPermission();
  }, { capture: true });
  $("#viewerLogoutBtn").addEventListener("click", logout);
  $("#screenLogout").addEventListener("click", logout);
  $("#accountQrClose").addEventListener("click", () => { $("#accountQrModal").hidden = true; });
  $("#accountQrModal").addEventListener("click", event => {
    if (event.target === $("#accountQrModal")) $("#accountQrModal").hidden = true;
  });
  $("#accountQrGenerate").addEventListener("click", () => {
    const target = state.accountQrTarget;
    const handle = $("#accountQrHandle").value.trim();
    if (!target || !handle) return;
    void openAccountQr(target.id, target.label, handle);
  });
  $("#accountQrHandle").addEventListener("keydown", event => {
    if (event.key === "Enter") {
      event.preventDefault();
      $("#accountQrGenerate").click();
    }
  });
  $("#accountQrCopy").addEventListener("click", async () => {
    const url = state.accountQrUrl || $("#accountQrLink").textContent || "";
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      showToast("链接已复制", "success");
    } catch {
      showToast("复制失败，请手动选中复制", "error");
    }
  });
  $("#viewerRefresh").addEventListener("click", loadViewerStats);
  $("#viewerRange").addEventListener("change", loadViewerStats);
  $("#viewerPasswordBtn").addEventListener("click", () => {
    $("#passwordModal").hidden = false;
    $("#passwordError").hidden = true;
    $("#passwordForm").reset();
  });

  $("#refreshBtn").addEventListener("click", async () => {
    await loadConversations();
    if (state.activeId) await refreshActiveThread();
    await loadSidebarStats();
    showToast("已刷新", "success");
  });

  $("#sidebarFiltersBtn").addEventListener("click", () => toggleSidebarFilters());
  $("#sidebarFilterChip").addEventListener("click", () => toggleSidebarFilters(true));

  $("#searchInput").addEventListener("input", event => {
    if (state.searchTimer) clearTimeout(state.searchTimer);
    state.filters.q = event.target.value.trim();
    state.searchTimer = setTimeout(() => loadConversations(), 300);
  });

  $$(".scope-tab").forEach(tab => {
    tab.addEventListener("click", () => {
      $$(".scope-tab").forEach(item => item.classList.toggle("active", item === tab));
      state.filters.scope = tab.dataset.scope;
      toggleSidebarFilters(false);
      loadConversations();
    });
  });

  $("#dispatchRuleAdd")?.addEventListener("click", addDispatchRule);

  $("#bulkAssignBtn").addEventListener("click", event => {
    openBulkAssignMenu(event.currentTarget);
  });

  $("#assigneeSelect").addEventListener("change", event => {
    const value = event.target.value;
    updateConversation({ assigneeId: value ? Number(value) : null });
  });

  $("#claimBtn").addEventListener("click", () => {
    if (!state.active) return;
    const next = state.active.assigneeId === state.me.id ? null : state.me.id;
    updateConversation({ assigneeId: next });
  });

  $("#assigneeQuickBtn").addEventListener("click", () => {
    if (!state.active) return;
    const conversationGroup = state.active.groupId ? Number(state.active.groupId) : null;
    const pool = (state.users || [])
      .filter(user => user.active !== false)
      .filter(user => user.role !== "viewer")
      .filter(user => user.role === "super_admin" || (user.groupId ? Number(user.groupId) : null) === conversationGroup)
      .filter(user => !userCapacity(user) || Number(user.activeConversationCount || 0) < userCapacity(user))
      .sort((a, b) => Number(a.activeConversationCount || 0) - Number(b.activeConversationCount || 0));
    // 和自动派单同口径：先看谁在线，在线的人里挑手上最少的
    const online = pool.filter(user => user.online);
    const candidates = online.length ? online : pool;
    if (!candidates.length) {
      showToast("本组客服都满了，先关闭一些会话再派", "error");
      return;
    }
    updateConversation({ assigneeId: candidates[0].id });
    showToast(`已派给 ${candidates[0].displayName}${candidates[0].online ? "（在线）" : ""}`, "success");
  });

  $("#loadMoreBtn").addEventListener("click", loadMoreMessages);
  // 用户滚上去看历史就别再自动贴底了
  $("#messageList").addEventListener("scroll", () => {
    const list = $("#messageList");
    // 自己贴底触发的 scroll 不算用户上滚，否则内容一长高就会被误判成"用户在看历史"
    if (Math.abs(list.scrollTop - lastPinnedTop) <= 8) return;
    chatPinnedToBottom = isNearBottom();
    syncJumpLatest();
  }, { passive: true });
  window.addEventListener("resize", () => keepChatPinned());
  $("#jumpLatestBtn").addEventListener("click", () => pinChatToBottom());
  $("#messageList").addEventListener("click", event => {
    const button = event.target.closest("[data-message-action='delete']");
    if (!button) return;
    removeMessage(Number(button.dataset.messageId), button.dataset.direction);
  });

  $("#deleteConversationBtn").addEventListener("click", deleteActiveConversation);

  // 组长工作台聊天栏：一键清理昨日之前的会话 + 勾选批量删除
  document.querySelectorAll(".quick-filters .quick-filter").forEach(button => {
    button.addEventListener("click", () => setQuickFilter(button.dataset.filter));
  });
  syncQuickFilters();
  $("#dayGroupBtn")?.addEventListener("click", toggleDayGrouping);
  syncDayGroupButton();
  $("#toggleSelectBtn").addEventListener("click", toggleBulkSelect);
  $("#cleanOldBtn").addEventListener("click", cleanOldConversations);
  $("#wipeAllBtn").addEventListener("click", wipeAllConversations);
  $("#bulkSelectCancel").addEventListener("click", exitBulkSelect);
  $("#bulkSelectAll").addEventListener("click", toggleSelectAll);
  $("#bulkSelectDelete").addEventListener("click", deleteBulkSelected);
  $("#customerClose").addEventListener("click", () => { $("#customerPanel").hidden = true; });
  $("#tagForm").addEventListener("submit", event => {
    event.preventDefault();
    addCustomerTag($("#tagInput").value);
  });
  $("#customerNotes").addEventListener("input", markCustomerDirty);
  $("#saveCustomerBtn").addEventListener("click", saveCustomerProfile);
  $("#relatedAddBtn").addEventListener("click", linkConversation);
  $("#followUpSave").addEventListener("click", () => {
    const value = $("#followUpAt").value;
    if (!value) {
      showToast("先选一个跟进时间", "error");
      return;
    }
    const at = new Date(value);
    if (Number.isNaN(at.getTime())) {
      showToast("跟进时间格式不对", "error");
      return;
    }
    saveFollowUp(at.toISOString());
  });
  $("#followUpClear").addEventListener("click", () => {
    $("#followUpAt").value = "";
    $("#followUpNote").value = "";
    saveFollowUp(null);
  });
  document.querySelectorAll(".follow-up-presets button").forEach(button => {
    button.addEventListener("click", () => {
      const at = followUpPresetValue(button.dataset.preset);
      $("#followUpAt").value = toLocalInputValue(at.toISOString());
      saveFollowUp(at.toISOString());
    });
  });

  $("#attachBtn").addEventListener("click", () => {
    if (!canAttachInConversation(state.active)) {
      showToast("当前渠道暂不支持出站附件", "error");
      return;
    }
    if (!activeChannelConfigured()) {
      showToast(`${channelLabel(channel)} 未连接，无法发送附件`, "error");
      return;
    }
    $("#fileInput").click();
  });
  $("#composerPendingRemove")?.addEventListener("click", () => {
  clearComposerMedia();
  $("#messageInput").focus();
});

$("#fileInput").addEventListener("change", event => {
    const file = event.target.files?.[0];
    if (file) uploadAttachment(file);
  });
  $("#cannedBtn").addEventListener("click", openCannedModal);
  $("#cannedClose").addEventListener("click", () => { $("#cannedModal").hidden = true; });
  $("#cannedOwner").addEventListener("change", async event => {
    const value = event.target.value;
    state.cannedOwnerId = !value || value === "me" ? null : Number(value);
    state.cannedCategory = "all";
    resetCannedForm();
    await loadCannedReplies(state.cannedOwnerId);
  });
  $("#commentsBtn").addEventListener("click", toggleCommentsPanel);
  $("#commentForm").addEventListener("submit", submitComment);
  $("#commentInput").addEventListener("input", renderMentionPicker);
  $("#commentInput").addEventListener("keydown", event => {
    const picker = $("#mentionPicker");
    const open = picker && !picker.hidden;
    if (open && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      const candidates = mentionCandidates(state.mentionQuery?.query || "");
      if (candidates.length) {
        const step = event.key === "ArrowDown" ? 1 : -1;
        state.mentionIndex = (state.mentionIndex + step + candidates.length) % candidates.length;
        renderMentionPicker();
      }
      return;
    }
    if (open && (event.key === "Enter" || event.key === "Tab")) {
      const candidates = mentionCandidates(state.mentionQuery?.query || "");
      if (candidates.length) {
        event.preventDefault();
        insertMention(candidates[state.mentionIndex] || candidates[0]);
        return;
      }
    }
    if (event.key === "Escape") hideMentionPicker();
  });
  $("#aiDraftBtn").addEventListener("click", requestAiDraft);
  $("#assetsBtn").addEventListener("click", openAssetsModal);
  $("#assetsClose").addEventListener("click", () => { $("#assetsModal").hidden = true; });
  $("#assetsUpload").addEventListener("change", event => {
    const file = event.target.files?.[0];
    event.target.value = "";
    uploadAssetFile(file);
  });
  $("#cannedForm").addEventListener("submit", saveCannedReply);
  $("#cannedCancel").addEventListener("click", resetCannedForm);
  $("#cannedImagePick").addEventListener("click", () => $("#cannedImageInput").click());
  $("#cannedImageInput").addEventListener("change", event => {
    const file = event.target.files?.[0];
    if (file) void pickCannedImage(file);
  });
  $("#cannedImageRemove").addEventListener("click", () => {
    state.cannedAsset = null;
    renderCannedImagePreview();
  });



  const input = $("#messageInput");
  input.addEventListener("input", () => {
    updateCharCount();
    autoResize(input);
    scheduleDraftSave();
    if (state.cannedReplies.length) renderSlashPicker();
    if (input.value.trim()) pingTyping();
    else stopTyping();
  });
  input.addEventListener("focus", () => { if (input.value.trim()) pingTyping(); });
  // 写着写着停手也要继续显示「正在回复」：只要输入框里还有字、页面还开着，就每 4 秒续一次
  setInterval(() => {
    if (!input.value.trim()) return;
    if (document.activeElement !== input) return;
    if (!state.active) return;
    pingTyping();
  }, TYPING_PING_GAP).unref?.();
  input.addEventListener("compositionstart", () => { state.composing = true; });
  input.addEventListener("compositionend", () => { state.composing = false; });
  window.addEventListener("paste", handlePastedFile, true);
  bindChatFileDrop();
  input.addEventListener("keydown", event => {
    const picker = $("#slashPicker");
    const pickerOpen = picker && !picker.hidden;
    if (pickerOpen && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      const count = picker.querySelectorAll(".slash-picker-item").length;
      if (count) {
        const step = event.key === "ArrowDown" ? 1 : -1;
        state.slashIndex = (state.slashIndex + step + count) % count;
        renderSlashPicker();
      }
      return;
    }
    if (pickerOpen && event.key === "Escape") {
      event.preventDefault();
      hideSlashPicker();
      return;
    }
    if (event.key === "Enter" && !event.shiftKey && !state.composing && !event.isComposing) {
      if (pickerOpen) {
        const matches = slashMatches(state.slashToken?.query || "");
        if (matches.length) {
          event.preventDefault();
          insertSlashReply(matches[state.slashIndex] || matches[0]);
          return;
        }
        hideSlashPicker();
      }
      event.preventDefault();
      $("#composer").requestSubmit();
    }
  });

  $("#composer").addEventListener("submit", event => {
    event.preventDefault();
    sendMessage();
  });

  $("#statsBtn").addEventListener("click", () => {
    if (typeof openScreenBoard === "function") openScreenBoard();
    else openStatsModal();
  });
  $("#statsClose").addEventListener("click", () => { $("#statsModal").hidden = true; });
  $("#statsReset").addEventListener("click", event => resetTodayStats(event.currentTarget));
  $("#screenReset").addEventListener("click", event => resetTodayStats(event.currentTarget));
  $("#statsExport").addEventListener("click", exportStatsCsv);
  $("#viewerExport").addEventListener("click", exportStatsCsv);
  $("#statsRange").addEventListener("change", loadStats);


  $("#appearanceBtn").addEventListener("click", openAppearanceModal);
  $("#teamPasswordBtn").addEventListener("click", () => {
    $("#passwordModal").hidden = false;
    $("#passwordError").hidden = true;
    $("#passwordForm").reset();
  });
  $("#viewerAppearanceBtn").addEventListener("click", openAppearanceModal);
  $("#loginThemeBtn").addEventListener("click", openAppearanceModal);
  $("#loginContactBtn").addEventListener("click", openContactModal);
  $("#landingContactBtn").addEventListener("click", openContactModal);
  $("#contactClose").addEventListener("click", () => { $("#contactModal").hidden = true; });
  $("#contactModal").addEventListener("click", event => {
    if (event.target === $("#contactModal")) $("#contactModal").hidden = true;
  });
  document.addEventListener("click", event => {
    if (event.target.closest("[data-open-contact]")) openContactModal();
  });
  $("#channelsAppearanceBtn").addEventListener("click", () => {
    stopWhatsAppWebPolling();
    $("#channelsModal").hidden = true;
    openAppearanceModal();
  });
  $("#appearanceClose").addEventListener("click", () => { $("#appearanceModal").hidden = true; });

  $("#channelsClose").addEventListener("click", () => {
    stopWhatsAppWebPolling();
    $("#channelsModal").hidden = true;
    $("#channelsModal").classList.remove("modal-stacked");
  });
  $("#aiForm").addEventListener("submit", saveAiSettings);
  $("#autoReplyForm").addEventListener("submit", saveAutoReplySettings);
  for (const button of $$("[data-auto-reply-toggle]")) {
    button.addEventListener("click", toggleAutoReplyQuick);
  }
  $("#autoReplyQuickBtn")?.addEventListener("click", toggleAutoReplyQuick);
  $("#autoReplyOpenCannedBtn")?.addEventListener("click", () => {
    $("#channelsModal").hidden = true;
    openCannedModal();
  });
  $("#aiPreset").addEventListener("change", applyAiPreset);
  $("#aiBaseUrl").addEventListener("input", updateAiPresetHint);
  $("#aiTestBtn").addEventListener("click", testAiConnection);
  $("#aiClearBtn").addEventListener("click", clearAiKey);

  $("#aiBtn").addEventListener("click", openAiModal);
  $("#aiClose").addEventListener("click", () => { $("#aiModal").hidden = true; });
  $("#aiPrefsForm").addEventListener("submit", saveAiUserPreferences);
  $("#aiUserEnabled").addEventListener("change", () => {
    const data = state.aiPrefs || state.ai || {};
    const usable = Boolean(data.configured && data.globalEnabled && data.allowed);
    $("#aiUserMode").disabled = !usable || !$("#aiUserEnabled").checked;
  });
  $("#openAiAdminBtn").addEventListener("click", async () => {
    $("#aiModal").hidden = true;
    await openChannelsModal();
    $("#aiStatus")?.scrollIntoView({ behavior: "smooth", block: "start" });
  });
  $("#aiUseSuggestion").addEventListener("click", useAiSuggestion);
  $("#aiDismissSuggestion").addEventListener("click", dismissAiSuggestion);
  $("#chatAiState").addEventListener("click", () => {
    if (state.active?.assigneeId === state.me?.id) openAiModal();
  });

  $("#supportLinksForm").addEventListener("submit", saveSupportLinks);
  $("#supportLinksPreviewBtn").addEventListener("click", () => window.open("/go", "_blank", "noopener"));
  $("#supportImageGenerateBtn").addEventListener("click", generateSupportImage);
  $("#supportImageUploadBtn").addEventListener("click", () => $("#supportImageFile").click());
  $("#supportImageFile").addEventListener("change", event => {
    const file = event.target.files?.[0] || null;
    event.target.value = "";
    void handleSupportImageFile(file);
  });
  $("#supportImageDownloadBtn").addEventListener("click", downloadSupportImage);
  $("#supportImageSaveBtn").addEventListener("click", saveSupportImage);
  $("#supportImageClearBtn").addEventListener("click", clearSupportImage);
  $("#supportImagePreviewBtn").addEventListener("click", () => window.open("/go", "_blank", "noopener"));
  $("#shareCardWhatsappBtn").addEventListener("click", () => createShareCardFromAdmin("whatsapp"));
  $("#shareCardTelegramBtn").addEventListener("click", () => createShareCardFromAdmin("telegram"));
  $("#shareCardList").addEventListener("click", handleShareCardAction);
  $$("[data-hotspot-channel]").forEach(button => {
    button.addEventListener("click", () => setSupportHotspotMode(button.dataset.hotspotChannel));
  });
  const supportImageStage = $("#supportImageStage");
  supportImageStage.addEventListener("pointerdown", startSupportHotspotDrag);
  supportImageStage.addEventListener("pointermove", moveSupportHotspotDrag);
  supportImageStage.addEventListener("pointerup", endSupportHotspotDrag);
  supportImageStage.addEventListener("pointercancel", endSupportHotspotDrag);
  $("#telegramForm").addEventListener("submit", saveTelegramToken);
  $("#telegramClearBtn").addEventListener("click", clearTelegramToken);
  $("#whatsappForm").addEventListener("submit", saveWhatsAppCredentials);
  $("#whatsappClearBtn").addEventListener("click", clearWhatsAppCredentials);
  $("#whatsappWebLoginBtn").addEventListener("click", beginWhatsAppWebLogin);
  $("#whatsappWebLogoutBtn").addEventListener("click", logoutWhatsAppWeb);
  $("#groupReplyLanguageForm").addEventListener("submit", saveGroupReplyLanguage);
  $("#groupRegionForm").addEventListener("submit", saveGroupRegion);
  $("#translateForm").addEventListener("submit", saveTranslateKey);
  $("#translateProvider").addEventListener("change", saveTranslateProvider);
  $("#translateClearBtn").addEventListener("click", clearTranslateKey);
  $("#replyLanguage").addEventListener("change", changeReplyLanguage);

  $("#groupsClose").addEventListener("click", () => { $("#groupsModal").hidden = true; });
  $("#groupsExpandAll").addEventListener("click", () => {
    for (const section of document.querySelectorAll("#groupList details.group-section")) section.open = true;
  });
  $("#groupsCollapseAll").addEventListener("click", () => {
    for (const section of document.querySelectorAll("#groupList details.group-section")) section.open = false;
    state.openInviteGroups.clear();
  });
  $("#groupList").addEventListener("change", async event => {
    const select = event.target.closest("select[data-group-region]");
    if (!select) return;
    const groupId = Number(select.dataset.groupRegion);
    try {
      await putGroupRegion(groupId, select.value);
      showToast(select.value ? "本组地区已保存，客户当地时间按它算" : "本组地区已取消，改回按客户语言猜", "success");
      await loadGroups();
      await loadConversations({ silent: true });
    } catch (error) {
      showToast(error.message, "error");
      await loadGroups();
    }
  });
  $("#groupList").addEventListener("click", event => {
    const copyBtn = event.target.closest("[data-copy-code]");
    if (copyBtn) {
      copyInviteCode(copyBtn.dataset.copyCode);
      return;
    }
    const actionBtn = event.target.closest("[data-group-action]");
    if (actionBtn) handleGroupAction(actionBtn);
  });
  $("#createGroupForm").addEventListener("submit", async event => {
    event.preventDefault();
    const errorBox = $("#createGroupError");
    errorBox.hidden = true;
    try {
      await api("/api/groups", { method: "POST", body: { name: $("#newGroupName").value.trim() } });
      $("#newGroupName").value = "";
      await loadGroups();
      showToast("分组已创建", "success");
    } catch (error) {
      errorBox.hidden = false;
      errorBox.textContent = error.message;
    }
  });
  $("#registerToggleBtn").addEventListener("click", () => openRegisterForm(""));
  $("#registerBackBtn").addEventListener("click", () => {
    $("#registerForm").hidden = true;
    $("#loginForm").hidden = false;
  });
  $("#registerForm").addEventListener("submit", async event => {
    event.preventDefault();
    const button = $("#registerButton");
    const errorBox = $("#registerError");
    errorBox.hidden = true;
    button.disabled = true;
    button.textContent = "创建中…";
    try {
      const data = await api("/api/auth/register", {
        method: "POST",
        body: {
          code: $("#registerCode").value.trim(),
          username: $("#registerUsername").value.trim(),
          displayName: $("#registerDisplayName").value.trim(),
          password: $("#registerPassword").value
        }
      });
      applyMe(data.user);
      $("#registerForm").reset();
      $("#registerForm").hidden = true;
      $("#loginForm").hidden = false;
      showToast("账号已创建，邀请码已作废", "success");
      await enterInbox();
    } catch (error) {
      errorBox.hidden = false;
      errorBox.textContent = error.message;
    } finally {
      button.disabled = false;
      button.textContent = "创建管理员账号";
    }
  });
  $("#accountsBtn").addEventListener("click", openAccountsModal);
  $("#alertBannerAction")?.addEventListener("click", () => {
    if (!isGroupLeaderUser()) {
      showToast("让管理员去「上号 · 账号池」重新扫码", "info");
      return;
    }
    openAccountsModal();
  });
  $("#planChipBtn").addEventListener("click", openPlanChip);
  $("#accountsClose").addEventListener("click", () => { $("#accountsModal").hidden = true; });
  $("#accountsRefresh").addEventListener("click", loadAdminChannels);
  $("#accountsAddForm").addEventListener("submit", accountPoolAddAccount);
  for (const container of ["#accountsList", "#adminDiagnosticAccounts"]) {
    document.querySelector(container)?.addEventListener("change", event => {
      const groupSelect = event.target.closest("select[data-account-group]");
      if (groupSelect) {
        changeAccountGroup(Number(groupSelect.dataset.accountGroup), groupSelect.value);
        return;
      }
      const regionSelect = event.target.closest("select[data-account-region]");
      if (regionSelect) {
        changeAccountRegion(Number(regionSelect.dataset.accountRegion), regionSelect.value);
        return;
      }
      const input = event.target.closest("input[data-session-upload]");
      if (!input) return;
      const file = input.files?.[0];
      if (file) adminUploadChannelSession(Number(input.dataset.sessionUpload), file);
      input.value = "";
    });
  }
  for (const container of ["#accountsList", "#adminDiagnosticAccounts"]) {
    document.querySelector(container)?.addEventListener("click", event => {
      const saveBtn = event.target.closest("[data-account-proxy-save]");
      if (saveBtn) {
        saveAccountProxy(Number(saveBtn.dataset.accountProxySave));
        return;
      }
      const testBtn = event.target.closest("[data-account-proxy-test]");
      if (testBtn) {
        testAccountProxy(Number(testBtn.dataset.accountProxyTest));
        return;
      }
      const clearBtn = event.target.closest("[data-account-proxy-clear]");
      if (clearBtn) {
        clearAccountProxy(Number(clearBtn.dataset.accountProxyClear));
        return;
      }
    });
  }
  $("#accountsList").addEventListener("click", event => {
    const pasteBtn = event.target.closest("[data-session-paste]");
    if (pasteBtn) {
      openPasteSession(Number(pasteBtn.dataset.sessionPaste), pasteBtn.dataset.sessionPasteLabel || "Facebook");
      return;
    }
    const button = event.target.closest("[data-admin-account-action]");
    if (!button) return;
    adminAccountAction(button.dataset.adminAccountAction, Number(button.dataset.accountId));
  });
  $("#pasteSessionClose").addEventListener("click", () => { $("#pasteSessionModal").hidden = true; });
  $("#pasteSessionSave").addEventListener("click", submitPastedSession);
  $("#accountsList").addEventListener("submit", event => {
    const form = event.target.closest("[data-admin-password-form]");
    if (!form) return;
    event.preventDefault();
    const password = form.querySelector('input[name="password"]')?.value || "";
    adminSubmitAccountPassword(Number(form.dataset.adminPasswordForm), password);
  });
  $("#assignmentForm").addEventListener("submit", saveAssignmentSettings);
  $("#teamClose").addEventListener("click", () => { $("#teamModal").hidden = true; });

  $("#createUserForm").addEventListener("submit", async event => {
    event.preventDefault();
    const errorBox = $("#createUserError");
    errorBox.hidden = true;
    try {
      await api("/api/users", {
        method: "POST",
        body: {
          username: $("#newUsername").value,
          displayName: $("#newDisplayName").value,
          password: $("#newPassword").value,
          role: $("#newRole").value,
          aiAllowed: $("#newAiAllowed").checked
        }
      });
      event.target.reset();
      showToast("客服账号已创建", "success");
      await Promise.all([loadUsers(), loadTeamUsers()]);
    } catch (error) {
      errorBox.textContent = error.message;
      errorBox.hidden = false;
    }
  });

  $("#adminBtn").addEventListener("click", () => openAdminModal());
  $("#adminClose").addEventListener("click", () => { $("#adminModal").hidden = true; });
  $$(".admin-tab").forEach(tab => {
    tab.addEventListener("click", () => switchAdminTab(tab.dataset.adminTab));
  });
  $("#adminSystemRefresh").addEventListener("click", loadAdminSystem);
  for (const selector of ["#adminUserSearch", "#adminUserRoleFilter", "#adminUserStatusFilter"]) {
    const input = document.querySelector(selector);
    input?.addEventListener("input", applyAdminUserFilter);
    input?.addEventListener("change", applyAdminUserFilter);
  }
  $("#teamBtn").addEventListener("click", () => openTeamModal());
  $("#acceptingBtn").addEventListener("click", toggleAccepting);
  $("#teamOpenGroups").addEventListener("click", () => {
    $("#teamModal").hidden = true;
    openGroupsModal();
  });
  $("#adminOpenTeam").addEventListener("click", () => {
    $("#adminModal").hidden = true;
    openTeamModal();
  });
  $("#adminUserRows").addEventListener("click", event => {
    const button = event.target.closest("[data-admin-user-action]");
    if (!button) return;
    adminUserAction(button.dataset.adminUserAction, Number(button.dataset.userId));
  });
  $("#adminCreateUserForm").addEventListener("submit", adminCreateUser);
  $("#adminAuditRefresh").addEventListener("click", loadAdminAudit);
  $("#adminAuditAction").addEventListener("keydown", event => {
    if (event.key === "Enter") {
      event.preventDefault();
      loadAdminAudit();
    }
  });
  $("#adminDataRefresh").addEventListener("click", loadAdminData);
  $("#adminCreateBackup").addEventListener("click", adminCreateBackup);
  $("#adminExportConversations").addEventListener("click", adminExportConversations);
  $("#adminCleanupPreview").addEventListener("click", () => adminCleanup(true));
  $("#adminCleanupForm").addEventListener("submit", event => {
    event.preventDefault();
    adminCleanup(false);
  });
  $("#adminDiagRefresh").addEventListener("click", loadAdminChannels);
  for (const id of ["#adminOpenPool", "#adminOpenPoolInline"]) {
    $(id)?.addEventListener("click", () => {
      $("#adminModal").hidden = true;
      openAccountsModal();
    });
  }
  $("#adminBatchBotForm").addEventListener("submit", adminBatchAddBots);
  $("#accountsNewChannel").addEventListener("change", toggleAccountsToken);
  toggleAccountsToken();
  $("#adminOpenChannels").addEventListener("click", openChannelsModal);
  for (const id of ["#adminOpenGroups", "#adminOpenPlans"]) {
    $(id)?.addEventListener("click", () => {
      $("#adminModal").hidden = true;
      openGroupsModal();
    });
  }
  $("#adminDiagnostics").addEventListener("click", event => {
    const button = event.target.closest("[data-admin-channel-action]");
    if (!button) return;
    const action = button.dataset.adminChannelAction;
    if (action === "whatsapp-login") {
      api("/api/admin/whatsapp-web/login", { method: "POST", body: {} })
        .then(() => loadAdminChannels())
        .catch(error => showToast(error.message, "error"));
    } else if (action === "whatsapp-reconnect") {
      api("/api/admin/whatsapp-web/reconnect", { method: "POST", body: {} })
        .then(() => { showToast("WhatsApp 个人号已重连", "success"); return loadAdminChannels(); })
        .catch(error => showToast(error.message, "error"));
    } else if (action === "whatsapp-logout") {
      if (!window.confirm("确定退出 WhatsApp 个人号？")) return;
      api("/api/admin/whatsapp-web/logout", { method: "POST", body: {} })
        .then(() => loadAdminChannels())
        .catch(error => showToast(error.message, "error"));
    }
  });
  $("#adminDiagnosticAccounts").addEventListener("click", event => {
    const button = event.target.closest("[data-admin-account-action]");
    if (!button) return;
    adminAccountAction(button.dataset.adminAccountAction, Number(button.dataset.accountId));
  });
  $("#adminDiagnosticAccounts").addEventListener("submit", event => {
    const form = event.target.closest("[data-admin-password-form]");
    if (!form) return;
    event.preventDefault();
    const password = form.querySelector('input[name="password"]')?.value || "";
    adminSubmitAccountPassword(Number(form.dataset.adminPasswordForm), password);
  });
  $("#adminSecurityRefresh").addEventListener("click", loadAdminSecurity);
  $("#adminContactRefresh").addEventListener("click", loadAdminContact);
  $("#adminContactForm").addEventListener("submit", saveAdminContact);
  $("#adminPasswordForm").addEventListener("submit", async event => {
    event.preventDefault();
    const message = $("#adminPasswordMessage");
    const currentPassword = $("#adminCurrentPassword").value;
    const newPassword = $("#adminNewPassword").value;
    const confirmPassword = $("#adminConfirmPassword").value;
    if (newPassword !== confirmPassword) {
      message.textContent = "两次输入的新密码不一致";
      return;
    }
    try {
      await api("/api/auth/password", {
        method: "POST",
        body: { currentPassword, newPassword }
      });
      message.textContent = "密码已修改，其他设备需要重新登录。";
      event.target.reset();
      showToast("管理员密码已修改", "success");
    } catch (error) {
      message.textContent = error.message;
    }
  });
  $("#adminIpSave").addEventListener("click", adminIpSave);
  $("#adminTotpSetup").addEventListener("click", adminTotpSetup);
  $("#adminTotpEnableForm").addEventListener("submit", adminTotpEnable);
  $("#adminTotpDisableForm").addEventListener("submit", adminTotpDisable);
  $("#adminTotpCopy").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText($("#adminTotpOtpauth").value);
      showToast("otpauth 链接已复制", "success");
    } catch {
      $("#adminTotpOtpauth").select();
    }
  });

  $("#passwordBtn").addEventListener("click", () => {
    $("#passwordModal").hidden = false;
    $("#passwordError").hidden = true;
    $("#passwordForm").reset();
  });
  $("#passwordClose").addEventListener("click", () => { $("#passwordModal").hidden = true; });

  $("#passwordForm").addEventListener("submit", async event => {
    event.preventDefault();
    const errorBox = $("#passwordError");
    errorBox.hidden = true;
    const currentPassword = $("#currentPassword").value;
    const newPassword = $("#newPasswordSelf").value;
    const confirmPassword = $("#confirmPassword").value;

    if (newPassword !== confirmPassword) {
      errorBox.textContent = "两次输入的新密码不一致";
      errorBox.hidden = false;
      return;
    }

    try {
      await api("/api/auth/password", {
        method: "POST",
        body: { currentPassword, newPassword }
      });
      showToast("密码已修改", "success");
      $("#passwordModal").hidden = true;
      event.target.reset();
    } catch (error) {
      errorBox.textContent = error.message;
      errorBox.hidden = false;
    }
  });

  $("#mobileBack").addEventListener("click", () => {
    document.body.classList.remove("mobile-chat-open");
  });

  $("#imageViewerClose").addEventListener("click", closeImageViewer);
  $("#imageViewer").addEventListener("click", event => {
    if (event.target === $("#imageViewer")) closeImageViewer();
  });

  // 弹层统一关闭：点遮罩（卡片外面）或按 Esc 关掉最上面那层，走各自的关闭按钮，保留原有收尾逻辑
  function topVisibleModal() {
    // 按 z-index 再按 DOM 顺序取最上面那层，堆叠弹层才不会关错
    const open = Array.from(document.querySelectorAll(".modal"))
      .filter(modal => !modal.hidden)
      .map((modal, index) => ({ modal, index, z: Number(getComputedStyle(modal).zIndex) || 0 }));
    if (!open.length) return null;
    open.sort((a, b) => (a.z - b.z) || (a.index - b.index));
    return open[open.length - 1].modal;
  }

  function closeModalElement(modal) {
    const close = modal?.querySelector(".modal-close");
    if (close) close.click();
    else if (modal) modal.hidden = true;
  }

  document.addEventListener("click", event => {
    if (!(event.target instanceof Element)) return;
    const modal = event.target.closest(".modal");
    if (!modal || modal.hidden || event.target !== modal) return;
    closeModalElement(modal);
  });

  document.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    closeImageViewer();
    const modal = topVisibleModal();
    if (modal) {
      closeModalElement(modal);
      event.preventDefault();
    }
  });

  window.addEventListener("storage", event => {
    if (event.key === "cs-theme" && event.newValue) {
      applyTheme(event.newValue, { persist: false });
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && state.activeId) {
      markRead(state.activeId, { silent: true });
      refreshActiveThread();
    }
  });

  window.addEventListener("online", () => setConnection(state.sseConnected ? "online" : "offline"));
  window.addEventListener("offline", () => setConnection("offline"));
}

function init() {
  applyTheme(currentTheme(), { persist: false });
  bindEvents();
  boot();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}
