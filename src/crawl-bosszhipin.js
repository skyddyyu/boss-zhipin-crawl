const fs = require("fs");
const os = require("os");
const path = require("path");
const { createConnection } = require("@playwright/mcp");
const { Client } = require("@modelcontextprotocol/sdk/client");
const { InProcessTransport } = require("playwright/lib/mcp/sdk/exports");

process.env.PLAYWRIGHT_BROWSERS_PATH =
  process.env.PLAYWRIGHT_BROWSERS_PATH ??
  path.join(os.homedir(), "Library", "Caches", "ms-playwright");
process.env.PWMCP_PROFILES_DIR_FOR_TEST ??= path.join(
  process.cwd(),
  ".mcp-profiles"
);

const HOME_URL = "https://www.zhipin.com/";
const cliOptions = parseCliOptions(process.argv.slice(2));
const DEFAULT_QUERY = cliOptions.query ?? process.env.QUERY ?? "前端开发";
const DEFAULT_CITY = cliOptions.city ?? process.env.CITY ?? "全国";
const DEFAULT_SALARY = cliOptions.salary ?? process.env.SALARY ?? "";
const MAX_RESULTS_TARGET = resolveMaxResults(
  cliOptions.max ?? process.env.MAX
);

const CITY_PINYIN_ALIASES = {
  beijing: "北京",
  shanghai: "上海",
  guangzhou: "广州",
  shenzhen: "深圳",
  hangzhou: "杭州",
  chengdu: "成都",
  chongqing: "重庆",
  wuhan: "武汉",
  tianjin: "天津",
  suzhou: "苏州",
  nanjing: "南京",
  zhengzhou: "郑州",
  changsha: "长沙",
  dongguan: "东莞",
  foshan: "佛山",
  xiamen: "厦门",
  fuzhou: "福州",
  qingdao: "青岛",
  dalian: "大连",
  shenyang: "沈阳",
  hefei: "合肥",
  ningbo: "宁波",
  wuxi: "无锡",
  jiaxing: "嘉兴",
  wenzhou: "温州",
  changzhou: "常州",
  jiangmen: "江门",
  zhuhai: "珠海",
  huizhou: "惠州",
  kunming: "昆明",
  xian: "西安",
  jinan: "济南",
  qinhuangdao: "秦皇岛",
  harbin: "哈尔滨",
  haerbin: "哈尔滨",
  taiyuan: "太原",
  changchun: "长春",
  lanzhou: "兰州",
  urumqi: "乌鲁木齐",
};

const DATA_DIR = path.join(process.cwd(), "data");
const FIXTURES_DIR = path.join(process.cwd(), "fixtures");
const GLYPH_MAP_PATH = path.join(FIXTURES_DIR, "salary-glyph-map.json");
const CITY_DATA_PATH = path.join(FIXTURES_DIR, "city.json");
let cachedCityCodeMap = null;

const SALARY_BRACKETS = [
  { code: "0", label: "不限", min: null, max: null },
  { code: "402", label: "3K以下", min: null, max: 3 },
  { code: "403", label: "3-5K", min: 3, max: 5 },
  { code: "404", label: "5-10K", min: 5, max: 10 },
  { code: "405", label: "10-20K", min: 10, max: 20 },
  { code: "406", label: "20-50K", min: 20, max: 50 },
  { code: "407", label: "50K以上", min: 50, max: Infinity },
];

const SALARY_LABEL_ALIASES = {
  "无限制": "0",
  "0k": "0",
  "不限": "0",
  "unlimited": "0",
  "none": "0",
};

const cityResolution = resolveCityParameter(DEFAULT_CITY);
const salaryResolution = resolveSalaryParameter(DEFAULT_SALARY);
const RESOLVED_CITY_CODE = cityResolution.param;
const RESOLVED_SALARY_CODE = salaryResolution.param;

const LISTINGS_URL = buildInitialListingsUrl({
  query: DEFAULT_QUERY,
  city: RESOLVED_CITY_CODE,
  salary: RESOLVED_SALARY_CODE,
  extraParams: salaryResolution.extraParams,
});
const HEADLESS =
  process.env.HEADLESS === "true"
    ? true
    : process.env.HEADLESS === "false"
    ? false
    : false;
const USER_AGENT =
  process.env.USER_AGENT ||
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
const VIEWPORT = process.env.VIEWPORT
  ? parseViewport(process.env.VIEWPORT)
  : HEADLESS
  ? { width: 1365, height: 768 }
  : null;
const AUTO_CONTINUE =
  process.env.AUTO_CONTINUE === "true" || !process.stdin.isTTY;
const DEBUG_JOB_FIELDS = process.env.DEBUG_JOB_FIELDS === "true";
const DEBUG_WINDOW_KEYS = process.env.DEBUG_WINDOW_KEYS === "true";
const DEBUG_JOB_API = process.env.DEBUG_JOB_API === "true";
const DEBUG_INLINE_DATA = process.env.DEBUG_INLINE_DATA === "true";
const DEBUG_JOB_DETAIL = process.env.DEBUG_JOB_DETAIL === "true";

const salaryGlyphMap = new Map();
let salaryGlyphMapDirty = false;

const PAGE_STATE_FUNCTION = String.raw`() => {
  const text = document.body?.innerText ?? '';
  return {
    href: window.location.href,
    title: document.title,
    readyState: document.readyState,
    jobCardCount: document.querySelectorAll('.job-card-wrapper').length,
    hasSecurityCheck: /安全验证|安全检查|身份验证|请完成验证|异常访问/.test(text) || window.location.href.includes('safe/verify'),
    isSafeVerify: window.location.href.includes('safe/verify'),
    textSample: text.replace(/\s+/g, ' ').slice(0, 200)
  };
}`;

const JOB_LIST_FUNCTION = String.raw`() => {
  const cardSelector = '.job-card-wrap, .job-card-wrapper, .job-card-box';
  const cards = Array.from(document.querySelectorAll(cardSelector));
  const normalizeText = (value) => (value || '').replace(/\s+/g, ' ').trim() || null;

  const jobs = cards.map(card => {
    const jobRoot = card.matches('.job-card-box') ? card : card.querySelector('.job-card-box') || card;
    const jobLink = jobRoot.querySelector('a.job-name, a.job-card-left, a.job-card-left-new, a.job-card-body');
    const companyLink = jobRoot.querySelector('a.company-name, .company-info a, .company-text a');
    const titleEl = jobRoot.querySelector('.job-name, .job-title, .job-name span');
    const salaryEl = jobRoot.querySelector('.job-salary, .salary, .job-info .salary');
    const locationEl = jobRoot.querySelector('.company-location, .job-area, .area');
    const tagEls = jobRoot.querySelectorAll('.tag-list li, .tag-list span, .job-tag span, .job-label span');
    const recruiterEl = jobRoot.querySelector('.boss-info .boss-name, .info-public, .info-more, .job-card-footer .name');
    const companyEl = jobRoot.querySelector('.company-name, .company-title, .company-text, .company-info .name, .boss-info .boss-title');
    const experienceEl = jobRoot.querySelector('.tag-list li:nth-child(1), .job-tag span:nth-child(1), .job-dots span:nth-child(1)');
    const educationEl = jobRoot.querySelector('.tag-list li:nth-child(2), .job-tag span:nth-child(2), .job-dots span:nth-child(2)');
    const footerEl = jobRoot.querySelector('.job-card-footer');

    const location = normalizeText(locationEl?.textContent);
    let company = normalizeText(companyEl?.textContent);
    if (!company) {
      const footerText = normalizeText(footerEl?.textContent);
      if (footerText && location && footerText.includes(location)) {
        company = normalizeText(footerText.replace(location, ''));
      } else if (footerText && !company) {
        company = footerText;
      }
    }

    let jobUrl = jobLink?.href || null;
    let resolvedCompanyLink = companyLink?.href || null;
    if (!resolvedCompanyLink) {
      const bossAnchor = jobRoot.querySelector('a.boss-info');
      if (bossAnchor?.href?.includes('/gongsi/'))
        resolvedCompanyLink = bossAnchor.href;
    }

    const salaryText = normalizeText(salaryEl?.textContent);
    return {
      title: normalizeText(titleEl?.textContent) || normalizeText(jobLink?.textContent) || null,
      salary: salaryText,
      salaryRaw: salaryText,
      location,
      experience: normalizeText(experienceEl?.textContent),
      education: normalizeText(educationEl?.textContent),
      company,
      recruiter: normalizeText(recruiterEl?.textContent),
      tags: Array.from(tagEls).map(el => normalizeText(el.textContent)).filter(Boolean),
      jobUrl,
      companyUrl: resolvedCompanyLink
    };
  });

  return {
    count: jobs.length,
    jobs
  };
}`;

const JOB_LIST_SCROLL_FUNCTION = String.raw`() => {
  const jobSelector = '.job-card-wrap, .job-card-wrapper, .job-card-box';
  const jobCount = document.querySelectorAll(jobSelector).length;
  const containerSelector = '[id^="job-list"], .job-list, .job-search-list, .job-list-box';
  const container = document.querySelector(containerSelector);

  const scrollWindow = (extra = {}) => {
    const before = window.scrollY || 0;
    const delta = Math.max(window.innerHeight * 1.25 || 600, 800);
    window.scrollBy(0, delta);
    const after = window.scrollY || 0;
    const doc =
      document.scrollingElement || document.documentElement || document.body;
    const maxScrollTop = doc ? doc.scrollHeight - doc.clientHeight : 0;
    const distanceToBottom = Math.max((maxScrollTop || 0) - after, 0);
    const reachedBottom = distanceToBottom <= Math.max((window.innerHeight || 0) * 0.1, 80);
    return {
      context: 'window',
      scrolled: Math.abs(after - before) > 1,
      previousOffset: before,
      currentOffset: after,
      jobCount,
      distanceToBottom,
      reachedBottom,
      ...extra
    };
  };

  if (!container) return scrollWindow({ missingContainer: true });

  const maxScrollTop = Math.max(container.scrollHeight - container.clientHeight, 0);
  if (maxScrollTop <= 0)
    return scrollWindow({ containerScrollRange: maxScrollTop, reachedBottom: maxScrollTop <= 0 });

  const previousTop = container.scrollTop;
  const step = Math.max(container.clientHeight * 1.2 || 400, 500);
  const nextTop = Math.min(previousTop + step, maxScrollTop);
  container.scrollTo(0, nextTop);
  const scrolled = Math.abs(nextTop - previousTop) > 1;
  const distanceToBottom = Math.max(maxScrollTop - nextTop, 0);
  const proximityThreshold = Math.max(container.clientHeight * 0.1, 80);
  const reachedBottom =
    distanceToBottom <= proximityThreshold || (!scrolled && nextTop >= maxScrollTop - 1);

  if (reachedBottom) {
    container.scrollTop = maxScrollTop;
  }

  container.dispatchEvent(new Event('scroll'));
  return {
    context: 'job-list',
    scrolled,
    previousOffset: previousTop,
    currentOffset: nextTop,
    maxScrollTop,
    jobCount,
    distanceToBottom,
    reachedBottom
  };
}`;

const JOB_PROBE_FUNCTION = String.raw`() => {
  const container = document.querySelector('[class*="job" i][class*="list" i]');
  const candidates = container ? Array.from(container.querySelectorAll('*')) : Array.from(document.querySelectorAll('[class*="job" i]'));
  return candidates
    .slice(0, 40)
    .map((el) => ({
      tag: el.tagName,
      id: el.id || null,
      classList: Array.from(el.classList),
      role: el.getAttribute('role'),
      dataAttributes: Array.from(el.attributes)
        .filter(attr => attr.name.startsWith('data-'))
        .map(attr => attr.name + '=' + attr.value),
      textSample: (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80)
    }));
}`;

const JOB_CLASS_STATS_FUNCTION = String.raw`() => {
  const container = document.querySelector('[class*="job" i][class*="list" i]');
  const candidates = container ? Array.from(container.querySelectorAll('*')) : Array.from(document.querySelectorAll('[class*="job" i]'));
  const counts = new Map();
  for (const el of candidates) {
    for (const cls of el.classList) {
      counts.set(cls, (counts.get(cls) || 0) + 1);
    }
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 40)
    .map(([cls, count]) => ({ className: cls, count }));
}`;

const JOB_FIELD_DEBUG_FUNCTION = String.raw`() => {
  const cardSelector = '.job-card-wrap, .job-card-box, .job-card-wrapper';
  const card = document.querySelector(cardSelector);
  if (!card)
    return null;
  const jobRoot = card.matches('.job-card-box') ? card : card.querySelector('.job-card-box') || card;
  const text = (node, selector) => {
    const el = node.querySelector(selector);
    return el ? el.textContent.replace(/\s+/g, ' ').trim() : null;
  };
  return {
    title: text(jobRoot, '.job-name'),
    salary: text(jobRoot, '.job-salary'),
    location: text(jobRoot, '.company-location, .job-area'),
    company: text(jobRoot, '.company-name, .company-text, .company-info .name'),
    recruiterName: text(jobRoot, '.boss-info .boss-name'),
    recruiterTitle: text(jobRoot, '.boss-info .boss-title'),
    footerText: text(jobRoot, '.job-card-footer'),
    bossInfoHtml: jobRoot.querySelector('.boss-info')?.innerHTML || null,
    companySectionHtml: jobRoot.querySelector('.company-info, .company-text')?.innerHTML || null,
    salaryHtml: jobRoot.querySelector('.job-salary')?.innerHTML || null,
    outerHtml: jobRoot.outerHTML,
    anchors: Array.from(jobRoot.querySelectorAll('a')).map((a) => ({
      className: a.className,
      href: a.href,
      text: a.textContent.replace(/\s+/g, ' ').trim()
    })),
    dataset: { ...jobRoot.dataset }
  };
}`;

const WINDOW_KEYS_FUNCTION = String.raw`function () {
  const keys = [];
  for (const key in window) {
    if (key.startsWith('__') || key.startsWith('_ZP') || key.includes('INITIAL') || key.includes('STATE') || key.includes('job'))
      keys.push(key);
  }
  return keys
    .slice(0, 200);
}`;

const JOB_API_DISCOVERY_FUNCTION = String.raw`function () {
  const entries = performance.getEntriesByType('resource')
    .map(entry => entry.name)
    .filter(name => name.includes('/wapi/') && name.includes('/job/'));
  const xhrUrls = entries.filter(url => url.includes('job/list.json'));
  const unique = Array.from(new Set(xhrUrls));
  return unique;
}`;

const JOB_API_FETCH_FUNCTION = String.raw`async function () {
  const urls = performance.getEntriesByType('resource')
    .map(entry => entry.name)
    .filter(name => name.includes('/wapi/') && name.includes('/job/list'));
  const seen = new Set();
  const results = [];
  for (const url of urls) {
    if (seen.has(url))
      continue;
    seen.add(url);
    try {
      const response = await fetch(url, { credentials: 'include' });
      if (!response.ok)
        continue;
      const json = await response.json();
      results.push({ url, json });
    } catch (error) {
      results.push({ url, error: String(error) });
    }
  }
  return results;
}`;

const INLINE_STATE_FUNCTION = String.raw`function () {
  const scripts = Array.from(document.querySelectorAll('script')).map((script, index) => ({
    index,
    type: script.type || 'text/javascript',
    hasData: Boolean(script.textContent && script.textContent.length > 0),
    startsWith: script.textContent ? script.textContent.trim().slice(0, 100) : ''
  }));
  const inlineState = scripts.filter(entry => /__INITIAL|__NUXT|window\.__/.test(entry.startsWith));
  return {
    inlineState,
    scriptCount: scripts.length
  };
}`;

function resolveCityParameter(cityInput) {
  const rawValue = (cityInput ?? '').trim();
  if (!rawValue || rawValue === '全国') {
    return {
      input: cityInput,
      param: '',
      matchedName: '全国',
      code: '',
      notice: rawValue ? 'City filter set to 全国 (no city code applied).' : undefined
    };
  }

  const numericMatch = rawValue.match(/^\d{6,}$/);
  if (numericMatch) {
    return {
      input: cityInput,
      param: numericMatch[0],
      matchedName: rawValue,
      code: numericMatch[0],
      notice: `City filter uses explicit code ${numericMatch[0]}.`
    };
  }

  const cityMap = loadCityCodeMap();
  if (!cityMap.size) {
    return {
      input: cityInput,
      param: rawValue,
      matchedName: rawValue,
      code: '',
      warning: `City mapping data not available (${path.relative(process.cwd(), CITY_DATA_PATH)} missing or unreadable). Using "${rawValue}" as-is.`
    };
  }

  const normalized = normalizeCityKey(rawValue);
  let match = cityMap.get(normalized);
  if (!match) {
    const aliasSource = CITY_PINYIN_ALIASES[normalized];
    if (aliasSource)
      match = cityMap.get(normalizeCityKey(aliasSource));
  }

  if (!match) {
    return {
      input: cityInput,
      param: rawValue,
      matchedName: rawValue,
      code: '',
      warning: `Unknown city "${rawValue}". Falling back to raw query parameter.`
    };
  }

  const notice = rawValue === match.name
    ? `City filter resolved to ${match.name} (${match.code}).`
    : `City filter "${rawValue}" normalized to ${match.name} (${match.code}).`;

  return {
    input: cityInput,
    param: match.code,
    matchedName: match.name,
    code: match.code,
    notice
  };
}

function loadCityCodeMap() {
  if (cachedCityCodeMap)
    return cachedCityCodeMap;
  const result = new Map();
  try {
    if (!fs.existsSync(CITY_DATA_PATH))
      return cachedCityCodeMap = result;
    const raw = fs.readFileSync(CITY_DATA_PATH, 'utf8');
    const payload = JSON.parse(raw);
    const { hotCityList = [], cityList = [] } = payload?.zpData ?? {};
    const addEntry = (name, code) => {
      if (!name || code === null || code === undefined)
        return;
      const codeStr = String(code);
      if (!/^\d+$/.test(codeStr))
        return;
      if (codeStr.length < 8)
        return;
      const entry = { name, code: codeStr };
      const keys = new Set();
      keys.add(normalizeCityKey(name));
      const stripped = stripCitySuffix(name);
      if (stripped && stripped !== name)
        keys.add(normalizeCityKey(stripped));
      if (name.includes('·')) {
        const beforeDot = name.split('·')[0];
        if (beforeDot)
          keys.add(normalizeCityKey(beforeDot));
      }
      for (const key of keys) {
        if (!key)
          continue;
        if (!result.has(key))
          result.set(key, entry);
      }
    };

    const walk = (nodes) => {
      if (!Array.isArray(nodes))
        return;
      for (const node of nodes) {
        if (!node)
          continue;
        addEntry(node.name, node.code);
        if (Array.isArray(node.subLevelModelList) && node.subLevelModelList.length)
          walk(node.subLevelModelList);
      }
    };

    walk(hotCityList);
    walk(cityList);
  } catch (error) {
    console.warn(
      `读取城市映射失败 ${path.relative(process.cwd(), CITY_DATA_PATH)}:`,
      error.message || error
    );
  }
  cachedCityCodeMap = result;
  return result;
}

function normalizeCityKey(value) {
  if (!value)
    return '';
  return value
    .toString()
    .normalize('NFKC')
    .replace(/[\s'’··\-]/g, '')
    .toLowerCase();
}

function stripCitySuffix(name) {
  if (!name)
    return '';
  let result = name.trim();
  const pattern = /(特别行政区|自治州|经济区|地区|新区|盟|旗|藏族自治州|回族自治州|维吾尔自治区|壮族自治区|柯尔克孜自治州|蒙古族自治州|哈萨克自治州|省|市|县|区)$/u;
  let next = result.replace(pattern, '');
  while (next !== result) {
    result = next;
    next = result.replace(pattern, '');
  }
  return result;
}

function resolveSalaryParameter(value) {
  const rawValue = (value ?? '').trim();
  if (!rawValue) {
    return {
      input: value,
      param: '',
      matchedName: '',
      extraParams: {},
      notice: undefined
    };
  }

  if (/^-?\d+$/.test(rawValue)) {
    return {
      input: value,
      param: rawValue,
      matchedName: rawValue,
      extraParams: {},
      notice: `Salary filter uses explicit code ${rawValue}.`
    };
  }

  const normalized = normalizeSalaryToken(rawValue);
  const direct = SALARY_BRACKETS.find(option => normalizeSalaryToken(option.label) === normalized);
  if (direct) {
    return {
      input: value,
      param: direct.code,
      matchedName: direct.label,
      extraParams: {},
      notice: `Salary filter matched preset ${direct.label} (${direct.code}).`
    };
  }

  const aliasCode = SALARY_LABEL_ALIASES[normalized];
  if (aliasCode) {
    const aliasOption = SALARY_BRACKETS.find(option => option.code === aliasCode);
    if (aliasOption) {
      return {
        input: value,
        param: aliasOption.code,
        matchedName: aliasOption.label,
        extraParams: {},
        notice: `Salary filter matched preset ${aliasOption.label} (${aliasOption.code}).`
      };
    }
  }

  const parsed = parseSalaryRange(rawValue);
  if (!parsed) {
    return {
      input: value,
      param: rawValue,
      matchedName: rawValue,
      extraParams: {},
      warning: `Unknown salary expression "${rawValue}". Using raw value in query.`
    };
  }

  const { option, approximation } = chooseSalaryBracket(parsed);
  const notice = approximation
    ? `Salary filter "${rawValue}" approximated to preset ${option.label} (${option.code}).`
    : `Salary filter resolved to preset ${option.label} (${option.code}).`;

  return {
    input: value,
    param: option.code,
    matchedName: option.label,
    extraParams: {},
    notice
  };
}

function normalizeSalaryToken(token) {
  if (!token)
    return '';
  return token
    .toString()
    .normalize('NFKC')
    .replace(/·.*$/, '')
    .replace(/[\s()（）]/g, '')
    .toLowerCase();
}

function parseSalaryRange(value) {
  const sanitized = value
    .toString()
    .toLowerCase()
    .normalize('NFKC')
    .replace(/·.*$/, '')
    .replace(/[(（][^()（）]*[)）]/g, '')
    .replace(/每月|税前|税后|人民币|底薪|薪酬|薪/g, '')
    .trim();

  const betweenMatch = sanitized.match(/(?<min>\d+(?:\.\d+)?)\s*(?<minUnit>[kw万元千]?)[-~至到]+\s*(?<max>\d+(?:\.\d+)?)\s*(?<maxUnit>[kw万元千]?)/i);
  if (betweenMatch) {
    let { min, minUnit, max, maxUnit } = betweenMatch.groups;
    if (!minUnit && maxUnit)
      minUnit = maxUnit;
    const minValue = parseSalaryValue(min, minUnit);
    const maxValue = parseSalaryValue(max, maxUnit);
    if (minValue !== null && maxValue !== null)
      return { min: minValue, max: maxValue };
  }

  const plusMatch = sanitized.match(/(?<min>\d+(?:\.\d+)?)\s*(?<unit>[kw万元千]?)\s*(\+|以上|起)/i);
  if (plusMatch) {
    const minValue = parseSalaryValue(plusMatch.groups.min, plusMatch.groups.unit);
    if (minValue !== null)
      return { min: minValue, max: null };
  }

  const belowMatch = sanitized.match(/(?<max>\d+(?:\.\d+)?)\s*(?<unit>[kw万元千]?)\s*(以下|以内|封顶)/i);
  if (belowMatch) {
    const maxValue = parseSalaryValue(belowMatch.groups.max, belowMatch.groups.unit);
    if (maxValue !== null)
      return { min: null, max: maxValue };
  }

  return null;
}

function parseSalaryValue(numberText, unitText) {
  if (!numberText)
    return null;
  const numeric = parseFloat(numberText);
  if (Number.isNaN(numeric))
    return null;
  const unit = (unitText || '').toLowerCase();
  if (!unit)
    return numeric; // assume K
  if (unit.includes('万') || unit === 'w')
    return numeric * 10;
  if (unit.includes('千') || unit === 'k')
    return numeric;
  if (unit.includes('元'))
    return numeric / 1000;
  return numeric;
}

function chooseSalaryBracket(range) {
  const finiteOptions = SALARY_BRACKETS.filter(option => option.code !== '0');
  const candidates = [];
  for (const option of finiteOptions) {
    const optionMin = option.min ?? -Infinity;
    const optionMax = option.max ?? Infinity;
    let score = 0;
    let covers = false;

    if (range.min !== null && range.min !== undefined) {
      if (optionMin <= range.min && optionMax >= range.min)
        score += 2;
    }
    if (range.max !== null && range.max !== undefined) {
      if (optionMax >= range.max && optionMin <= range.max)
        score += 2;
    }

    if (range.min !== null && range.min !== undefined && range.max !== null && range.max !== undefined) {
      if (optionMin <= range.min && optionMax >= range.max)
        covers = true;
      const overlapStart = Math.max(optionMin, range.min);
      const overlapEnd = Math.min(optionMax, range.max);
      const overlap = Math.max(0, overlapEnd - overlapStart);
      const requestedSpan = Math.max(range.max - range.min, 0.0001);
      score += overlap / requestedSpan;
    } else if (range.min !== null && range.min !== undefined) {
      if (optionMax >= range.min) {
        const gap = Math.max(optionMin - range.min, 0);
        score += 1 / (1 + gap);
      }
    } else if (range.max !== null && range.max !== undefined) {
      if (optionMin <= range.max) {
        const gap = Math.max(range.max - optionMax, 0);
        score += 1 / (1 + gap);
      }
    }

    candidates.push({ option, score, covers });
  }

  candidates.sort((a, b) => {
    if (a.covers !== b.covers)
      return a.covers ? -1 : 1;
    return b.score - a.score;
  });

  const best = candidates[0]?.option ?? SALARY_BRACKETS[0];
  const approximation = !(candidates[0]?.covers);
  return { option: best, approximation };
}

function buildInitialListingsUrl({ query, city, salary, extraParams }) {
  const url = new URL('https://www.zhipin.com/web/geek/job');
  if (query)
    url.searchParams.set('query', query);
  if (city && city !== '全国')
    url.searchParams.set('city', city);
  if (salary)
    url.searchParams.set('salary', salary);
  if (extraParams && typeof extraParams === 'object') {
    for (const [key, value] of Object.entries(extraParams)) {
      if (value !== undefined && value !== null && value !== '')
        url.searchParams.set(key, String(value));
    }
  }
  return url.toString();
}

function buildJobDetailEvaluateFunction(url) {
  const encodedUrl = JSON.stringify(url);
  return `async function () {
    const url = ${encodedUrl};
    try {
      const response = await fetch(url, { credentials: 'include' });
      const text = await response.text();
      const salaryDescMatch = text.match(/"salaryDesc"\\s*:\\s*"([^\"]+)"/);
      const jobSalaryMatch = text.match(/job_salary[\"']?\\s*[:=]\\s*[\"']([^\"']+)[\"']/);
      const metaSalaryMatch = text.match(/薪资：([^，<]+)/);
      const companyMatch = text.match(/"brandName"\\s*:\\s*"([^\"]+)"/);
      return {
        url,
        salaryDesc: salaryDescMatch ? salaryDescMatch[1] : null,
        jobSalary: jobSalaryMatch ? jobSalaryMatch[1] : null,
        metaSalary: metaSalaryMatch ? metaSalaryMatch[1] : null,
        company: companyMatch ? companyMatch[1] : null,
        snippet: text.slice(0, 4000)
      };
    } catch (error) {
      return { url, error: String(error) };
    }
  }`;
}

function formatTimestamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, "0");
  return (
    [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join(
      ""
    ) +
    "-" +
    [pad(date.getHours()), pad(date.getMinutes()), pad(date.getSeconds())].join(
      ""
    )
  );
}

function toCsvValue(value) {
  if (value === null || value === undefined) return "";
  const stringValue = Array.isArray(value) ? value.join("|") : String(value);
  if (/[",\n]/.test(stringValue))
    return '"' + stringValue.replace(/"/g, '""') + '"';
  return stringValue;
}

function stringifyJobForCsv(job) {
  return [
    job.title,
    job.salary,
    job.location,
    job.experience,
    job.education,
    job.company,
    Array.isArray(job.tags) ? job.tags.join("|") : job.tags,
    job.jobUrl,
    job.companyUrl,
  ]
    .map(toCsvValue)
    .join(",");
}

function loadSalaryGlyphMap() {
  try {
    if (!fs.existsSync(GLYPH_MAP_PATH)) return;
    const raw = fs.readFileSync(GLYPH_MAP_PATH, "utf8");
    const data = JSON.parse(raw);
    for (const [glyph, digit] of Object.entries(data))
      salaryGlyphMap.set(glyph, digit);
    salaryGlyphMapDirty = false;
  } catch (error) {
    console.warn(
      `薪资字符映射读取失败 ${GLYPH_MAP_PATH}:`,
      error
    );
  }
}

function persistSalaryGlyphMap() {
  if (!salaryGlyphMapDirty) return;
  try {
    fs.mkdirSync(path.dirname(GLYPH_MAP_PATH), { recursive: true });
    const serialized = Object.fromEntries(salaryGlyphMap.entries());
    fs.writeFileSync(
      GLYPH_MAP_PATH,
      JSON.stringify(serialized, null, 2),
      "utf8"
    );
    salaryGlyphMapDirty = false;
  } catch (error) {
    console.warn(
      `薪资字符映射保存失败 ${GLYPH_MAP_PATH}:`,
      error
    );
  }
}

loadSalaryGlyphMap();

async function main() {
  const storageStateConfig = resolveStorageState();

  const server = await createConnection({
    browser: {
      browserName: "chromium",
      isolated: Boolean(storageStateConfig.path),
      launchOptions: {
        headless: HEADLESS,
        chromiumSandbox: false,
        args: [
          "--disable-blink-features=AutomationControlled",
          "--disable-web-security",
          "--disable-features=IsolateOrigins,site-per-process",
          "--start-maximized",
        ],
      },
      contextOptions: {
        ...(VIEWPORT ? { viewport: VIEWPORT } : {}),
        locale: "zh-CN",
        timezoneId: "Asia/Shanghai",
        userAgent: USER_AGENT,
        colorScheme: "light",
        geolocation: { longitude: 104.0665, latitude: 30.5728 },
        permissions: ["geolocation"],
        ...(storageStateConfig.path
          ? { storageState: storageStateConfig.path }
          : {}),
      },
    },
  });

  const transport = new InProcessTransport(server);
  const client = new Client(
    { name: "boss-zhipin-prototype", version: "0.0.1" },
    { capabilities: { tools: {} } }
  );

  try {
    await client.connect(transport);

    await client.listTools();

    await runBrowserScenario(client);
  } finally {
    await client.close().catch(() => {});
    await transport.close().catch(() => {});
    await server.close().catch(() => {});
  }
}

function resolveStorageState() {
  const configuredPath = process.env.STORAGE_STATE_PATH;
  const candidatePath =
    configuredPath ?? path.join(process.cwd(), "storage-state.json");
  if (!candidatePath) return { path: undefined, triedCustomPath: undefined };
  if (fs.existsSync(candidatePath))
    return { path: candidatePath, triedCustomPath: undefined };
  return {
    path: undefined,
    triedCustomPath: configuredPath ? candidatePath : undefined,
  };
}

async function runBrowserScenario(client) {
  await callTool(
    client,
    "browser_navigate",
    { url: HOME_URL },
    "Navigate to homepage",
    { silent: true }
  );
  await callTool(
    client,
    "browser_wait_for",
    { time: 5 },
    "Wait for homepage load",
    { silent: true }
  );
  const homeState = await capturePageState(client, "Homepage state");
  if (homeState?.hasSecurityCheck || homeState?.isSafeVerify) {
    await pauseForManualVerification(
      "首页需要验证，请在浏览器中完成验证后按回车继续。"
    );
  }

  await callTool(
    client,
    "browser_navigate",
    { url: LISTINGS_URL },
    "Navigate to listings",
    { silent: true }
  );
  await callTool(
    client,
    "browser_wait_for",
    { time: 5 },
    "Wait for listings load",
    { silent: true }
  );

  const listingsState = await capturePageState(client, "Listings state (initial)");
  if (listingsState?.hasSecurityCheck || listingsState?.isSafeVerify) {
    await pauseForManualVerification(
      "列表页需要验证，请在浏览器中完成验证后按回车继续。"
    );
  }

  const aggregatedJobs = [];
  const seenJobKeys = new Set();
  let noNewDataRounds = 0;
  let stalledScrollRounds = 0;
  let nearBottomRounds = 0;
  const MAX_NO_NEW_DATA_ROUNDS = 6;
  const MAX_STALLED_SCROLL_ROUNDS = 4;
  const MAX_NEAR_BOTTOM_ROUNDS = 2;
  const MAX_SCROLL_ATTEMPTS = 60;
  if (MAX_RESULTS_TARGET)
    console.log(`目标采集数量：${MAX_RESULTS_TARGET} 条`);

  let reachedMaxTarget = false;
  for (let round = 1; round <= MAX_SCROLL_ATTEMPTS; round++) {
    if (MAX_RESULTS_TARGET && aggregatedJobs.length >= MAX_RESULTS_TARGET) {
      reachedMaxTarget = true;
      break;
    }

    const snapshot = await inspectJobList(
      client,
      `Job list snapshot (round ${round})`
    );

    let newJobsCount = 0;
    if (snapshot?.jobs?.length) {
      for (const job of snapshot.jobs) {
        const key = buildJobKey(job);
        if (key && seenJobKeys.has(key)) continue;
        if (key) seenJobKeys.add(key);
        aggregatedJobs.push(job);
        newJobsCount++;
        if (MAX_RESULTS_TARGET && aggregatedJobs.length >= MAX_RESULTS_TARGET) {
          reachedMaxTarget = true;
          break;
        }
      }
    }

    if (newJobsCount > 0) {
      console.log(
        `第${round}轮新增 ${newJobsCount} 条职位，累计 ${aggregatedJobs.length} 条`
      );
      noNewDataRounds = 0;
    } else {
      noNewDataRounds++;
      console.log(
        `第${round}轮未检测到新增职位 (连续 ${noNewDataRounds}/${MAX_NO_NEW_DATA_ROUNDS})`
      );
      if (noNewDataRounds >= MAX_NO_NEW_DATA_ROUNDS) {
        console.log("连续多轮无新增职位，停止滚动。");
        break;
      }
    }

    if (reachedMaxTarget) {
      console.log(`已达到预设目标 ${MAX_RESULTS_TARGET} 条职位，停止滚动。`);
      break;
    }

    const scrollInfo = await scrollJobContainer(
      client,
      `Job list scroll (round ${round})`
    );

    if (scrollInfo?.reachedBottom && !scrollInfo?.scrolled) {
      console.log("检测到列表已到底，结束滚动。");
      break;
    }

    if (scrollInfo?.reachedBottom) {
      nearBottomRounds++;
      if (nearBottomRounds >= MAX_NEAR_BOTTOM_ROUNDS) {
        console.log("连续检测到接近底部，结束滚动。");
        break;
      }
    } else {
      nearBottomRounds = 0;
    }

    if (!scrollInfo?.scrolled) {
      stalledScrollRounds++;
      console.log(
        `滚动位移不足，连续 ${stalledScrollRounds}/${MAX_STALLED_SCROLL_ROUNDS}` +
          (scrollInfo?.context === "job-list" ? " (容器已到底?)" : "")
      );
      if (stalledScrollRounds >= MAX_STALLED_SCROLL_ROUNDS) {
        console.log("滚动无效次数过多，结束加载。");
        break;
      }
    } else {
      stalledScrollRounds = 0;
    }

    await callTool(
      client,
      "browser_wait_for",
      { time: 1.2 },
      "Wait after scroll",
      { silent: true }
    );
  }

  console.log(`累计抓取职位：${aggregatedJobs.length} 条`);
  const listingSummary = await enhanceJobSummary(client, {
    count: aggregatedJobs.length,
    jobs: aggregatedJobs,
  });
  if (DEBUG_JOB_DETAIL && listingSummary?.jobs?.length) {
    const detailJob = listingSummary.jobs.find((job) => job.jobUrl);
    if (detailJob?.jobUrl)
      await debugJobDetail(client, detailJob.jobUrl, "Job detail fetch");
  }

  if (DEBUG_JOB_FIELDS) await debugJobFields(client, "Job field debug");
  if (DEBUG_WINDOW_KEYS)
    await callTool(
      client,
      "browser_evaluate",
      { function: WINDOW_KEYS_FUNCTION },
      "Window key probe",
      { silent: true }
    );
  if (DEBUG_JOB_API) {
    await callTool(
      client,
      "browser_evaluate",
      { function: JOB_API_DISCOVERY_FUNCTION },
      "Job API discovery",
      { silent: true }
    );
    await callTool(
      client,
      "browser_evaluate",
      { function: JOB_API_FETCH_FUNCTION },
      "Job API fetch",
      { silent: true }
    );
  }
  if (DEBUG_INLINE_DATA)
    await callTool(
      client,
      "browser_evaluate",
      { function: INLINE_STATE_FUNCTION },
      "Inline state probe",
      { silent: true }
    );

  await pauseForManualVerification(
    "采集流程结束，如需关闭浏览器请按回车。"
  );
}

async function capturePageState(client, label) {
  const result = await callTool(
    client,
    "browser_evaluate",
    { function: PAGE_STATE_FUNCTION },
    "Inspect page state",
    { silent: true }
  );
  try {
    if (result?.parsedJson) return result.parsedJson;
    if (result?.result?.structuredContent?.state)
      return result.result.structuredContent.state;
  } catch (error) {
    console.warn("页面状态解析失败", error);
  }
  return undefined;
}

async function inspectJobList(client, label) {
  const result = await callTool(
    client,
    "browser_evaluate",
    { function: JOB_LIST_FUNCTION },
    label,
    { silent: true }
  );
  return result?.parsedJson;
}

async function scrollJobContainer(client, label) {
  const result = await callTool(
    client,
    "browser_evaluate",
    { function: JOB_LIST_SCROLL_FUNCTION },
    label,
    { silent: true }
  );
  return result?.parsedJson;
}

async function probeJobDom(client, label) {
  const result = await callTool(
    client,
    "browser_evaluate",
    { function: JOB_PROBE_FUNCTION },
    label
  );
  if (result?.parsedJson) {
    console.log("  DOM 探针结果（前 5 项）：");
    result.parsedJson.slice(0, 5).forEach((entry, index) => {
      console.log(
        `    [${index + 1}] 标签=${entry.tag} id=${
          entry.id || "-"
        } 类名=${entry.classList.join(" ")}`
      );
      if (entry.textSample) console.log(`       文本=${entry.textSample}`);
      if (entry.dataAttributes?.length)
        console.log(`       data-属性=${entry.dataAttributes.join(", ")}`);
    });
  }
  return result?.parsedJson;
}

async function summarizeJobClasses(client, label) {
  const result = await callTool(
    client,
    "browser_evaluate",
    { function: JOB_CLASS_STATS_FUNCTION },
    label
  );
  if (result?.parsedJson) {
    console.log("  常见类名统计：");
    result.parsedJson.forEach((entry, index) => {
      console.log(`    [${index + 1}] ${entry.className}: ${entry.count}`);
    });
  }
  return result?.parsedJson;
}

async function debugJobFields(client, label) {
  const result = await callTool(
    client,
    "browser_evaluate",
    { function: JOB_FIELD_DEBUG_FUNCTION },
    label
  );
  if (result?.parsedJson)
    console.log("  字段调试:", JSON.stringify(result.parsedJson, null, 2));
  return result?.parsedJson;
}

async function debugJobDetail(client, url, label) {
  const functionBody = buildJobDetailEvaluateFunction(url);
  const result = await callTool(
    client,
    "browser_evaluate",
    { function: functionBody },
    label
  );
  if (result?.parsedJson)
    console.log("  职位详情探查:", JSON.stringify(result.parsedJson, null, 2));
  return result?.parsedJson;
}

async function fetchJobDetailData(client, url) {
  const functionBody = buildJobDetailEvaluateFunction(url);
  const result = await callTool(
    client,
    "browser_evaluate",
    { function: functionBody },
    "Job detail mapping",
    { silent: true }
  );
  return result?.parsedJson;
}

async function enhanceJobSummary(client, summary) {
  if (!summary || !Array.isArray(summary.jobs)) return summary;

  const jobs = summary.jobs.map((job) => ({ ...job }));
  const originalCount = summary.count ?? jobs.length;
  await ensureSalaryMappings(client, jobs);
  const decodedJobs = jobs.map((job) => {
    const salary = decodeSalaryText(job.salary);
    const cleanedTitle = cleanJobTitle(job.title);
    return {
      ...job,
      title: cleanedTitle,
      salary,
      salaryRaw: job.salaryRaw ?? job.salary,
    };
  });
  // const dedupedJobs = dedupeJobs(decodedJobs);
  // console.log(
  //   `去重后职位数：${originalCount} → ${dedupedJobs.length}`
  // );
  const dedupedJobs = decodedJobs;
  console.log(
    `职位数：${originalCount} → ${dedupedJobs.length}`
  );
  saveJobsToCsv(dedupedJobs);
  persistSalaryGlyphMap();
  return {
    ...summary,
    jobs: dedupedJobs,
    count: dedupedJobs.length,
  };
}

function saveJobsToCsv(jobs) {
  const jobList = Array.isArray(jobs) ? jobs : [];
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const filename = `boss-${formatTimestamp()}.csv`;
  const filePath = path.join(DATA_DIR, filename);
  const headers = [
    "title",
    "salary",
    "location",
    "experience",
    "education",
    "company",
    "tags",
    "jobUrl",
    "companyUrl",
  ].join(",");
  const lines = jobList.map(stringifyJobForCsv);
  fs.writeFileSync(filePath, [headers, ...lines].join("\n"), "utf8");
  if (jobList.length)
    console.log(
      `已保存 ${jobList.length} 条职位到 ${path.relative(
        process.cwd(),
        filePath
      )}`
    );
  else
    console.warn(
      `没有抓取到职位，已写入空文件 ${path.relative(
        process.cwd(),
        filePath
      )}`
    );
  return filePath;
}

async function ensureSalaryMappings(client, jobs) {
  const missingGlyphs = collectMissingSalaryGlyphs(jobs);
  if (!missingGlyphs.size) return;

  let probes = 0;
  const MAX_PROBES = 12;
  for (const job of jobs) {
    if (probes >= MAX_PROBES) break;
    if (!job.jobUrl || !hasUnmappedGlyph(job.salary)) continue;
    const detail = await fetchJobDetailData(client, job.jobUrl);
    probes++;
    if (!detail) continue;
    const asciiSalary =
      detail.jobSalary || detail.metaSalary || detail.salaryDesc;
    if (!asciiSalary) continue;
    updateSalaryGlyphMap(job.salary, asciiSalary);
    const remaining = collectMissingSalaryGlyphs(jobs);
    if (!remaining.size) break;
  }
}

function collectMissingSalaryGlyphs(jobs) {
  const missing = new Set();
  for (const job of jobs) {
    if (!job?.salary) continue;
    for (const char of job.salary) {
      if (isPrivateUseChar(char) && !salaryGlyphMap.has(char))
        missing.add(char);
    }
  }
  return missing;
}

function hasUnmappedGlyph(text) {
  if (!text) return false;
  for (const char of text) {
    if (isPrivateUseChar(char) && !salaryGlyphMap.has(char)) return true;
  }
  return false;
}

function updateSalaryGlyphMap(glyphString = "", asciiString = "") {
  if (!glyphString || !asciiString) return;
  const asciiChars = [...asciiString];
  let asciiIndex = 0;
  for (const glyphChar of glyphString) {
    if (!isPrivateUseChar(glyphChar)) {
      if (
        asciiIndex < asciiChars.length &&
        asciiChars[asciiIndex] === glyphChar
      )
        asciiIndex++;
      continue;
    }
    while (
      asciiIndex < asciiChars.length &&
      !isSalarySymbol(asciiChars[asciiIndex])
    )
      asciiIndex++;
    if (asciiIndex >= asciiChars.length) break;
    const mappedChar = asciiChars[asciiIndex];
    const existing = salaryGlyphMap.get(glyphChar);
    if (existing !== mappedChar) {
      salaryGlyphMap.set(glyphChar, mappedChar);
      salaryGlyphMapDirty = true;
    }
    asciiIndex++;
  }
}

function decodeSalaryText(text) {
  if (!text) return text;
  let unresolved = false;
  const decoded = [...text]
    .map((char) => {
      if (!isPrivateUseChar(char)) return char;
      const mapped = salaryGlyphMap.get(char);
      if (!mapped) {
        unresolved = true;
        return "?";
      }
      return mapped;
    })
    .join("");
  if (unresolved) return decoded;
  return decoded;
}

function dedupeJobs(jobs) {
  const seen = new Set();
  const result = [];
  for (const job of jobs) {
    const { jobUrl } = job;
    if (jobUrl) {
      if (seen.has(jobUrl)) continue;
      seen.add(jobUrl);
    }
    result.push(job);
  }
  return result;
}

function buildJobKey(job) {
  if (!job || typeof job !== "object") return null;
  if (job.jobUrl) return job.jobUrl;
  if (job.companyUrl) return `${job.companyUrl}|${job.title ?? ""}`;
  const parts = [job.title, job.company, job.salary]
    .map((value) => (value || "").trim())
    .filter(Boolean);
  return parts.length ? parts.join("|") : null;
}

function isPrivateUseChar(char) {
  if (!char) return false;
  const code = char.charCodeAt(0);
  return code >= 0xe000 && code <= 0xf8ff;
}

function isSalarySymbol(char) {
  return /[0-9.]/.test(char);
}

function cleanJobTitle(title) {
  if (!title) return title;
  let result = title.trim();
  const glyphIndex = result.search(/[\uE000-\uF8FF]/u);
  if (glyphIndex !== -1) result = result.slice(0, glyphIndex).trim();
  result = result
    .replace(/\s*(\d+(?:[-~–]\d+)?(?:[Kk万]|元\/时)?(?:·\d+薪)?)(?:薪)?$/u, "")
    .trim();
  result = result.replace(/[·\-\s]+$/u, "").trim();
  return result;
}

async function callTool(client, name, args = {}, label = name, options = {}) {
  const { silent = true } = options;
  if (!silent) {
    console.log(`\n▶ ${label} (${name})`);
    console.log(`  参数: ${formatArgs(args)}`);
  }

  try {
    const result = await client.callTool({ name, arguments: args });

    if (result.isError) {
      if (!silent)
        console.warn("  ⚠️ 工具调用返回错误");
      else
        console.warn(`工具调用失败: ${label}`);
      const firstTextBlock = result.content?.find?.(
        (block) => block?.type === "text" && block?.text
      );
      if (firstTextBlock?.text) {
        console.warn(
          `  详情: ${firstTextBlock.text.split("\n").slice(0, 6).join(" ")}`
        );
      } else if (result.error) {
        const errorPayload =
          typeof result.error === "string"
            ? result.error
            : JSON.stringify(result.error);
        console.warn(`  详情: ${errorPayload}`);
      }
    }

    const textBlocks = result.content.filter((block) => block.type === "text");
    if (!silent) {
      if (textBlocks.length === 0)
        console.log("  (无文本内容返回)");
    }

    let parsedJson;
    if (name === "browser_evaluate") {
      parsedJson =
        extractJsonBlock(textBlocks) ??
        result.structuredContent?.state ??
        result.structuredContent;
      if (!silent) {
        if (parsedJson) {
          console.log("  解析结果:", JSON.stringify(parsedJson, null, 2));
        } else {
          for (const block of textBlocks) printTextBlock(block.text, 12);
        }
      }
    } else {
      if (!silent) {
        for (const block of textBlocks) printTextBlock(block.text);
      }
    }

    const nonTextBlocks = result.content.filter(
      (block) => block.type !== "text"
    );
    if (!silent) {
      for (const block of nonTextBlocks) {
        if (block.type === "image") {
          console.log(
            `  [image] mime=${block.mimeType}, 字节数=${
              Buffer.from(block.data, "base64").length
            }`
          );
        } else if (block.type === "resource") {
          console.log(`  [resource] uri=${block.resource.uri}`);
        } else if (block.type === "resource_link") {
          console.log(`  [resource_link] name=${block.name} uri=${block.uri}`);
        } else {
          console.log(`  [${block.type}]`);
        }
      }
    }

    return {
      result,
      textContent: textBlocks.map((block) => block.text).join("\n"),
      parsedJson,
    };
  } catch (error) {
    if (!silent)
      console.error(`  ❌ 工具调用异常:`, error);
    else
      console.error(`工具调用异常 (${label}):`, error);
    return { error };
  }
}

function printTextBlock(text, limit = 40) {
  const lines = text.split("\n");
  const shown = lines.slice(0, limit);
  for (const line of shown) {
    console.log(`  ${line}`);
  }
  if (lines.length > limit) {
    console.log(`  ... [其余 ${lines.length - limit} 行省略]`);
  }
}

function extractJsonBlock(blocks) {
  for (const entry of blocks) {
    const text = typeof entry === "string" ? entry : entry?.text;
    if (!text) continue;
    const lines = text.split("\n");
    const headerIndex = lines.findIndex((line) => line.trim() === "### Result");
    if (headerIndex === -1) continue;
    const jsonLines = [];
    for (let i = headerIndex + 1; i < lines.length; i++) {
      const line = lines[i];
      if (line.trim().startsWith("### ")) break;
      if (line.trim() === "") continue;
      jsonLines.push(line.trim());
    }
    const jsonText = jsonLines.join("");
    if (!jsonText) continue;
    try {
      return JSON.parse(jsonText);
    } catch (error) {
      continue;
    }
  }
  return undefined;
}

function formatArgs(args) {
  if (!args || !Object.keys(args).length) {
    return "{}";
  }
  try {
    return JSON.stringify(args);
  } catch (error) {
    return "[unserializable arguments]";
  }
}

function parseViewport(value) {
  const parts = value.split(",").map((p) => parseInt(p.trim(), 10));
  if (parts.length !== 2 || parts.some((n) => Number.isNaN(n))) {
    console.warn(`VIEWPORT 参数无效 "${value}"，已使用默认视口。`);
    return { width: 1365, height: 768 };
  }
  return { width: parts[0], height: parts[1] };
}

function parseCliOptions(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith("--")) continue;
    const [keyPart, valuePart] = token.slice(2).split("=", 2);
    const key = keyPart.trim();
    if (!key) continue;
    let value = valuePart;
    if (value === undefined) {
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        value = next;
        i++;
      } else {
        value = "true";
      }
    }
    options[key] = value;
  }
  return {
    query: options.query,
    city: options.city,
    salary: options.salary,
    max: options.max,
  };
}

function resolveMaxResults(value) {
  if (value === undefined || value === null || value === "") return undefined;
  const trimmed = String(value).trim();
  if (!trimmed) return undefined;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    console.warn(`max 参数无效 "${value}"，已忽略。`);
    return undefined;
  }
  return parsed;
}

async function pauseForManualVerification(message) {
  console.log(`\n### 需要手动操作 ###\n${message}`);
  if (AUTO_CONTINUE) {
    console.log("检测到 AUTO_CONTINUE 或无交互终端，自动跳过等待。");
    return;
  }
  process.stdout.write("按回车继续...");
  process.stdin.resume();
  await new Promise((resolve) => process.stdin.once("data", resolve));
  process.stdin.pause();
  console.log("继续执行。");
}

main().catch((err) => {
  console.error("MCP 脚本运行失败:", err);
  process.exitCode = 1;
});
