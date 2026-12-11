// 《命定之诗》阿一串经济学 v1.0.4 正式版
// 本地同步计价、名下产业账本与快捷精算台（单文件自包含，兼容本地导入与云端加载）。

(() => {
'use strict';

const VERSION = '1.0.4';
const LEDGER = 'ayc_economy_v2';
const ENTRY_STORAGE_KEY = 'ayc_economy_entry';
const HOOK_KEY = Symbol.for('ayc.economy.v2');
const LEGACY_KEYS = [
  Symbol.for('destiny.economy.hooks'),
  Symbol.for('destiny.economy.v1_2.hooks'),
  HOOK_KEY
];
const COMMIT_QUEUE_KEY = '__aycEconomyCommitQueue';

const businessExact = Symbol('月所得');
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
function check(ok, msg) { if (!ok) throw new Error(msg); }
function gcd(a, b) { a = a < 0n ? -a : a; while (b) { [a, b] = [b, a % b]; } return a || 1n; }

class Amount {
  constructor(a, b = 1n) { check(b > 0n, '无效分母'); const g = gcd(a, b); this.a = a / g; this.b = b / g; }
  add(v) { v = num(v); return new Amount(this.a * v.b + v.a * this.b, this.b * v.b); }
  sub(v) { return this.add(num(v).mul(-1)); }
  mul(v) { v = num(v); return new Amount(this.a * v.a, this.b * v.b); }
  div(v) { v = num(v); check(v.a > 0n, '除数须为正'); return new Amount(this.a * v.b, this.b * v.a); }
  cmp(v) { v = num(v); const n = this.a * v.b - v.a * this.b; return n < 0n ? -1 : n > 0n ? 1 : 0; }
  floor() { return String(this.a >= 0n ? this.a / this.b : -((-this.a + this.b - 1n) / this.b)); }
  show(places = 6) {
    const k = 10n ** BigInt(places), abs = this.a < 0n ? -this.a : this.a;
    const n = (abs * k * 2n + this.b) / (2n * this.b); const s = n.toString().padStart(places + 1, '0');
    const part = places ? s.slice(-places).replace(/0+$/, '') : '';
    return (this.a < 0n && n ? '-' : '') + (places ? s.slice(0, -places) : s) + (part ? '.' + part : '');
  }
}

function num(x) {
  if (x instanceof Amount) return x;
  check(typeof x === 'string' || (typeof x === 'number' && Number.isFinite(x) && Math.abs(x) <= Number.MAX_SAFE_INTEGER), '数值必须为有限十进制数');
  const s = String(x).trim(); check(/^-?\d{1,25}(\.\d{1,12})?$/.test(s), '请输入普通十进制数，最多 12 位小数');
  const parts = s.split('.'); return new Amount(BigInt(parts.join('')), 10n ** BigInt((parts[1] || '').length));
}
const clampNum = (v, lo, hi) => { v = num(v); return v.cmp(lo) < 0 ? num(lo) : v.cmp(hi) > 0 ? num(hi) : v; };
const positive = (v, name) => { v = num(v); check(v.cmp(0) > 0, name + '须大于零'); return v; };
const nonneg = (v, name) => { v = num(v); check(v.cmp(0) >= 0, name + '不可为负'); return v; };
const integer = (x, name) => { const n = positive(x, name); check(n.b === 1n, name + '须为正整数'); return n; };

const ZERO = num(0), G = num('1.02');
const TIERS = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6'];
const gradeIndex = v => { const i = TIERS.indexOf(String(v || '').toUpperCase()); check(i >= 0, '请填写工艺层级 T1～T6'); return i; };
const ranks = { '学徒': 0, '中坚': 1, '大师': 2, '偏下': 0, '均线': 1, '拔尖': 2 };
function rankIndex(s) { check(own(ranks, s), '请填写熟练度：学徒／中坚／大师，T5 可填偏下／均线／拔尖'); return ranks[s]; }

function regionInfo(a, lenient = false) {
  let rPct = num(a.regionPct ?? 0);
  if (lenient) rPct = clampNum(rPct, -80, 200);
  else check(rPct.cmp(-80) >= 0 && rPct.cmp(200) <= 0, '地区物价百分数 regionPct 限 -80 至 +200');
  return { rPct, q: num(1).add(rPct.div(100)), tag: rPct.cmp(0) !== 0 ? { 地区物价百分数: rPct.show() } : {} };
}

const wages = [
  [[5, 10, 18], [8, 15, 28], [10, 18, 32], [12, 25, 45]],
  [[25, 45, 80], [40, 70, 125], [45, 80, 145], [60, 115, 200]],
  [[120, 220, 400], [180, 330, 600], [220, 400, 720], [300, 550, 1000]],
  [null, [1000, 1800, 3200], [1200, 2200, 4000], [1600, 3000, 5500]],
  [null, [7500, 14000, 25000], [9000, 17000, 30000], [12000, 22000, 40000]]
];
const markets = { 民生: [1.2, 1.15, 1.1], 撮合: [1.2, 1.15, 1.12, 1.08, 1.05], 行会: [1.4, 1.3, 1.2, 1.12, 1.06], 专利: [2, 1.7, 1.4, 1.2, 1.1], 特许: [2.8, 2.1, 1.6, 1.25, 1.12] };
const assets = { 轻作: [.2, .04, 2], 厅馆: [.2, .12, 5], 锻造: [.8, .16, 5], 手工: [1, .2, 4], 法阵: [1, .6, 5], 灶炉: [3, .6, 3], 旅宿: [3, 1.8, 5], 浮空: [3, 1.8, 6] };
const jobs = ['体力', '工匠', '魔炼', '冒险'];

function coefficients(p, i, s) {
  const j = typeof p.job === 'function' ? p.job(i) : p.job;
  const m = typeof p.market === 'function' ? p.market(i) : p.market;
  const hourly = wages[i]?.[j]?.[s], mark = markets[m]?.[i];
  check(hourly && mark, '该工种／行业在此阶没有标准，按实际工艺层级选择；T6 走估值');
  const [C, D, Y] = assets[p.asset].map(num);
  return { w: num(hourly), M: num(mark), C, D, Y, K: D.mul(Y), job: jobs[j], market: m };
}

const profiles = new Map();
function add(name, aliases, job, market, asset, unit, hours, extra = {}) {
  profiles.set(name, { name, aliases: aliases.split('、').filter(Boolean), job, market, asset, unit, hours, ...extra });
}
const common = [[15, 25], [30, 50], [65, 110], [150, 260], [400, 750]];
const half = r => r.map(a => a.map(n => n / 2));
const twice = r => r.map(a => a.map(n => n * 2));
const magical = [[15, 25], [30, 55], [70, 120], [160, 280], [450, 850]];
const wild = [[1, 3], [3, 8], [8, 20], [25, 60], [80, 200]];

add('民生轻作', '投递杂役、普通采集', 0, '民生', '轻作', '份', null, { fallbackHours: [2, 4, 8] });
add('普通手工', '木工、制木器、普通工艺、裁缝制品', 1, '行会', '手工', '件', null, { fallbackHours: [5, 12, 25, 60, 150], dualMat: true });
add('金属锻造', '通用金工、金属加工、金属手工具', 1, '行会', '锻造', '件', common, { dualMat: true });
add('魔炼附魔', '定制魔导器、完整附魔器具、魔导装备、法器', 2, '专利', '法阵', '件', magical, { dualMat: true });
add('现成器具附魔', '追加附魔、素体附魔', 2, '专利', '法阵', '件', half(magical), { dualMat: true });
add('通用专利工艺', '专利魔炼、复杂魔炼', 2, '专利', '法阵', '件', null, { fallbackHours: [6, 15, 35, 90, 250], dualMat: true });
add('固定撮合厅馆', '撮合厅、交易行、公会厅馆', 0, '撮合', '厅馆', '单', null, { fallbackHours: [1, 2, 4] });
add('粗粮', '零售自炊粗粮、主粮', 0, '民生', '轻作', '成人日', [1], { defaultTier: 'T1' });
add('集采粗粮', '营地集采、工棚集采', 0, '民生', '轻作', '成人日', [.75], { defaultTier: 'T1' });
add('营地配餐', '集体配餐、包餐、工棚包餐、工棚粗食', 0, '民生', '灶炉', '成人日', [.45], { recipe: 'meal', defaultTier: 'T1' });
add('粗布衣', '普通粗布衣', 1, '行会', '手工', '件', [[2, 4]], { recipe: 'cloth', typicalRank: '学徒', defaultTier: 'T1', dualMat: true });
add('标准剑', '铁剑、制剑、长剑', 1, '行会', '锻造', '把', common, { recipe: 'sword', dualMat: true });
add('野外魔材', '魔材、野外药材', 3, '撮合', '轻作', '份', wild);
add('标准药剂', '标准消耗药剂、药水', 2, '专利', '法阵', '瓶', [[1.5, 2.5], [3, 5], [7, 12], [22, 40], [70, 140]], { recipe: 'potion', dualMat: true });
add('金属护具', '金属护甲、护具', 1, '行会', '锻造', '件', common, { dualMat: true });
add('重型全身护甲', '重甲、板甲', 1, '行会', '锻造', '套', twice(common), { dualMat: true });
add('皮布护甲', '皮甲、布甲', 1, '行会', '手工', '件', common, { dualMat: true });
add('饰品坯', '轻型金属饰品坯', 1, '行会', '锻造', '件', half(common), { dualMat: true });
add('嵌石首饰', '镶石首饰、镶石戒指', 1, '行会', '锻造', '件', half(common), { recipe: 'jewel', dualMat: true });
add('炼金道具', '构造体配件', 2, '专利', '法阵', '件', [[3, 5], [6, 10], [14, 25], [45, 85], [150, 320]], { dualMat: true });
add('增益料理', '超凡料理', 1, '行会', '手工', '份', [[1.5, 3], [4, 8], [10, 20], [22, 45], [50, 100]], { dualMat: true });
add('大型魔导载具', '浮空载具', i => i === 1 ? 1 : 2, '专利', '浮空', '台', [null, [80, 180], [180, 400], [400, 900], [1200, 2400]], { dualMat: true });
add('常规农矿木草', '常规原矿、木料、普通草药', 0, '民生', '轻作', '份', [[.5, 2], [2, 5], [5, 12]]);
add('原矿初冶', '研磨、磨坊、初冶', 1, '行会', '灶炉', '份', [[.2, .8], [.2, .8], [.2, .8], [1.5, 4], [5, 12]], { dualMat: true });
add('餐饮加工', '高档餐厅、酒馆肉餐、精致主菜、宴会大菜、酒楼、精肴、宴席菜', 0, i => i === 0 ? '民生' : '行会', '灶炉', '份', [[.4, .6], [.6, 1.2], [1, 2]]);
add('成衣礼服', '体面常服、丝绒礼服、魔丝华服', i => i < 2 ? 1 : 2, i => i < 2 ? '行会' : '专利', '手工', '件', [[4, 10], [8, 20], [15, 40]], { dualMat: true });
add('通铺', '集体通铺、营地通铺、工棚通铺', 0, '民生', '旅宿', '床夜', [.325], { defaultTier: 'T1' });
add('客房', '单间、舒适套房、豪华套房、旅店、客栈', 0, '行会', '旅宿', '间夜', [1.6, [1.5, 3.5], [2, 5]]);
add('车马内河', '马车、内河客运', 1, '行会', '手工', '人·百公里', [1.15], { defaultTier: 'T1' });
add('列车远洋客运', '列车、远洋客票', 1, '行会', '旅宿', '人·百公里', [null, .3], { defaultTier: 'T2' });
add('浮空承运', '浮空艇客票、浮空客运', 2, '专利', '浮空', '人·百公里', [null, .6], { defaultTier: 'T2' });
add('平信', '邮政平信、普通信件', 0, '民生', '轻作', '封', [1], { defaultTier: 'T1' });
add('法阵传讯', '传讯', 2, '专利', '法阵', '次', [null, 1], { defaultTier: 'T2' });
add('通信终端', '安装终端', 2, '专利', '法阵', '处', [null, null, [74, 128]], { defaultTier: 'T3', dualMat: true });
add('专业诊疗', '包扎、轻伤、重伤、救治、解咒', 2, i => i < 2 ? '行会' : '专利', '法阵', '次', [1.4, 1.75, 7, [15, 35], [40, 100]]);
add('欢场服务', '自愿成人服务、情色服务、性服务、欢场、风月场所', 1, '特许', '法阵', '次', [[1.5, 3], [1.5, 3], [1.5, 3]]);
add('金属维修', '保养、修理', 1, '行会', '锻造', '次', null, { fallbackHours: [3, 6, 13, 30, 86], dualMat: true, hint: '保养 1h，轻损取原制造人时 15%，重损 40%；填本次维修人时。' });
for (const [n, r] of [
  ['杂书', [[.3, 1.2], [.8, 2.5], [1.5, 5]]],
  ['技能练习书', [[4, 10], [10, 25], [25, 60], [70, 160], [200, 450]]],
  ['生产加值书', [[12, 28], [30, 70], [75, 175], [200, 450], [550, 1200]]],
  ['装备药剂图纸', [[6, 15], [18, 40], [45, 105], [140, 300], [400, 900]]],
  ['载具建筑图纸', [[30, 80], [80, 200], [200, 500], [600, 1400], [1600, 3600]]]
]) add(n, '', 2, '特许', '轻作', '册／份', r, { fixedRank: 2 });
add('简屋施工', '木泥简屋', 0, '民生', '手工', '平方米', [[10, 18]], { defaultTier: 'T1', dualMat: true });
add('砖木精筑', '砖木施工、优良精筑', 1, '行会', '手工', '平方米', [[18, 30], [25, 45]], { dualMat: true });
add('附魔建筑', '史诗构筑、传说圣所', 2, '专利', '手工', '平方米', [null, null, [35, 65], [60, 120], [120, 250]], { dualMat: true });
add('佣兵安保', '佣兵团、安保公司、护卫军团', 3, '撮合', '厅馆', '人·次', null, { fallbackHours: [8, 16, 32, 64, 140], hiddenFromCraft: true });

const raw = (i, s) => {
  const r = wild[i], c = coefficients(profiles.get('野外魔材'), i, i === 4 ? s : 1);
  return c.w.mul(num(r[0]).add(r[1]).div(2)).mul(c.M.add(c.C)).mul(G);
};
function lockedMaterials(recipe, i, s) {
  switch (recipe) {
    case 'meal': return num('10.9956');
    case 'cloth': return num('19.652');
    case 'sword': return raw(i, s).mul(2);
    case 'potion': return raw(i, s).mul(2).add('18.36').div(12);
    case 'jewel': return raw(i, s);
    default: return null;
  }
}

const landBands = [
  { name: '荒野', rates: null },
  { name: '村庄', rates: [300, 1400, 2500] },
  { name: '村镇', rates: [1500, 3750, 6000] },
  { name: '城镇', rates: [5000, 12500, 20000] },
  { name: '城市核心', rates: [20000, 60000, 100000] }
];
const landAliases = { 无主地: '荒野', 村落: '村庄', 小型村镇: '村镇', 中型城镇: '城镇', 城市: '城市核心', 大城市: '城市核心', 大型城市: '城市核心' };
const plotGrades = ['低价', '普通', '高价'];
const buildRates = { '简屋': 314.16, '砖木房': 881.28, '精筑住宅': 5747.7, '附魔建筑': 48960, '史诗构筑': 444312, '传说圣所': 6736590 };

function plotRate(d) {
  if (own(d, 'outskirts')) check(typeof d.outskirts === 'boolean', 'outskirts 须为布尔值');
  const grade = plotGrades.includes(d.grade) ? d.grade : '普通';
  let index;
  if (own(d, 'settlement')) {
    const location = own(landAliases, d.settlement) ? landAliases[d.settlement] : d.settlement;
    index = landBands.findIndex(row => row.name === location);
    check(index >= 0, 'settlement 请选择村庄、村镇、城镇、城市核心或荒野');
  }
  if (own(d, 'landRate')) return { rate: nonneg(d.landRate, '已知每平方米地价'), source: '明确地价' };
  check(index !== undefined, '请填写聚落 settlement，或给出已知每平方米地价 landRate');
  const band = landBands[d.outskirts ? Math.max(0, index - 1) : index];
  if (!band.rates) return { 状态: '未定价', 依据: '荒野无通用挂牌价，须先确认土地权属与约定单价' };
  return { rate: num(band.rates[plotGrades.indexOf(grade)]), source: band.name + '·' + grade + (d.outskirts ? '（外围已降一档）' : '') };
}

function realEstate(a, d, bare, reg, lenient) {
  const plot = plotRate(d);
  if (!plot.rate) return plot;
  const localPlotRate = plot.rate.mul(reg.q);
  const detail = { 地价来源: plot.source, 每平方米地价: localPlotRate.show(2) };
  let sPct = num(a.scenePct ?? 0), hPct = num(a.oralPct ?? 0);
  if (lenient) { sPct = clampNum(sPct, -50, 50); hPct = clampNum(hPct, -50, 50); }
  const neg = num(1).add(sPct.add(hPct).div(100));

  if (bare) {
    const unitOnly = !own(d, 'landArea') && !own(d, 'area');
    const area = unitOnly ? num(1) : positive(d.landArea ?? d.area, '地块面积');
    const land = area.mul(localPlotRate);
    return quoteValue(land, a, {
      lenient, qApplied: true, unit: unitOnly ? '平方米' : '宗',
      detail: {
        ...detail,
        计价面积平方米: area.show(2),
        基准月净地租: land.div(600).show(2),
        实结月净地租: land.div(600).mul(neg).floor()
      }
    });
  }
  let buildRate, btLabel;
  if (own(d, 'buildRate')) {
    buildRate = nonneg(d.buildRate, '建价');
    btLabel = '自定义建价';
  } else {
    const bt = own(buildRates, d.buildingType) ? d.buildingType : (lenient ? '砖木房' : null);
    check(bt, '请给 buildRate 或 buildingType：简屋、砖木房、精筑住宅、附魔建筑、史诗构筑、传说圣所');
    buildRate = num(buildRates[bt]);
    btLabel = bt;
  }
  const localBuildRate = buildRate.mul(reg.q);
  let land, building, specLabel;
  if (own(d, 'area') || own(d, 'floors')) {
    const area = positive(d.area ?? 40, '单户建筑面积');
    const floors = integer(d.floors ?? 4, '总层数');
    land = area.mul(localPlotRate).div(floors);
    building = area.mul(localBuildRate);
    specLabel = `${floors.show()}层分摊·单户${area.show()}平`;
  } else {
    const lArea = nonneg(d.landArea ?? 60, '占地面积');
    const fArea = positive(d.floorArea ?? 60, '总建筑面积');
    land = lArea.mul(localPlotRate);
    building = fArea.mul(localBuildRate);
    specLabel = `独栋占地${lArea.show()}平·建面${fArea.show()}平`;
  }
  const total = land.add(building);
  return quoteValue(total, a, {
    lenient, qApplied: true, unit: '户',
    detail: {
      ...detail,
      房产规格假设: `${plot.source}·${btLabel}·${specLabel}`,
      土地分项: land.show(2),
      建筑分项: building.show(2),
      基准月租: total.div(600).show(2),
      实结月租: total.div(600).mul(neg).floor(),
      月净地租: land.div(600).show(2)
    }
  });
}

const specials = {
  '组合工序': true, '即学技能书': true, '公会注册': true, '材料登记': true, '成员拓印': true,
  '协会学费': true, '雾晶学费': true, '空间装备': true, '魔宠坐骑': true, '地皮': true, '房产': true,
  '台位短租': true, '设备购置': true, '岗位工资': true, '公会委托': true, '产业月结': true,
  '停业实账': true, '契约赎身': true, '稀缺估值': true, '黑灰产估值': true, '地下悬赏': true, '未定价': true, '日常常识标品': true
};
const aliases = {
  '技能书即学': '即学技能书', '初次注册': '公会注册', '入会费': '公会注册', '学费': '协会学费', '坐骑': '魔宠坐骑',
  '分红': '产业月结', '月结': '产业月结', '工资': '岗位工资', '任务报酬': '公会委托', '冒险委托': '公会委托',
  '不动产': '房产', '地产': '房产', '商铺': '房产', '土地': '地皮', '地块': '地皮', '土地估值': '地皮', '地价': '地皮', '净地租': '地皮', '裸地': '地皮', '宅基地': '地皮', '空地': '地皮',
  '黑市': '黑灰产估值', '灰产': '黑灰产估值', '销赃': '黑灰产估值', '违禁品': '黑灰产估值', '黑市交易': '黑灰产估值',
  '暗杀': '地下悬赏', '刺杀': '地下悬赏', '买凶': '地下悬赏', '绑架': '地下悬赏', '隐秘情报': '地下悬赏', '暗杀悬赏': '地下悬赏',
  '奴隶': '契约赎身', '赎身': '契约赎身', '唯一': '未定价'
};

function resolve(text) {
  const n = String(text || '').trim();
  if (!n) return null;
  if (profiles.has(n) || own(specials, n)) return n;
  if (own(aliases, n) && aliases[n]) return aliases[n];
  for (const p of profiles.values()) if (p.aliases.includes(n)) return p.name;
  for (const p of profiles.values()) if ([p.name, ...p.aliases].some(x => x && (n.includes(x) || x.includes(n)))) return p.name;
  return null;
}

const exactBase = Symbol('单件基准');
const exactFullBase = Symbol('单件包料基准');
const exactLaborBase = Symbol('单件纯工基准');

function quoteValue(base, a, { lenient = false, fixed = false, qApplied = false, ignoreRegion = false, noPct = false, unit = '件', detail = {} } = {}) {
  const reg = regionInfo(a, lenient);
  const localBase = (qApplied || ignoreRegion) ? num(base) : num(base).mul(reg.q);
  const qty = positive(a.quantity ?? 1, '数量');
  let s = num(a.scenePct ?? 0), h = num(a.oralPct ?? 0);
  if (lenient) {
    if (fixed || noPct) { s = ZERO; h = ZERO; }
    else { s = clampNum(s, -50, 50); h = clampNum(h, -50, 50); }
  } else {
    check(s.cmp(-50) >= 0 && s.cmp(50) <= 0 && h.cmp(-50) >= 0 && h.cmp(50) <= 0, '情境和口胡分别限 -50 至 +50');
    if (noPct) check(s.cmp(0) === 0 && h.cmp(0) === 0, '该模式已由专属倍率定价，勿叠乘 scenePct／oralPct');
    check(!fixed || (s.cmp(0) === 0 && h.cmp(0) === 0), '固定规费不套浮动');
    if (s.cmp(0) !== 0) check(a.sceneReason?.trim(), '请说明情境调幅依据');
    if (h.cmp(0) !== 0) check(a.oralReason?.trim(), '请说明玩家议价依据');
  }
  const negotiated = localBase.mul(num(1).add(s.add(h).div(100)));
  return {
    [exactBase]: localBase,
    品目: a.item || a.category,
    类目: a.category,
    单位: unit,
    数量: qty.show(),
    ...(!ignoreRegion ? reg.tag : {}),
    基准单价: localBase.show(2),
    情境百分数: s.show(),
    情境依据: a.sceneReason ? String(a.sceneReason).trim() : '',
    口胡百分数: h.show(),
    交涉依据: a.oralReason ? String(a.oralReason).trim() : '',
    工艺依据: a.basis ? String(a.basis).trim() : '',
    固定规费: fixed,
    禁叠浮动: noPct,
    成交单价: negotiated.show(2),
    整单报价: qty.mul(negotiated).floor(),
    ...detail
  };
}

function wage(job, i, rank, paid) {
  const j = job === '驻守' ? 3 : jobs.indexOf(job);
  check(wages[i]?.[j]?.[rank], '岗位或层级不适用');
  return num(wages[i][j][rank]).mul(nonneg(paid ?? (job === '冒险' ? 105 : 250), '计薪小时'));
}

function defaultHoursFor(p, i) {
  const span = p.hours?.[i];
  if (Array.isArray(span)) return num(span[0]).add(span[1]).div(2);
  if (typeof span === 'number') return num(span);
  const fb = p.fallbackHours?.[i] ?? p.fallbackHours?.[0] ?? 10;
  return num(fb);
}

function defaultRankName(p, i) {
  if (p.fixedRank === 2) return i === 4 ? '拔尖' : '大师';
  if (p.typicalRank) return p.typicalRank;
  return i === 4 ? '均线' : '中坚';
}

function calcWorkBase(p, i, s, hours, d, basis, lenient) {
  const span = p.hours?.[i];
  const normSpan = span === undefined || span === null ? null : (Array.isArray(span) ? span : [span, span]);
  const outside = !normSpan || hours.cmp(normSpan[0]) < 0 || hours.cmp(normSpan[1]) > 0;
  if (outside && !lenient) check(basis?.trim(), '工时在参考范围外，请填写 basis 说明工艺差异');
  const c = coefficients(p, i, s), labor = c.w.mul(hours);
  let material = own(d, 'materials') ? nonneg(d.materials, '标准材料费') : lockedMaterials(p.recipe, i, s);
  const mode = material !== null ? '配方' : '品类';
  if (material === null) material = labor.mul(c.C.sub(c.D)).mul(G);
  const supplied = d.bringAll ? material : nonneg(d.clientMaterials ?? 0, '客供料值');
  const clampedSupplied = lenient && supplied.cmp(material) > 0 ? material : supplied;
  if (!lenient) check(clampedSupplied.cmp(material) <= 0, '客供料值超过本单位总料值');
  const charge = labor.mul(c.M.add(c.D)).mul(G);
  const fullP0 = material.add(charge);
  const laborP0 = charge;
  const p0 = material.sub(clampedSupplied).add(charge);
  const matMode = d.bringAll ? '客供全料' : (clampedSupplied.cmp(0) > 0 ? '部分客供料' : '店供全料');
  return { p0, fullP0, laborP0, mode, normSpan, charge, fullMat: material, netMat: material.sub(clampedSupplied), clientMat: clampedSupplied, matMode };
}

function work(a, p, d, reg, lenient) {
  const tierStr = a.tier || p.defaultTier || 'T1';
  const i = gradeIndex(tierStr);
  if (i === 5) {
    const hours = a.hours != null ? positive(a.hours, '工时') : defaultHoursFor(p, 4);
    const res5 = calcWorkBase(p, 4, 2, hours, d, a.basis || '同规格神话推演', true);
    const p5Local = res5.p0.mul(reg.q);
    return { 品目: a.item || p.name, 类目: p.name, 层级: 'T6', 单位: p.unit, ...reg.tag, T5拔尖同工时基准: p5Local.show(2), 神话估值起点: p5Local.mul(10).show(2), 说明: '神话造物无价无市，以同规格T5十倍上限为估值起点，上不封顶' };
  }
  const autoHours = a.hours == null;
  if (autoHours && !lenient) return { 状态: '需填写工时', 类别: p.name, 层级: tierStr };
  const hours = autoHours ? defaultHoursFor(p, i) : positive(a.hours, '工时');
  const skillStr = a.skill || (lenient ? defaultRankName(p, i) : '');
  const s = p.fixedRank !== undefined && lenient ? p.fixedRank : rankIndex(skillStr);
  if (p.fixedRank !== undefined && !lenient) check(s === p.fixedRank, '知识出版品按同层魔炼大师；T5 用拔尖时薪');

  const { p0, fullP0, laborP0, mode, normSpan, charge, fullMat, netMat, clientMat, matMode } = calcWorkBase(p, i, s, hours, d, a.basis, lenient);
  let rarity = num(1), hasRarity = own(d, 'rarity') && d.rarity != null;
  if (hasRarity) {
    if (!lenient) check(i === 4 && s === 2, 'details.rarity 仅适用于 T5 拔尖名匠品');
    if (i === 4 && s === 2) {
      rarity = lenient ? clampNum(d.rarity, 1, 10) : num(d.rarity);
      check(rarity.cmp(1) >= 0 && rarity.cmp(10) <= 0, 'rarity 限 1～10 倍');
      if (!lenient && rarity.cmp(1) > 0) check(a.basis?.trim(), '请填 basis 说明名作依据');
    } else {
      hasRarity = false;
    }
  }

  const scale = reg.q.mul(rarity);
  const noPct = hasRarity && rarity.cmp(1) > 0;
  let sPct = num(a.scenePct ?? 0), hPct = num(a.oralPct ?? 0);
  if (lenient) {
    if (noPct) { sPct = ZERO; hPct = ZERO; }
    else { sPct = clampNum(sPct, -50, 50); hPct = clampNum(hPct, -50, 50); }
  }
  const neg = num(1).add(sPct.add(hPct).div(100));
  const qty = positive(a.quantity ?? 1, '数量');

  const localP0 = p0.mul(scale);
  const fullLocalBase = fullP0.mul(scale);
  const laborLocalBase = laborP0.mul(scale);
  const fullNegUnit = fullLocalBase.mul(neg);
  const laborNegUnit = laborLocalBase.mul(neg);

  const out = quoteValue(localP0, a, {
    lenient, qApplied: true, noPct, unit: p.unit,
    detail: {
      口径: mode, 层级: tierStr, 熟练度: skillStr,
      单位标准人时: hours.show() + 'h' + (autoHours ? '（默认中点）' : ''),
      参考人时: normSpan ?? '类比估算',
      ...(hasRarity ? { 名匠稀缺倍率: rarity.show() } : {}),
      含税加工: charge.mul(scale).show(2),
      店供料: netMat.mul(scale).show(2),
      双轨材料可比: Boolean(p.dualMat && fullMat.cmp(0) > 0),
      材料归属假设: matMode,
      客供抵扣额: clientMat.mul(scale).show(2),
      店供全料基准单价: fullLocalBase.show(2),
      店供全料成交单价: fullNegUnit.show(2),
      店供全料整单报价: qty.mul(fullNegUnit).floor(),
      客供全料基准单价: laborLocalBase.show(2),
      客供全料成交单价: laborNegUnit.show(2),
      客供全料整单报价: qty.mul(laborNegUnit).floor()
    }
  });
  out[exactFullBase] = fullLocalBase;
  out[exactLaborBase] = laborLocalBase;
  return out;
}

const CAP_RETURN_TIER = ['0.14', '0.12', '0.10', '0.08', '0.06'];
const CAP_MARKET_BOOST = { 民生: '0.85', 撮合: '0.95', 行会: '1', 专利: '1.3', 特许: '1.45' };
const ADV_STORY_MIN = -50, ADV_STORY_MAX = 200, ADV_DELTA_LIMIT = 30, ADV_CHAIN_MAX = 30;

function business(a, d, reg) {
  check(Array.isArray(d.staff) && d.staff.length && d.staff.length <= 100, '请填1～100个岗位组');
  let W = ZERO, H = ZERO, investment = ZERO, ownerW = ZERO, dep = ZERO, capBaseMonthly = ZERO;
  const staffSummary = [];
  for (const row of d.staff) {
    const p = profiles.get(d.industry || resolve(row.category) || '金属锻造');
    check(p, '请选择有效的产业类型');
    const ti = gradeIndex(row.tier || 'T1');
    const skName = row.skill || (ti === 4 ? '均线' : '中坚');
    const rk = rankIndex(skName);
    const override = d.industry && row.job && row.job !== '随产业' ? jobs.indexOf(row.job) : null;
    check(override !== -1, '劳动类型无效');
    const c = coefficients(override == null ? p : { ...p, job: override }, ti, rk);
    const count = integer(row.count ?? 1, '岗位人数'), oc = clampNum(row.ownCount ?? 0, 0, 1);
    const monthly = c.w.mul(positive(row.paidHours ?? (c.job === '冒险' ? 105 : 250), '额定月人时')).mul(reg.q);
    const wg = monthly.mul(count);
    W = W.add(wg); H = H.add(wg.mul(c.M.sub(1))); investment = investment.add(wg.mul(c.K).mul(12));
    dep = dep.add(wg.mul(c.D)); ownerW = ownerW.add(monthly.mul(oc));
    const capRate = num(CAP_RETURN_TIER[ti] || '0.06').mul(CAP_MARKET_BOOST[c.market] || '1');
    capBaseMonthly = capBaseMonthly.add(wg.mul(c.K).mul(capRate));
    staffSummary.push(`${TIERS[ti]}·${skName}${d.industry ? c.job : p.name}×${count.show()}人`);
  }
  const x = H.div(W), K = investment.div(W.mul(12)), keep = K.add(.5).div(K.add(.5).add(x.mul(3)));
  const piLaborBase = keep.mul(H);
  const storyAdvPct = clampNum(d.advantagePct ?? 0, ADV_STORY_MIN, ADV_STORY_MAX);
  const chainAdvPct = clampNum(d.chainPct ?? 0, 0, ADV_CHAIN_MAX);
  const totalAdvPct = storyAdvPct.add(chainAdvPct);
  const advMult = num(1).add(totalAdvPct.div(100));
  const piLabor = piLaborBase.mul(advMult);
  const piCap = capBaseMonthly.mul(advMult);
  const pi = piLabor.add(piCap);
  const ratio = nonneg(d.k ?? 1, '产权管理比例');
  const manager = own(d, 'managerSalary')
    ? nonneg(d.managerSalary, '管理人合同薪水')
    : piLabor.div(ratio.add(1)).add(piCap.mul('0.2'));
  const owner = pi.sub(manager);
  const months = investment.div(dep);
  const selfAnnualPct = investment.cmp(0) > 0 ? pi.mul(1200).div(investment).show(1) + '%' : '—';
  const ownerAnnualPct = investment.cmp(0) > 0 ? owner.mul(1200).div(investment).show(1) + '%' : '—';
  return {
    品目: a.item || '产业月结', 类目: '产业月结', ...reg.tag,
    [businessExact]: owner.add(d.ownerManages ? manager : 0).add(ownerW),
    设备寿命月: months.show(2), 产业估值: investment.add(months.mul(pi)).show(2),
    编制前提: staffSummary.join(' + '),
    月生产工资池: W.show(2), 加权M: x.add(1).show(4), 加权K: K.show(4),
    固定投资: investment.show(2), 月折旧: dep.show(2), 经营毛份额: H.show(2),
    资本基础月回报: piCap.show(2),
    剧情优势百分数: storyAdvPct.show(), 产业链协同百分数: chainAdvPct.show(), 产业优势总计: totalAdvPct.show() + '%',
    全资自管年化: selfAnnualPct, 托管产权年化: ownerAnnualPct,
    可分经营净额: pi.show(2), 管理人报酬: manager.show(2), 老板产权净收益: owner.show(2),
    本人生产工资: ownerW.show(2), 全资老板月所得: owner.add(d.ownerManages ? manager : 0).add(ownerW).show(2)
  };
}

function options(s) {
  if (s === undefined || s === null || s === '') return {};
  const obj = typeof s === 'string' ? JSON.parse(s) : s;
  check(obj && typeof obj === 'object' && !Array.isArray(obj), 'details 须为对象');
  return obj;
}

function special(a, n, d, reg, lenient) {
  if (n === '产业月结') return business(a, d, reg);
  const plain = (P, unit, extra = {}, opts = {}) => quoteValue(num(P), a, { lenient, unit, detail: extra, ...opts });
  const tier = (def = 'T1') => gradeIndex(a.tier || (lenient ? def : ''));
  const rank = (i = 0) => rankIndex(a.skill || (lenient ? (i === 4 ? '均线' : '中坚') : ''));
  const rankLabel = (i = 0) => a.skill || (i === 4 ? '均线' : '中坚');

  switch (n) {
    case '组合工序': {
      check(Array.isArray(d.lines) && d.lines.length >= 1 && d.lines.length <= 40, '请填1～40道工序');
      let total = ZERO, totalFull = ZERO, totalLabor = ZERO;
      const breakdown = [], stepTags = [];
      for (const [idx, row] of d.lines.entries()) {
        const p = profiles.get(resolve(row.category)); check(p, '第' + (idx + 1) + '道工序未映射到工艺类目');
        const v = work({ ...row, category: p.name, regionPct: 0 }, p, options(row.details), { rPct: ZERO, q: num(1), tag: {} }, lenient);
        if (!v[exactBase]) return { 序号: idx + 1, ...v };
        total = total.add(v[exactBase]);
        totalFull = totalFull.add(v[exactFullBase] ?? v[exactBase]);
        totalLabor = totalLabor.add(v[exactLaborBase] ?? v[exactBase]);
        breakdown.push({ 工序: p.name, 人时: v.单位标准人时, 单件当地分项: v[exactBase].mul(reg.q).show(2) });
        stepTags.push(`${v.层级}${p.name}${v.单位标准人时}`);
      }
      let sPct = num(a.scenePct ?? 0), hPct = num(a.oralPct ?? 0);
      if (lenient) { sPct = clampNum(sPct, -50, 50); hPct = clampNum(hPct, -50, 50); }
      const neg = num(1).add(sPct.add(hPct).div(100));
      const qty = positive(a.quantity ?? 1, '数量');
      const fullLocalBase = totalFull.mul(reg.q);
      const laborLocalBase = totalLabor.mul(reg.q);
      const fullNegUnit = fullLocalBase.mul(neg);
      const laborNegUnit = laborLocalBase.mul(neg);
      const matMode = total.cmp(totalLabor) === 0 && totalFull.cmp(totalLabor) > 0 ? '客供全料' : (total.cmp(totalFull) < 0 ? '部分客供料' : '店供全料');
      return plain(total, '成品', {
        工序: breakdown,
        工序摘要: stepTags.join(' + '),
        双轨材料可比: totalFull.cmp(totalLabor) > 0,
        材料归属假设: matMode,
        店供全料基准单价: fullLocalBase.show(2),
        店供全料成交单价: fullNegUnit.show(2),
        店供全料整单报价: qty.mul(fullNegUnit).floor(),
        客供全料基准单价: laborLocalBase.show(2),
        客供全料成交单价: laborNegUnit.show(2),
        客供全料整单报价: qty.mul(laborNegUnit).floor()
      });
    }
    case '未定价': return { 状态: '未定价', 品目: a.item || '特殊物品', 依据: a.basis || '唯一品或缺乏可靠可比基准，依剧情议定' };
    case '公会注册': return plain(100, '人', { 专项前提: '冒险者公会初次注册全国统一定价' }, { fixed: true, ignoreRegion: true });
    case '协会学费': case '雾晶学费': case '空间装备': case '魔宠坐骑': {
      const defT = n === '空间装备' ? 'T3' : 'T1';
      const ti = tier(defT);
      const spans = {
        '协会学费': [[3000, 8000], [20000, 50000], [150000, 400000]],
        '雾晶学费': [[8000, 20000], [50000, 150000], [400000, 1200000]],
        '空间装备': [null, null, [200000, 600000], [5000000, 20000000], [100000000, 500000000]],
        '魔宠坐骑': [[5000, 20000], [50000, 200000], [200000, 400000], [1200000, 3000000]]
      };
      const r = spans[n][ti]; check(r, '该层级无通用规格');
      return plain(num(r[0]).add(r[1]).div(2), n.includes('学费') ? '人·学年' : n === '空间装备' ? '件' : '只', { 层级: TIERS[ti], 大陆基准规格带: r });
    }
    case '即学技能书': {
      const i = tier('T1');
      if (i === 5) return { 品目: a.item || '神话技能书', 类目: n, ...reg.tag, 神话估值起点: num('1500000000').mul(reg.q).show(2) };
      const isRar = own(d, 'rarity') && i === 4 && lenient && !a.skill;
      const rk = isRar ? 2 : rank(i);
      const skStr = isRar ? '拔尖' : rankLabel(i);
      const base = num(wages[i][2][rk]).mul(250).mul([1, 1.5, 3, 8, 20][i]);
      if (own(d, 'rarity') && i === 4 && rk === 2) {
        const r = lenient ? clampNum(d.rarity, 1, 10) : num(d.rarity);
        check(r.cmp(1) >= 0 && r.cmp(10) <= 0, 'rarity 限 1～10');
        return plain(base.mul(r), '册', { 层级: TIERS[i], 熟练度: skStr, 名作稀缺倍率: r.show() }, { noPct: r.cmp(1) > 0 });
      }
      return plain(base, '册', { 层级: TIERS[i], 熟练度: skStr });
    }
    case '稀缺估值': {
      const i = tier('T5'), p = positive(d.standard, 'T5 拔尖品基准'); check(i >= 4, '限 T5/T6');
      if (i === 5) return { 品目: a.item || '神话造物', 类目: n, ...reg.tag, 神话估值起点: p.mul(reg.q).mul(10).show(2) };
      const r = lenient ? clampNum(d.rarity ?? 1, 1, 10) : num(d.rarity ?? 1);
      check(r.cmp(1) >= 0 && r.cmp(10) <= 0, 'rarity 限 1～10');
      return plain(p.mul(r), '件', { 层级: TIERS[i], 名作稀缺倍率: r.show() }, { noPct: r.cmp(1) > 0 });
    }
    case '黑灰产估值': {
      const p = positive(d.base, '常规基准单价');
      const f = lenient ? clampNum(d.factor ?? 1, '0.1', 10) : num(d.factor ?? 1);
      check(f.cmp('0.1') >= 0 && f.cmp(10) <= 0, '黑灰产 factor 限 0.1～10');
      if (!lenient && (f.cmp('0.5') < 0 || f.cmp('1.5') > 0)) check(a.basis?.trim(), '请填 basis 说明黑产倍率依据');
      return plain(p.mul(f), '件', { 常规基准单价: p.mul(reg.q).show(2), 黑灰产倍率: f.show() }, { noPct: true });
    }
    case '地下悬赏': {
      const i = tier('T1');
      if (i >= 4) return { 状态: '未定价', 品目: a.item || '高阶目标行动', 层级: a.tier, 依据: 'T5（传说）及以上目标超越金钱买凶范畴，须以领地、爵位或战略资源交换' };
      const kind = ['暗杀', '绑架', '情报'].includes(d.kind) ? d.kind : '暗杀';
      const center = num((kind === '情报' ? [1500, 15000, 150000, 3500000] : [10000, 90000, 1000000, 25000000])[i]);
      const defFactor = kind === '绑架' ? num(2) : num(1);
      const rawF = own(d, 'factor') ? d.factor : defFactor;
      const f = lenient ? clampNum(rawF, '0.1', 10) : num(rawF);
      check(f.cmp('0.1') >= 0 && f.cmp(10) <= 0, 'factor 限 0.1～10');
      return plain(center.mul(f), '单', { 悬赏类型: kind, 目标层级: TIERS[i], 当地中心基准: center.mul(reg.q).show(2), 风险倍率: f.show() }, { noPct: true });
    }
    case '材料登记': {
      const i = tier('T4'); if (i < 3) return plain(0, '份', { 专项前提: 'T3及以下魔材免收补办登记费' }, { fixed: true });
      const pct = lenient ? clampNum(d.ratePct ?? 20, 10, 30) : num(d.ratePct ?? 20);
      check(pct.cmp(10) >= 0 && pct.cmp(30) <= 0, '登记率为10～30%');
      return plain(nonneg(d.value, '材料价值').mul(pct).div(100), '份', { 专项前提: `${TIERS[i]}魔材按料值${pct.show()}%补办徽记` }, { fixed: true });
    }
    case '成员拓印': return plain(d.free ? 0 : nonneg(d.value, '对应成品基准').div(100), '份', { 专项前提: d.free ? '使用公会成员免费拓印名额' : '按对应成品基准1%计拓印费' }, { fixed: true });
    case '岗位工资': case '契约赎身': {
      const i = tier('T1'); const jobName = ['体力', '工匠', '魔炼', '冒险', '驻守'].includes(d.job) ? d.job : '体力';
      const rk = rank(i), skStr = rankLabel(i);
      const w = wage(jobName, i, rk, d.paidHours);
      if (n === '岗位工资') return { 品目: a.item || (TIERS[i] + jobName + '月薪'), 类目: n, 层级: TIERS[i], 熟练度: skStr, 岗位: jobName, ...reg.tag, 月生产工资: w.mul(reg.q).show(2) };
      check(i < 3, 'T4以上无常规买断价');
      const wLocal = w.mul(reg.q);
      const legalBase = w.mul([36, 50.4, 64.8][i]);
      const illegalBase = legalBase.mul(50);
      let sPct = num(a.scenePct ?? 0), hPct = num(a.oralPct ?? 0);
      if (lenient) { sPct = clampNum(sPct, -50, 50); hPct = clampNum(hPct, -50, 50); }
      const neg = num(1).add(sPct.add(hPct).div(100));
      const qty = positive(a.quantity ?? 1, '数量');
      const extra = {
        层级: TIERS[i], 熟练度: skStr, 岗位: jobName,
        市场渠道假设: d.illegal ? '非法异族黑市（50倍风险溢价）' : '许可契约市场',
        许可市场整单备查: qty.mul(legalBase.mul(reg.q).mul(neg)).floor(),
        非法黑市整单备查: qty.mul(illegalBase.mul(reg.q).mul(neg)).floor(),
        常规生产月净产出: wLocal.mul(.1).show(2),
        ...(d.illegal ? { 异族猎奇灰产月净产出: wLocal.mul(.5).show(2) } : {})
      };
      return plain(d.illegal ? illegalBase : legalBase, '人', extra);
    }
    case '台位短租': {
      let s = num(a.scenePct ?? 0), h = num(a.oralPct ?? 0);
      if (lenient && s.add(h).cmp(0) > 0) { s = ZERO; h = ZERO; }
      check(s.add(h).cmp(0) <= 0, '设备日租合计调幅不可高于 0.2%／日上限');
      const eqVal = positive(d.value ?? 36000, '设备原值');
      return plain(eqVal.mul(.002), '日', { 专项前提: `按设备原值 ${eqVal.show()} 的 0.2%/日计短租上限` });
    }
    case '设备购置': {
      const p = profiles.get(resolve(d.industry) || '金属锻造'); check(p, '请填工艺类目 industry');
      const i = tier('T1'), cap = positive(d.capacity ?? 1, '配套工位数');
      if (i === 5) {
        const c5 = coefficients(p, 4, 2);
        const base5 = c5.w.mul(c5.job === '冒险' ? 105 : 250).mul(12).mul(c5.K).mul(cap).mul(reg.q);
        return { 品目: a.item || '神话工坊设备', 类目: n, ...reg.tag, T5拔尖同规格基准: base5.show(2), 神话估值起点: base5.mul(10).show(2) };
      }
      const isRar = own(d, 'rarity') && i === 4 && lenient && !a.skill;
      const rk = isRar ? 2 : rank(i);
      const skStr = isRar ? '拔尖' : rankLabel(i);
      const c = coefficients(p, i, rk);
      const base = c.w.mul(c.job === '冒险' ? 105 : 250).mul(12).mul(c.K).mul(cap);
      const specNote = { 层级: TIERS[i], 熟练度: skStr, 专项前提: `${p.name}配套·${cap.show()}工位` };
      if (own(d, 'rarity') && i === 4 && rk === 2) {
        const r = lenient ? clampNum(d.rarity, 1, 10) : num(d.rarity);
        return plain(base.mul(r), '套', { ...specNote, 名作稀缺倍率: r.show() }, { noPct: r.cmp(1) > 0 });
      }
      return plain(base, '套', specNote);
    }
    case '公会委托': {
      const i = tier('T1'); check(i < 5, 'T6 无普通委托基准');
      const r = [[[2, 6], [10, 25]], [20, 50], [60, 120], [180, 280], [500, 1200]][i];
      const autoH = a.hours == null;
      if (autoH && !lenient) return { 状态: '需填写工时', 参考人时: r };
      const hours = autoH ? (i === 0 ? num('17.5') : num(r[0]).add(r[1]).div(2)) : positive(a.hours, '有效工时');
      const count = integer(a.quantity ?? 1, '执行人数');
      const rk = rank(i), skStr = rankLabel(i);
      const l = num(wages[i][3][rk]).mul(hours), board = l.mul(1.2), emp = l.mul(num(markets['撮合'][i]).add(.2)).mul(G);
      let s = num(a.scenePct ?? 0), h = num(a.oralPct ?? 0);
      if (lenient) { s = clampNum(s, -50, 50); h = clampNum(h, -50, 50); }
      const neg = num(1).add(s.add(h).div(100));
      const lLoc = l.mul(reg.q), boardLoc = board.mul(reg.q), empLoc = emp.mul(reg.q);
      return plain(board, '人份', {
        层级: TIERS[i], 熟练度: skStr,
        委托工时假设: hours.show() + 'h' + (autoH ? '（默认中点）' : ''),
        本人基准净计薪: lLoc.show(2), 本人实结净计薪: lLoc.mul(neg).show(2),
        整队基准榜示: boardLoc.mul(count).show(2), 整队实结榜示: boardLoc.mul(count).mul(neg).floor(),
        委托方实付总额: empLoc.mul(count).mul(neg).floor()
      });
    }
    case '地皮': return realEstate(a, d, true, reg, lenient);
    case '房产': return realEstate(a, d, false, reg, lenient);
    case '停业实账': {
      let v = nonneg(d.sales ?? 0, '销售额');
      for (const k of ['wages', 'materials', 'depreciation', 'channel']) v = v.sub(nonneg(d[k] ?? 0, k));
      return { 品目: a.item || '停业实账', 类目: n, ...reg.tag, 月经营净额: v.mul(reg.q).show(2) };
    }
    default: throw new Error('未知专项');
  }
}

function runSingle(a, lenient = false) {
  check(a && typeof a === 'object' && !Array.isArray(a), '请填写核算项对象');
  const n = resolve(a.category || a.item);
  check(n, '无法识别类目：' + String(a.category || a.item || ''));
  const reg = regionInfo(a, lenient), d = options(a.details), args = { ...a, category: n };
  const out = profiles.has(n) ? work(args, profiles.get(n), d, reg, lenient) : special(args, n, d, reg, lenient);
  return { 状态: '试算', ...out };
}
function safeRun(a, lenient = false) {
  try { return runSingle(a, lenient); }
  catch (e) { return { 状态: '待补充', 品目: a?.item || a?.category || '未知项', 原因: e.message || String(e) }; }
}

// ==================== 经营业态目录（产业账本白话业态，彻底解耦单品计价名） ====================

const INDUSTRY_CATALOG = [
  // 生产制造类
  { id: '金属锻造', group: '生产制造', label: '铁匠铺 / 金工锻造坊', nature: '制造 + 维修', defaultJob: '工匠', desc: '武器、护甲、五金件、金属首饰加工与维修。' },
  { id: '普通手工', group: '生产制造', label: '裁缝 / 木工 / 皮具与车马制造坊', nature: '手工制造', defaultJob: '工匠', desc: '成衣礼服、皮布甲、木器家具、普通马车与木船造作、精细料理铺。' },
  { id: '魔炼附魔', group: '生产制造', label: '魔导炼金 / 药剂与附魔工坊', nature: '制造 + 直营', defaultJob: '魔炼', desc: '药水、炼金道具、附魔装备与魔导器的制作与门店直营。' },
  { id: '大型魔导载具', group: '生产制造', label: '大型魔导载具 / 浮空艇制造厂', nature: '重工制造（非运营）', defaultJob: '工匠/魔炼', desc: '建造浮空艇、大型魔导车等重型载具；仅经营航线请选下方「浮空航运公司」。' },
  { id: '砖木精筑', group: '生产制造', label: '建筑工程队', nature: '施工建造', defaultJob: '工匠', desc: '承接民宅与砖木精筑施工；若做高阶附魔建筑，可在下方把核心岗位改为魔炼。' },
  // 武装安保与采集类
  { id: '佣兵安保', group: '武装安保与采集', label: '佣兵团 / 安保公司 / 护卫军团', nature: '武装承包 / 驻守', defaultJob: '冒险', desc: '雇佣兵团、商队护卫、私人安保与驻防编制（含团部驻地与武备后勤；下方可混配工匠/魔炼支援）。' },
  { id: '野外魔材', group: '武装安保与采集', label: '野外采药队 / 魔材狩猎团', nature: '野外采集', defaultJob: '冒险', desc: '轻装外出采掘魔材、魔兽材料与野外药草的常驻采集队伍。' },
  { id: '常规农矿木草', group: '武装安保与采集', label: '农庄 / 矿场 / 伐木场 / 邮政站', nature: '基础民生（T1～T3）', defaultJob: '体力', desc: '农耕种植、常规采矿、伐木营地或平信驿站等民生轻资产产业。' },
  // 商贸流通与餐饮住宿类
  { id: '固定撮合厅馆', group: '商贸流通与食宿', label: '商行 / 货栈 / 交易行 / 拍卖撮合馆', nature: '纯贸易 / 抽佣中介', defaultJob: '体力', desc: '倒买倒卖、寄售拍卖、情报与任务撮合抽佣；不搞生产制造。' },
  { id: '餐饮加工', group: '商贸流通与食宿', label: '酒馆 / 餐馆 / 烘培与冶炼磨坊', nature: '餐饮 / 初加工', defaultJob: '体力', desc: '酒馆餐厅、高档酒楼、营地配餐或矿石初冶磨坊（高阶大厨/冶炼师可在下方改选工匠）。' },
  { id: '客房', group: '商贸流通与食宿', label: '旅馆 / 客栈 / 旅宿', nature: '住宿服务', defaultJob: '体力', desc: '旅店、客栈、舒适与豪华套房经营（高阶管家可在下方改选工匠/魔炼）。' },
  // 客货运交通运营类
  { id: '车马内河', group: '客货运交通运营', label: '车马行 / 内河航运队', nature: '陆路/内河客货运（非造车）', defaultJob: '工匠', desc: '经营城际马车客货运、内河渡船运输线；造车/造船请选上方制造坊。' },
  { id: '列车远洋客运', group: '客货运交通运营', label: '远洋航运 / 魔导列车运营', nature: '干线客货运', defaultJob: '工匠', desc: '经营跨海远洋商船队或城际魔导列车客货干线。' },
  { id: '浮空承运', group: '客货运交通运营', label: '浮空航运公司', nature: '航空客货运（非造船）', defaultJob: '魔炼', desc: '经营浮空艇客运与货运航线；建造浮空艇请选上方「浮空艇制造厂」。' },
  // 专业服务与特许经营类
  { id: '专业诊疗', group: '专业服务与特许', label: '诊所 / 治疗院', nature: '医疗服务', defaultJob: '魔炼', desc: '医馆、魔法治疗院、解咒与重伤救治事务所。' },
  { id: '技能练习书', group: '专业服务与特许', label: '书局 / 出版社 / 图纸工坊', nature: '知识出版', defaultJob: '魔炼', desc: '书店、杂书、技能练习书、加值书与各类图纸印制发售。' },
  { id: '欢场服务', group: '专业服务与特许', label: '风月场所 / 特许娱乐厅', nature: '特许服务', defaultJob: '工匠', desc: '特许欢场、高档风月酒廊等娱乐经营。' }
];

const INDUSTRY_BY_ID = new Map(INDUSTRY_CATALOG.map(x => [x.id, x]));
const LEGACY_INDUSTRY_ALIAS = {
  '标准剑': '金属锻造', '金属护具': '金属锻造', '重型全身护甲': '金属锻造', '饰品坯': '金属锻造', '嵌石首饰': '金属锻造', '金属维修': '金属锻造',
  '粗布衣': '普通手工', '皮布护甲': '普通手工', '增益料理': '普通手工', '成衣礼服': '普通手工',
  '现成器具附魔': '魔炼附魔', '通用专利工艺': '魔炼附魔', '标准药剂': '魔炼附魔', '炼金道具': '魔炼附魔', '通信终端': '魔炼附魔',
  '粗粮': '常规农矿木草', '集采粗粮': '常规农矿木草', '民生轻作': '常规农矿木草', '平信': '常规农矿木草',
  '营地配餐': '餐饮加工', '原矿初冶': '餐饮加工',
  '通铺': '客房',
  '杂书': '技能练习书', '生产加值书': '技能练习书', '装备药剂图纸': '技能练习书', '载具建筑图纸': '技能练习书',
  '简屋施工': '砖木精筑', '附魔建筑': '砖木精筑'
};

function canonicalIndustryId(raw) {
  if (!raw) return '金属锻造';
  if (INDUSTRY_BY_ID.has(raw)) return raw;
  if (own(LEGACY_INDUSTRY_ALIAS, raw)) return LEGACY_INDUSTRY_ALIAS[raw];
  return profiles.has(raw) ? raw : '金属锻造';
}

function industryMeta(raw) {
  const id = canonicalIndustryId(raw);
  return INDUSTRY_BY_ID.get(id) || { id, group: '其他', label: id, nature: '自定义行业', defaultJob: '随产业', desc: '' };
}

// ==================== 文本清洗、地域物价与多义路由扫描引擎（v2.0.3） ====================

function msgText(m) {
  if (!m) return '';
  if (typeof m === 'string') return m;
  if (typeof m.mes === 'string') return m.mes;
  if (typeof m.content === 'string') return m.content;
  if (Array.isArray(m.content)) {
    return m.content.map(p => (typeof p === 'string' ? p : (typeof p?.text === 'string' ? p.text : ''))).join('\n');
  }
  return '';
}

function stripNoise(text) {
  if (!text) return '';
  return String(text)
    .replace(/<recorder_thinking>[\s\S]*?<\/recorder_thinking>/gi, '')
    .replace(/<thinking>[\s\S]*?<\/thinking>/gi, '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<style>[\s\S]*?<\/style>/gi, '')
    .replace(/<status_current_variables>[\s\S]*?<\/status_current_variables>/gi, '')
    .replace(/<action_info>[\s\S]*?<\/action_info>/gi, '')
    .replace(/<runtime_geo>[\s\S]*?<\/runtime_geo>/gi, '')
    .replace(/<\/?(?:span|div|section|article|header|footer|aside|p|br|hr|b|i|em|strong|font|recorder_output|recorder_body|gametxt|scene_info)\b[^>]*>/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractLocationFallback(rawLoc, rawBody) {
  const loc = Array.isArray(rawLoc) ? rawLoc.filter(Boolean).join(' / ') : String(rawLoc || '').trim();
  if (loc) return loc;
  if (!rawBody) return '';
  const mTp = String(rawBody).match(/<tp>[\s\S]*?@\s*([^|\n<]+)/i);
  return mTp ? mTp[1].trim() : '';
}

// 绑定当前地名的世界书动态物价扫描：多城并列时仅匹配当前所在城，绝不盲抓首条导致串城
function extractActiveLocTokens(loc) {
  const s = String(loc || '').trim();
  if (!s) return [];
  const segments = s.split(/(?:->|→|⇒|至|到|\/|\||—|·|-)/).map(x => x.trim()).filter(Boolean);
  const lastSeg = segments.at(-1) || s;
  const tokens = new Set();
  const fanAlias = /梵尼亚|天空圣域|水岚区|云钟区|霄霞区/;
  if (fanAlias.test(lastSeg)) tokens.add('梵尼亚');
  if (/瓦伦蒂亚/.test(lastSeg)) tokens.add('瓦伦蒂亚');
  for (const m of lastSeg.matchAll(/[\u4e00-\u9fa5]{2,8}/g)) {
    const w = m[0].replace(/(?:城|市|镇|村|区|港|郡|领|坊|店|铺|馆|行)$/, '');
    if (w.length >= 2) tokens.add(w);
    tokens.add(m[0]);
  }
  // 若路径末段是具体店铺名（如 瓦伦蒂亚-铜锚铁艺坊），也纳入倒数第二段城名
  if (segments.length >= 2) {
    const prevSeg = segments[segments.length - 2];
    if (fanAlias.test(prevSeg) && !/瓦伦蒂亚/.test(lastSeg)) tokens.add('梵尼亚');
    if (/瓦伦蒂亚/.test(prevSeg) && !fanAlias.test(lastSeg)) tokens.add('瓦伦蒂亚');
    for (const m of prevSeg.matchAll(/[\u4e00-\u9fa5]{2,6}(?=城|市|镇|港|领|$)/g)) {
      if (m[0].length >= 2) tokens.add(m[0]);
    }
  }
  return [...tokens].sort((a, b) => b.length - a.length);
}

function localMarket(loc, messages = []) {
  const s = String(loc || '');
  const activeTokens = extractActiveLocTokens(s);
  if (Array.isArray(messages) && messages.length) {
    const sysText = messages.filter(m => m?.role === 'system').map(msgText).join('\n');
    const clauses = sysText.split(/[，,。；;\n]+/).map(x => x.trim()).filter(Boolean);
    const priceRules = [];
    for (const c of clauses) {
      const mPrice = c.match(/物价(提高|降低)\s*(\d+(?:\.\d+)?)\s*%/);
      if (!mPrice) continue;
      const pct = (mPrice[1] === '降低' ? -1 : 1) * Number(mPrice[2]);
      if (Number.isFinite(pct) && pct >= -80 && pct <= 200) {
        priceRules.push({ clause: c, pct });
      }
    }
    if (priceRules.length) {
      // 1) 优先匹配明确包含当前地名的物价声明（防止多城条目串价）
      if (activeTokens.length) {
        for (const tok of activeTokens) {
          const hit = priceRules.find(r => r.clause.includes(tok));
          if (hit) {
            return {
              pct: hit.pct,
              label: `世界书匹配「${tok}」${hit.pct > 0 ? '+' : ''}${hit.pct}%`,
              source: 'worldbook-matched'
            };
          }
        }
      }
      // 2) 若全文仅有一条通用物价声明（且未冠以其他特定已知城名冲突），采纳之
      if (priceRules.length === 1) {
        const only = priceRules[0];
        const namesOtherCity = (/瓦伦蒂亚/.test(only.clause) && !activeTokens.includes('瓦伦蒂亚') && activeTokens.length > 0)
          || (/梵尼亚/.test(only.clause) && !activeTokens.includes('梵尼亚') && activeTokens.length > 0);
        if (!namesOtherCity) {
          return {
            pct: only.pct,
            label: `世界书当地物价 ${only.pct > 0 ? '+' : ''}${only.pct}%`,
            source: 'worldbook'
          };
        }
      }
    }
  }
  const fanRe = /梵尼亚|天空圣域|水岚区|云钟区|霄霞区/g;
  const valRe = /瓦伦蒂亚/g;
  let lastFan = -1, lastVal = -1, m;
  while ((m = fanRe.exec(s)) !== null) lastFan = m.index;
  while ((m = valRe.exec(s)) !== null) lastVal = m.index;
  if (lastFan >= 0 && lastFan >= lastVal) return { pct: 50, label: '梵尼亚 +50%（地点规则）', source: 'location' };
  if (lastVal >= 0) return { pct: 20, label: '瓦伦蒂亚 +20%（地点规则）', source: 'location' };
  return { pct: 0, label: '大陆基准 0%（无已确认地区加成）', source: 'default' };
}

const CALC_PRICE_RE = /(?:算价|计价|核价|核算.{0,16}(?:价|钱|费用|月薪|薪水|工钱|工资|报酬|房租|租金)|精算|试算|估价|估值|(?:计算|算一算|算算|算下|算一下|帮.{0,3}算|为.{0,6}算|算出|算清|算).{0,24}(?:价格|价钱|价款|总价|单价|报价|造价|售价|价值|多少钱|几枚|费用|成本|货款|月薪|薪水|工钱|工资|报酬|房租|宿费|租金|酬劳)|(?:调用|使用|用|启动|请).{0,9}(?:经济脚本|经济探针|经济模型|经济系统|试算器|报价工具).{0,10}(?:算|核|估|报价)|(?:给|报).{0,6}(?:准确|精确).{0,4}(?:价|数))/;
const DIRECT_PRICE_RE = /多少钱|值多少(?:钱)?|什么价|怎么卖|怎么收(?:钱|费)?|售价多少|价格(?:是)?多少|多少(?:枚|个)?(?:金币|银币|铜币|泰珂金|帝冕元|珍珠钞)|(?:几|[一二两三四五六七八九十百千万\d]+)枚.{0,6}(?:能|行吗|卖|成交|拿走|出手|出吗|转手|让吗|可以吗|成吗)|能.{0,8}(?:成交|拿走|出手)吗|(?:问|询|报)(?:个|一下)?.{0,10}价|报个数|开个价/;
const DECLINE_PRICE_RE = /(?:不用|不要|(?<!分|个|特|区|鉴)别(?!墅|人|处|的|致|样|离|扭|针)|无需|不必|不需要|跳过|先不|不想).{0,8}(?:算价|算一下|计算价格|核价|试算|精算|估价|估值|报价|问价|询价|计价|开价|算钱|探针|经济脚本|算价格)/;

function priceIntent(text) {
  let intent = '';
  for (const clause of text.split(/[，,。；;！!？?\n]/)) {
    if (DECLINE_PRICE_RE.test(clause)) intent = 'declined';
    else if (CALC_PRICE_RE.test(clause)) intent = 'explicit';
    else if (!intent && DIRECT_PRICE_RE.test(clause)) intent = 'question';
  }
  return intent;
}

function rankNames(tier) {
  return tier === 'T5' ? ['偏下', '均线', '拔尖'] : ['学徒', '中坚', '大师'];
}

function priceBand(lo, hi) {
  const left = lo.show(2), right = hi.show(2);
  return left === right ? left : left + '～' + right;
}

// 具备材料归属二义性的品类默认常驻双轨（包料 / 全客供纯工费）
function craftTable(p, s, trade) {
  const small = p.name === '金属锻造' && /铰链|合页|搭扣|黄铜扣|小五金|锁芯|挂锁|门锁|铜锁|铁锁|密码锁|铁钉|铆钉|螺丝|螺母|扣环|铁环|铜环|链条|鱼钩|镊子|锥子|剪刀|剃刀|餐刀|水果刀|裁纸刀|袖剑|飞刀|飞镖|苦无|手里剑|箭头|箭簇|箭矢|弩箭|马蹄铁|铃铛|徽章|纽扣|扣子|表壳|钥匙|撬锁器|开锁工具|万能钥匙|手铐|脚镣|指虎|铁蒺藜|捕兽夹|灯钩|门把手/.test(s);
  const resale = trade.resale && (p.dualMat || p.name === '野外魔材') && p.fixedRank == null;
  const factors = p.name === '野外魔材' && /紧俏/.test(s) ? [.8, .95] : [.6, .75];
  const dual = Boolean(p.dualMat && !resale);
  const mode = resale ? '商户回收' : dual ? '包料／全客供纯工费' : '当地单价';
  const fixed = p.fixedRank != null;
  const rows = [p.name + '（' + (small ? '小件0.3×，' : '') + '每' + p.unit + '，' + mode + '；' + (fixed ? '固定大师档' : '学徒｜中坚｜大师，T5 偏下｜均线｜拔尖') + '）'];
  for (let i = 0; i < 5; i++) {
    const tier = TIERS[i], span = p.hours?.[i] ?? p.fallbackHours?.[i];
    if (span == null) continue;
    const range = (Array.isArray(span) ? span : [span, span]).map(h => num(h).mul(small ? 0.3 : 1));
    const cells = [];
    for (const skill of fixed ? [rankNames(tier)[p.fixedRank]] : rankNames(tier)) {
      const q = range.map(hours => runSingle({ category: p.name, tier, skill, hours: hours.show(), regionPct: trade.market.pct, basis: '同类规格区间' }, true));
      const band = (symbol) => priceBand(q[0][symbol], q[1][symbol]);
      cells.push(
        resale
          ? priceBand(q[0][exactFullBase].mul(factors[0]), q[1][exactFullBase].mul(factors[1]))
          : dual
            ? band(exactFullBase) + '/' + band(exactLaborBase)
            : band(exactFullBase)
      );
    }
    rows.push(tier + ' ' + cells.join('｜'));
  }
  if (p.dualMat && !resale && !small) {
    rows.push(p.recipe
      ? '注：本类目含固定原料配方，定制工时变化仅按比例折算纯工费，原料费按实际用料计。'
      : '注：定制体量与标准件差异较大时，按实际工时与标准区间等比折算；小件五金约取 0.3×。');
  }
  if (p.name === '餐饮加工') {
    rows.push('注：普通散装淡麦酒、平价茶水等低价零星饮品优先沿用《大陆经济常识参考》标价；正式主菜、精肴与宴席按本表计。');
  }
  if (p.hours?.[4] != null || p.fallbackHours?.[4] != null) rows.push('T5名作另议；T6仅作剧情估值。');
  return rows.join('\n');
}

// 普通载具买断 & 日租包车：直接映射原版「普通手工 / 大型魔导载具」工时与「0.2%/日」短租公式，保持数量级严格对齐
function mappedVehicleBuy(kind, trade) {
  const pct = trade.market.pct;
  const resale = trade.resale;
  const isBoat = kind === 'boat';
  const title = isBoat
    ? `普通木船／帆船购置（映射普通手工工时，每艘，${resale ? '二手回收' : '包料／全客供纯工费'}；学徒｜中坚｜大师）`
    : `普通马车购置（映射普通手工工时，每架，${resale ? '二手回收' : '包料／全客供纯工费'}；学徒｜中坚｜大师；不含挽马）`;
  const specs = isBoat
    ? [['T1', [80, 180], '内河木船/驳船 80～180h'], ['T2', [120, 300], '近海/远洋木帆船 120～300h']]
    : [['T1', [40, 80], '民用双轮/四轮马车 40～80h'], ['T2', [40, 80], '精制铁骨/弹簧豪华马车 40～80h']];
  const rows = [title];
  for (const [tier, [hLo, hHi], note] of specs) {
    const cells = [];
    for (const skill of rankNames(tier)) {
      const qLo = runSingle({ category: '普通手工', tier, skill, hours: hLo, regionPct: pct, basis: note }, true);
      const qHi = runSingle({ category: '普通手工', tier, skill, hours: hHi, regionPct: pct, basis: note }, true);
      cells.push(
        resale
          ? priceBand(qLo[exactFullBase].mul(.6), qHi[exactFullBase].mul(.75))
          : priceBand(qLo[exactFullBase], qHi[exactFullBase]) + '/' + priceBand(qLo[exactLaborBase], qHi[exactLaborBase])
      );
    }
    rows.push(`${tier}（${note}） ${cells.join('｜')}`);
  }
  if (!isBoat) rows.push('注：拉车挽马另计（普通役马可参照 T1 魔宠坐骑低档或常识牲口价）；魔导动力车按大型魔导载具计。');
  else rows.push('注：魔导驱动舰船按「大型魔导载具」计价。');
  return rows.join('\n');
}

function mappedVehicleRent(kind, trade) {
  const pct = trade.market.pct;
  const q = regionInfo({ regionPct: pct }, true).q;
  const driverDayLo = num(wages[0][0][1]).mul(8).mul(q); // T1 体力中坚 8h 日薪
  const driverDayHi = num(wages[0][1][1]).mul(8).mul(q); // T1 工匠中坚 8h 日薪
  if (kind === 'carriage') {
    const c1Lo = runSingle({ category: '普通手工', tier: 'T1', skill: '中坚', hours: 40, regionPct: pct, basis: '马车折旧原值' }, true)[exactFullBase];
    const c1Hi = runSingle({ category: '普通手工', tier: 'T1', skill: '中坚', hours: 80, regionPct: pct, basis: '马车折旧原值' }, true)[exactFullBase];
    const c2Lo = runSingle({ category: '普通手工', tier: 'T2', skill: '中坚', hours: 40, regionPct: pct, basis: '精制马车原值' }, true)[exactFullBase];
    const c2Hi = runSingle({ category: '普通手工', tier: 'T2', skill: '中坚', hours: 80, regionPct: pct, basis: '精制马车原值' }, true)[exactFullBase];
    const r1Lo = c1Lo.mul(.002), r1Hi = c1Hi.mul(.002);
    const r2Lo = c2Lo.mul(.002), r2Hi = c2Hi.mul(.002);
    return [
      '马车包车／日租（按整车 0.2%/日短租上限计；长途客运另见车马内河每百公里票价）',
      `T1 民用马车：空车日租 ${priceBand(r1Lo, r1Hi)}/日；含车夫包车约 ${priceBand(r1Lo.add(driverDayLo), r1Hi.add(driverDayHi))}/日`,
      `T2 精制马车：空车日租 ${priceBand(r2Lo, r2Hi)}/日；含车夫包车约 ${priceBand(r2Lo.add(driverDayLo), r2Hi.add(driverDayHi))}/日（牲口草料与跨城空返另议）`
    ].join('\n');
  }
  if (kind === 'boat') {
    const b1Lo = runSingle({ category: '普通手工', tier: 'T1', skill: '中坚', hours: 80, regionPct: pct, basis: '木船原值' }, true)[exactFullBase];
    const b1Hi = runSingle({ category: '普通手工', tier: 'T1', skill: '中坚', hours: 180, regionPct: pct, basis: '木船原值' }, true)[exactFullBase];
    const b2Lo = runSingle({ category: '普通手工', tier: 'T2', skill: '中坚', hours: 120, regionPct: pct, basis: '帆船原值' }, true)[exactFullBase];
    const b2Hi = runSingle({ category: '普通手工', tier: 'T2', skill: '中坚', hours: 300, regionPct: pct, basis: '帆船原值' }, true)[exactFullBase];
    return [
      '船只包船／日租（按整船 0.2%/日短租上限计，不含船员日薪与港税）',
      `T1 内河木船：空船日租 ${priceBand(b1Lo.mul(.002), b1Hi.mul(.002))}/日（雇船夫约另加 ${priceBand(driverDayLo, driverDayHi)}/人·日）`,
      `T2 近海/远洋帆船：空船日租 ${priceBand(b2Lo.mul(.002), b2Hi.mul(.002))}/日（水手/船长按岗位日薪另计）`
    ].join('\n');
  }
  // airship / magical vehicle
  const a2Lo = runSingle({ category: '大型魔导载具', tier: 'T2', skill: '中坚', hours: 80, regionPct: pct, basis: '魔导载具原值' }, true)[exactFullBase];
  const a2Hi = runSingle({ category: '大型魔导载具', tier: 'T2', skill: '中坚', hours: 180, regionPct: pct, basis: '魔导载具原值' }, true)[exactFullBase];
  const a3Lo = runSingle({ category: '大型魔导载具', tier: 'T3', skill: '中坚', hours: 180, regionPct: pct, basis: '魔导载具原值' }, true)[exactFullBase];
  const a3Hi = runSingle({ category: '大型魔导载具', tier: 'T3', skill: '中坚', hours: 400, regionPct: pct, basis: '魔导载具原值' }, true)[exactFullBase];
  return [
    '浮空艇／魔导载具包艇日租（按载具原值 0.2%/日计，不含魔晶耗材与机组日薪）',
    `T2 级载具：空艇日租 ${priceBand(a2Lo.mul(.002), a2Hi.mul(.002))}/日`,
    `T3 级载具：空艇日租 ${priceBand(a3Lo.mul(.002), a3Hi.mul(.002))}/日`
  ].join('\n');
}

function buildConstructionSummary(pct) {
  const q = regionInfo({ regionPct: pct }, true).q;
  const items = Object.entries(buildRates).map(([k, v]) => `${k} ${num(v).mul(q).show(2)}/㎡`);
  return '房屋建筑施工基准（当地每平方米包料建安价，不含地皮）：' + items.join('｜') + '。';
}

function equipRentTable(pct) {
  const rows = ['工坊台位／设备短租（按对应 1 工位整套设备原值的 0.2%/日上限计，按中坚档）'];
  for (const [label, ind] of [['锻造炉/铁匠台', '金属锻造'], ['手工/木工台', '普通手工'], ['炼金/附魔台阵', '魔炼附魔'], ['灶炉厨房', '餐饮加工']]) {
    const segs = [];
    for (const tier of ['T1', 'T2', 'T3']) {
      const eq = safeRun({ category: '设备购置', tier, skill: '中坚', regionPct: pct, details: { industry: ind, capacity: 1 } }, true);
      if (eq[exactBase]) segs.push(`${tier} ${eq[exactBase].mul(.002).show(2)}/日`);
    }
    if (segs.length) rows.push(`${label}：${segs.join('｜')}`);
  }
  return rows.join('\n');
}

// === 词库配置区（v2.0.5 全类目补漏 + 量词单字 + 动作绑定受控词） ===
const LEXICON_CONFIG = {
  noiseBlacklist: new Set(["唯一","商铺","土地","委托","黑市","灰产","材料","东西","物品","道具","装备","武器","防具","货物","商品","宝物","宝贝","杂货","工具","配件","钱袋","钱包","早餐","午餐","晚餐","地图","笔记","服务员","女仆","伙计","店员","铺子","柜台","货架","书架"]),
  multiSenseDefaultCat: {
    "carriage": "车马内河",
    "boat": "列车远洋客运",
    "airship": "浮空承运",
    "building": "房产",
    "equipment": "设备购置",
    "skillbook": "技能练习书",
    "blueprint": "装备药剂图纸",
    "armor": "金属护具",
    "jewelry": "饰品坯",
    "bounty": "公会委托"
  },
  multiSenseExtra: {
    "carriage": "马车 四轮马车 双轮马车 车马内河 租车 包车 车票 篷车 敞篷马车 货运马车 贵族马车 驿车 轻便马车 马车厢 运货大车 骡车 牛车",
    "boat": "木船 帆船 商船 渡船 船只 船票 包船 租船 造船 内河客运 远洋客票 列车远洋客运 渔船 快船 驳船 货船 双桅船 三桅船 巡航船 画舫 独木舟 小艇 划艇 舢板 游船 客船 蒸汽船 帆船票",
    "airship": "浮空艇 飞艇 浮空载具 大型魔导载具 浮空客运 浮空艇客票 浮空承运 包艇 艇票 魔导飞艇 浮空船 浮空舰 魔导战舰 魔导车 魔导马车 魔导船 魔导艇 空艇 飞空艇 魔导装甲车",
    "building": "空房 空房间 房产 房子 房屋 宅子 独栋 公寓 铺面 店面 买房 租房 买铺 租铺 房租 店租 房价 租店 盖房 建房 砖木房 简屋 精筑住宅 旅店 客栈 旅馆 客房 单间 舒适套房 豪华套房 别墅 庄园 豪宅 民宅 木屋 石屋 小院 临街铺 临街商铺 门面房 仓库 货仓 酒窖 地窖 阁楼 塔楼 城堡 堡垒 农舍 茅屋 铁匠铺面 酒馆门面 套间 大床房 标间 雅间 驿站 宿房 门面",
    "equipment": "台位短租 借炉 工位短租 锻造炉 熔炉 炼金台 附魔台 工位 台位 设备购置 锻造设备 买设备 设备 铁砧 风箱 淬火槽 炼丹炉 炼金炉 蒸馏器 魔药釜 坩埚 附魔阵台 附魔刻台 符文刻台 织布机 缝纫台 木工台 刨台 烤炉 灶台 石磨 磨盘 酿酒桶 酿造桶 印刷机 冲压机 机床",
    "skillbook": "技能书 魔法书 法术书",
    "blueprint": "图纸 蓝图 设计图 配方 药方",
    "armor": "护甲 盔甲",
    "jewelry": "首饰 戒指 项链 手镯 耳环 吊坠 胸针",
    "bounty": "悬赏"
  },
  extraNames: {
    "标准剑": "短剑 钢剑 骑士剑 打剑 买剑 卖剑 重剑 大剑 双手剑 阔剑 细剑 刺剑 佩剑 仪仗剑 礼仪剑 圣剑 精灵剑 矮人剑 秘银剑 精钢剑 黑铁剑 军刀 弯刀 马刀 曲刀 长刀 太刀 砍刀 斩马刀 阔刀 战斧 双手斧 巨斧 长柄斧 战锤 重锤 链枷 晨星锤 钉头锤 战镐 鹤嘴锄 长枪 长矛 骑枪 骑士枪 标枪 投矛 长戟 战戟 陌刀 偃月刀 三叉戟 蛇矛 钩镰枪 金属长棍 铁棍 狼牙棒 铁锏 鞭剑 大刀 斧头 斧子 长矛枪",
    "金属锻造": "铰链 合页 搭扣 铁钳 黄铜扣 小刀 匕首 短刀 猎刀 剥皮刀 军刺 格斗刃 爪刃 指虎 拳刃 臂刃 手斧 投斧 飞斧 飞刀 飞镖 苦无 手里剑 袖剑 暗器 铁蒺藜 箭头 箭簇 箭矢 弩箭 钢箭 破甲箭 银箭 弹丸 铅弹 铁弹 挂锁 门锁 铜锁 铁锁 锁芯 密码锁 万能钥匙 撬锁器 开锁工具 配钥匙 手铐 脚镣 铁链 链条 铁环 铜环 铁钉 铆钉 螺丝 螺母 弹簧 齿轮 轴承 铁锤 钉锤 铁锯 钢锯 锉刀 凿子 刨刃 铁铲 铁锹 锄头 镰刀 铁耙 鱼钩 鱼叉 捕兽夹 兽夹 马蹄铁 马镫 马嚼子 剪刀 裁缝剪 剃刀 镊子 锥子 钻头 铁锅 铜锅 煎锅 汤锅 铁壶 铜壶 烛台 铜灯 油灯 提灯 餐刀 铁叉 铁勺 铜盆 铁桶 铜镜 金属徽章 金属牌 门把手 门环 铜铃 望远镜筒 表壳 金属盒 铁箱 保险箱 钱箱 锤子 铁斧 钥匙 铜钥匙 铁钥匙",
    "金属维修": "修甲 修剑 维修 修护 修补 磨剑 磨刀 开刃 抛光 除锈 补甲 修盾 补锁 修表 修车 补船 修缮 翻新 打磨 淬火回火 换弦 换柄 重铸 改尺寸 校直 上油保养",
    "金属护具": "护手 护腕 胸甲 护肩 头盔 铠甲 铁甲 钢甲 锁子甲 锁甲 鳞甲 半身甲 轻板甲 链甲 护颈 护喉 护肘 护膝 护胫 胫甲 战裙 金属腰带 金属护靴 铁靴 面甲 战盔 骑士盔 兜鍪 铁手套 钢手套 圆盾 铁盾 钢盾 骑士盾 鸢盾 塔盾 大盾 小圆盾 臂盾 手盾 金属盾 盾牌 战盾",
    "重型全身护甲": "全身板甲 全身重甲 骑士板甲 哥特板甲 秘银板甲 精钢板甲 圣骑士铠甲 帝国重甲 禁卫板甲 全身铠甲 具装铠甲 战马重甲 马铠",
    "皮布护甲": "硬皮甲 软皮甲 软甲 轻甲 镶钉皮甲 游侠皮甲 猎人皮甲 盗贼皮甲 刺客皮甲 魔兽皮甲 龙皮甲 地龙皮甲 狮鹫皮甲 狼皮甲 熊皮甲 鳞皮甲 皮护腕 皮护手 皮护腿 皮护膝 皮战靴 皮帽 皮盾 镶铁皮盾 魔纹法袍 战斗法袍 战斗袍 附魔斗篷 防护斗篷 隐匿斗篷 游侠斗篷 织法披风 圣职战袍 教团布甲 武装布甲 武装罩袍 衬甲 棉甲 锁衬衣 战靴 战斗靴",
    "普通手工": "长弓 短弓 猎弓 反曲弓 复合弓 精灵弓 硬木弓 轻弩 重弩 手弩 连弩 十字弩 弹弓 吹箭筒 箭袋 箭筒 剑鞘 刀鞘 枪套 武器架 盔甲架 木盾 橡木盾 塔木盾 练习木剑 木枪 木棍 法杖坯 木杖坯 木桌 餐桌 书桌 椅子 凳子 扶手椅 长椅 木床 双人床 衣柜 书柜 木箱 行李箱 宝箱 储物箱 木桶 橡木桶 屏风 雕花木门 实木门 棺材 婴儿床 摇篮 梯子 独轮车 板车 手推车 马鞍 鞍具 缰绳 马具 驮鞍 背包 行囊 登山包 邮差包 皮包 皮箱 手提箱 腰包 皮钱袋 绣花钱包 水袋 皮水壶 皮带 腰带 枪带 剑带 帐篷 睡袋 吊床 麻绳 粗绳 攀岩绳 渔网 麻袋 帆布 油布 鲁特琴 竖琴 提琴 小提琴 长笛 笛子 哨子 号角 战鼓 手鼓 风笛 吉他 木琴 棋盘 国际象棋 扑克牌 骰子 玩具木马 玩偶 折扇 雨伞 油纸伞 阳伞 扫帚 拖把 刷子 木梳 烟斗 望远镜盒 琴盒 画框 相框 木雕 石雕 陶罐 瓷瓶 陶瓷餐具 玻璃杯 琉璃杯 水晶杯 弓箭 木弓 弩箭袋",
    "标准药剂": "药剂 配药 治疗药水 恢复药水 生命药水 红药水 魔力药水 蓝药水 回蓝药水 精力药水 体力药水 耐力药水 活力药水 强效治疗药水 浓缩药剂 急救药水 再生药剂 解毒药水 解毒剂 万能解毒剂 解麻痹药剂 解石化药剂 驱散药水 净化药水 圣水 祝福圣水 火焰抗性药水 冰霜抗性药水 毒素抗性药水 雷电抗性药水 暗影抗性药水 抗魔药剂 力量药水 敏捷药水 隐身药水 隐形药水 疾风药水 轻身药水 漂浮药水 水下呼吸药水 夜视药水 猫眼药水 鹰眼药水 魅惑药水 吐真剂 催眠药水 昏睡药剂 麻痹毒药 致命毒药 剧毒药水 淬毒药膏 腐蚀药剂 强酸药水 止血药膏 止血散 金创药 疗伤药膏 愈合软膏 清醒药剂 提神药水 驱寒药剂 避暑药剂 驱虫药水 消臭剂 香水 魔药 灵药 合剂 药膏 药丸 丹药 毒药 毒液 药粉 散剂",
    "炼金道具": "护镜匣 炼金匣 炼金装置 炼金炸弹 炼金手雷 火焰弹 燃烧瓶 炼金火油 猛火油 冰霜弹 雷鸣弹 闪光弹 烟雾弹 炼金烟雾弹 毒气弹 催泪弹 强酸瓶 炼金酸液 炼金粘合剂 炼金胶水 炼金溶剂 炼金火药 魔导火药 魔能弹药 附魔子弹 炼金信号弹 照明弹 魔法卷轴 法术卷轴 攻击卷轴 防护卷轴 治疗卷轴 传送卷轴 回城卷轴 鉴定卷轴 解咒卷轴 召唤卷轴 隐身卷轴 飞行卷轴 契约卷轴 空白卷轴 魔纹纸 羊皮卷轴 一次性护符 替身人偶 炼金人偶 构装体核心 魔偶核心 魔偶零件 发条装置 炼金电池 充能魔石 魔力水晶瓶 便携滤水器 净化石 升温石 制冷石 发光石 荧光棒 探测粉 显形粉 追踪粉 记忆墨水 隐形墨水 炼金墨水 卷轴 炸弹 魔偶 构装体 魔导炸弹",
    "魔炼附魔": "魔导器 魔导装备 魔法装备 附魔武器 附魔剑 附魔护甲 附魔盾牌 附魔戒指 附魔项链 附魔斗篷 附魔靴子 法杖 魔杖 长法杖 短魔杖 权杖 元素法杖 召唤法杖 治疗法杖 死灵法杖 巫师杖 魔法书匣 魔导书 导魔核心 水晶球 占卜球 窥视镜 魔导镜 护身符 护符 魔法护符 圣徽 圣物 祈祷念珠 符文石 魔法印章 魔导罗盘 魔导指南针 魔导望远镜 魔导夜视镜 魔导怀表 魔导时钟 魔导灯 恒明灯 魔导提灯 魔导炉 恒温箱 保鲜箱 冰晶箱 魔导热水器 魔导净水器 留影石 留声石 录音水晶 留影水晶 投影水晶 魔导枪 魔导手枪 魔导步枪 魔导长枪 魔导霰弹枪 魔导狙击枪 魔导炮 便携魔导炮 魔能枪 魔导义肢 魔导义眼 魔导假肢 魔导外骨骼 魔导核心 动力炉",
    "现成器具附魔": "追加附魔 给剑附魔 附魔服务 附魔 铭刻符文 刻录法阵 武器附魔 护甲附魔 装备附魔 道具附魔 强化附魔 镀魔 注入魔力 魔纹刻画 符文镶嵌 宝石镶嵌附魔 重置附魔 洗附魔 升级附魔",
    "饰品坯": "素银戒指 金戒指 银戒指 铂金戒指 秘银戒指 素戒 对戒 银项链 金项链 金链子 银手镯 金手镯 铜手镯 脚链 银耳环 金耳环 耳钉 素胸针 领带夹 袖扣 发簪 发钗 发卡 银发冠 金属头饰 怀表链 吊坠托 戒托 银锁 长命锁 徽章托",
    "嵌石首饰": "镶石戒指 宝石戒指 钻戒 红宝石戒指 蓝宝石戒指 祖母绿戒指 紫水晶戒指 月光石戒指 猫眼石戒指 黑曜石戒指 魔石戒指 宝石项链 珍珠项链 红宝石项链 蓝宝石项链 钻石项链 翡翠项链 宝石吊坠 水晶吊坠 宝石耳环 珍珠耳环 宝石耳坠 宝石手镯 镶钻手链 宝石胸针 宝石发冠 王冠 头冠 冕冠 皇冠 宝石发簪 宝石袖扣 贵族首饰 珠宝 珠宝套装",
    "粗布衣": "麻布衣 粗布衫 农夫服 工装 劳作服 粗布裤 粗布裙 粗布斗篷 粗布披风 草鞋 麻鞋 粗布鞋 绑腿 围裙 头巾 手帕 粗布被褥 毛毯 草席 麻布外套 囚服 佣人服 仆人服 杂役服",
    "成衣礼服": "常服 便服 礼服 晚礼服 舞会礼服 宫廷礼服 婚纱 燕尾服 西装 猎装 骑马装 贵族服 华服 丝绸长裙 丝绒长裙 蕾丝裙 纱裙 衬衣 衬衫 丝绸衬衫 马甲 呢子大衣 羊绒大衣 皮草大衣 貂皮大衣 披肩 丝绸斗篷 天鹅绒披风 法师长袍 魔法师袍 学徒袍 学者袍 神官袍 牧师袍 修女服 教士袍 学院制服 团服 骑士罩袍 侍者服 女仆装 执事服 管家服 舞裙 戏服 皮靴 长靴 马靴 高跟鞋 皮鞋 绒靴 皮手套 蕾丝手套 丝绸手套 礼帽 尖顶帽 巫师帽 宽檐帽 贝雷帽 丝巾 领巾 领带 围巾 丝袜 睡衣 绸缎被褥 丝绸床单 锦缎 地毯 挂毯 窗帘 衣服 衣裳 法袍 法师袍 斗篷 披风 长裙 大衣 外套 靴子 鞋子 帽子 手套",
    "粗粮": "黑面包 粗面包 麦饼 玉米饼 烤饼 干粮 行军干粮 压缩干粮 硬饼干 燕麦粥 麦片 豆汤 稀饭 咸肉 腌肉 熏肉 腊肉 肉干 咸鱼 鱼干 小麦 大麦 燕麦 黑麦 大米 糙米 玉米 面粉 豆子 土豆 马铃薯 红薯 萝卜 白菜 洋葱 大蒜 食盐 粗盐 细盐 食用油 猪油 白糖 粗糖 红糖 蜂蜜 米醋 果醋 鸡蛋 牛奶 蔬菜 干草 饲草 牲口料 马料 口粮 粮食 面包 杂粮",
    "餐饮加工": "蜂蜜酒 葡萄酒 红酒 白葡萄酒 果酒 朗姆酒 威士忌 白兰地 伏特加 烈酒 烧酒 杜松子酒 清酒 鸡尾酒 咖啡 热可可 奶昔 白面包 甜面包 牛角包 吐司 肉派 苹果派 馅饼 披萨 三明治 汉堡 烤肉 烤全羊 烤乳猪 烤鸡 烤鸭 烤鹅 烤鱼 烤肠 香肠 火腿 培根 牛排 羊排 猪排 炖牛肉 炖肉 炖菜 浓汤 奶油汤 罗宋汤 鱼汤 海鲜汤 沙拉 意面 面条 炒饭 烩饭 焖饭 煎蛋 奶酪 芝士 黄油 蛋糕 甜点 布丁 曲奇 饼干 巧克力 糖果 太妃糖 果酱 冰淇淋 糕点 点心 晚宴 宴席 大餐 酒席 酒馆套餐 饭馆套餐 招牌菜 下酒菜 喝酒 请客吃饭 一顿饭 点菜 吃顿饭 酒馆早餐 酒馆晚餐 吃饭 饭菜 料理 饭食 酒菜 酒水 下酒菜",
    "增益料理": "魔兽肉排 龙肉排 龙肉料理 狮鹫蛋饼 秘制大补汤 生命浓汤 魔力炖肉 元素沙拉 精灵秘酿 矮人秘酿 龙血酒 生命之泉酒 精灵面包 兰巴斯 魔力曲奇 增益甜点 魔力花茶 药膳 滋补汤 秘传料理 魔法料理",
    "常规农矿木草": "原木 木材 橡木 松木 杉木 铁木 红木 檀木 楠木 木板 木炭 煤炭 焦炭 石料 花岗岩 大理石 青石 砖块 瓦片 石灰 沙土 黏土 铁矿 铁矿石 铜矿 铜矿石 锡矿 铅矿 银矿 金矿 硫磺 硝石 水银 岩盐 玻璃砂 石英砂 粗麻 亚麻 棉花 羊毛 蚕丝 兽皮 牛皮 羊皮 猪皮 狼皮 熊皮 狐皮 貂皮 鹿皮 鹅毛 兽骨 鱼油 蜂蜡 树脂 松香 染料 靛蓝 草药 止血草 薄荷 迷迭香 薰衣草 鼠尾草 甘菊 接骨木 金盏花 蒲公英 野生菌 蘑菇 浆果 坚果 香料 胡椒 肉桂 丁香 豆蔻 藏红花 茶叶 咖啡豆 可可豆 葡萄 烟叶 烟草 矿石 皮革 布料 丝绸 麻布 粗布 绸缎 兽骨粉",
    "原矿初冶": "铁锭 生铁 熟铁 精钢 钢锭 铜锭 黄铜 青铜 锡锭 银锭 金锭 秘银锭 精金锭 合金锭 熔炼 冶炼 提纯 精炼 锻坯 钢坯 磨面 碾米 榨油 制革 鞣制皮革 纺纱 织布 漂白 染色 烧砖 烧陶 烧玻璃",
    "野外魔材": "魔晶 魔石 魔核 魔兽核心 晶核 元素结晶 火晶 冰晶 雷晶 风晶 土晶 光明结晶 暗影结晶 魔力矿石 秘银矿 精金矿 山铜矿 奥利哈钢 星辰铁 陨铁 寒铁 炎铁 贤者之石碎片 虚空石 空间石 灵魂石 龙鳞 龙骨 龙血 龙筋 龙角 龙牙 魔兽皮 地龙皮 狮鹫羽 凤凰羽 独角兽角 独角兽毛 蜘蛛丝 魔蛛丝 毒囊 魔兽毒腺 恶魔角 魔兽利爪 魔兽獠牙 史莱姆凝胶 人鱼泪 克拉肯墨汁 巨魔血 龙血草 月光花 太阳花 曼德拉草 幽灵菇 荧光草 冰心莲 炎阳果 生命树叶 世界树枝 精灵露 彼岸花 毒龙胆 蓝银草 银叶草 宁神花 梦境草 虚空花 幻影菇 魔力苔藓 星辰砂 秘银粉 宝石原石 红宝石 蓝宝石 祖母绿 钻石 黑曜石 紫水晶 月光石 翡翠 珍珠 深海珍珠 珊瑚 琥珀 象牙 宝石 秘银 精金 山铜 星辰银 魔兽肉",
    "列车远洋客运": "魔导列车 蒸汽列车 城际列车 火车票 列车票",
    "通铺": "大通铺 集体床位 廉价床位 脚店床位 柴房 地板铺 青年旅舍床位 穷人旅店 营地床位",
    "客房": "客栈单间 旅店单间 标间 双人间 大床房 上房 雅间 贵宾房 总统套房 蜜月套房 温泉房 住店 投宿 开房 过夜 住一晚 宿费 房费 包月住店",
    "平信": "寄信 送信 邮费 邮资 驿站寄信 快递 包裹寄送 托运信件 挂号信 急件 飞鸽传书 信鸽",
    "法阵传讯": "魔导传讯 远程传讯 魔法电报 跨城传讯 晶石传讯 传讯石通话 传讯费用 紧急传讯 法阵通话",
    "通信终端": "魔导通信终端 传讯水晶台 远程通讯阵 固定传讯阵 魔导电话 魔导发报机 安装传讯阵",
    "专业诊疗": "看病 就医 治伤 治病 疗伤 治疗术 治愈术 牧师治疗 神殿治疗 诊费 医药费 手术 接骨 正骨 缝合 清创 拔毒 驱毒 驱邪 祛病 净化诅咒 解除诅咒 解石化 断肢再生 复活术 心理疏导 体检 接生 请牧师治伤 找医师看病",
    "欢场服务": "妓院 青楼 娼馆 红灯区 夜总会 脱衣舞 舞娘 陪酒 陪侍 魅魔酒馆 寻欢 买春 过夜费 点头牌 包夜 特殊按摩 情色按摩 风月 烟花巷",
    "杂书": "小说 故事书 游记 诗集 传记 历史书 地理志 城市地图 世界地图 航海图 区域地图 买地图 报纸 杂志 期刊 宣讲册 百科全书 字典 词典 菜谱 乐谱 曲谱 日记本 笔记本 空白书 抄本 手抄本 画册 绘本 禁书 秘史 宗教典籍 圣典 课本 读物 畅销书 书刊",
    "技能练习书": "练习书 技能教材 剑术指南 剑谱 枪谱 格斗手册 冥想指南 冥想法 魔法入门 魔法基础 炼金入门 锻造手册 铁匠指南 草药图鉴 魔兽图鉴 怪物图鉴 阵法图解 符文辞典 盗贼手册 开锁指南 战术兵法 兵书 骑术教材 航海术指南 修炼手册 战技秘籍 剑术秘籍 魔法典籍 战技书",
    "即学技能书": "即学书 即用技能书 一次性技能书 技能石 传承水晶 记忆水晶 传承卷轴 技能卷轴 魂晶技能书 瞬学书 灌顶石",
    "生产加值书": "加值书 工艺宝典 大师笔记 工匠手记 秘传手札 炼金秘典 锻造秘典 附魔宝典 附魔手记 烹饪秘籍 裁缝秘典 造船宝典 宗师笔记",
    "装备药剂图纸": "装备图纸 药方 药剂图纸 武器图纸 剑谱图纸 护甲图纸 铠甲蓝图 盔甲设计图 魔导器图纸 炼金配方 魔药配方 毒药配方 炸弹配方 附魔蓝图 符文图纸 首饰图纸 道具蓝图",
    "载具建筑图纸": "建筑图纸 载具图纸 造船图纸 舰船蓝图 浮空艇图纸 飞艇蓝图 魔导车图纸 马车图纸 城堡图纸 堡垒蓝图 庄园图纸 法师塔图纸 防御工事图纸 城墙蓝图 攻城器械图纸 大型工程蓝图",
    "地皮": "买地 卖地 地租 宗地 地皮 荒地 空地 宅基地 建地 农田 耕地 牧场 庄园地皮 矿脉开采权 矿区地块 码头地块 临街地块 城郊地块",
    "简屋施工": "木屋施工 茅屋施工 棚屋搭建 营房建造 工棚搭建 围栏修建 简易仓房",
    "砖木精筑": "砖木施工 优良精筑 石屋建造 建酒馆 盖商铺 建工坊 建宅院 装修 翻新工程 砌墙 修路 挖水井 建马厩 建仓库",
    "附魔建筑": "法师塔建造 魔导工坊建造 结界建筑 圣所建造 防御堡垒施工 附魔城墙 传送门基座 地下密室施工 附魔庄园",
    "岗位工资": "月薪 薪水 工钱 雇人 招人 雇佣 聘请 招工 雇员 招聘 招伙计 雇伙计 招店员 雇店员 雇侍者 雇厨师 请厨师 招厨师 雇帮厨 雇账房 雇会计 雇管家 请管家 雇女仆 雇侍女 雇车夫 雇马夫 雇船夫 雇水手 雇搬运工 雇矿工 雇农夫 雇伐木工 雇护卫 请护卫 雇保镖 请保镖 雇镖师 雇门卫 招私兵 雇佣兵 佣兵月薪 随行护卫 雇铁匠 雇佣铁匠 雇炼金师 雇佣炼金师 雇附魔师 雇佣附魔师 雇法师 雇佣法师 雇医师 雇佣医师 聘请导师 教头薪水",
    "公会委托": "冒险悬赏 任务板委托 公会悬赏 委托报酬 讨伐委托 护送委托 护镖 押镖 采集委托 侦查委托 护卫委托 寻人委托 清理哥布林 讨伐魔兽 探索遗迹 接任务 发布委托 悬赏任务 赏金任务 佣金",
    "公会注册": "公会注册费 冒险者注册 办冒险者证 登记冒险者 考冒险者执照 入会手续费",
    "材料登记": "魔材登记 补办徽记 材料认证 合法登记费 走私材洗白 高阶魔材报备",
    "成员拓印": "图纸拓印 公会拓印 抄录图纸 拓印费 成员拷贝 拓印 拓本",
    "协会学费": "魔导协会学费 魔法学院学费 学院学费 拜师费 进修费 培训费 学徒学费 剑术学院学费 行会培训费",
    "雾晶学费": "雾晶学院学费 顶级学院学费 皇家学院学费 圣殿学院学费 精英进修费",
    "魔宠坐骑": "魔宠 战马 骏马 挽马 驮马 矮种马 骡子 驴子 骆驼 猎犬 战犬 守卫犬 猎鹰 信鹰 猫头鹰 狮鹫 飞马 天马 独角兽 双足飞龙 亚龙坐骑 地行龙 陆行鸟 魔狼 幽灵狼 恐狼 影豹 黑豹 巨熊 战象 魔兽坐骑 幼兽 魔兽蛋 宠物",
    "空间装备": "空间袋 储物戒 储物戒指 空间戒指 储物袋 次元袋 空间手镯 储物手镯 空间项链 储物腰带 空间箱 储物箱 次元箱 乾坤袋 空间背包 魔导储物囊",
    "契约赎身": "买断契约 奴隶契约 卖身契 赎身费 奴隶价格 买奴隶 卖奴隶 奴隶市场 兽人奴隶 精灵奴隶 猫娘奴隶 亚人奴隶 角斗士买断 赎回自由身 买断卖身契 赎人",
    "地下悬赏": "黑市悬赏 地下暗杀 买凶杀人 杀手报价 刺客报价 暗杀令 绑票 绑架勒索 买情报 地下情报 机密情报 刺探情报 买人头 地下追杀令 暗网悬赏 情报 买命",
    "黑灰产估值": "赃物 黑市交易 黑市销赃 销赃价 走私货 走私品 违禁品 禁药 违禁药剂 违禁魔材 盗墓赃物 伪造证件 假身份 假通行证 假公文 窃听器 地下黑货 来路不明 黑货 私货 禁品",
    "稀缺估值": "名匠孤品 传说装备 史诗孤品 传世名作 古董 圣遗物 遗迹遗物 神器碎片 限量孤品 宗师杰作 拍卖珍品 传家宝 孤品 珍品 绝版货",
    "日常常识标品": "淡麦酒 劣质淡麦酒 普通麦酒 麦酒 黑啤 啤酒 苹果酒 果汁 柠檬水 热茶 红茶 绿茶 花茶 蜡烛 蜂蜡烛 香皂 肥皂",
    "产业月结": "盘账 收账 收租 调整工坊 月结 分红 净收益 名下产业 名下工坊 我的店铺 我的佣兵团 产业估值 店铺市值 收益结算 查账 对账"
  },
  suffixRules: [
    { cat: "金属维修", priority: 3, re: /(?:修|修理|维修|修补|修缮|保养|磨|开刃)[^\s，,。；;！!？?、]{0,6}(?:长剑|短剑|重剑|大剑|细剑|刺剑|铁剑|钢剑|骑士剑|弯刀|战斧|长枪|战锤|武器|匕首|护甲|铠甲|板甲|皮甲|锁甲|护具|盾牌|圆盾|塔盾|护手|护腕|头盔|马车|木船)/g },
    { cat: "金属维修", priority: 3, re: /(?:给|把|为|替)[^\s，,。；;！!？?、]{0,6}(?:长剑|短剑|重剑|大剑|细剑|刺剑|铁剑|钢剑|骑士剑|弯刀|战斧|长枪|战锤|武器|匕首|护甲|铠甲|板甲|皮甲|锁甲|护具|盾牌|圆盾|塔盾|护手|护腕|头盔|马车|木船)[^\s，,。；;！!？?、]{0,2}(?:修一?下|修理|维修|修补|修缮|补一?补|保养|磨一?磨|开个?刃)/g },
    { cat: "现成器具附魔", priority: 3, re: /(?:给|为|替)[^\s，,。；;！!？?、]{1,8}(?:追加附魔|附魔|铭刻符文|刻录法阵)/g },
    { cat: "日常常识标品", priority: 2, re: /[^\s，,。；;！!？?、的了我你他她它这那把件个副套瓶张本艘架辆座栋间块份买卖租借雇找要给帮请有没什么啥哪些种类点可能想看推荐介绍]{1,5}(?:淡麦酒|麦酒|黑啤|啤酒)/g },
    { cat: "房产", group: "building", priority: 2, re: /(?:买|卖|租|盘下|购置|买下|整|弄|要|问)[^\s，,。；;！!？?、]{0,5}(?:商铺|铺子)/g },
    { cat: "地皮", priority: 2, re: /(?:买|卖|租|盘下|购置|买下|整|弄|要|问)[^\s，,。；;！!？?、]{0,5}土地/g },
    { cat: "公会委托", priority: 2, re: /(?:接|发布|挂|领|问|打听|查|买|要)[^\s，,。；;！!？?、]{0,5}委托/g },
    { cat: "公会注册", priority: 2, re: /(?:公会|冒险者|初次|办|办理|买|问)[^\s，,。；;！!？?、]{0,4}注册/g },
    { cat: "载具建筑图纸", priority: 2, re: /(?:造船|舰船|木船|帆船|商船|浮空艇|飞艇|魔导车|魔导战舰|魔导船|马车|城堡|堡垒|庄园|法师塔|城墙|攻城器械|建筑|载具)[^\s，,。；;！!？?、的了我你他她它这那]{0,3}(?:图纸|蓝图|设计图)/g },
    { cat: "装备药剂图纸", priority: 2, re: /[^\s，,。；;！!？?、的了我你他她它这那把件个副套瓶张本艘架辆座栋间块份买卖租借雇找要给帮请有没什么啥哪些种类点可能想看推荐介绍按参照看]{1,6}(?:图纸|蓝图|设计图|药方|配方)/g },
    { cat: "即学技能书", priority: 2, re: /[^\s，,。；;！!？?、的了我你他她它这那把件个副套瓶张本艘架辆座栋间块份买卖租借雇找要给帮请有没什么啥哪些种类点可能想看推荐介绍]{0,6}(?:即学书|即学技能书|技能石|传承水晶|记忆水晶|瞬学书)/g },
    { cat: "技能练习书", group: "skillbook", priority: 2, re: /[^\s，,。；;！!？?、的了我你他她它这那把件个副套瓶张本艘架辆座栋间块份买卖租借雇找要给帮请有没什么啥哪些种类点可能想看推荐介绍]{1,6}技能书/g },
    { cat: "技能练习书", priority: 2, re: /[^\s，,。；;！!？?、的了我你他她它这那把件个副套瓶张本艘架辆座栋间块份买卖租借雇找要给帮请有没什么啥哪些种类点可能想看推荐介绍]{1,6}(?:剑谱|枪谱|魔典|修炼手册|图鉴|教材)/g },
    { cat: "魔炼附魔", priority: 2, re: /(?:附魔|魔导|魔纹|符文)[^\s，,。；;！!？?、的了我你他她它这那把件个副套瓶张本艘架辆座栋间块份买卖租借雇找要给帮请有没什么啥哪些种类点可能想看推荐介绍]{1,6}(?:长剑|重剑|大剑|短剑|细剑|刺剑|弯刀|战斧|长枪|长矛|战锤|长弓|连弩|匕首|胸甲|板甲|皮甲|锁甲|铠甲|盾牌|圆盾|塔盾|头盔|护手|护腕|法袍|斗篷|披风|战靴|长靴|戒指|指环|项链|吊坠|手镯|法杖|魔杖|火枪|手枪|步枪)/g },
    { cat: "嵌石首饰", priority: 2, re: /(?:红宝石|蓝宝石|祖母绿|钻石|珍珠|水晶|翡翠|月光石|黑曜石|紫水晶|宝石|魔石)[^\s，,。；;！!？?、的了我你他她它这那把件个副套瓶张本艘架辆座栋间块份买卖租借雇找要给帮请有没什么啥哪些种类点可能想看推荐介绍]{0,4}(?:戒指|指环|项链|吊坠|手镯|手链|耳环|耳坠|胸针|发簪|发冠|王冠|头冠)/g },
    { cat: "空间装备", priority: 2, re: /[^\s，,。；;！!？?、的了我你他她它这那把件个副套瓶张本艘架辆座栋间块份买卖租借雇找要给帮请有没什么啥哪些种类点可能想看推荐介绍]{0,4}(?:空间袋|储物袋|储物戒|空间戒|储物箱|空间箱|次元袋|储物手镯|储物腰带|储物项链)/g },
    { cat: "岗位工资", priority: 2, re: /(?:雇佣|聘请|招募|雇|请一[位名个]|请两[位名个]|请几[位名个]|招一[位名个]|招几[位名个])[^\s，,。；;！!？?、的了我你他她它这那]{0,4}(?:护卫|保镖|佣兵|镖师|铁匠|工匠|学徒|厨师|帮厨|伙计|店员|侍者|女仆|侍女|管家|账房|车夫|马夫|船夫|水手|矿工|农夫|伐木工|搬运工|法师|炼金师|附魔师|医师|牧师|门卫|私兵)/g },
    { cat: "重型全身护甲", priority: 1, re: /[^\s，,。；;！!？?、的了我你他她它这那把件个副套瓶张本艘架辆座栋间块份买卖租借雇找要给帮请有没什么啥哪些种类点可能想看推荐介绍]{1,6}(?:全身板甲|全身重甲|全身铠甲|骑士板甲|具装铠甲)/g },
    { cat: "标准剑", priority: 1, re: /[^\s，,。；;！!？?、的了我你他她它这那把件个副套瓶张本艘架辆座栋间块份买卖租借雇找要给帮请有没什么啥哪些种类点可能想看推荐介绍]{1,6}(?:长剑|重剑|大剑|阔剑|细剑|刺剑|短剑|双手剑|骑士剑|弯刀|马刀|军刀|战斧|巨斧|长枪|长矛|骑枪|战锤|重锤|链枷|战戟|长戟|三叉戟)/g },
    { cat: "金属锻造", priority: 1, re: /[^\s，,。；;！!？?、的了我你他她它这那把件个副套瓶张本艘架辆座栋间块份买卖租借雇找要给帮请有没什么啥哪些种类点可能想看推荐介绍]{1,6}(?:匕首|短刀|飞刀|飞镖|箭头|箭矢|弩箭|铁钳|铁锤|手斧|铁锁|铜锁|挂锁|铰链|合页|搭扣|铁锅|铜锅|烛台|提灯)/g },
    { cat: "金属护具", priority: 1, re: /[^\s，,。；;！!？?、的了我你他她它这那把件个副套瓶张本艘架辆座栋间块份买卖租借雇找要给帮请有没什么啥哪些种类点可能想看推荐介绍]{1,6}(?:胸甲|板甲|锁甲|锁子甲|鳞甲|铠甲|半身甲|头盔|战盔|面甲|护肩|护腕|护手|护胫|胫甲|盾牌|圆盾|塔盾|铁盾|钢盾|战盾)/g },
    { cat: "皮布护甲", priority: 1, re: /[^\s，,。；;！!？?、的了我你他她它这那把件个副套瓶张本艘架辆座栋间块份买卖租借雇找要给帮请有没什么啥哪些种类点可能想看推荐介绍]{1,6}(?:皮甲|软甲|轻甲|布甲|战袍|法袍)/g },
    { cat: "普通手工", priority: 1, re: /[^\s，,。；;！!？?、的了我你他她它这那把件个副套瓶张本艘架辆座栋间块份买卖租借雇找要给帮请有没什么啥哪些种类点可能想看推荐介绍]{1,6}(?:长弓|短弓|猎弓|反曲弓|复合弓|轻弩|重弩|手弩|连弩|十字弩|箭袋|剑鞘|马鞍|木盾|木桌|木椅|木箱|衣柜|书架|鲁特琴|竖琴|提琴|长笛)/g },
    { cat: "标准药剂", priority: 1, re: /[^\s，,。；;！!？?、的了我你他她它这那把件个副套瓶张本艘架辆座栋间块份买卖租借雇找要给帮请有没什么啥哪些种类点可能想看推荐介绍]{1,8}(?:药水|药剂|灵药|合剂|魔药|药膏|解毒剂|毒药|毒液|圣水|药丸|丹药)/g },
    { cat: "炼金道具", priority: 1, re: /[^\s，,。；;！!？?、的了我你他她它这那把件个副套瓶张本艘架辆座栋间块份买卖租借雇找要给帮请有没什么啥哪些种类点可能想看推荐介绍]{1,6}(?:卷轴|炸弹|手雷|烟雾弹|闪光弹|燃烧瓶|炼金匣|魔偶|构装体)/g },
    { cat: "魔炼附魔", priority: 1, re: /[^\s，,。；;！!？?、的了我你他她它这那把件个副套瓶张本艘架辆座栋间块份买卖租借雇找要给帮请有没什么啥哪些种类点可能想看推荐介绍]{1,6}(?:法杖|魔杖|权杖|魔导器|魔导枪|魔导步枪|魔导手枪|魔导炮|魔导灯|魔导炉|魔导镜|魔导表|护身符|护符|水晶球|留影石|符文石|圣徽|法器)/g },
    { cat: "饰品坯", priority: 1, re: /[^\s，,。；;！!？?、的了我你他她它这那把件个副套瓶张本艘架辆座栋间块份买卖租借雇找要给帮请有没什么啥哪些种类点可能想看推荐介绍]{1,6}(?:戒指|指环|项链|吊坠|手镯|手链|耳环|耳坠|耳钉|胸针|发簪|发钗|袖扣)/g },
    { cat: "成衣礼服", priority: 1, re: /[^\s，,。；;！!？?、的了我你他她它这那把件个副套瓶张本艘架辆座栋间块份买卖租借雇找要给帮请有没什么啥哪些种类点可能想看推荐介绍]{1,6}(?:礼服|长裙|纱裙|大衣|风衣|披风|斗篷|长袍|制服|马甲|衬衫|皮靴|长靴|礼帽|巫师帽|围巾|地毯|挂毯)/g },
    { cat: "餐饮加工", priority: 1, re: /[^\s，,。；;！!？?、的了我你他她它这那把件个副套瓶张本艘架辆座栋间块份买卖租借雇找要给帮请有没什么啥哪些种类点可能想看推荐介绍]{1,6}(?:葡萄酒|红酒|果酒|烈酒|蜂蜜酒|烤肉|炖肉|牛排|羊排|烤鸡|烤鱼|浓汤|肉派|蛋糕|甜点|奶酪)/g },
    { cat: "野外魔材", priority: 1, re: /[^\s，,。；;！!？?、的了我你他她它这那把件个副套瓶张本艘架辆座栋间块份买卖租借雇找要给帮请有没什么啥哪些种类点可能想看推荐介绍]{1,6}(?:魔核|魔晶|晶核|魔石|结晶|矿石|龙鳞|龙骨|龙血|魔皮|魔草|灵草|毒囊|兽核|水晶|珍珠)/g },
    { cat: "原矿初冶", priority: 1, re: /[^\s，,。；;！!？?、的了我你他她它这那把件个副套瓶张本艘架辆座栋间块份买卖租借雇找要给帮请有没什么啥哪些种类点可能想看推荐介绍]{1,5}(?:铁锭|钢锭|铜锭|银锭|金锭|秘银锭|精金锭|合金锭|金属锭)/g },
    { cat: "魔宠坐骑", priority: 1, re: /[^\s，,。；;！!？?、的了我你他她它这那把件个副套瓶张本艘架辆座栋间块份买卖租借雇找要给帮请有没什么啥哪些种类点可能想看推荐介绍]{1,5}(?:战马|骏马|挽马|驮马|狮鹫|飞马|独角兽|魔狼|猎犬|战犬|魔宠|坐骑|幼兽|兽蛋)/g },
    { cat: "契约赎身", priority: 1, re: /[^\s，,。；;！!？?、的了我你他她它这那把件个副套瓶张本艘架辆座栋间块份买卖租借雇找要给帮请有没什么啥哪些种类点可能想看推荐介绍]{1,5}(?:奴隶|卖身契|赎身)/g },
    { cat: "标准剑", priority: 1, re: /(?:买|卖|打|整|弄|搞|要|拿|挑|淘|来|配|换|一|两|二|三|四|五|几|这|那)(?:把|口|柄|支|杆)(?:剑|刀|斧|枪|矛)/g },
    { cat: "金属锻造", priority: 1, re: /(?:买|卖|打|整|弄|搞|要|拿|挑|淘|来|配|换|一|两|二|三|四|五|几|这|那)(?:把|柄|个|支|根|盒|打)(?:锤|箭)/g },
    { cat: "普通手工", priority: 1, re: /(?:买|卖|打|整|弄|搞|要|拿|挑|淘|来|配|换|一|两|二|三|四|五|几|这|那)(?:张|把)(?:弓|弩)/g },
    { cat: "金属护具", priority: 1, re: /(?:买|卖|打|整|弄|搞|要|拿|挑|淘|来|配|换|一|两|二|三|四|五|几|这|那)(?:面|块|副|身|套|件)(?:盾|甲)/g },
    { cat: "标准药剂", priority: 1, re: /(?:买|卖|配|抓|整|弄|搞|要|拿|来|一|两|二|三|四|五|几|这|那)(?:瓶|剂|副|付|份|包|颗)药/g },
    { cat: "餐饮加工", priority: 1, re: /(?:买|点|整|弄|要|来|上|喝|吃|一|两|二|三|四|五|几|这|那|半)(?:壶|杯|坛|瓶|碗|盘|道|桌|顿|份)(?:酒|菜|饭)/g },
    { cat: "杂书", priority: 1, re: /(?:买|卖|整|弄|搞|要|拿|挑|淘|来|借|租|一|两|二|三|四|五|几|这|那)(?:本|册|套)书/g },
    { cat: "魔宠坐骑", priority: 1, re: /(?:买|卖|整|弄|搞|要|挑|牵|换|租|雇|一|两|二|三|四|五|几|这|那)(?:匹|头)马/g },
    { cat: "列车远洋客运", group: "boat", priority: 2, re: /(?:买|卖|造|租|包|雇|坐|乘|搭|整|弄|要|一|两|二|三|几|这|那)(?:艘|条|只)船/g },
    { cat: "房产", group: "building", priority: 2, re: /(?:买|卖|租|盖|建|盘|开|住|订|来|整|弄|要|一|两|二|三|几|这|那)(?:间|套|栋|座|处)房/g },
    { cat: "常规农矿木草", priority: 1, re: /(?:买|卖|整|弄|要|裁|扯|一|两|二|三|几|这|那)(?:匹|尺|丈|卷|块)布/g }
  ]
};

// === 多用途物品意图路由（同一件物品按动词分流，模糊时自动并列极简对照） ===
const MULTI_SENSE_GROUPS = {
  carriage: {
    words: new Set(['马车', '四轮马车', '双轮马车', '车马内河', '租车', '包车', '车票']),
    route(ctxText, trade) {
      const isRent = /包车|包一辆|包一架|租车|租一辆|租一架|雇车|雇一辆|雇一架|借车|日租|包租|租用.{0,4}(?:马车|篷车|驿车)|包下.{0,4}(?:马车|篷车)|租.{0,3}(?:一天|几天|半天|一周)/.test(ctxText);
      const isBuy = /(?:买一辆|买一架|买下|购置|购买|打造|定制|定做|订做|造一辆|造一架|卖掉|出售|二手|收一辆|整车)(?!.{0,8}(?:车票|客票|票))/.test(ctxText);
      const explicitTicket = /坐|乘|搭|车票|客票|车费|客运|顺路|拼车|百公里|(?:马车|车马|篷车|驿车).{0,4}票/.test(ctxText);
      const isTicket = explicitTicket || (!isRent && !isBuy && /去往|前往/.test(ctxText));
      const parts = [];
      if (isTicket) parts.push(craftTable(profiles.get('车马内河'), ctxText, trade));
      if (isRent) parts.push(mappedVehicleRent('carriage', trade));
      if (isBuy) parts.push(mappedVehicleBuy('carriage', trade));
      if (parts.length) {
        const label = [isTicket && '客运票', isRent && '包车日租', isBuy && '整车购置'].filter(Boolean).join('+');
        return { key: 'multi:carriage', category: `马车（${label}）`, table: parts.join('\n') };
      }
      // 意图不明：3 项极简并列，防止一刀切只给客票
      return {
        key: 'multi:carriage',
        category: '马车（客票／包车／买断并列）',
        table: [
          craftTable(profiles.get('车马内河'), ctxText, trade),
          mappedVehicleRent('carriage', trade),
          mappedVehicleBuy('carriage', trade)
        ].join('\n')
      };
    }
  },
  boat: {
    words: new Set(['木船', '帆船', '商船', '渡船', '船只', '船票', '包船', '租船', '造船', '内河客运', '远洋客票', '列车远洋客运']),
    route(ctxText, trade) {
      if (/列车/.test(ctxText) && !/船/.test(ctxText)) {
        return { key: '列车远洋客运', category: '列车远洋客运', table: craftTable(profiles.get('列车远洋客运'), ctxText, trade) };
      }
      const isRent = /(?:包|租|雇|借)(?:一?[艘条只])?船|日租|包租|租用.{0,4}(?:船|艇|舢板|画舫)/.test(ctxText);
      const isBuy = /(?:(?:买|造)(?:一?[艘条只])?船|买下|购置|购买|打造|定制|卖掉|出售|二手|整船)(?!.{0,8}(?:船票|客票|票))/.test(ctxText);
      const explicitTicket = /坐|乘|搭|船票|客票|船费|渡费|客运|百公里|(?:船|渡船|帆船|商船|快船).{0,4}票/.test(ctxText);
      const isTicket = explicitTicket || (!isRent && !isBuy && /过河|出海|去往|前往/.test(ctxText));
      const parts = [];
      if (isTicket) {
        parts.push(/内河|渡船|渡口|河/.test(ctxText)
          ? craftTable(profiles.get('车马内河'), ctxText, trade)
          : craftTable(profiles.get('列车远洋客运'), ctxText, trade));
      }
      if (isRent) parts.push(mappedVehicleRent('boat', trade));
      if (isBuy) parts.push(mappedVehicleBuy('boat', trade));
      if (parts.length) {
        const label = [isTicket && '船票', isRent && '包船日租', isBuy && '整船购置'].filter(Boolean).join('+');
        return { key: 'multi:boat', category: `船只（${label}）`, table: parts.join('\n') };
      }
      return {
        key: 'multi:boat',
        category: '船只（客票／包船／买断并列）',
        table: [
          craftTable(profiles.get('列车远洋客运'), ctxText, trade),
          mappedVehicleRent('boat', trade),
          mappedVehicleBuy('boat', trade)
        ].join('\n')
      };
    }
  },
  airship: {
    words: new Set(['浮空艇', '飞艇', '浮空载具', '大型魔导载具', '浮空客运', '浮空艇客票', '浮空承运', '包艇', '艇票']),
    route(ctxText, trade) {
      const isRent = /包艇|包一艘|包一台|租一艘|租一台|日租|包租|租用.{0,4}(?:浮空|飞艇|载具|空艇|魔导)|雇.{0,4}(?:浮空|飞艇|空艇)/.test(ctxText);
      const isBuy = /(?:买一艘|买一台|买下|购置|购买|建造|打造|定制|卖掉|出售|整艘|整台)(?!.{0,8}(?:艇票|机票|船票|客票|票))/.test(ctxText);
      const explicitTicket = /坐|乘|搭|机票|艇票|船票|客票|票价|客运|航线|百公里|(?:浮空艇|飞艇|空艇).{0,4}票/.test(ctxText);
      const isTicket = explicitTicket || (!isRent && !isBuy && /去往|前往/.test(ctxText));
      const parts = [];
      if (isTicket) parts.push(craftTable(profiles.get('浮空承运'), ctxText, trade));
      if (isRent) parts.push(mappedVehicleRent('airship', trade));
      if (isBuy) parts.push(craftTable(profiles.get('大型魔导载具'), ctxText, trade));
      if (parts.length) {
        const label = [isTicket && '客票', isRent && '包艇日租', isBuy && '整台购置'].filter(Boolean).join('+');
        return { key: 'multi:airship', category: `浮空艇/魔导载具（${label}）`, table: parts.join('\n') };
      }
      return {
        key: 'multi:airship',
        category: '浮空艇/魔导载具（客票／包艇／买断并列）',
        table: [
          craftTable(profiles.get('浮空承运'), ctxText, trade),
          mappedVehicleRent('airship', trade),
          craftTable(profiles.get('大型魔导载具'), ctxText, trade)
        ].join('\n')
      };
    }
  },
  building: {
    words: new Set(['房产', '房子', '房屋', '宅子', '独栋', '公寓', '铺面', '店面', '买房', '租房', '买铺', '租铺', '房租', '店租', '房价', '租店', '盖房', '建房', '砖木房', '简屋', '精筑住宅', '旅店', '客栈', '旅馆', '客房', '单间', '舒适套房', '豪华套房']),
    route(ctxText, trade, hitWord) {
      const isInnWord = /旅店|客栈|旅馆|客房|单间|套房|套间|大床房|标间|雅间|驿站|宿房|空房|空房间/.test(hitWord);
      const isStay = /住一晚|住几天|住几晚|住[一二两三四五六七八九十\d]{1,2}个?(?:晚上|晚|夜|天)|住店|过夜|投宿|开间房|开房|订房|空房|一晚|床位|通铺|单间|(?<!买|卖|购置|盘下)套房|套间|大床房|标间|雅间|间夜|宿费|(?:来|整|弄|要|给.{0,2})一?间房/.test(ctxText);
      const isBuild = /盖房|建房|施工|修建|建造|翻修|扩建|盖一栋|建一栋|建价|施工费/.test(ctxText);
      const isTrade = /买房|买铺|买下|盘下|盘铺|购置|房价|租房|租铺|月租|房租|店租|租店|出租|产权|整栋|卖掉|(?:买|卖|租)(?:一?[套栋座处间])?房/.test(ctxText);
      const parts = [];
      if (isStay || (isInnWord && !isTrade && !isBuild)) {
        parts.push(craftTable(profiles.get('客房'), ctxText, trade));
      }
      if (isTrade || (!isInnWord && !isStay && !isBuild)) {
        parts.push(specFor('房产', ctxText, trade));
        if (isInnWord && isTrade) parts.push('注：若整体盘下带员工的在营旅馆，请在账本「名下产业」按『旅馆 / 客栈 / 旅宿』核定整体市值。');
      }
      if (isBuild) {
        parts.push(buildConstructionSummary(trade.market.pct));
      }
      const label = [
        (isStay || (isInnWord && !isTrade && !isBuild)) && '住宿',
        (isTrade || (!isInnWord && !isStay && !isBuild)) && '购置/月租',
        isBuild && '施工建安'
      ].filter(Boolean).join('+');
      return { key: 'multi:building', category: `房产/旅宿（${label}）`, table: parts.join('\n') };
    }
  },
  equipment: {
    words: new Set(['台位短租', '借炉', '工位短租', '锻造炉', '熔炉', '炼金台', '附魔台', '工位', '台位', '设备购置', '锻造设备', '买设备', '设备']),
    route(ctxText, trade) {
      const isRent = /借|借用|短租|日租|租用|用一天|租一天|借炉|工位短租|台位/.test(ctxText);
      const isBuy = /买|购置|购买|置办|添置|配一套|一套设备|整套|卖掉/.test(ctxText);
      const parts = [];
      if (isRent) parts.push(equipRentTable(trade.market.pct));
      if (isBuy) parts.push(compactEquipMatrix(trade.market.pct));
      if (parts.length) {
        const label = [isRent && '台位日租', isBuy && '整套购置'].filter(Boolean).join('+');
        return { key: 'multi:equipment', category: `工坊设备（${label}）`, table: parts.join('\n') };
      }
      return {
        key: 'multi:equipment',
        category: '工坊设备（日租／购置并列）',
        table: [equipRentTable(trade.market.pct), compactEquipMatrix(trade.market.pct)].join('\n')
      };
    }
  },
  skillbook: {
    words: new Set(['技能书', '魔法书', '法术书']),
    route(ctxText, trade) {
      const isInstant = /即学|瞬学|一次性|直接学会|立刻学会|技能石|传承水晶|灌顶/.test(ctxText);
      const isBonus = /加值|生产加值|秘典|工艺宝典|大师笔记|宗师笔记/.test(ctxText);
      const isPractice = /练习|教材|入门|指南|自学|基础|手册|图鉴/.test(ctxText);
      const parts = [];
      const labels = [];
      if (isPractice) { parts.push(craftTable(profiles.get('技能练习书'), ctxText, trade)); labels.push('练习教材'); }
      if (isInstant) { parts.push(specFor('即学技能书', ctxText, trade)); labels.push('即学消耗'); }
      if (isBonus) { parts.push(craftTable(profiles.get('生产加值书'), ctxText, trade)); labels.push('生产加值'); }
      if (parts.length) return { key: 'multi:skillbook', category: `技能书（${labels.join('+')}）`, table: parts.join('\n') };
      return {
        key: 'multi:skillbook',
        category: '技能书（练习／即学并列）',
        table: [
          craftTable(profiles.get('技能练习书'), ctxText, trade),
          specFor('即学技能书', ctxText, trade)
        ].join('\n')
      };
    }
  },
  blueprint: {
    words: new Set(['图纸', '蓝图', '设计图', '配方', '药方']),
    route(ctxText, trade, hitWord) {
      const isHeavy = /载具|建筑|造船|舰船|帆船|木船|浮空艇|飞艇|马车|城堡|堡垒|庄园|法师塔|城墙|攻城|工程/.test(ctxText);
      const isGear = /装备|武器|长剑|护甲|铠甲|药剂|药水|炼金|魔药|毒药|炸弹|附魔|符文|首饰|魔导器|道具/.test(ctxText);
      const isRecipeWord = /药方|配方/.test(hitWord);
      if (isHeavy && !isGear) {
        return { key: 'multi:blueprint', category: '载具建筑图纸', table: craftTable(profiles.get('载具建筑图纸'), ctxText, trade) };
      }
      if (isGear || (isRecipeWord && !isHeavy)) {
        return { key: 'multi:blueprint', category: '装备药剂图纸', table: craftTable(profiles.get('装备药剂图纸'), ctxText, trade) };
      }
      return {
        key: 'multi:blueprint',
        category: '图纸（装备药剂／载具建筑并列）',
        table: [
          craftTable(profiles.get('装备药剂图纸'), ctxText, trade),
          craftTable(profiles.get('载具建筑图纸'), ctxText, trade)
        ].join('\n')
      };
    }
  },
  armor: {
    words: new Set(['护甲', '盔甲']),
    route(ctxText, trade) {
      const isHeavy = /全身|重型|重甲|全身板甲|骑士板甲/.test(ctxText);
      const isMetal = /金属|铁|钢|板甲|锁甲|锁子甲|鳞甲|胸甲|铠甲/.test(ctxText);
      const isLight = /皮|布|轻甲|软甲|法袍|斗篷|游侠|刺客/.test(ctxText);
      const parts = [], labels = [];
      if (isHeavy) { parts.push(craftTable(profiles.get('重型全身护甲'), ctxText, trade)); labels.push('重型全身'); }
      if (isMetal && !isHeavy) { parts.push(craftTable(profiles.get('金属护具'), ctxText, trade)); labels.push('金属护具'); }
      if (isLight) { parts.push(craftTable(profiles.get('皮布护甲'), ctxText, trade)); labels.push('皮布护甲'); }
      if (parts.length) return { key: 'multi:armor', category: `护甲（${labels.join('+')}）`, table: parts.join('\n') };
      return {
        key: 'multi:armor',
        category: '护甲（金属／皮布并列）',
        table: [
          craftTable(profiles.get('金属护具'), ctxText, trade),
          craftTable(profiles.get('皮布护甲'), ctxText, trade)
        ].join('\n')
      };
    }
  },
  jewelry: {
    words: new Set(['首饰', '戒指', '项链', '手镯', '耳环', '吊坠', '胸针']),
    route(ctxText, trade) {
      const isGem = /宝石|红宝石|蓝宝石|祖母绿|钻石|珍珠|水晶|翡翠|月光石|黑曜石|紫水晶|魔石|镶|嵌|钻/.test(ctxText);
      const isPlain = /素|坯|胚|纯银|纯金|银质|金质|铜质|无石/.test(ctxText);
      if (isGem && !isPlain) return { key: 'multi:jewelry', category: '嵌石首饰', table: craftTable(profiles.get('嵌石首饰'), ctxText, trade) };
      if (isPlain && !isGem) return { key: 'multi:jewelry', category: '饰品坯', table: craftTable(profiles.get('饰品坯'), ctxText, trade) };
      return {
        key: 'multi:jewelry',
        category: '首饰（素坯／嵌石并列）',
        table: [
          craftTable(profiles.get('饰品坯'), ctxText, trade),
          craftTable(profiles.get('嵌石首饰'), ctxText, trade)
        ].join('\n')
      };
    }
  },
  bounty: {
    words: new Set(['悬赏']),
    route(ctxText, trade) {
      const isUnder = /黑市|地下|暗杀|刺杀|绑架|绑票|买凶|杀手|刺客|人头|买命/.test(ctxText);
      const isGuild = /公会|冒险|任务板|讨伐|护送|采集|哥布林|魔兽|遗迹/.test(ctxText);
      if (isUnder && !isGuild) return { key: 'multi:bounty', category: '地下悬赏', table: specFor('地下悬赏', ctxText, trade) };
      if (isGuild && !isUnder) return { key: 'multi:bounty', category: '公会委托', table: specFor('公会委托', ctxText, trade) };
      return {
        key: 'multi:bounty',
        category: '悬赏（公会委托／地下悬赏并列）',
        table: [
          specFor('公会委托', ctxText, trade),
          specFor('地下悬赏', ctxText, trade)
        ].join('\n')
      };
    }
  }
};

const WORD_TO_MULTI_GROUP = new Map();
for (const [gName, grp] of Object.entries(MULTI_SENSE_GROUPS)) {
  const extraStr = LEXICON_CONFIG.multiSenseExtra?.[gName] || '';
  for (const w of extraStr.split(/\s+/).filter(Boolean)) grp.words.add(w);
  for (const w of grp.words) WORD_TO_MULTI_GROUP.set(w, gName);
}

const dictionary = new Map();
function addTerm(term, cat) {
  if (!term || term.length <= 1) return;
  if (LEXICON_CONFIG.noiseBlacklist.has(term)) return;
  dictionary.set(term, cat);
}
for (const p of profiles.values()) {
  if (p.hiddenFromCraft) continue;
  for (const t of [p.name, ...p.aliases]) addTerm(t, p.name);
}
for (const s of Object.keys(specials)) addTerm(s, s);
for (const [t, s] of Object.entries(aliases)) addTerm(t, s);
for (const [gName, grp] of Object.entries(MULTI_SENSE_GROUPS)) {
  const defCat = LEXICON_CONFIG.multiSenseDefaultCat[gName];
  if (defCat) for (const w of grp.words) addTerm(w, defCat);
}
for (const [s, ts] of Object.entries(LEXICON_CONFIG.extraNames)) {
  for (const t of ts.split(/\s+/).filter(Boolean)) addTerm(t, s);
}
const words = [...dictionary.keys()].sort((a, b) => b.length - a.length);
const vocab = new RegExp(words.map(w => w.replace(/[.*+?^$()|[\]\\]/g, '\\$&')).join('|'), 'g');

function cleanInput(x) {
  return stripNoise(String(x || '').replace(/<(UpdateVariable|script|details)\b[^>]*>[\s\S]*?<\/\1>/gi, (v, t) => t.toLowerCase() === 'details' && !/思考|状态栏|变量|thinking/i.test(v.slice(0, 160)) ? v : ''))
    .replace(/<[^>\n]{1,260}>/g, ' ');
}

// 精准词典 + 形态后缀最长覆盖归并（优先级高 & 跨度长者胜出，零向量负担解决西幻自造复合词）
function hitsIn(s) {
  const cands = [];
  for (const m of s.matchAll(vocab)) {
    const word = m[0];
    const cat = dictionary.get(word);
    const group = WORD_TO_MULTI_GROUP.get(word) || null;
    cands.push({
      cat, word, pos: m.index, end: m.index + word.length,
      group, dedupeKey: group ? 'multi:' + group : cat,
      priority: group ? 2 : 1
    });
  }
  for (const rule of LEXICON_CONFIG.suffixRules || []) {
    rule.re.lastIndex = 0;
    for (const m of s.matchAll(rule.re)) {
      const word = m[0];
      if (!word || word.length <= 1 || LEXICON_CONFIG.noiseBlacklist.has(word)) continue;
      const grp = rule.group || null;
      cands.push({
        cat: rule.cat, word, pos: m.index, end: m.index + word.length,
        group: grp, dedupeKey: grp ? 'multi:' + grp : rule.cat,
        priority: rule.priority || 1
      });
    }
  }
  cands.sort((a, b) => (b.priority - a.priority) || ((b.end - b.pos) - (a.end - a.pos)) || (a.pos - b.pos));
  const accepted = [];
  for (const c of cands) {
    if (accepted.some(a => c.pos < a.end && a.pos < c.end)) continue;
    accepted.push(c);
  }
  accepted.sort((a, b) => a.pos - b.pos);
  return accepted;
}

// ==================== 分句级意图评分 + 过去态/自修守卫 + 商业场景衰减注意力引擎（v2.0.7） ====================
const INTENT_THRESHOLD = 80;
const ATTENTION_DECAY_SCALE = 350; // 距正文末尾 d=350 字时衰减至 e^-1 ≈ 0.37

// A类：强交易/服务锚点（排除拍卖行/雇佣兵/便宜了/没卖/买不起等单字误杀）
const PURCHASE_RE = /(?<!没|没有|不|别|无)买(?!不起|不到)|(?<!拍|出)(?<!没|没有|不|别|无)卖(?!不起|不到|萌|弄|力|命)|询价|收购|回收|采购|定制|定做|订做|订制|打造|锻造|铸造|炼制|缝制|修甲|修剑|修理|维修|修补|保养|磨剑|磨刀|配药|配钥匙|追加附魔|租用|租房|租铺|租车|包车|租船|包船|包艇|包租|借炉|借用|盖房|建房|造船|造车|翻修|投宿|住店|住一晚|住[一二两三四五六七八九十\d]{1,2}个?(?:晚上|晚|夜|天)|开房|开间房|寄信|看病|治伤|疗伤|点菜|雇佣(?!兵)|聘请|招聘|招募|雇(?!佣兵)|租|盘账|月结|分红|收账|收租|报价|砍价|还价|议价|讲价|打折|折扣|抹零|(?<!占|讨)便宜(?!了)|结账|付钱|付款|买单|算账|定金|订金|尾款|赎身|买断|悬赏|买凶|销赃|包夜|盘下|开店|接下.{0,8}委托/;
const PHRASE_RE = /多少钱|估算|计薪|怎么收费|加工费|工费|手工费|什么价|太贵|(?:价|卖得|收得|要得|这店|老板|心)太黑|黑心价|标价|肯出多少|值几个钱|要价|作价|算我多少|能便宜点|少算|怎么算钱|怎么算/;

// 过去/完成/定语态守卫：避免「昨天买的药水」「父亲买给我的遗物」「昨天住店时」「已经付过定金」误触发
const PAST_PREFIX_RE = /(?:昨天|前天|上周|上个月|去年|上次|那次|那回|当时|曾经|以前|之前|已经|早就|父亲|母亲|祖父|先祖|朋友|当年|刚才已经|从商人手里).{0,8}$/;
const PAST_SUFFIX_RE = /^(?:过|了|来的|给.{0,2}的|的(?!话|时候|价|钱|费用|报价)|时|完)/;
const SELF_CRAFT_RE = /(?:自己|自行|亲自|随身工具).{0,8}(?:修|修理|维修|炼制|炼|打造|锻造|缝制|配药)|(?:修|修理|维修|炼制|炼|打造).{0,4}自己的/;

// B类：商户招呼称谓
const MERCHANT_VOCATIVE_RE = /(?:^|[，,。；;！!？?\n\s“"「])(老板娘|老板|店主|店长|掌柜的?|伙计|店员|师傅|铁匠|药师|炼金师|摊主|商贩|商人|车夫|船家|小二|侍者|大叔|小姐|大哥|大姐)(?=[，,！!？?\s、：:])/g;
const MERCHANT_ANY_RE = /(老板娘|老板|店主|店长|掌柜的?|摊主|商贩|商人|店员|小二|铁匠|药师)/g;

// C1类：强口语点单/预留/获取动作（强制整/弄/搞后须紧跟量词或指示词，彻底消灭「整理/搞丢」误触）
const ACQ_STRONG_RE = /(?:整|弄|搞)(?:[一两二三四五六七八九十几半]?[份把件套瓶本张艘架辆间壶杯碗盘袋副只匹条根个块颗支枚口]|点|些|这[把件套副瓶本张个]|那[把件套副瓶本张个])|来(?:[一两二三四五六七八九十几半]?[份把件套瓶本张艘架辆间壶杯碗盘袋副只匹条根个块颗支枚口]|点|些)|上(?:[一两二三四五六七八九十几]?[壶杯碗盘份道瓶坛个])|要(?:[一两二三四五六七八九十几半][份把件套瓶本张艘架辆间壶杯碗盘袋副只匹条根个块颗支枚口]|[份件套瓶本张艘架辆间壶杯碗盘袋副只匹条根个]|把(?!这|那|它|他|她)|这[把件套副瓶本张个条座辆架艘匹]|那[把件套副瓶本张个条座辆架艘匹])|留(?:[一两几]?[副把件套瓶本张份个])|包起来|给我包|挑(?:[一两几]?[把件套副瓶本张份个])|淘(?:[一两几]?[把件套副瓶本张份个])|配(?:[一两三几]?[把副套剂付份个])|开个?刃|怎么个拿法|怎么拿|怎么换|换(?:[一两几]?[把件套匹艘瓶张份个])/g;

// C2类：中性拿取/请求词
const ACQ_MILD_RE = /给我|帮我|拿(?:[一两三几]?[把件套瓶本张份个条匹])|取(?:[一两三几]?[把件套瓶本张份个条匹])|带(?:[一两三几]?[份瓶把件个])|要(?:点|些)/g;

// C3类：进店询货 / 求推荐咨询词
const ACQ_INQUIRE_RE = /推荐|介绍(?:一?[下款本件份把])?|有没有|有啥|还有.{0,4}(?:空房|货|吗)|有卖|有货|卖不卖|卖吗|有售|拿(?:出来)?看看|瞧瞧/g;

// S类：商业场所 / 地点与柜台货架场景词
const SHOP_CONTEXT_RE = /书店|书局|书铺|书摊|铁匠铺|铁艺坊|打铁铺|武器店|武器铺|防具店|防具铺|盔甲店|药铺|药店|药房|药剂店|炼金坊|炼金工坊|炼金铺|附魔坊|附魔店|魔导店|魔导工坊|首饰店|珠宝店|金铺|银楼|裁缝铺|成衣店|布庄|服装店|杂货铺|杂货店|百货店|商行|商铺|铺面|店铺|门店|货栈|交易行|交易所|拍卖行|拍卖场|拍卖会|车马行|马行|马厩|船坞|码头商行|集市|市集|市场|早市|夜市|商业街|贸易区|黑市|地下黑市|奴隶市场|旅馆|旅店|客栈|酒馆|酒楼|餐馆|饭馆|茶馆|诊所|医馆|治疗院|魔导协会|冒险者公会|任务板|委托板|柜台|货架|书架|橱窗|摊位|地摊|货摊|价签|价目表|菜单|酒单|吧台|招牌|账台|收银台/g;

// E类：负向假设/个人叙事减权
const NEGATIVE_HYPO_RE = /如果|要是|可惜|根本没有|没有卖|没卖|不卖|不买|买不起|没钱买|买不到|听说|据说|本来想|曾经|要是有|希望能|真想有/;
const NEGATIVE_NARR_RE = /从背包|从怀里|从腰间|掏出|拿出|拔出|插回|捡到|拾到|递给|献给|送给|擦了擦|笑了笑|看着我|走过|手里有|打听看看|真漂亮|在哪儿打|够不着|只是回去拿|付过定金|丢了/;
const DEICTIC_RE = /这[把件套副瓶本张个条座辆架艘匹份]|那[把件套副瓶本张个条座辆架艘匹份]|这个|那个|上述|刚才|同款|一样|再来|再做|它/g;

function spanDist(a, b) {
  if (a.end <= b.pos) return b.pos - a.end;
  if (b.end <= a.pos) return a.pos - b.end;
  return 0;
}

function collectSpans(re, s) {
  const out = [];
  re.lastIndex = 0;
  for (const m of s.matchAll(re)) out.push({ word: m[0], pos: m.index, end: m.index + m[0].length });
  return out;
}

function scoreShopContext(body, location, hasAction) {
  const cap = hasAction ? 22 : 12;
  let locPts = 0, locNote = '';
  const locStr = String(location || '');
  if (locStr) {
    const locHits = collectSpans(SHOP_CONTEXT_RE, locStr);
    if (locHits.length) {
      locPts = cap;
      locNote = `场景(地点「${locHits.at(-1).word}」)+${locPts}`;
    }
  }
  let bodyPts = 0, bodyNote = '';
  const bodyStr = String(body || '');
  if (bodyStr) {
    const hits = collectSpans(SHOP_CONTEXT_RE, bodyStr);
    if (hits.length) {
      const last = hits.at(-1);
      const distFromEnd = Math.max(0, bodyStr.length - last.end);
      const baseAtt = Math.exp(-distFromEnd / ATTENTION_DECAY_SCALE);
      const nearDistinct = new Set(hits.filter(h => (bodyStr.length - h.end) <= 200).map(h => h.word));
      const effAtt = nearDistinct.size >= 2 ? Math.min(1, baseAtt * 1.15) : baseAtt;
      bodyPts = Math.min(cap, Math.round(cap * effAtt));
      if (bodyPts > 0) {
        const labelWords = nearDistinct.size >= 2 ? [...nearDistinct].slice(-2).join('/') : last.word;
        bodyNote = `场景(正文「${labelWords}」距末${distFromEnd}字 ×${baseAtt.toFixed(2)})+${bodyPts}`;
      }
    }
  }
  if (locPts >= bodyPts && locPts > 0) return { pts: locPts, note: locNote };
  if (bodyPts > 0) return { pts: bodyPts, note: bodyNote };
  return { pts: 0, note: '' };
}

function compactJobMatrix(cat, regionPct, illegal = false) {
  const lines = [cat === '岗位工资'
    ? '岗位工资（未指明工种，列出 T1～T3 各岗位中坚月薪；括号内为学徒／大师）'
    : (illegal
      ? '契约赎身（未指明工种，下表为非法异族黑市 T1～T3 中坚买断价，已含 50 倍黑市溢价，严禁再乘 50；常规许可契约按本表 1/50 计）'
      : '契约赎身（未指明工种，列出 T1～T3 许可契约中坚买断价；非法异族黑市按许可价 50 倍计）')
  ];
  for (const jName of jobs) {
    const segs = [];
    for (const tier of ['T1', 'T2', 'T3']) {
      if (cat === '岗位工资') {
        const lo = safeRun({ category: cat, tier, skill: '学徒', regionPct, details: { job: jName } }, true).月生产工资;
        const mid = safeRun({ category: cat, tier, skill: '中坚', regionPct, details: { job: jName } }, true).月生产工资;
        const hi = safeRun({ category: cat, tier, skill: '大师', regionPct, details: { job: jName } }, true).月生产工资;
        segs.push(`${tier} ${mid}(${lo}/${hi})`);
      } else {
        const r = safeRun({ category: cat, tier, skill: '中坚', regionPct, details: { job: jName, illegal } }, true);
        segs.push(`${tier} ${r.整单报价}`);
      }
    }
    lines.push(`${jName}：${segs.join('｜')}`);
  }
  return lines.join('\n');
}

function compactBountyMatrix(regionPct) {
  const lines = ['地下悬赏（目标层级 T1～T4 当地中心基准；可依防卫风险在 0.1～10× 区间调整；T5+无常规价）'];
  for (const kind of ['暗杀', '绑架', '情报']) {
    const segs = ['T1', 'T2', 'T3', 'T4'].map(tier => {
      const r = safeRun({ category: '地下悬赏', tier, regionPct, details: { kind } }, true);
      return `${tier} ${r.整单报价}`;
    });
    lines.push(`${kind}${kind === '绑架' ? '(默认2×)' : ''}：${segs.join('｜')}`);
  }
  return lines.join('\n');
}

function compactEquipMatrix(regionPct) {
  const lines = ['设备购置（每工位整套基准，按中坚档；多工位按工位数乘算，复杂编制请在产业账本精算）'];
  for (const [label, ind] of [['锻造工坊', '金属锻造'], ['手工/裁缝', '普通手工'], ['炼金/附魔阵', '魔炼附魔'], ['灶炉餐饮', '餐饮加工'], ['旅宿客房', '客房']]) {
    const segs = [];
    for (const tier of ['T1', 'T2', 'T3']) {
      const r = safeRun({ category: '设备购置', tier, skill: '中坚', regionPct, details: { industry: ind, capacity: 1 } }, true);
      if (r.整单报价) segs.push(`${tier} ${r.整单报价}`);
    }
    if (segs.length) lines.push(`${label}：${segs.join('｜')}`);
  }
  return lines.join('\n');
}

function specFor(cat, s, transaction) {
  const p = profiles.get(cat);
  const regionPct = transaction.market.pct;
  if (p) return craftTable(p, s, transaction);
  if (cat === '产业月结') return '产业月结：按名下产业核准账单；未登记的编制请在账本试算。';
  if (cat === '地皮' || cat === '房产') {
    const place = s.match(/城市核心|大城市|城市|城镇|村镇|村庄|荒野/)?.[0];
    const area = s.match(/(\d+(?:\.\d+)?)\s*(?:㎡|平方米|平米|平方)/)?.[1];
    const selected = place ? [place] : ['村庄', '村镇', '城镇', '城市核心'];
    const grade = s.match(/低价|高价/)?.[0] || '普通';
    const rates = selected.map(settlement => {
      const d = { settlement, grade, outskirts: /郊外|外围|郊区/.test(s) };
      if (area && cat === '地皮') d.landArea = area;
      const buildingType = Object.keys(buildRates).find(b => s.includes(b));
      const floors = s.match(/(?:共|总高|总计|总层数)?\s*(\d+)\s*层/)?.[1];
      const floorArea = s.match(/(?:建筑面积|建面)\s*(\d+(?:\.\d+)?)\s*(?:㎡|平)/)?.[1];
      const landArea = s.match(/占地\s*(\d+(?:\.\d+)?)\s*(?:㎡|平)/)?.[1];
      if (cat === '房产' && place && buildingType && ((landArea && floorArea) || (area && floors))) {
        const dim = landArea && floorArea ? { landArea, floorArea } : { area, floors };
        const house = runSingle({ category: cat, details: { ...d, ...dim, buildingType }, regionPct }, true);
        if (house.房产规格假设) return house.房产规格假设 + '，房地合价 ' + house.整单报价 + '，月租 ' + house.实结月租;
      }
      const r = runSingle({ category: '地皮', details: d, regionPct }, true);
      return r.每平方米地价 ? settlement + ' ' + r.每平方米地价 + '/㎡' + (d.landArea ? '，' + area + '㎡地款 ' + r.整单报价 + '、月净地租 ' + r.实结月净地租 : '') : settlement + ' 依权属议定';
    });
    const extraBuild = cat === '房产' && !rates.some(x => x.includes('房地合价'))
      ? '\n' + buildConstructionSummary(regionPct) + '房地合价÷600 为基准月租。'
      : '';
    return cat + '（' + grade + '档） ' + rates.join('；') + extraBuild;
  }
  if (cat === '设备购置') return compactEquipMatrix(regionPct);
  if (cat === '台位短租') return equipRentTable(regionPct);
  const need = {
    '黑灰产估值': '须按对应常规品基准价乘以渠道倍率（0.1～10×）',
    '材料登记': 'T3及以下免收；T4/T5 按料值 10%～30%（默认 20%）补办徽记',
    '成员拓印': '公会成员首份免费或按对应成品基准 1% 计费',
    '稀缺估值': 'T5 拔尖品按同规格基准 1～10×；T6 神话以同规格 T5 十倍为起点',
    '组合工序': '多道复合工艺请在账本「快捷估价 / 定制台」逐道填写或按各工序累加',
    '停业实账': '按当期销售额减工资、材料、折旧与渠道费实算',
    '未定价': '唯一品或无参照奇物依剧情议定',
    '日常常识标品': '此类普通酒水或平价日用标品优先沿用《大陆经济常识参考》标价并按当地物价折算，勿按高档餐饮或定制工时虚高报价'
  };
  if (need[cat]) return cat + '：' + need[cat] + '。';

  const job = s.match(/魔炼|工匠|冒险|驻守|体力/)?.[0];
  if ((cat === '岗位工资' || cat === '契约赎身') && !job) {
    return compactJobMatrix(cat, regionPct, /非法异族/.test(s));
  }
  if (cat === '地下悬赏' && !/暗杀|刺杀|绑架|情报|买凶/.test(s)) {
    return compactBountyMatrix(regionPct);
  }

  const rows = [];
  const graded = ['公会委托', '即学技能书', '岗位工资', '契约赎身'].includes(cat);
  for (const tier of (cat === '公会注册' ? ['T1'] : TIERS.slice(0, 5))) {
    const cells = [];
    for (const skill of (graded ? rankNames(tier) : ['中坚'])) {
      const details = { job, kind: s.includes('情报') ? '情报' : s.includes('绑架') ? '绑架' : '暗杀', illegal: /非法异族/.test(s) };
      const r = safeRun({ category: cat, tier, skill, regionPct, details }, true);
      if (r.月生产工资) cells.push(r.月生产工资);
      else if (r.整队基准榜示) cells.push(r.整队基准榜示);
      else if (r.大陆基准规格带) {
        const local = regionInfo({ regionPct }).q;
        cells.push(priceBand(num(r.大陆基准规格带[0]).mul(local), num(r.大陆基准规格带[1]).mul(local)) + '/' + r.单位);
      } else if (r.基准单价) cells.push(r.基准单价 + (graded ? '' : '/' + r.单位));
    }
    if (cells.length) rows.push(tier + ' ' + cells.join(' / '));
  }
  if (graded) rows.unshift('按学徒 / 中坚 / 大师（T5 偏下 / 均线 / 拔尖）');
  if (cat === '公会委托') rows.unshift('单人榜示，按各阶标准任务中点');
  if (cat === '即学技能书') rows.unshift('每册；T5名作另议，T6仅作剧情估值');
  if (cat === '地下悬赏') rows.unshift('每单；T5及以上无常规价');
  if (cat === '岗位工资') rows.unshift(job + '，每人月薪');
  if (cat === '契约赎身') rows.unshift(job + (/非法异族/.test(s) ? '，非法异族渠道，每人（备查：许可契约按 1/50）' : '，许可契约，每人（备查：非法异族按 50 倍）'));
  return cat + ' ' + (rows.join('；') || '此规格无通用价格，依设定议定。');
}

function uniqueHitsByRecency(hits, preferTail = false) {
  const ordered = preferTail ? [...hits].reverse() : hits;
  const seen = new Set();
  const out = [];
  for (const h of ordered) {
    if (!seen.has(h.dedupeKey)) {
      seen.add(h.dedupeKey);
      out.push(h);
    }
  }
  return out;
}

const CLAUSE_NEG_DROP_RE = /^(?:我)?(?:不要|不买|别要|别买|别算|不算|不用|免了|去掉|撤掉|取消)/;
const FOREGROUND_INTERACT_RE = /递来|递给|拿出|取出|摊开|摆上|摆在|放在|推到|推给|指着|指了指|举起|捧出|展示|翻出|亮出|拿着|捧着|柜台|柜上|桌上|架上|面前|手里/;
const BACKGROUND_ENV_RE = /门外|街外|窗外|远处|外面|传来|声响|声音|驶过|路过|墙边|拴着|飘来|掠过/;

// 对正文末尾 360 字内的候选商品做前景交互焦点打分（柜台递出/摊开 +50，门外/声响/拴着 -40），消灭无关环境描写抢指代
function pickForegroundBodyHits(body) {
  if (!body) return { hits: [], source: '', sample: '' };
  const tail = body.length > 360 ? body.slice(-360) : body;
  const tailHits = hitsIn(tail);
  if (tailHits.length) {
    const sentences = tail.split(/[。！？!?\n]+/).filter(x => x.trim());
    const scored = tailHits.map(h => {
      const sent = sentences.find(st => st.includes(h.word)) || tail;
      const distFromEnd = Math.max(0, tail.length - h.end);
      let focus = Math.round(20 * Math.exp(-distFromEnd / 200));
      if (FOREGROUND_INTERACT_RE.test(sent)) focus += 50;
      if (BACKGROUND_ENV_RE.test(sent)) focus -= 40;
      return { hit: h, focus, sent };
    });
    const maxFocus = Math.max(...scored.map(x => x.focus));
    // 若存在明确前景焦点（>=25），过滤掉明显背景音（比最高分低 >=35 的项）
    const kept = scored
      .filter(x => maxFocus < 25 ? true : x.focus >= maxFocus - 35)
      .sort((a, b) => (b.focus - a.focus) || (b.hit.pos - a.hit.pos))
      .map(x => x.hit);
    return { hits: kept, source: '正文前景焦点', sample: tail };
  }
  const fullHits = hitsIn(body);
  if (fullHits.length) return { hits: fullHits, source: '上文正文', sample: body };
  return { hits: [], source: '', sample: '' };
}

function splitUserClauses(user) {
  return user
    .split(/(?:[，,。；;！!？?\n]|以及|还有|同时|(?=(?:再|顺便|另外)(?:买|卖|要|来|整|弄|租|雇|问|给)))/)
    .map(x => x.trim())
    .filter(Boolean);
}

// ==================== v1.0.2 成熟中文 NLU 混合架构（PrefixTrie + Intl.Segmenter + 局部小句槽框架 + 头名词词根分类） ====================

// 1) 标准中文分词（浏览器/Node 原生 ICU Intl.Segmenter，零外链依赖、毫秒级延迟）
const zhSegmenter = (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function')
  ? new Intl.Segmenter('zh-CN', { granularity: 'word' })
  : null;

// 2) 高效前缀树（Prefix Trie）：统一承载「领域词库 + 动作谓语 + 粘合防误拆保护词」，O(n) 最长优先匹配
class PrefixTrie {
  constructor() { this.root = Object.create(null); }
  insert(word, info) {
    let node = this.root;
    for (const ch of word) node = node[ch] || (node[ch] = Object.create(null));
    if (!node.$ || (info.prio || 0) >= (node.$.prio || 0)) node.$ = { word, info };
  }
  longestMatch(str, start) {
    let node = this.root, best = null;
    for (let i = start; i < str.length; i++) {
      node = node[str[i]];
      if (!node) break;
      if (node.$) best = { word: node.$.word, info: node.$.info, end: i + 1 };
    }
    return best;
  }
}

const nluTrie = new PrefixTrie();
for (const [w, cat] of dictionary.entries()) {
  nluTrie.insert(w, { kind: 'ITEM', cat, prio: 3 });
}
for (const [w, grp] of WORD_TO_MULTI_GROUP.entries()) {
  nluTrie.insert(w, { kind: 'ITEM', cat: MULTI_SENSE_GROUPS[grp]?.defaultCat || '金属锻造', group: grp, prio: 4 });
}

// 3) 装载「不可拆粘合保护词」（彻底消灭“别墅→别”、“雇佣兵/雇主→雇”、“搞丢→搞”、“整理/整个→整”、“没必要把→要把”、“便宜了→便宜”误拆）
const GLUE_SAFE_WORDS = [
  '咖啡馆', '茶馆', '饭馆', '餐馆', '酒馆', '旅馆', '妓院', '书店', '药店', '武器店', '防具店', '交易行', '商行', '拍卖行',
  '雇佣兵', '雇主', '拍卖场', '拍卖会', '买卖', '做买卖', '好生意', '谈生意', '没生意', '没什么生意',
  '别人', '别处', '别的', '别致', '别样', '别离', '别扭', '别针', '分别', '区别', '特别', '告别', '鉴别', '派别', '级别', '性别',
  '整理', '整顿', '整齐', '整洁', '整个', '整整', '整蛊', '整体', '整夜', '整天', '整月', '整年', '整套',
  '必要', '没必要', '有必要', '不必', '需要', '想要', '正要', '将要',
  '搞丢', '搞错', '搞砸', '搞半天', '搞不好', '搞鬼', '搞清楚', '搞明白', '搞定',
  '卖萌', '卖弄', '卖力', '卖命', '卖乖', '卖关子', '卖破绽', '出卖', '背叛出卖',
  '买不起', '买不到', '卖不出', '卖不掉', '占便宜', '讨便宜', '便宜了'
];
for (const w of GLUE_SAFE_WORDS) {
  if (!dictionary.has(w)) nluTrie.insert(w, { kind: 'GLUE_SAFE', prio: 5 });
}
const GLUE_SAFE_MASK_RE = new RegExp(GLUE_SAFE_WORDS.slice().sort((a, b) => b.length - a.length).join('|'), 'g');

// 4) 装载核心交易动作谓语进入前缀树（移除战斗高频词裸「出手」，保留明确出售短语；新增「选购」「打包起来」）
const ACTION_LEXICON = [
  ['BUY',    ['购买', '采购', '采买', '选购', '添置', '置办', '买下', '买点', '买些', '去买', '想买', '要买', '再买', '顺便买', '盘下', '打包起来', '给我打包', '一并打包', '买']],
  ['SELL',   ['卖掉', '卖给', '出售', '出手卖', '脱手', '变卖', '典当', '销赃', '回收', '收购', '转手卖', '拿去卖', '卖']],
  ['REPAIR', ['修理', '维修', '修补', '修缮', '保养', '打磨', '开刃', '重铸', '翻新', '修好']],
  ['RENT',   ['租用', '租借', '租住', '包租', '包车', '租车', '包船', '租船', '包艇', '租房', '租铺', '借炉', '借用', '投宿', '住店', '开房', '租']],
  ['HIRE',   ['雇佣', '聘请', '招募', '招聘', '招收', '请一位', '雇一位', '招个', '雇']],
  ['JOB',    ['找工作', '找份工作', '找一份工作', '找份别的工作', '找一份别的工作', '打工', '应聘', '求职', '谋生']],
  ['REG',    ['公会注册', '注册冒险者', '登记成', '注册成']],
  ['DEPOSIT',['交定金', '付定金', '给定金', '交订金', '付订金', '付押金', '交押金', '结账', '买单', '付钱', '付款']],
  ['DINE',   ['请客吃饭', '吃顿好的', '吃一顿', '吃顿饭', '吃个晚餐', '吃个午饭', '吃晚餐', '吃午餐', '吃点甜品', '吃甜点', '下馆子', '点菜']],
  ['QUOTE',  ['多少钱', '什么价', '怎么卖', '怎么收费', '怎么收钱', '值多少钱', '值几个钱', '报价', '报个价', '估价', '估值', '核价', '算价', '计价', '试算', '精算', '开个价', '工费怎么算', '工费多少', '船票怎么算', '怎么算钱']]
];
for (const [act, list] of ACTION_LEXICON) {
  for (const w of list) {
    const existing = nluTrie.longestMatch(w, 0);
    if (existing && existing.end === w.length && existing.info.kind === 'ITEM') {
      existing.info.act = act;
    } else {
      nluTrie.insert(w, { kind: 'ACT', act, prio: w.length >= 2 ? 4 : 1 });
    }
  }
}

// 5) 双轨分词器：Trie 最长专名优先 + Intl.Segmenter 自然词边界对齐
function tokenizeClause(s) {
  const segBounds = new Map();
  if (zhSegmenter) {
    for (const seg of zhSegmenter.segment(s)) {
      segBounds.set(seg.index, { end: seg.index + seg.segment.length, isWord: Boolean(seg.isWordLike) });
    }
  }
  const tokens = [];
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) { i++; continue; }
    const tm = nluTrie.longestMatch(s, i);
    const sb = segBounds.get(i);

    if (tm && (tm.word.length >= 2 || !sb || sb.end === i + 1 || (tm.info.kind === 'ACT' && sb.end === i + 2 && /^[一二两三四五六七八九十几半个瓶把件套副张本些点了过着]$/.test(s[i + 1])))) {
      tokens.push({ text: tm.word, pos: i, end: tm.end, ...tm.info });
      i = tm.end;
      continue;
    }
    if (sb) {
      const segText = s.slice(i, sb.end);
      // 防止 Intl.Segmenter 将「就买/只买/先卖/都租」等「副词+单字核心动词」粘合成单一 WORD 而吞掉核心交易动词
      if (segText.length === 2 && /^[就只先再都才来去刚又还也]$/.test(segText[0])) {
        const subAct = nluTrie.longestMatch(s, i + 1);
        if (subAct && subAct.end === i + 2 && subAct.info.kind === 'ACT') {
          tokens.push({ text: segText[0], pos: i, end: i + 1, kind: 'WORD' });
          tokens.push({ text: subAct.word, pos: i + 1, end: i + 2, ...subAct.info });
          i = i + 2;
          continue;
        }
      }
      tokens.push({ text: segText, pos: i, end: sb.end, kind: sb.isWord ? 'WORD' : 'PUNCT' });
      i = sb.end;
      continue;
    }
    tokens.push({ text: ch, pos: i, end: i + 1, kind: 'CHAR' });
    i++;
  }
  return tokens;
}

// 6) 中心词根分类表（Head-Noun Taxonomy）——仅在当前小句具备有效交易/求职/核价框架时激活兜底
const HEAD_NOUN_RULES = [
  { re: /(?:潜行|夜行|隐匿|伪装|防寒|轻便|刺客|游侠|盗贼).{0,3}(?:装备|行装|行头|外罩|罩衫|衣|服|斗篷)/g, cat: '皮布护甲', prio: 3 },
  { re: /(?:附魔|魔导|魔法|元素|秘银|符文|恒温).{0,4}(?:装备|武器|防具|道具|器皿|水晶|炖锅|锅|壶|器)/g, cat: '魔炼附魔', prio: 3 },
  { re: /(?:[^\s，,。；;！!？?、的这那枚颗把件个副套瓶张本]{0,4})?(?:留影|录音|传讯|照明|恒温|探测|占卜|窥视|投影).{0,3}(?:水晶|道具|器|石|匣)/g, cat: '魔炼附魔', prio: 4 },
  { re: /(?:整蛊|易容|伪装|迷幻|催眠|烟雾|闪光|炼金).{0,4}(?:道具|喷雾|药粉|炸弹|匣|器皿|瓶)/g, cat: '炼金道具', prio: 3 },
  { re: /(?:星铜|琉璃|玻璃|蒸馏|实验|炼金).{0,4}(?:器皿|器具|器材|工具|瓶)/g, cat: '炼金道具', prio: 3 },
  { re: /(?:奥数|奥术|魔导|金银|魔法|秘银|星尘|元素)?.{0,3}粉尘|(?:高级|高阶|稀有|魔兽|魔导)材料/g, cat: '野外魔材', prio: 3 },
  { re: /(?:魔|灵|深海|高阶|稀有|龙|妖).{0,4}(?:药材|材料|矿石|草药|晶石)/g, cat: '野外魔材', prio: 3 },
  { re: /[一二两三四五六七八九十几半\d]+(?:瓶|杯|壶|碗|罐)(?:清水|饮用水|矿泉水|白水|凉水|热水|温水|水)(?!晶|银|泥|果|粉|墨|晶球)/g, cat: '日常常识标品', prio: 4 },
  { re: /[一二两三四五六七八九十几半\d]+(?:瓶|剂|支|管)(?:[^\s，,。；;！!？?、]{1,5})(?:水|露|饮|液)(?<!墨水|胶水|香水|泪水|汗水|口水)/g, cat: '标准药剂', prio: 3 },
  { re: /(?:药材|草药|香料|矿石|木料|石料|皮料|布料|食材)/g, catFn: w => w === '食材' ? '餐饮加工' : '常规农矿木草', prio: 2 },
  { re: /(?:海图|星图|地图|古籍|手札|典籍)/g, cat: '杂书', prio: 3 },
  { re: /(?:发条|炼金|精致|小)?(?:木偶|人偶|玩偶)|(?:木|铜|铁|银|首饰|机关)?匣子?/g, cat: '普通手工', prio: 2 },
  { re: /(?:炖锅|铁锅|铜锅|汤锅|煎锅|铜壶|铁壶|水壶)/g, cat: '金属锻造', prio: 2 },
  { re: /(?:宅邸|府邸|官邸|祖宅|老宅|旧宅|家宅|庄园|别墅|院落|铺子|商铺|店面|公寓|房产)/g, cat: '房产', group: 'building', prio: 3 },
  { re: /(?:午饭|午餐|晚饭|晚餐|早饭|早餐|便饭|大餐|盛宴|酒席|宴席|茶点|糕点|甜点|甜品|咖啡|夜宵|宵夜)/g, cat: '餐饮加工', prio: 2 },
  { re: /(?:武器|兵刃|刀剑)/g, cat: '标准剑', prio: 2 },
  { re: /(?:重甲|板甲)/g, cat: '重型全身护甲', prio: 2 },
  { re: /(?:铠甲|铁甲|钢甲|盾牌)/g, cat: '金属护具', prio: 2 },
  { re: /(?:护甲|防具|皮甲|软甲)/g, cat: '皮布护甲', prio: 2 },
  { re: /(?:道具|药剂|魔药)/g, catFn: w => w === '道具' ? '炼金道具' : '标准药剂', prio: 2 }
];

const STRUCTURAL_SLOT_RULES = [
  {
    name: '公会/协会注册登记',
    re: /(?:公会|协会|行会).{0,12}(?:登记|注册|办证|考取)|(?:登记|注册)(?:成|为)?.{0,8}(?:冒险者|炼金师|施法者|学徒|会员)/g,
    act: 'REG', cat: '公会注册', score: 95
  },
  {
    name: '求职应聘岗位薪资',
    re: /(?:找(?:一?份)?(?:别的|长期|包食宿)?[^，,。；;！!？?]{0,12}(?:工作|活计|差事))|(?:招收[^，,。；;！!？?]{0,18}(?:助手|帮工|学徒|伙计|护卫|顾问|施法者|法师|学者|教授))|(?:(?:干干|当个?|做个?|应聘|谋一份).{0,6}(?:护卫|保镖|助手|顾问|教师|伙计|店员|学徒|厨师|佣兵))/g,
    act: 'JOB', cat: '岗位工资', score: 90
  },
  {
    name: '接取公会委托',
    re: /(?:接(?:下|取|上)?|承接).{0,8}(?:委托|悬赏|任务)|(?:把|将).{1,18}(?:委托|任务).{0,4}交给我|签下.{0,6}(?:委托|悬赏)/g,
    act: 'BUY', cat: '公会委托', score: 95
  },
  {
    name: '预付雇佣/情报定金',
    re: /(?<!已|已经)(?:交|付|给|预付|先付)(?!过).{0,4}(?:定金|订金|押金|诚意金)/g,
    act: 'DEPOSIT',
    catFn: fullText => /情报|打探|探底|潜入|摸进|暗中|暗巷|私活|黑市|水鬼|买凶|灭口/.test(fullText) ? '地下悬赏' : '公会委托',
    score: 88
  },
  {
    name: '旅宿入住多晚',
    re: /(?:租?住)[一二两三四五六七八九十\d]{1,2}个?(?:晚上|晚|夜|天)/g,
    act: 'RENT', cat: '房产', group: 'building', score: 92
  },
  {
    name: '邀约正式用餐宴请',
    re: /请(?:你们?[两三几]?个?|你|自己|大家|她|他|各位)?.{0,8}(?:吃(?:一?顿|顿好的|大餐|饭|午饭|午餐|晚饭|晚餐|甜点|甜品|点心|宵夜|夜宵)|喝(?:咖啡|茶|酒))|去.{1,14}(?:吃顿好的|吃一?顿饭?|吃晚饭|吃晚餐|吃午饭|吃午餐|吃点甜品?|吃饭|下馆子|吃点)/g,
    act: 'DINE', cat: '餐饮加工', score: 85
  }
];

function maskRelativeModifiers(clause) {
  return clause.replace(
    /(?:昨天|前天|上周|上个月|去年|上次|以前|之前|曾经|早已|已经|刚才|父亲|母亲|祖父|朋友|亲手|自己)(?:[^，,。；;！!？?“”"（）()]{0,8}?)(?:买的|卖的|炼制的|打造的|锻造的|缝制的|调配的|送的|留下的|给我的|买给我的)/g,
    m => '□'.repeat(m.length)
  );
}

function extractClauseItems(clause, allowHeadFallback = false) {
  const cleanedVenue = !/(?:买下|盘下|收购|建|盖|开).{0,4}(?:交易行|商行|撮合厅)/.test(clause)
    ? clause.replace(/(?:去|到|在|往|进|回)(?:交易行|商行|公会厅馆|撮合厅)/g, m => '□'.repeat(m.length))
    : clause;
  const baseHits = hitsIn(cleanedVenue).map(h => {
    const mClf = h.word.match(/^(?:[一两二三四五六七八九十百千万几半]+)?[枚颗株根支条只道口顶面盏尊](?=.{2,})/);
    if (mClf && !dictionary.has(h.word)) {
      const cut = mClf[0].length;
      return { ...h, word: h.word.slice(cut), pos: h.pos + cut };
    }
    return h;
  });
  if (!allowHeadFallback) return baseHits;

  const cands = [...baseHits];
  for (const rule of HEAD_NOUN_RULES) {
    rule.re.lastIndex = 0;
    for (const m of cleanedVenue.matchAll(rule.re)) {
      const word = m[0];
      const pos = m.index, end = pos + word.length;
      const cat = rule.catFn ? rule.catFn(word) : rule.cat;
      const grp = rule.group || WORD_TO_MULTI_GROUP.get(word) || null;
      cands.push({
        cat, word, pos, end,
        group: grp, dedupeKey: grp ? 'multi:' + grp : cat,
        priority: rule.prio || 2
      });
    }
  }
  cands.sort((a, b) => ((b.end - b.pos) - (a.end - a.pos)) || ((b.priority || 1) - (a.priority || 1)) || (a.pos - b.pos));
  const merged = [];
  for (const c of cands) {
    if (merged.some(a => c.pos < a.end && a.pos < c.end)) continue;
    merged.push(c);
  }
  merged.sort((a, b) => a.pos - b.pos);
  return merged;
}

function parseUserSentences(user) {
  const units = [];
  const oocRe = /[（(]([^（）()]{2,80})[）)]/g;
  let om;
  while ((om = oocRe.exec(user)) !== null) {
    units.push({ text: om[1].trim(), isOoc: true });
  }
  const rest = user.replace(oocRe, '。');
  const rawSents = rest.split(/[。！？!?\n“”"「」]+/).map(x => x.trim()).filter(Boolean);
  for (const st of rawSents) {
    units.push({ text: st, isOoc: false });
  }
  return units;
}

const PURE_PROP_ACTION_RE = /(?:整理|理了理|摸了摸|抚过|摩挲|握着|握紧|提着|提起|举起|拔出|插回|收起|收回|戴上|戴稳|戴好|摘下|脱下|穿上|披着|披上|端着|捧着|塞进|揣进|掏出|拿出|取出|递给|交给|还给|送给|献给|擦了擦|拍了拍|按了按)/;
const COUNTERFACTUAL_WISH_RE = /^(?:要是|如果|假如|若是).{1,18}(?:就好了|该多好|多好啊?)$/;
const NEGATED_ACTION_RE = /(?:不买|不卖|不要|不用|不必|无需|没钱买|买不起|买不到|先不买|不想买|没有卖|没卖|不打算买)/;
const NO_MONEY_PHRASE_RE = /(?:没有|没剩|没带|缺|差|花光|剩不了|实在没有|根本没有)多少钱/;
const ABSTRACT_POLISH_RE = /(?:实力|技艺|心性|时间|实践|经验|技巧|功夫|境界|剑术|法术|演技).{0,10}打磨|打磨.{0,6}(?:实力|技艺|心性|经验|技巧|功夫|境界)/;

function analyzeClauseFrame(cl, parentSent, isOoc, shopCtxPts, sentVoc = null) {
  if (!cl) return null;
  if (DECLINE_PRICE_RE.test(cl)) {
    return { declined: true, score: 0, act: 'DECLINE', items: [], detail: '显式跳过核价' };
  }
  if (COUNTERFACTUAL_WISH_RE.test(cl)) {
    return { score: 0, act: 'NONE', items: [], detail: '反事实感叹' };
  }

  const masked = maskRelativeModifiers(cl);
  const glueMasked = masked.replace(GLUE_SAFE_MASK_RE, m => '□'.repeat(m.length));
  const tokens = tokenizeClause(masked);

  // 1) 显式问价 / 算价短语（排除「没有多少钱」这类自述财力句）
  const askSource = NO_MONEY_PHRASE_RE.test(masked) ? masked.replace(NO_MONEY_PHRASE_RE, m => '□'.repeat(m.length)) : masked;
  const askHit = askSource.match(CALC_PRICE_RE)?.[0] || askSource.match(DIRECT_PRICE_RE)?.[0] || askSource.match(PHRASE_RE)?.[0];
  if (askHit && !/(?:曾经|以前|昨天).{0,4}(?:问过|算过|报过)/.test(cl)) {
    const isResale = /回收|收购|卖给(?!我|咱)|出售|二手|脱手|肯出多少/.test(cl);
    const isRepair = /修|修理|维修|修补|保养|工费/.test(cl) && /修|磨|补|保养/.test(parentSent);
    const items = extractClauseItems(cl, true);
    return {
      score: 100,
      passed: true,
      act: isRepair ? 'REPAIR' : (isResale ? 'SELL' : 'QUOTE'),
      resale: isResale,
      trigger: askHit,
      items,
      detail: `小句询价框架「${askHit}」+100`
    };
  }

  // 2) 结构化语义组合槽
  for (const sr of STRUCTURAL_SLOT_RULES) {
    sr.re.lastIndex = 0;
    const sm = sr.re.exec(masked);
    if (sm && !NEGATED_ACTION_RE.test(masked)) {
      const cat = sr.catFn ? sr.catFn(parentSent) : sr.cat;
      const items = extractClauseItems(cl, true);
      const grp = sr.group || null;
      if (!items.some(x => x.cat === cat || (grp && x.group === grp))) {
        items.unshift({ cat, word: sm[0], pos: sm.index, end: sm.index + sm[0].length, group: grp, dedupeKey: grp ? 'multi:' + grp : cat, priority: 3 });
      }
      return {
        score: sr.score,
        passed: sr.score >= INTENT_THRESHOLD,
        act: sr.act,
        resale: false,
        trigger: sm[0],
        items,
        detail: `结构槽「${sr.name}:${sm[0]}」+${sr.score}`
      };
    }
  }

  // 3) 局部否定剔除分句
  if (CLAUSE_NEG_DROP_RE.test(cl) || NEGATED_ACTION_RE.test(masked)) {
    return {
      score: 0,
      passed: false,
      negatedDrop: true,
      act: 'NEG',
      items: extractClauseItems(cl, false),
      detail: `小句否定「${cl.slice(0, 12)}」`
    };
  }

  // 4) 营地自修/自炼/自磨
  const isSelfWork = (SELF_CRAFT_RE.test(masked) || /(?:自己|自行|亲自|随身).{0,8}(?:打磨|磨剑|磨刀|开刃|保养)/.test(masked))
    && !/卖|出售|出手卖|回收/.test(masked);
  if (isSelfWork) {
    return { score: 0, passed: false, act: 'SELF', items: [], detail: '自行修造（非交易）' };
  }

  // 5) 分词 Token 流提取主干交易谓语槽
  const actToken = tokens.find(t => t.kind === 'ACT' || t.act);
  const strongOrder = collectSpans(ACQ_STRONG_RE, glueMasked);
  const mildOrder = collectSpans(ACQ_MILD_RE, glueMasked);
  const inquireOrder = collectSpans(ACQ_INQUIRE_RE, glueMasked);
  const localVocs = collectSpans(MERCHANT_VOCATIVE_RE, cl);
  const vocs = localVocs.length ? localVocs : (sentVoc ? [sentVoc] : []);

  let primaryAct = actToken ? actToken.act : '';
  let triggerWord = actToken ? actToken.text : '';

  if (actToken) {
    const before = masked.slice(Math.max(0, actToken.pos - 10), actToken.pos);
    const after = masked.slice(actToken.end, actToken.end + 6);
    if (PAST_PREFIX_RE.test(before) || PAST_SUFFIX_RE.test(after)) {
      const isDisposal = /把.{1,16}卖了/.test(masked);
      if (!isDisposal) {
        primaryAct = '';
        triggerWord = '';
      }
    }
    if (/^(?:炼制|打造|锻造|铸造|缝制)$/.test(actToken.text) && !vocs.length && shopCtxPts < 15 && !/请|帮我|找.{0,4}(?:铁匠|大师|工坊|店)/.test(masked)) {
      primaryAct = '';
      triggerWord = '';
    }
    // 排除抽象隐喻性「打磨」（如「实力需要更多时间和实践去打磨」）
    if (actToken.text === '打磨' && ABSTRACT_POLISH_RE.test(parentSent) && !extractClauseItems(cl, false).some(x => x.word !== '打磨')) {
      return { score: 0, passed: false, act: 'PROP_NARR', items: [], detail: '抽象隐喻打磨（非维修）' };
    }
    // 排除财力自述句里的「多少钱」
    if (actToken.text === '多少钱' && NO_MONEY_PHRASE_RE.test(masked)) {
      primaryAct = '';
      triggerWord = '';
    }
  }

  if (primaryAct === 'SELL' && /(?:卖|出售|让|转)给(?:我|咱|我们|本小姐|少爷|老夫)/.test(cl)) {
    primaryAct = 'BUY';
  }

  const hasLocalHypo = /(?:如果|要是|假如|倘若|若是|若非|听说|据说|本来想|曾经)/.test(masked);

  if (primaryAct && !hasLocalHypo) {
    const isResale = (primaryAct === 'SELL' || /回收|收购|卖给(?!我|咱)|出售|二手|脱手/.test(cl)) && !/(?:卖|出售|让|转)给(?:我|咱|我们)/.test(cl);
    const items = extractClauseItems(cl, true);
    // 动词内在默认品类兜底（如「吃一顿」→餐饮加工，「招收施法者/工作」→岗位工资，「公会注册」→公会注册）
    if (!items.length) {
      if (primaryAct === 'DINE') {
        items.push({ cat: '餐饮加工', word: triggerWord, pos: 0, end: triggerWord.length, group: null, dedupeKey: '餐饮加工', priority: 2 });
      } else if (primaryAct === 'JOB' || (primaryAct === 'HIRE' && /施法者|法师|学者|教授|助手|帮工|学徒|女仆|护卫|佣兵|工匠|人手|工作/.test(parentSent))) {
        items.push({ cat: '岗位工资', word: triggerWord, pos: 0, end: triggerWord.length, group: null, dedupeKey: '岗位工资', priority: 2 });
      } else if (primaryAct === 'REG') {
        items.push({ cat: '公会注册', word: triggerWord, pos: 0, end: triggerWord.length, group: null, dedupeKey: '公会注册', priority: 2 });
      }
    }
    return {
      score: 100,
      passed: true,
      act: primaryAct,
      resale: isResale,
      trigger: triggerWord,
      items,
      detail: `小句交易谓语「${triggerWord}(${primaryAct})」+100`
    };
  }

  // 6) 口语点单 / 进店求推荐框架
  const hasPurePropVerb = PURE_PROP_ACTION_RE.test(masked) && !strongOrder.length && !vocs.length;
  if (hasPurePropVerb) {
    return { score: 0, passed: false, act: 'PROP_NARR', items: [], detail: '随身物品动作描写' };
  }

  const rawItems = extractClauseItems(cl, Boolean(strongOrder.length || vocs.length));
  const topicItems = extractClauseItems(cl, true);
  const deictics = collectSpans(DEICTIC_RE, masked);
  const targets = rawItems.length ? rawItems : deictics;

  let score = 0;
  const notes = [];
  if (vocs.length) { score += 38; notes.push(`招呼「${vocs[0].word.trim()}」+38`); }
  if (strongOrder.length) {
    score += 55; triggerWord = triggerWord || strongOrder[0].word;
    notes.push(`点单「${strongOrder[0].word}」+55`);
  } else if (mildOrder.length) {
    score += 24; triggerWord = triggerWord || mildOrder[0].word;
    notes.push(`请求「${mildOrder[0].word}」+24`);
  } else if (inquireOrder.length && targets.length) {
    score += 22; triggerWord = triggerWord || inquireOrder[0].word;
    notes.push(`询货「${inquireOrder[0].word}」+22`);
  }

  if (rawItems.length) { score += 28; notes.push(`标的「${rawItems[0].word}」+28`); }
  else if (deictics.length && (strongOrder.length || mildOrder.length || inquireOrder.length)) {
    score += 16; notes.push(`指代「${deictics[0].word}」+16`);
  }

  const acqSpans = strongOrder.length ? strongOrder : mildOrder.length ? mildOrder : inquireOrder;
  if (acqSpans.length && targets.length && !hasLocalHypo) {
    let minD = Infinity;
    for (const a of acqSpans) for (const t of targets) minD = Math.min(minD, spanDist(a, t));
    const mult = strongOrder.length
      ? (minD <= 6 ? 1.45 : minD <= 14 ? 1.2 : 1.0)
      : (minD <= 6 ? 1.35 : minD <= 14 ? 1.15 : 1.0);
    if (mult > 1) {
      const prev = score;
      score = Math.round(score * mult);
      notes.push(`邻近d=${minD} ×${mult}(${prev}→${score})`);
    }
  }

  if (vocs.length && (strongOrder.length || mildOrder.length) && targets.length && !hasLocalHypo) {
    score += 22; notes.push('三元共振+22');
  }

  if (!hasLocalHypo && (acqSpans.length || vocs.length) && shopCtxPts > 0) {
    const effShopPts = acqSpans.length > 0 ? shopCtxPts : Math.min(12, shopCtxPts);
    score += effShopPts;
    notes.push(`场景+${effShopPts}`);
  }

  if (hasLocalHypo) {
    score -= 65; notes.push('小句假设模态-65');
  }

  return {
    score,
    passed: score >= INTENT_THRESHOLD,
    act: score >= INTENT_THRESHOLD ? 'ORDER' : 'NONE',
    resale: false,
    trigger: triggerWord || (vocs[0]?.word?.trim() || ''),
    items: score >= INTENT_THRESHOLD ? rawItems : [],
    passiveItems: topicItems,
    detail: `${score}/${INTENT_THRESHOLD}（${notes.join('｜') || '无交易槽'}）`
  };
}

function scan(input, messages = []) {
  const rawUser = String(input.user || '');
  const user = cleanInput(rawUser), body = cleanInput(input.body);
  const market = input.overrideMarket || localMarket(input.location || '', messages);
  const result = { market, reason: '', trigger: '', intentScore: 0, intentDetail: '', hits: [], omitted: [], sheet: '' };
  const done = reason => Object.assign(result, { reason });
  if (!user) return done('缺少本轮玩家文字。');

  if (priceIntent(user) === 'declined') {
    result.intentDetail = '0/80（玩家显式跳过核价）';
    return done('玩家明确跳过核价。');
  }

  const shopCtx = scoreShopContext(body, input.location || '', true);
  const units = parseUserSentences(rawUser);

  let bestFrame = null;
  let bestSentText = '';
  const activeDirect = [];
  const negatedDirect = [];
  const focalNarrItems = []; // 记录玩家本轮旁白里明确「指了指/看向柜台」指向的焦点物品（解决本轮内先指物、后台词说「这玩意儿什么价」的自回指！）

  for (const unit of units) {
    const unitClean = cleanInput(unit.text);
    if (!unit.isOoc && /(?:指了指|指着|看向|望向|端详|打量|拿起).{0,20}(?:柜台|架上|摊位|丝绒垫|橱窗|摆出)/.test(unitClean)) {
      focalNarrItems.push(...extractClauseItems(unitClean, true).map(h => ({ ...h, clauseText: unitClean })));
    }
    const subClauses = splitUserClauses(unitClean);
    const sentFrames = [];
    const sentPassiveItems = [];
    // 句首称呼语（如「老板，有没有什么技能书推荐？」）在同一句内共享给后续分句
    const sentVocs = collectSpans(MERCHANT_VOCATIVE_RE, unitClean);
    const leadVoc = sentVocs.length ? sentVocs[0] : null;

    for (const cl of subClauses) {
      const f = analyzeClauseFrame(cl, unitClean, unit.isOoc, shopCtx.pts, leadVoc);
      if (!f) continue;
      if (f.declined) {
        result.intentDetail = '0/80（玩家显式跳过核价）';
        return done('玩家明确跳过核价。');
      }
      sentFrames.push({ cl, f });
      if (f.negatedDrop && f.items?.length) {
        for (const h of f.items) negatedDirect.push({ ...h, clauseText: cl, clauseResale: false });
      } else if (f.passiveItems?.length) {
        sentPassiveItems.push(...f.passiveItems.map(h => ({ ...h, clauseText: cl })));
      }
    }

    // 「把 [宾语] …，其它全部 [卖掉]」句式：若同句末尾是明确 SELL 谓语且前分句是「把…」前置宾语，将前分句标的统一归为 SELL！
    const hasBaSellTail = /^["“「]?把/.test(unitClean) && sentFrames.some(x => x.f.passed && x.f.act === 'SELL' && (!x.f.items || !x.f.items.length));

    let inheritedAct = null;
    for (const { cl, f } of sentFrames) {
      if (f.passed) {
        if (hasBaSellTail && f.act === 'ORDER') {
          // 「把昨天炼制的魔药除了留一瓶最好的，其它全部卖掉」中「留一瓶」是排除状语，主干动作是尾句 SELL！
          for (const h of (f.items || [])) {
            activeDirect.push({ ...h, clauseText: unitClean, clauseResale: true });
          }
          continue;
        }
        inheritedAct = f;
        if (!bestFrame || f.score >= bestFrame.score) { bestFrame = f; bestSentText = unitClean; }
        if (f.items?.length) {
          for (const h of f.items) {
            activeDirect.push({ ...h, clauseText: cl, clauseResale: Boolean(f.resale) });
          }
        } else if (sentPassiveItems.length) {
          for (const h of sentPassiveItems) {
            activeDirect.push({ ...h, clauseResale: Boolean(f.resale) });
          }
        }
      } else if (inheritedAct && !f.negatedDrop && f.act !== 'PROP_NARR' && f.act !== 'SELF') {
        // 同一句话内紧随 BUY/SELL 主句后的并列名词短语分句（splitUserClauses 已切掉「还有/以及」），自动继承前分句交易方向
        const conjItems = extractClauseItems(cl, true);
        if (conjItems.length && !/(?:如果|要是|假如)/.test(cl)) {
          for (const h of conjItems) {
            activeDirect.push({ ...h, clauseText: cl, clauseResale: Boolean(inheritedAct.resale) });
          }
        }
      }
      if (!bestFrame || f.score > bestFrame.score) { bestFrame = f; bestSentText = unitClean; }
    }
  }

  let direct = activeDirect;
  if (!direct.length && negatedDirect.length && bestFrame?.passed && /它|这|那/.test(user)) {
    direct = negatedDirect;
  }

  if (!direct.length && /有什么|有啥|看看.{0,5}(新货|稀罕货|好货|奇物|菜单|委托板)/.test(user) && bestFrame?.act !== 'QUOTE') {
    result.intentDetail = '0/80（陈列浏览，未指明商品）';
    return done('尚未指明商品，留给剧情陈列。');
  }

  if (!bestFrame || !bestFrame.passed) {
    result.intentScore = bestFrame ? bestFrame.score : 0;
    result.intentDetail = bestFrame ? bestFrame.detail : '0/80（无交易信号）';
    result.trigger = bestFrame?.trigger || '';
    return done('未达到交易意图阈值（' + result.intentDetail + '）。');
  }

  result.intentScore = bestFrame.score;
  result.intentDetail = bestFrame.detail;
  result.trigger = bestFrame.trigger;

  let hits = direct, source = '玩家', sample = user, preferTail = false;
  if (!hits.length) {
    const checkSpan = bestSentText || user;
    const hasPronoun = /(?:这|那)[一两二三四五六七八九十几半]?[把件套副瓶本张个条座辆架艘匹份间]|这个|那个|这玩意儿?|那玩意儿?|这东西|那东西|它|上述|刚才|上面|前面|前述|同款|一样|再来|再做|上一位/.test(checkSpan);
    const isShortQuery = /^(?:请|帮我|麻烦|给我|一并|全部|都|老板|店主|掌柜|再|重新|精确|一下|算算|算一下|算价|计价|核价|报价|估价|询价|问价|多少钱|什么价|怎么卖|值几个钱|算我多少|肯出多少|便宜点|打个折|打包起来|打包|包起来|结账|买单|要了|买了|[啊呢呀吧，。！？?！\s])+$/u.test(checkSpan);
    if (!hasPronoun && !isShortQuery) return done('未识别交易标的。');

    if (focalNarrItems.length) {
      hits = focalNarrItems; source = '玩家本轮指代'; sample = user; preferTail = true;
    } else {
      const fg = pickForegroundBodyHits(body);
      if (fg.hits.length) {
        hits = fg.hits; source = fg.source; sample = fg.sample; preferTail = false;
      } else {
        const previous = cleanInput(input.previous || '');
        const prevHits = hitsIn(previous);
        if (prevHits.length) { hits = prevHits; source = '上轮玩家'; sample = previous; preferTail = false; }
      }
    }
    if (!hits.length) return done('明确询价，但正文与玩家文字均未命中分类词。');
  }

  const orderedHits = [];
  const seenKey = new Set();
  for (const h of (preferTail ? [...hits].reverse() : hits)) {
    const dirKey = h.dedupeKey + '|' + (h.clauseResale ? 'R' : 'B');
    if (!seenKey.has(dirKey)) {
      seenKey.add(dirKey);
      orderedHits.push(h);
    }
  }

  const hasRepairFeeCue = (/修好|修理费|维修费|修补费/.test(user) || bestFrame.act === 'REPAIR') && !/新买|买一把|打造一把/.test(user);
  if (hasRepairFeeCue && !orderedHits.some(h => h.cat === '金属维修')) {
    const gearIdx = orderedHits.findIndex(h => ['标准剑', '金属护具', '重型全身护甲', '皮布护甲', '金属锻造'].includes(h.cat) || h.group === 'armor');
    if (gearIdx >= 0) {
      orderedHits[gearIdx] = { ...orderedHits[gearIdx], cat: '金属维修', group: null, dedupeKey: '金属维修' };
    }
  }

  const fallbackResale = Boolean(bestFrame.resale) || /回收|收购|卖给(?!我|咱)|出售|二手|脱手/.test(user);
  for (const hit of orderedHits.slice(0, 3)) {
    const clause = hit.clauseText || sample.split(/以及|还有|同时|[和与。；;\n，,、]/).find(v => v.includes(hit.word)) || hit.word;
    const specText = source === '玩家' ? (orderedHits.length === 1 && !negatedDirect.length ? user : clause) : (user + ' ' + clause);
    const itemResale = source === '玩家' && hit.clauseText != null ? Boolean(hit.clauseResale) : fallbackResale;
    let outCat, outTable;
    if (hit.group && MULTI_SENSE_GROUPS[hit.group]) {
      const routed = MULTI_SENSE_GROUPS[hit.group].route(specText, { market, resale: itemResale }, hit.word);
      outCat = routed.category; outTable = routed.table;
    } else {
      outCat = hit.cat; outTable = specFor(hit.cat, specText, { market, resale: itemResale });
    }
    if (!result.hits.some(x => x.table === outTable || (x.table.includes(outTable) && outTable.length > 40))) {
      result.hits.push({ category: outCat, word: hit.word, source, resale: itemResale, table: outTable });
    }
  }
  result.omitted = orderedHits.slice(3).map(h => h.cat);
  result.sheet = '<本轮计价参考>\n'
    + market.label + '；按完整前文核对用途、品质、熟练度与是否客供材料，仅报适用价。区间表为同类典型规格；既有约定价优先；台词与旁白严禁出现公式、系数或本标签字样。\n'
    + result.hits.map(h => h.table).join('\n')
    + (result.omitted.length ? '\n其余品类沿用常识价。' : '')
    + '\n</本轮计价参考>';
  return done('触发本地参考表（来源：' + source + '）。');
}


// ==================== 产业账本、MVU 异步安全落盘与生命周期管理 ====================

function gameDate(s) {
  const m = String(s || '').match(/(\d{1,6})\s*(?:年[-\s]*|[-/])(\d{1,2})\s*(?:月[-\s]*|[-/])(\d{1,2})/);
  if (!m || +m[2] < 1 || +m[2] > 12 || +m[3] < 1 || +m[3] > 31) return null;
  return { month: +m[1] * 12 + +m[2] - 1, day: +m[3] };
}
function period(n) { return Math.floor(n / 12) + '年' + (n % 12 + 1) + '月'; }

function snapshot(chat, end = chat.length) {
  let state = null, stateId = -1, book = null, lastAsstMes = '';
  for (let i = end - 1; i >= 0; i--) {
    const m = chat[i], v = m?.variables?.[m.swipe_id ?? 0];
    if (!lastAsstMes && m && !m.is_user && !m.is_system && typeof m.mes === 'string') lastAsstMes = m.mes;
    if (!state && v?.stat_data) { state = v.stat_data; stateId = i; }
    if (!book && v?.[LEDGER]) book = v[LEDGER];
    if (state && book && lastAsstMes) break;
  }
  const time = state?.世界?.时间;
  const date = gameDate(time);
  let priorDate = null;
  for (let i = stateId - 1; i >= 0; i--) {
    const m = chat[i]; if (m?.is_user || m?.is_system) continue;
    const prev = gameDate(m?.variables?.[m.swipe_id ?? 0]?.stat_data?.世界?.时间);
    if (!prev) continue;
    if (chat[stateId]?.is_user && i === stateId - 1 && prev.month === date?.month && prev.day === date.day) continue;
    priorDate = prev; break;
  }
  const location = extractLocationFallback(state?.世界?.地点, lastAsstMes);
  return { book: book || { revision: 0, shops: [] }, stateId, state, date, priorDate, location };
}

function suggestedIndustry(shop) {
  // 若老存档保存的是旧细分行业（如 原矿初冶 / 成衣礼服），编辑时原样保留其底层核算键，绝不因改名悄悄切换利润系数！
  if (shop?.industry && profiles.has(shop.industry)) return shop.industry;
  if (shop?.industry) return canonicalIndustryId(shop.industry);
  const totals = new Map();
  for (const row of shop?.staff || []) {
    const k = canonicalIndustryId(row.category);
    totals.set(k, (totals.get(k) || 0) + Number(row.count));
  }
  return [...totals].sort((a, b) => b[1] - a[1])[0]?.[0] || '金属锻造';
}
function legacyJob(row) {
  if (!row.category) return '随产业';
  const p = profiles.get(row.category);
  if (!p) return '随产业';
  return jobs[typeof p.job === 'function' ? p.job(gradeIndex(row.tier)) : p.job];
}
const CHAIN_LINKS = [
  { id: 'raw_supply', pct: 15, label: '原料直供链', a: ['常规农矿木草'], b: ['金属锻造', '普通手工', '餐饮加工', '砖木精筑'] },
  { id: 'magic_loop', pct: 20, label: '魔材炼金闭环', a: ['野外魔材'], b: ['魔炼附魔', '专业诊疗', '大型魔导载具'] },
  { id: 'trade_logistics', pct: 15, label: '产销物流协同', a: ['金属锻造', '普通手工', '魔炼附魔', '大型魔导载具', '砖木精筑', '野外魔材', '常规农矿木草', '餐饮加工', '技能练习书'], b: ['固定撮合厅馆', '车马内河', '列车远洋客运', '浮空承运'] },
  { id: 'security_escort', pct: 10, label: '武装护航协同', a: ['佣兵安保'], b: ['野外魔材', '车马内河', '列车远洋客运', '浮空承运', '固定撮合厅馆', '欢场服务'] },
  { id: 'hospitality_bundle', pct: 10, label: '食宿文娱联动', a: ['客房'], b: ['餐饮加工', '欢场服务'] }
];

function computeChainSynergy(shop, allShops = []) {
  const selfInd = canonicalIndustryId(shop?.industry || shop?.staff?.[0]?.category);
  const others = (Array.isArray(allShops) ? allShops : []).filter(s => s && (shop?.id ? s.id !== shop.id : s.name !== shop?.name));
  if (!others.length) return { pct: 0, links: [] };
  let pct = 0;
  const links = [];
  for (const rule of CHAIN_LINKS) {
    let partner = null;
    if (rule.a.includes(selfInd)) partner = others.find(o => rule.b.includes(canonicalIndustryId(o.industry || o.staff?.[0]?.category)));
    else if (rule.b.includes(selfInd)) partner = others.find(o => rule.a.includes(canonicalIndustryId(o.industry || o.staff?.[0]?.category)));
    if (partner) {
      pct += rule.pct;
      links.push({ label: rule.label, pct: rule.pct, partner: partner.name });
    }
  }
  return { pct: Math.min(ADV_CHAIN_MAX, pct), links };
}

function clampStoryAdv(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.max(ADV_STORY_MIN, Math.min(ADV_STORY_MAX, Math.round(n)));
}

function shopQuote(shop, allShops = []) {
  check(shop.name.trim() && shop.name.length <= 50, '请填 1～50 字的产业名');
  check(Number.isInteger(+shop.day) && +shop.day >= 1 && +shop.day <= 28, '收账日限 1～28 日');
  let owners = 0;
  for (const row of shop.staff) {
    check(profiles.has(shop.industry || row.category), '请选择已有产业业态');
    check([0, 1].includes(Number(row.ownCount)), '本人上岗数只能是 0 或 1');
    owners += Number(row.ownCount);
  }
  check(owners <= 1, '老板只能计入一个生产岗位。人数已包含老板本人。');
  const syn = computeChainSynergy(shop, allShops);
  const storyAdv = clampStoryAdv(shop.advantagePct ?? 0);
  const r = runSingle({
    category: '产业月结',
    regionPct: shop.regionPct,
    details: { industry: shop.industry, staff: shop.staff, ownerManages: shop.manages, advantagePct: storyAdv, chainPct: syn.pct }
  });
  r._synergy = syn;
  return r;
}
function currentDue(shop, date, allShops = []) {
  if (!date) return null;
  const last = date.month - (date.day < shop.day ? 1 : 0);
  const count = last - shop.next + 1;
  if (count <= 0) return null;
  const r = shopQuote(shop, allShops), unit = r[businessExact].floor();
  return { first: shop.next, last, count, unit, amount: (BigInt(unit) * BigInt(count)).toString(), desc: period(shop.next) + '至' + period(last) };
}
function bill(shop, date, allShops = []) {
  const current = currentDue(shop, date, allShops);
  const parts = [...(shop.arrears || []), ...(current ? [current] : [])];
  if (!parts.length) return null;
  return {
    last: parts.at(-1).last,
    count: parts.reduce((n, p) => n + p.count, 0),
    amount: parts.reduce((n, p) => n + BigInt(p.amount), 0n).toString(),
    desc: parts.map(p => p.desc + '（' + p.count + '期 × ' + p.unit + '）').join('、')
  };
}
function settleShopAccrued(target, date, allShops = []) {
  if (!target || !date) return;
  const accrued = currentDue(target, date, allShops);
  if (accrued) {
    (target.arrears ??= []).push(accrued);
    target.next = accrued.last + 1;
  }
}
function settleAllShopsAccrued(shops, date) {
  if (!Array.isArray(shops) || !date) return;
  for (const sh of shops) {
    try { settleShopAccrued(sh, date, shops); } catch {}
  }
}
function remodel(target, config, date, allShops = []) {
  const industryChanged = canonicalIndustryId(target.industry) !== canonicalIndustryId(config.industry);
  if (industryChanged) settleAllShopsAccrued(allShops, date);
  else settleShopAccrued(target, date, allShops);
  for (const key of ['name', 'industry', 'day', 'regionPct', 'manages', 'staff', 'advantagePct']) {
    if (own(config, key)) target[key] = key === 'advantagePct' ? clampStoryAdv(config[key]) : config[key];
  }
}

const safeLabel = s => String(s).replace(/[<> \r\n]+/g, ' ').trim().slice(0, 50);

// 极简名录摘要（每店仅占约 15 字，供模型了解玩家名下产业与当前优势）+ 单店独立 try/catch 账单
function billText(snap, user) {
  const shops = snap.book?.shops || [];
  if (!shops.length) return '';
  const blocks = [];
  const briefItems = [];
  const lines = [];
  const explicit = /盘账|月结|收账|分红|收租|调整工坊|名下产业|产业链|产业优势/.test(user);
  const valuation = /估值|市值|值多少|值几个钱|能卖多少|卖掉|出售|转让|收购|买下|改造/.test(user);
  for (const shop of shops) {
    try {
      const syn = computeChainSynergy(shop, shops);
      const storyAdv = clampStoryAdv(shop.advantagePct ?? 0);
      const indMeta = industryMeta(shop.industry);
      const advTag = `剧情优势${storyAdv >= 0 ? '+' : ''}${storyAdv}%` + (syn.pct > 0 ? `｜产业链+${syn.pct}%` : '');
      briefItems.push(`${safeLabel(shop.name)}(${indMeta.id}｜${advTag})`);

      const askingValue = valuation && (user.includes(shop.name) || /名下产业|名下工坊|我的产业|产业估值/.test(user) || (shops.length === 1 && /这家店|这间店|这间工坊|这支佣兵团/.test(user)));
      const due = bill(shop, snap.date, shops);
      const notifyDue = due && (explicit || !snap.priorDate || snap.priorDate.month - (snap.priorDate.day < shop.day ? 1 : 0) < due.last);
      const q = (askingValue || explicit || notifyDue) ? shopQuote(shop, shops) : null;
      if (q) lines.push(`${safeLabel(shop.name)} 整体产业参考估值 ${q.产业估值}（总优势 ${q.产业优势总计}）`);
      if (notifyDue) lines.push(safeLabel(shop.name) + ' ' + due.desc + '，待收 ' + due.amount);
      else if (explicit && q) lines.push(safeLabel(shop.name) + ' 月所得 ' + q[businessExact].floor() + '；' + (snap.date ? '下次 ' + period(shop.next) + shop.day + '日' : '游戏日期未识别'));
    } catch (err) {
      console.warn('[阿一串经济学 v1.0.4] 跳过异常产业条目：', shop?.name, err?.message || err);
    }
  }
  if (briefItems.length) {
    blocks.push('<名下产业简表>\n' + briefItems.join('；') + '\n</名下产业简表>');
  }
  if (lines.length) {
    blocks.push('<名下产业核准账单>\n' + lines.join('\n') + '\n仅作待收或查询；钱袋由玩家在面板确认时更新，正文不得重复记款。\n</名下产业核准账单>');
  }
  return blocks.join('\n');
}

// 解析模型在幕后区输出的 <ayc_adv shop="..." delta="+15" reason="..."/>（亦兼容 <产业优势 产业="..." 变动="..." 原因="..."/>）
// 安全规则：① 仅读取 </UpdateVariable> 之后或 <recorder_after_format> 内的幕后区，强制剥离 <gametxt> 正文；
//          ② 数值须整串匹配，拒绝 +15foo 等畸形值；③ 同楼层同一产业多条标签先汇总再统一限幅 [-30, +30]；④ 精确全名匹配。
const ADV_TAG_RE = /<(?:ayc_adv|产业优势)(?=[\s/>])([^>]*?)\/?>(?:\s*<\/(?:ayc_adv|产业优势)>)?/gi;
const normalizeShopName = s => String(s || '').trim().replace(/^[「『《"“'‘]+|[」』》"”'’]+$/g, '').trim();

function extractAdvRegion(text) {
  if (!text || typeof text !== 'string') return '';
  let src = text;
  const uvMatches = [...src.matchAll(/<\/UpdateVariable>/gi)];
  if (uvMatches.length) {
    const last = uvMatches.at(-1);
    src = src.slice(last.index + last[0].length);
  } else {
    const raf = src.match(/<recorder_after_format>([\s\S]*?)<\/recorder_after_format>/i);
    if (raf) src = raf[1];
  }
  return src.replace(/<gametxt>[\s\S]*?<\/gametxt>/gi, '');
}

function parseAdvTags(text) {
  const region = extractAdvRegion(text);
  if (!region) return [];
  const merged = new Map();
  ADV_TAG_RE.lastIndex = 0;
  let m;
  while ((m = ADV_TAG_RE.exec(region)) !== null) {
    const attrs = m[1] || '';
    const getAttr = names => {
      for (const nm of names) {
        const rm = new RegExp(nm + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i').exec(attrs);
        if (rm) return (rm[1] ?? rm[2] ?? rm[3] ?? '').trim();
      }
      return '';
    };
    const shop = normalizeShopName(getAttr(['shop', '产业', 'name']));
    const rawDelta = getAttr(['delta', '变动', 'change', 'val']);
    const reason = getAttr(['reason', '原因', 'desc']).slice(0, 80);
    const numMatch = rawDelta.match(/^([+-]?\d+(?:\.\d+)?)%?$/);
    if (!shop || !numMatch) continue;
    const rawNum = Math.round(Number(numMatch[1]));
    if (!Number.isFinite(rawNum) || rawNum === 0) continue;
    const rec = merged.get(shop) || { shop, rawSum: 0, reasons: [] };
    rec.rawSum += rawNum;
    if (reason && !rec.reasons.includes(reason)) rec.reasons.push(reason);
    merged.set(shop, rec);
  }
  const out = [];
  for (const rec of merged.values()) {
    const delta = Math.max(-ADV_DELTA_LIMIT, Math.min(ADV_DELTA_LIMIT, rec.rawSum));
    if (delta === 0) continue;
    out.push({ shop: rec.shop, delta, reason: rec.reasons.join('；').slice(0, 80) || '剧情经营表现调整' });
  }
  return out;
}

function findShopByName(shops, rawName) {
  const q = normalizeShopName(rawName);
  if (!q || !Array.isArray(shops)) return null;
  return shops.find(s => normalizeShopName(s.name) === q) || null;
}

const host = (typeof window !== 'undefined' && window.parent && window.parent !== window) ? window.parent : (typeof window !== 'undefined' ? window : globalThis);
const doc = host.document;
const context = () => host.SillyTavern?.getContext?.() || {};
const helper = () => host.TavernHelper || (typeof TavernHelper !== 'undefined' ? TavernHelper : null);
const scope = ctx => String(ctx.getCurrentChatId?.() ?? ctx.chatId ?? '') + '|' + String(ctx.groupId ?? ctx.characterId ?? '');

function isHostGenerating(ctx) {
  if (generating) return true;
  if (typeof ctx.isGenerating === 'function' ? ctx.isGenerating() : ctx.isGenerating) return true;
  try {
    const stopBtn = doc?.getElementById('mes_stop');
    return Boolean(stopBtn && host.getComputedStyle?.(stopBtn)?.display !== 'none' && host.getComputedStyle?.(stopBtn)?.display !== '');
  } catch {
    return false;
  }
}

function stamp(ctx) {
  const chat = ctx.chat || [], m = chat.at(-1);
  return JSON.stringify([scope(ctx), chat.length, m?.send_date, m?.swipe_id || 0, snapshot(chat).book.revision, m?.mes?.slice(-80)]);
}

// 原子化串行事务落盘：钱袋与账本合并单次提交，失败自动补偿回滚 + 流水号幂等锁，彻底杜绝重复入账
function transact(change, expected, { redraw = true, txId = '', ledgerOnly = false } = {}) {
  const task = async () => {
    const ctx = context(), chat = ctx.chat || [], id = chat.length - 1, s = snapshot(chat);
    check(!isHostGenerating(ctx), '请在本轮生成完成后操作。');
    check(id >= 0 && !chat[id].is_user && !chat[id].is_system && s.stateId === id, '请在已有完整 MVU 状态的最新角色回复上操作。');
    check(expected === stamp(ctx), '楼层、分支或账本已变化，请重新打开产业页核对。');
    const th = helper();
    const mvu = host.Mvu;
    const hasUpdateVars = typeof th?.updateVariablesWith === 'function';
    const hasMvuReplace = typeof mvu?.getMvuData === 'function' && typeof mvu?.replaceMvuData === 'function';
    check(hasUpdateVars || hasMvuReplace, '当前酒馆助手缺少楼层变量更新接口。');

    const money = s.state?.主角?.金钱;
    const bookCopy = JSON.parse(JSON.stringify(s.book));
    if (txId) {
      const paidList = Array.isArray(bookCopy.paidTx) ? bookCopy.paidTx : [];
      check(!paidList.includes(txId), '该笔收益已入账，已拦截重复收款。');
    }
    const delta = change(bookCopy, s);
    let nextMoney = null;
    if (delta !== null) {
      check(Number.isSafeInteger(money), '钱袋格式异常，无法结算。');
      const next = BigInt(money) + BigInt(delta);
      check(next >= 0n && next <= BigInt(Number.MAX_SAFE_INTEGER), '结算金额超出钱袋范围。');
      nextMoney = Number(next);
    }
    if (txId) {
      const paidList = Array.isArray(bookCopy.paidTx) ? bookCopy.paidTx : [];
      paidList.push(txId);
      bookCopy.paidTx = paidList.slice(-60);
    }
    bookCopy.revision = (Number(bookCopy.revision) || 0) + 1;

    check(stamp(context()) === expected, '当前楼层或分支已变化，已取消写入。');

    const target = { type: 'message', message_id: id };
    let atomicDone = false;

    // 路径 1：优先单次原子提交（将钱袋与账本同时写入同一次 MVU replaceMvuData，杜绝半提交）
    if (nextMoney !== null && hasMvuReplace) {
      const rawMvu = mvu.getMvuData(target);
      if (rawMvu?.stat_data?.主角 && Object.prototype.hasOwnProperty.call(rawMvu.stat_data.主角, '金钱')) {
        const mvuData = JSON.parse(JSON.stringify(rawMvu));
        check(mvuData.stat_data.主角.金钱 === money, 'MVU 钱袋余额已变化，请重新核对。');
        mvuData.stat_data.主角.金钱 = nextMoney;
        mvuData[LEDGER] = bookCopy;
        await mvu.replaceMvuData(mvuData, target);

        // 回读校验：确认宿主未过滤掉旁路账本键；若被过滤再补写，补写失败或无备用接口时严格尝试回滚并实测核验余额！
        const tryRollbackMoney = async () => {
          try {
            const rollbackData = JSON.parse(JSON.stringify(mvu.getMvuData(target) ?? mvuData));
            if (rollbackData?.stat_data?.主角) rollbackData.stat_data.主角.金钱 = money;
            await mvu.replaceMvuData(rollbackData, target);
            return snapshot(context().chat || []).state?.主角?.金钱 === money;
          } catch (rbErr) {
            console.error('[阿一串经济学 v1.0.4] 钱袋回滚失败：', rbErr);
            return false;
          }
        };
        const verifySnap = snapshot(context().chat || []);
        if (verifySnap.book?.revision === bookCopy.revision) {
          atomicDone = true;
        } else if (hasUpdateVars) {
          try {
            await th.updateVariablesWith(v => {
              v[LEDGER] = bookCopy;
              return v;
            }, target);
            atomicDone = true;
          } catch (ledgerErr) {
            const rolledBack = await tryRollbackMoney();
            if (rolledBack) {
              throw new Error('账期写入失败，已确认自动回滚钱袋余额，请检查后重试：' + (ledgerErr?.message || ledgerErr));
            }
            throw new Error('【警告】账期写入异常且钱袋回滚未确认，请先核对状态栏钱袋余额，切勿盲目重复收款！原因：' + (ledgerErr?.message || ledgerErr));
          }
        } else {
          const rolledBack = await tryRollbackMoney();
          if (rolledBack) {
            throw new Error('宿主 MVU 未保留账本字段且缺少变量更新接口，已自动回滚钱袋余额。');
          }
          throw new Error('【警告】宿主 MVU 未保留账本字段且钱袋回滚未确认，请先核对状态栏余额，切勿重复收款！');
        }
      }
    }

    // 路径 2：单次 updateVariablesWith 原子写入（不涉及钱袋，或无 MVU 托管楼层）
    if (!atomicDone) {
      if (hasUpdateVars) {
        await th.updateVariablesWith(v => {
          if (nextMoney !== null) {
            check(v?.stat_data?.主角?.金钱 === money, '钱袋格式或余额已变化。');
            v.stat_data.主角.金钱 = nextMoney;
          }
          v[LEDGER] = bookCopy;
          return v;
        }, target);
      } else if (hasMvuReplace && !ledgerOnly) {
        const mvuData = JSON.parse(JSON.stringify(mvu.getMvuData(target) ?? {}));
        mvuData[LEDGER] = bookCopy;
        await mvu.replaceMvuData(mvuData, target);
      }
    }

    let saveWarning = '';
    try {
      await ctx.saveChat?.();
    } catch (err) {
      saveWarning = '自动存档失败，请手动保存聊天或稍后重试：' + (err?.message || err);
      console.warn('[阿一串经济学 v1.0.4] ' + saveWarning);
    }

    if (redraw && nextMoney !== null && typeof th?.refreshOneMessage === 'function') {
      try { await th.refreshOneMessage(id); } catch (err) {
        console.warn('[阿一串经济学 v1.0.4] 重绘楼层状态栏失败：', err);
      }
    }
    return { book: bookCopy, nextMoney, saveWarning };
  };

  const queued = (host[COMMIT_QUEUE_KEY] || Promise.resolve()).catch(() => {}).then(task);
  host[COMMIT_QUEUE_KEY] = queued.catch(() => {});
  return queued;
}

let generating = false, turn = null, attachment = null, lastTrace = null, ui = null, opener = null;
let entryMode = 'float', menuObserver = null, menuClickHandler = null, menuRepairTimer = null;

// ensureMenuEntryAttached 由 v2.1.0 UI 模块提供

function stopMenuWatch() {
  if (menuRepairTimer) { clearTimeout(menuRepairTimer); menuRepairTimer = null; }
  if (menuObserver) { try { menuObserver.disconnect(); } catch {} menuObserver = null; }
  if (menuClickHandler && doc?.removeEventListener) {
    doc.removeEventListener('click', menuClickHandler, true);
    menuClickHandler = null;
  }
}

function startMenuWatch() {
  stopMenuWatch();
  if (!doc?.body) return;
  const MO = host.MutationObserver || (typeof MutationObserver !== 'undefined' ? MutationObserver : null);
  if (typeof MO === 'function') {
    menuObserver = new MO(() => {
      if (entryMode !== 'menu' || menuRepairTimer) return;
      if (opener?.isConnected && opener.parentElement?.id === 'extensionsMenu') return;
      menuRepairTimer = setTimeout(() => {
        menuRepairTimer = null;
        ensureMenuEntryAttached();
      }, 60);
    });
    menuObserver.observe(doc.body, { childList: true, subtree: true });
  }
  menuClickHandler = e => {
    const t = e?.target;
    if (t && typeof t.closest === 'function' && t.closest('#extensionsMenuButton')) {
      ensureMenuEntryAttached();
    }
  };
  doc.addEventListener('click', menuClickHandler, true);
}

// placeEntry 由 v2.1.0 UI 模块提供

const getDraft = () => doc?.querySelector('#send_textarea')?.value || '';

function inputs(chat, preview = false, mode = 'normal') {
  let end = chat.length;
  const draft = preview ? getDraft() : '';
  const last = chat.at(-1);
  if (!draft && (mode === 'swipe' || mode === 'regenerate' || (!preview && mode === 'normal' && !last?.is_user))) {
    while (end && !chat[end - 1]?.is_user) end--;
  }
  const slice = chat.slice(0, end), snap = snapshot(slice);
  const visible = slice.filter(m => m && !m.is_system && typeof m.mes === 'string');
  let user = draft, previous = '', body = '';
  if (!user) {
    const u = visible.findLastIndex(m => m.is_user);
    if (u >= 0) { user = visible[u].mes; visible.length = u; }
  }
  body = visible.findLast(m => !m.is_user)?.mes || '';
  previous = visible.findLast(m => m.is_user)?.mes || '';
  return { user, body, previous, location: snap.location, snap, end, isDraft: Boolean(draft) };
}

function compose(input, attached = '', messages = []) {
  const report = scan(input, messages);
  const account = billText(input.snap, input.user);
  const blocks = [report.sheet, attached, account].filter(Boolean);
  return { ...report, presented: blocks.join('\n') };
}

// 兼容单件、多工序、房产、地皮、雇员月薪、悬赏、公会委托等全部专项的核准报价块生成
function quoteBlock(r, extraNote = '') {
  const reg = r.地区物价百分数 || 0;
  let line = '';
  if (r.月生产工资) {
    line = `${safeLabel(r.品目)}；${r.层级}${r.熟练度}${r.岗位}，地区 ${reg}%，每人月薪 ${r.月生产工资}${extraNote ? '；' + extraNote : ''}。`;
  } else if (r.房产规格假设) {
    line = `${safeLabel(r.品目)}；${r.房产规格假设}，地区 ${reg}%，房地合价 ${r.整单报价}，实结月租 ${r.实结月租}。`;
  } else if (r.计价面积平方米) {
    line = `${safeLabel(r.品目)}；${r.地价来源} ${r.计价面积平方米}㎡，地区 ${reg}%，地款 ${r.整单报价}，月净地租 ${r.实结月净地租}。`;
  } else if (r.整队实结榜示) {
    line = `${safeLabel(r.品目)}；${r.层级}${r.熟练度}×${r.数量}人（${r.委托工时假设}），地区 ${reg}%，整队榜示 ${r.整队实结榜示}，委托方实付 ${r.委托方实付总额}。`;
  } else {
    const spec = r.工序摘要 || [r.层级, r.熟练度, r.类目, r.单位标准人时].filter(Boolean).join('·') || r.类目;
    const pctNote = (Number(r.情境百分数 || 0) || Number(r.口胡百分数 || 0))
      ? `，情境 ${r.情境百分数 || 0}%，交涉 ${r.口胡百分数 || 0}%`
      : '';
    line = `${safeLabel(r.品目)}；${spec}；数量 ${r.数量 || 1} ${r.单位 || ''}，${r.材料归属假设 || r.专项前提 || r.市场渠道假设 || '按所列规格'}，地区 ${reg}%${pctNote}。整单 ${r.整单报价}${extraNote ? '（' + extraNote + '）' : ''}。`;
  }
  return '<核准报价>\n' + line + '仅报价，交割时才入账。\n</核准报价>';
}

function boundAttachment(ctx, input, preview = false) {
  if (!attachment || attachment.scope !== scope(ctx)) return '';
  const chat = ctx.chat || [], a = attachment;
  if (a.anchor && (chat[a.base - 1] !== a.anchor || (a.anchor.swipe_id ?? 0) !== a.swipe || a.anchor.mes !== a.anchorText)) return '';
  if (preview && input.isDraft && chat.length === a.base) return a.text;
  if (input.end !== a.base + 1 || !chat[a.base]?.is_user) return '';
  if (!a.user) { if (!preview) a.user = chat[a.base]; }
  else if (chat[a.base] !== a.user) return '';
  return a.text;
}

function attachQuote(text) {
  const ctx = context(), chat = ctx.chat || [], anchor = chat.at(-1);
  check(!isHostGenerating(ctx), '请在本轮生成结束后附单。');
  attachment = { scope: scope(ctx), base: chat.length, anchor, anchorText: anchor?.mes, swipe: anchor?.swipe_id ?? 0, text };
}

// 定位本轮真实玩家消息的正上方（Depth 1），彻底避开末尾破甲词 / PHI / 伪对话与 Assistant Prefill
function findPromptInsertIndex(messages, userText) {
  if (!Array.isArray(messages) || !messages.length) return 0;
  const norm = s => String(s || '').replace(/\s+/g, '').trim();
  const target = norm(userText);
  if (target) {
    const probe = target.length > 24 ? target.slice(-24) : target;
    for (let k = messages.length - 1; k >= 0; k--) {
      if (messages[k]?.role !== 'user') continue;
      const mt = norm(msgText(messages[k]));
      if (mt === target || (probe.length >= 6 && mt.includes(probe)) || (mt.length >= 6 && target.includes(mt))) {
        return k;
      }
    }
  }
  for (let k = messages.length - 1; k >= 0; k--) {
    if (messages[k]?.role === 'user') return k;
  }
  let i = messages.length;
  while (i > 0 && messages[i - 1]?.role === 'assistant') i--;
  return i;
}

function mount() {
  for (const k of LEGACY_KEYS) {
    if (typeof host[k] === 'function') {
      try { host[k](); } catch {}
    }
  }
  const ctx = context(), es = ctx.eventSource, et = ctx.eventTypes || ctx.event_types || {}, bindings = [];
  try { ctx.unregisterFunctionTool?.('destiny_economy'); } catch {}

  const on = (name, fn) => { if (et[name] && es) { es.on(et[name], fn); bindings.push([et[name], fn]); } };

  on('GENERATION_STARTED', (type, _opts, dry) => {
    if (dry) return;
    generating = true;
    turn = ['normal', 'regenerate', 'swipe'].includes(type || 'normal') ? { type: type || 'normal', scope: scope(context()) } : null;
  });

  on('CHAT_COMPLETION_PROMPT_READY', data => {
    if (!turn || data?.dryRun || !Array.isArray(data?.chat) || scope(context()) !== turn.scope) return;
    try {
      const messages = data.chat;
      if (!messages.some(m => msgText(m).includes('<经济叙事总则>'))) return;
      const curCtx = context(), input = inputs(curCtx.chat || [], false, turn.type);
      const report = compose(input, boundAttachment(curCtx, input), messages);
      lastTrace = report;
      if (!report.presented || messages.some(m => msgText(m) === report.presented)) return;
      const insertAt = findPromptInsertIndex(messages, input.user);
      messages.splice(insertAt, 0, { role: 'system', content: report.presented });
    } catch (e) {
      console.warn('[阿一串经济学 v1.0.4] 本轮沿用常识价。', e?.message || e);
    }
  });

  const onReplySettled = () => {
    turn = null;
    generating = false;
    setTimeout(refreshFabBadge, 260);
    scheduleAdvProcess(1200, 0);
  };
  on('GENERATION_ENDED', onReplySettled);
  on('MESSAGE_RECEIVED', onReplySettled);
  on('MESSAGE_SWIPED', () => scheduleAdvProcess(1200, 0));
  on('GENERATION_STOPPED', () => { turn = null; generating = false; cancelAdvProcess(); setTimeout(refreshFabBadge, 120); });
  on('CHAT_CHANGED', () => { turn = null; generating = false; attachment = null; lastTrace = null; cancelAdvProcess(); closePanel(); clearAdvToasts(); setTimeout(() => { refreshFabBadge(); cleanLegacyCapsules(); }, 220); });

  currentTheme = readSavedTheme();
  advCapsuleMode = readAdvCapsuleMode();
  if (doc?.createElement) {
    doc.getElementById('ayc-economy-fab')?.remove();
    opener = doc.createElement('button');
    opener.id = 'ayc-economy-fab';
    opener.type = 'button';
    opener.setAttribute('aria-label', '打开阿一串经济学账本');
    opener.title = '阿一串经济学';
    opener.onclick = () => {
      if (opener._justDragged && Date.now() - opener._justDragged < 240) return;
      if (entryMode === 'menu') {
        const menu = doc.querySelector('#extensionsMenu');
        if (menu) menu.style.display = 'none';
      }
      if (ui) closePanel(); else openPanel();
    };
    let savedEntry = 'float';
    try { savedEntry = host.localStorage?.getItem(ENTRY_STORAGE_KEY) || savedEntry; } catch {}
    placeEntry(savedEntry);
  }

  const detach = () => {
    stopMenuWatch();
    stopFabDrag();
    cancelAdvProcess();
    clearAdvToasts();
    doc?.getElementById('ayc-adv-toast-host')?.remove?.();
    for (const [e, fn] of bindings) (es.removeListener || es.off).call(es, e, fn);
    closePanel();
    opener?.remove?.();
    opener = null;
    fabBadge = null;
    fabStyleEl?.remove?.();
    fabStyleEl = null;
    if (host[HOOK_KEY] === detach) delete host[HOOK_KEY];
  };
  host[HOOK_KEY] = detach;
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('pagehide', detach, { once: true });
  }
}

// ==================== 独立前端面板（v2.0.3 简化易用重构版） ====================

const CRAFT_GROUPS = [
  { group: '武器与防具', items: ['标准剑', '金属锻造', '金属护具', '重型全身护甲', '皮布护甲', '金属维修'] },
  { group: '炼金、附魔与魔导', items: ['标准药剂', '魔炼附魔', '现成器具附魔', '炼金道具', '饰品坯', '嵌石首饰', '通信终端', '大型魔导载具'] },
  { group: '衣食住行与服务', items: ['粗布衣', '成衣礼服', '餐饮加工', '增益料理', '客房', '通铺', '车马内河', '列车远洋客运', '浮空承运', '专业诊疗', '欢场服务'] },
  { group: '建筑施工与书籍图纸', items: ['简屋施工', '砖木精筑', '附魔建筑', '杂书', '技能练习书', '生产加值书', '装备药剂图纸', '载具建筑图纸'] },
  { group: '农矿、魔材与通用手工', items: ['普通手工', '野外魔材', '常规农矿木草', '原矿初冶', '粗粮', '民生轻作'] }
];

function validTiersForProfile(p) {
  const out = [];
  for (let i = 0; i < 5; i++) {
    const j = typeof p.job === 'function' ? p.job(i) : p.job;
    const m = typeof p.market === 'function' ? p.market(i) : p.market;
    const hasHours = p.hours ? p.hours[i] != null : p.fallbackHours?.[i] != null;
    if (wages[i]?.[j] && markets[m]?.[i] && hasHours) out.push(TIERS[i]);
  }
  return out.length ? out : ['T1'];
}

function spanTextFor(p, tierStr) {
  const i = gradeIndex(tierStr);
  const span = p.hours?.[i] ?? p.fallbackHours?.[i];
  if (Array.isArray(span)) return `参考 ${span[0]}～${span[1]}h`;
  if (typeof span === 'number') return `标准 ${span}h`;
  return '类比工时';
}

// ==================== v2.1.0 全新羊皮纸 UI + 可拖动圆形 € 悬浮窗 + 红点徽标 + 三大入口 ====================

const THEME_STORAGE_KEY = 'ayc_economy_theme';
const FAB_POS_STORAGE_KEY = 'ayc_economy_fab_pos';
const ADV_CAPSULE_STORAGE_KEY = 'ayc_economy_adv_capsule';
let advCapsuleMode = 'show'; // 'show' | 'silent'

function readAdvCapsuleMode() {
  try {
    const v = host.localStorage?.getItem(ADV_CAPSULE_STORAGE_KEY);
    if (v === 'silent' || v === 'show') return v;
  } catch {}
  return 'show';
}
let advProcessTimer = null;

function cancelAdvProcess() {
  if (advProcessTimer) { clearTimeout(advProcessTimer); advProcessTimer = null; }
}

function scheduleAdvProcess(delayMs = 1200, attempt = 0) {
  cancelAdvProcess();
  advProcessTimer = setTimeout(() => {
    advProcessTimer = null;
    processLatestAdvTags(attempt);
  }, delayMs);
}

function saveAdvCapsuleMode(mode) {
  advCapsuleMode = mode === 'silent' ? 'silent' : 'show';
  try { host.localStorage?.setItem(ADV_CAPSULE_STORAGE_KEY, advCapsuleMode); } catch {}
  if (advCapsuleMode === 'silent') clearAdvToasts();
  cleanLegacyCapsules();
}

// 彻底撤出 .mes_text：仅清理旧版本遗留胶囊，绝不往任何聊天消息 DOM 内插节点，100% 保护原卡状态栏与正则美化
function cleanLegacyCapsules() {
  if (!doc?.querySelectorAll) return;
  try {
    doc.querySelectorAll('.ayc-adv-capsule-wrap').forEach(x => x.remove());
  } catch {}
}

function clearAdvToasts() {
  try {
    const box = doc?.getElementById('ayc-adv-toast-host');
    if (box) box.replaceChildren();
  } catch {}
}

function ensureToastHost() {
  if (!doc?.body) return null;
  let box = doc.getElementById('ayc-adv-toast-host');
  if (!box) {
    box = doc.createElement('div');
    box.id = 'ayc-adv-toast-host';
    doc.body.append(box);
  }
  box.setAttribute('data-theme', currentTheme);
  return box;
}

function showAdvToast(notes) {
  if (advCapsuleMode === 'silent' || !Array.isArray(notes) || !notes.length) return;
  const box = ensureToastHost();
  if (!box) return;
  for (const rec of notes) {
    const card = doc.createElement('div');
    card.className = 'ayc-toast-card' + (rec.delta < 0 ? ' neg' : '');
    const head = doc.createElement('div');
    head.className = 'ayc-toast-head';
    const title = doc.createElement('span');
    title.className = 'ayc-toast-title';
    title.textContent = '✦ 产业优势更新';
    const badge = doc.createElement('span');
    badge.className = 'ayc-toast-badge' + (rec.delta < 0 ? ' neg' : '');
    const sign = rec.delta > 0 ? '+' : '';
    const nextSign = rec.next >= 0 ? '+' : '';
    badge.textContent = rec.delta === 0
      ? `已达上限（累计 ${nextSign}${rec.next}%）`
      : `${sign}${rec.delta}% → 累计 ${nextSign}${rec.next}%`;
    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'ayc-toast-close';
    closeBtn.textContent = '×';
    closeBtn.title = '关闭提示';
    head.append(title, badge, closeBtn);

    const bodyLine = doc.createElement('div');
    bodyLine.className = 'ayc-toast-body';
    bodyLine.textContent = `${rec.shopName} · ${rec.reason}`;

    card.append(head, bodyLine);
    let hideTimer = null;
    const dismiss = () => {
      if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
      card.classList.add('leaving');
      setTimeout(() => card.remove(), 240);
    };
    const armTimer = () => {
      if (hideTimer) clearTimeout(hideTimer);
      hideTimer = setTimeout(dismiss, 5500);
    };
    closeBtn.onclick = e => { e.stopPropagation(); dismiss(); };
    card.onclick = () => {
      dismiss();
      openPanel();
      if (ui?._openShop && rec.shopId) ui._openShop(rec.shopId);
    };
    card.addEventListener('mouseenter', () => { if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; } });
    card.addEventListener('mouseleave', armTimer);
    box.append(card);
    armTimer();
  }
}

async function processLatestAdvTags(attempt = 0) {
  try {
    cleanLegacyCapsules();
    const ctx = context(), chat = ctx.chat || [], id = chat.length - 1;
    if (id < 0 || isHostGenerating(ctx)) return;
    const msg = chat[id];
    if (!msg || msg.is_user || msg.is_system || typeof msg.mes !== 'string') return;
    const tags = parseAdvTags(msg.mes);
    if (!tags.length) return;
    const snap = snapshot(chat);
    if (!snap.book?.shops?.length) return;
    // 若 MVU 尚未完成本楼层变量计算（stateId !== id），绝不抢跑写入，退避等待 MVU 稳定后再重试（最多 3 次）
    if (snap.stateId !== id) {
      if (attempt < 3) scheduleAdvProcess(1000, attempt + 1);
      return;
    }
    const advKey = `adv_${id}_${msg.swipe_id || 0}_${tags.map(t => t.shop + ':' + t.delta).join('|')}`;
    if (Array.isArray(snap.book.appliedAdv) && snap.book.appliedAdv.includes(advKey)) return;
    const expected = stamp(ctx);
    const appliedNotes = [];
    await transact((book, s) => {
      book.appliedAdv = Array.isArray(book.appliedAdv) ? book.appliedAdv : [];
      if (book.appliedAdv.includes(advKey)) return null;
      for (const t of tags) {
        const target = findShopByName(book.shops, t.shop);
        if (!target) continue;
        const prev = clampStoryAdv(target.advantagePct ?? 0);
        const next = clampStoryAdv(prev + t.delta);
        const realDelta = next - prev;
        // 关键防追溯：在改变优势前，先按旧优势把已到期未领的旧月份结转锁定进 arrears！
        if (realDelta !== 0 && s.date) settleShopAccrued(target, s.date, book.shops);
        target.advantagePct = next;
        target.advLogs = Array.isArray(target.advLogs) ? target.advLogs : [];
        target.advLogs.unshift({ delta: realDelta, reqDelta: t.delta, next, reason: t.reason, msgId: id, swipe: msg.swipe_id || 0 });
        target.advLogs = target.advLogs.slice(0, 24);
        appliedNotes.push({ shopId: target.id, shopName: target.name, delta: realDelta, next, reason: t.reason });
      }
      book.appliedAdv.push(advKey);
      book.appliedAdv = book.appliedAdv.slice(-60);
      return null;
    }, expected, { redraw: false, ledgerOnly: true });
    if (appliedNotes.length) showAdvToast(appliedNotes);
  } catch (err) {
    console.warn('[阿一串经济学 v1.0.4] 产业优势自动落盘跳过：', err?.message || err);
  }
}

// 兼容旧接口名：仅做旧胶囊清理，不再向 .mes_text 注入节点
const renderAllAdvCapsules = cleanLegacyCapsules;

let currentTheme = 'light'; // 'light' | 'dark'
let fabBadge = null, fabStyleEl = null, fabDragCleanup = null;

function readSavedTheme() {
  try {
    const v = host.localStorage?.getItem(THEME_STORAGE_KEY);
    if (v === 'dark' || v === 'light') return v;
  } catch {}
  return 'light';
}

function saveTheme(mode) {
  currentTheme = mode === 'dark' ? 'dark' : 'light';
  try { host.localStorage?.setItem(THEME_STORAGE_KEY, currentTheme); } catch {}
  applyFabTheme();
  const thBox = doc?.getElementById('ayc-adv-toast-host');
  if (thBox) thBox.setAttribute('data-theme', currentTheme);
  if (ui && ui._applyTheme) ui._applyTheme(currentTheme);
}

function hasPendingBadge() {
  if (attachment && attachment.scope === scope(context())) return true;
  try {
    const snap = snapshot(context().chat || []);
    if (snap.date && Array.isArray(snap.book?.shops)) {
      for (const sh of snap.book.shops) {
        try {
          if (bill(sh, snap.date, snap.book.shops)) return true;
        } catch {}
      }
    }
  } catch {}
  return false;
}

function refreshFabBadge() {
  const show = hasPendingBadge();
  if (fabBadge) fabBadge.style.display = show ? 'block' : 'none';
  if (opener) opener.classList?.toggle?.('ayc-has-badge', show);
}

function clampFabPos(x, y, size = 50) {
  const vw = host.innerWidth || doc?.documentElement?.clientWidth || 1280;
  const vh = host.innerHeight || doc?.documentElement?.clientHeight || 720;
  const pad = 10;
  return {
    x: Math.max(pad, Math.min(vw - size - pad, Math.round(x))),
    y: Math.max(pad, Math.min(vh - size - pad, Math.round(y)))
  };
}

function readFabPos() {
  const vw = host.innerWidth || doc?.documentElement?.clientWidth || 1280;
  const vh = host.innerHeight || doc?.documentElement?.clientHeight || 720;
  try {
    const raw = host.localStorage?.getItem(FAB_POS_STORAGE_KEY);
    if (raw) {
      const p = JSON.parse(raw);
      if (Number.isFinite(p?.x) && Number.isFinite(p?.y)) return clampFabPos(p.x, p.y);
    }
  } catch {}
  return clampFabPos(vw - 68, Math.round(vh * 0.72));
}

function saveFabPos(x, y) {
  const pos = clampFabPos(x, y);
  try { host.localStorage?.setItem(FAB_POS_STORAGE_KEY, JSON.stringify(pos)); } catch {}
  if (opener && entryMode === 'float') {
    opener.style.left = pos.x + 'px';
    opener.style.top = pos.y + 'px';
    opener.style.right = 'auto';
    opener.style.bottom = 'auto';
  }
  return pos;
}

function resetFabPos() {
  try { host.localStorage?.removeItem(FAB_POS_STORAGE_KEY); } catch {}
  const pos = readFabPos();
  if (opener && entryMode === 'float') {
    opener.style.left = pos.x + 'px';
    opener.style.top = pos.y + 'px';
    opener.style.right = 'auto';
    opener.style.bottom = 'auto';
  }
  return pos;
}

function ensureFabStyle() {
  if (!doc?.head) return;
  doc.getElementById('ayc-economy-fab-style')?.remove();
  fabStyleEl = doc.createElement('style');
  fabStyleEl.id = 'ayc-economy-fab-style';
  fabStyleEl.textContent = `
ayc_adv, 产业优势 { display: none !important; }
    #ayc-adv-toast-host {
      position: fixed; right: 20px; bottom: 84px; z-index: 9985;
      display: flex; flex-direction: column; gap: 8px; max-width: min(360px, calc(100vw - 32px));
      pointer-events: none; font-family: system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
    }
    .ayc-toast-card {
      pointer-events: auto; cursor: pointer;
      padding: 10px 13px 10px 14px; border-radius: 11px;
      border: 1px solid rgba(200, 157, 88, 0.42);
      border-left: 3px solid #c89d58;
      background: rgba(26, 22, 18, 0.84); color: #f1e6d2;
      backdrop-filter: blur(10px); -webkit-backdrop-filter: blur(10px);
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.34);
      display: grid; gap: 4px;
      animation: aycToastIn .24s cubic-bezier(.22, 1, .36, 1);
      transition: opacity .22s ease, transform .22s ease, border-color .15s ease;
    }
    #ayc-adv-toast-host[data-theme="light"] .ayc-toast-card {
      background: rgba(251, 246, 236, 0.90); color: #3d2b16;
      border-color: rgba(156, 114, 56, 0.38); border-left-color: #9c7238;
      box-shadow: 0 8px 22px rgba(72, 48, 18, 0.16);
    }
    .ayc-toast-card:hover { transform: translateY(-1px); border-color: rgba(214, 173, 102, 0.78); }
    .ayc-toast-card.neg { border-left-color: #c24b40; }
    .ayc-toast-card.leaving { opacity: 0; transform: translateX(18px); pointer-events: none; }
    .ayc-toast-head { display: flex; align-items: center; gap: 8px; font-size: 12px; }
    .ayc-toast-title { font-weight: 700; color: #e2bd7c; letter-spacing: .02em; }
    #ayc-adv-toast-host[data-theme="light"] .ayc-toast-title { color: #7a521f; }
    .ayc-toast-badge {
      margin-left: auto; font-size: 11px; font-weight: 700; padding: 1px 7px; border-radius: 999px;
      background: rgba(200, 157, 88, 0.2); color: #f2d298;
    }
    #ayc-adv-toast-host[data-theme="light"] .ayc-toast-badge { background: rgba(156, 114, 56, 0.14); color: #6e4614; }
    .ayc-toast-badge.neg { background: rgba(194, 75, 64, 0.22); color: #f5a69f; }
    #ayc-adv-toast-host[data-theme="light"] .ayc-toast-badge.neg { background: rgba(194, 75, 64, 0.14); color: #8c241b; }
    .ayc-toast-close {
      background: transparent; border: none; color: inherit; opacity: .55; cursor: pointer;
      font-size: 15px; line-height: 1; padding: 0 2px;
    }
    .ayc-toast-close:hover { opacity: 1; }
    .ayc-toast-body { font-size: 12px; opacity: .88; line-height: 1.4; word-break: break-word; }
    @keyframes aycToastIn { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); } }
    #ayc-economy-fab {
  position: fixed;
  width: 50px;
  height: 50px;
  border-radius: 50%;
  z-index: 9980;
  padding: 0;
  margin: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: grab;
  user-select: none;
  touch-action: none;
  box-sizing: border-box;
  transition: box-shadow 180ms ease, transform 140ms ease, background 180ms ease, border-color 180ms ease;
}
#ayc-economy-fab:active { cursor: grabbing; transform: scale(0.96); }
#ayc-economy-fab.ayc-fab-light {
  background: radial-gradient(circle at 32% 28%, #fcf6e8 0%, #ede0c4 58%, #d6bf93 100%);
  border: 2px solid #9a6b2f;
  color: #5c3b15;
  box-shadow: 0 5px 18px rgba(47, 35, 24, 0.34), inset 0 1px 2px rgba(255, 255, 255, 0.78), inset 0 -2px 5px rgba(138, 96, 40, 0.25);
}
#ayc-economy-fab.ayc-fab-light:hover {
  box-shadow: 0 7px 22px rgba(47, 35, 24, 0.44), 0 0 0 2px rgba(196, 154, 86, 0.35), inset 0 1px 2px rgba(255, 255, 255, 0.85);
}
#ayc-economy-fab.ayc-fab-dark {
  background: radial-gradient(circle at 32% 28%, #3c3024 0%, #241c15 58%, #15100c 100%);
  border: 2px solid #c99d56;
  color: #f2d598;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.56), inset 0 1px 2px rgba(242, 213, 152, 0.24), inset 0 -2px 5px rgba(0, 0, 0, 0.5);
}
#ayc-economy-fab.ayc-fab-dark:hover {
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.68), 0 0 0 2px rgba(216, 176, 106, 0.35), inset 0 1px 2px rgba(242, 213, 152, 0.32);
}
#ayc-economy-fab .ayc-fab-ring {
  position: absolute;
  inset: 3px;
  border-radius: 50%;
  border: 1px dashed currentColor;
  opacity: 0.36;
  pointer-events: none;
}
#ayc-economy-fab .ayc-fab-euro {
  width: 24px;
  height: 24px;
  pointer-events: none;
  display: block;
}
#ayc-economy-fab .ayc-fab-badge {
  position: absolute;
  top: -1px;
  right: -1px;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: radial-gradient(circle at 35% 32%, #ffcfb3 0%, #c83a2d 55%, #841c14 100%);
  border: 1.5px solid #f7ecd6;
  box-shadow: 0 1px 5px rgba(132, 28, 20, 0.65);
  display: none;
  pointer-events: none;
}
#ayc-economy-fab.ayc-fab-dark .ayc-fab-badge {
  border-color: #1c1612;
}
#ayc-economy-fab.ayc-menu-item {
  position: static !important;
  width: 100% !important;
  height: auto !important;
  border-radius: 0 !important;
  background: transparent !important;
  border: 0 !important;
  box-shadow: none !important;
  color: inherit !important;
  cursor: pointer !important;
  display: flex !important;
  align-items: center !important;
  justify-content: flex-start !important;
  gap: 8px !important;
  padding: 6px 10px !important;
  text-align: left !important;
}
#ayc-economy-fab.ayc-menu-item .ayc-fab-ring { display: none !important; }
#ayc-economy-fab.ayc-menu-item .ayc-fab-badge {
  position: static;
  margin-left: auto;
  width: 9px;
  height: 9px;
  border: 0;
}
`;
  doc.head.append(fabStyleEl);
}

function applyFabTheme() {
  if (!opener) return;
  opener.classList?.toggle?.('ayc-fab-dark', currentTheme === 'dark');
  opener.classList?.toggle?.('ayc-fab-light', currentTheme !== 'dark');
}

function buildFabInner(isMenu) {
  if (!opener) return;
  opener.innerHTML = '';
  if (isMenu) {
    const icon = doc.createElement('span');
    icon.textContent = '€';
    icon.style.cssText = 'font:700 15px Georgia,serif;width:18px;text-align:center;display:inline-block';
    const label = doc.createElement('span');
    label.textContent = '阿一串经济学 · 账本';
    fabBadge = doc.createElement('span');
    fabBadge.className = 'ayc-fab-badge';
    opener.append(icon, label, fabBadge);
  } else {
    const ring = doc.createElement('span');
    ring.className = 'ayc-fab-ring';
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = doc.createElementNS ? doc.createElementNS(svgNS, 'svg') : doc.createElement('span');
    if (doc.createElementNS) {
      svg.setAttribute('viewBox', '0 0 32 32');
      svg.setAttribute('class', 'ayc-fab-euro');
      svg.setAttribute('aria-hidden', 'true');
      const txt = doc.createElementNS(svgNS, 'text');
      txt.setAttribute('x', '16');
      txt.setAttribute('y', '23.5');
      txt.setAttribute('text-anchor', 'middle');
      txt.setAttribute('font-family', 'Georgia, "Times New Roman", "Songti SC", serif');
      txt.setAttribute('font-size', '23');
      txt.setAttribute('font-weight', '700');
      txt.setAttribute('fill', 'currentColor');
      txt.textContent = '€';
      svg.append(txt);
    } else {
      svg.textContent = '€';
    }
    fabBadge = doc.createElement('span');
    fabBadge.className = 'ayc-fab-badge';
    opener.append(ring, svg, fabBadge);
  }
  refreshFabBadge();
}

function stopFabDrag() {
  if (fabDragCleanup) { try { fabDragCleanup(); } catch {} fabDragCleanup = null; }
}

function startFabDrag() {
  stopFabDrag();
  if (!opener || !host.addEventListener) return;
  let dragging = false, moved = false, startX = 0, startY = 0, origX = 0, origY = 0, pid = null;

  const onDown = e => {
    if (entryMode !== 'float') return;
    if (e.button != null && e.button !== 0) return;
    dragging = true;
    moved = false;
    pid = e.pointerId;
    startX = e.clientX;
    startY = e.clientY;
    const rect = opener.getBoundingClientRect ? opener.getBoundingClientRect() : { left: 0, top: 0 };
    origX = rect.left;
    origY = rect.top;
    try { opener.setPointerCapture?.(pid); } catch {}
  };

  const onMove = e => {
    if (!dragging || entryMode !== 'float') return;
    const dx = e.clientX - startX, dy = e.clientY - startY;
    if (!moved && Math.hypot(dx, dy) > 6) moved = true;
    if (!moved) return;
    const pos = clampFabPos(origX + dx, origY + dy);
    opener.style.left = pos.x + 'px';
    opener.style.top = pos.y + 'px';
    opener.style.right = 'auto';
    opener.style.bottom = 'auto';
  };

  const onUp = e => {
    if (!dragging) return;
    dragging = false;
    try { opener.releasePointerCapture?.(pid); } catch {}
    if (moved) {
      const rect = opener.getBoundingClientRect ? opener.getBoundingClientRect() : { left: origX, top: origY };
      saveFabPos(rect.left, rect.top);
      opener._justDragged = Date.now();
    }
  };

  const onResize = () => {
    if (entryMode !== 'float' || !opener) return;
    const rect = opener.getBoundingClientRect ? opener.getBoundingClientRect() : readFabPos();
    const pos = clampFabPos(rect.left, rect.top);
    opener.style.left = pos.x + 'px';
    opener.style.top = pos.y + 'px';
  };

  opener.addEventListener('pointerdown', onDown);
  host.addEventListener('pointermove', onMove);
  host.addEventListener('pointerup', onUp);
  host.addEventListener('pointercancel', onUp);
  host.addEventListener('resize', onResize);
  fabDragCleanup = () => {
    opener?.removeEventListener?.('pointerdown', onDown);
    host.removeEventListener('pointermove', onMove);
    host.removeEventListener('pointerup', onUp);
    host.removeEventListener('pointercancel', onUp);
    host.removeEventListener('resize', onResize);
  };
}

function ensureMenuEntryAttached() {
  if (entryMode !== 'menu' || !opener) return;
  const menu = doc?.querySelector('#extensionsMenu');
  if (!menu) return;
  if (opener.parentElement === menu) return;
  opener.className = 'list-group-item flex-container flexGap5 interactable ayc-menu-item';
  opener.style.cssText = '';
  buildFabInner(true);
  menu.append(opener);
}

function placeEntry(mode, remember = false) {
  const menu = doc?.querySelector('#extensionsMenu');
  const useMenu = mode === 'menu' && Boolean(menu);
  if (remember) check(mode !== 'menu' || menu, '当前酒馆界面没有扩展菜单。');
  entryMode = useMenu ? 'menu' : 'float';
  if (useMenu) {
    stopFabDrag();
    ensureMenuEntryAttached();
    startMenuWatch();
  } else {
    stopMenuWatch();
    ensureFabStyle();
    opener.className = '';
    opener.style.cssText = '';
    buildFabInner(false);
    applyFabTheme();
    const pos = readFabPos();
    opener.style.left = pos.x + 'px';
    opener.style.top = pos.y + 'px';
    doc?.body?.append(opener);
    startFabDrag();
  }
  if (remember) {
    try { host.localStorage?.setItem(ENTRY_STORAGE_KEY, entryMode); } catch {}
  }
  refreshFabBadge();
}

function closePanel() { ui?.remove(); ui = null; }

const PANEL_CSS = `
:host {
  color-scheme: light dark;
  --bg-page: linear-gradient(180deg, #f6eedc 0%, #ede0c4 100%);
  --bg-card: #faf4e6;
  --bg-card-soft: #f2e7cf;
  --bg-input: #fffaf0;
  --bg-hero: linear-gradient(160deg, #fbf5e7 0%, #f1e3c4 100%);
  --bg-code: #efe4cc;
  --border: #c9b086;
  --border-strong: #9c7238;
  --divider: #d8c4a0;
  --text: #2f2318;
  --text-muted: #6c5742;
  --accent: #8f6025;
  --accent-bg: linear-gradient(180deg, #a67432 0%, #865920 100%);
  --accent-text: #fff9ee;
  --seal: #9e3328;
  --seal-bg: rgba(158, 51, 40, 0.11);
  --shadow: inset 0 0 28px rgba(126, 92, 46, 0.16);
}
:host([data-theme="dark"]) {
  --bg-page: linear-gradient(180deg, #211b16 0%, #171310 100%);
  --bg-card: #28211b;
  --bg-card-soft: #201a15;
  --bg-input: #1b1612;
  --bg-hero: linear-gradient(160deg, #2d241c 0%, #201913 100%);
  --bg-code: #16120f;
  --border: #5a4835;
  --border-strong: #c89d58;
  --divider: #413427;
  --text: #f0e4d2;
  --text-muted: #b5a086;
  --accent: #ddb46d;
  --accent-bg: linear-gradient(180deg, #916a34 0%, #6d4d22 100%);
  --accent-text: #fff7e6;
  --seal: #d65445;
  --seal-bg: rgba(214, 84, 69, 0.16);
  --shadow: inset 0 0 32px rgba(0, 0, 0, 0.42);
}
* { box-sizing: border-box; }
main {
  font: 14.5px/1.55 "PingFang SC", "Microsoft YaHei", system-ui, sans-serif;
  padding: 16px 18px 20px;
  color: var(--text);
  background: var(--bg-page);
  box-shadow: var(--shadow);
  min-height: 100%;
}
header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--divider);
}
.brand { display: flex; align-items: center; gap: 9px; min-width: 0; }
.brand-seal {
  width: 30px; height: 30px; border-radius: 50%;
  display: inline-flex; align-items: center; justify-content: center;
  font: 700 17px Georgia, "Songti SC", serif;
  color: var(--accent);
  border: 1.5px solid var(--border-strong);
  background: var(--bg-card);
  flex: 0 0 auto;
}
h2 {
  font: 700 20px "Songti SC", "Noto Serif SC", Georgia, serif;
  color: var(--text);
  margin: 0;
  letter-spacing: 0.4px;
}
.ver-pill {
  font-size: 11.5px;
  padding: 1px 7px;
  border-radius: 99px;
  border: 1px solid var(--border);
  color: var(--text-muted);
  background: var(--bg-card);
}
.head-actions { display: flex; gap: 6px; align-items: center; }

/* 顶栏常驻紧凑状态条 */
.status-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 14px;
  margin: 10px 0 12px;
  padding: 7px 12px;
  border-radius: 8px;
  background: var(--bg-card);
  border: 1px solid var(--border);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
.strip-item { display: inline-flex; align-items: center; gap: 5px; color: var(--text); }
.strip-item b { color: var(--accent); font-weight: 700; }
.strip-sep { color: var(--border); }
.strip-badge {
  margin-left: auto;
  font-size: 12px;
  padding: 1px 8px;
  border-radius: 99px;
  color: var(--seal);
  background: var(--seal-bg);
  border: 1px solid var(--seal);
  font-weight: 600;
}

nav {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
  margin: 0 0 14px;
}
nav button {
  padding: 8px 10px;
  font: 600 15px "Songti SC", "Noto Serif SC", Georgia, serif;
  letter-spacing: 0.8px;
  border-radius: 8px;
  background: var(--bg-card);
  border: 1px solid var(--border);
  color: var(--text-muted);
  position: relative;
}
nav button[aria-selected="true"] {
  background: var(--accent-bg);
  border-color: var(--border-strong);
  color: var(--accent-text);
  box-shadow: 0 2px 8px rgba(70, 45, 18, 0.22);
}
.nav-dot {
  display: inline-block;
  width: 7px; height: 7px; border-radius: 50%;
  background: var(--seal);
  margin-left: 5px;
  vertical-align: middle;
}

.bar, .subnav { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.subnav { margin: 4px 0 12px; }
.subnav button {
  font-size: 13.5px;
  padding: 6px 12px;
  border-radius: 7px;
}

button, select, input, textarea {
  color: var(--text);
  background: var(--bg-input);
  border: 1px solid var(--border);
  border-radius: 6px;
  font: inherit;
  padding: 6px 9px;
}
button {
  cursor: pointer;
  background: var(--bg-card);
  transition: border-color 140ms ease, background 140ms ease, transform 100ms ease;
}
button:hover:not(:disabled) { border-color: var(--border-strong); }
button:active:not(:disabled) { transform: translateY(0.5px); }
button:disabled { opacity: 0.55; cursor: not-allowed; }
button[aria-selected="true"], button.primary {
  background: var(--accent-bg);
  border-color: var(--border-strong);
  color: var(--accent-text);
}
button.danger {
  color: var(--seal);
  border-color: var(--seal);
  background: var(--seal-bg);
}
button.chip { font-size: 12.5px; padding: 3px 10px; border-radius: 99px; }
button:focus-visible, input:focus-visible, select:focus-visible, textarea:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

label { display: grid; gap: 4px; margin: 5px 0; font-size: 13px; color: var(--text-muted); }
label.check {
  display: flex; align-items: center; gap: 7px;
  padding: 6px 4px; color: var(--text); cursor: pointer;
}
label.check input { width: 16px; height: 16px; accent-color: var(--accent); }
input, select { max-width: 100%; min-width: 0; }
textarea { width: 100%; min-height: 68px; resize: vertical; }

.card {
  background: var(--bg-card);
  border: 1px solid var(--border);
  border-radius: 9px;
  padding: 12px 14px;
  margin: 10px 0;
}
.shop-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(225px, 1fr));
  gap: 10px;
  margin: 8px 0 12px;
}
.shop-card {
  background: var(--bg-card);
  border: 1px solid var(--border);
  border-radius: 9px;
  padding: 10px 12px;
  cursor: pointer;
  display: grid;
  gap: 5px;
  position: relative;
  transition: border-color 140ms ease, box-shadow 140ms ease;
}
.shop-card:hover { border-color: var(--border-strong); }
.shop-card.is-selected {
  border: 1.5px solid var(--border-strong);
  box-shadow: 0 0 0 2px rgba(154, 107, 47, 0.18);
}
.shop-card.has-due { border-color: var(--seal); }
.shop-head { display: flex; justify-content: space-between; align-items: center; gap: 6px; }
.shop-name { font: 700 15px "Songti SC", Georgia, serif; color: var(--text); }
.shop-tag {
  font-size: 11.5px; padding: 1px 6px; border-radius: 4px;
  background: var(--bg-card-soft); border: 1px solid var(--divider); color: var(--text-muted);
}
.shop-due-pill {
  font-size: 11.5px; padding: 1px 7px; border-radius: 99px;
  background: var(--seal-bg); color: var(--seal); border: 1px solid var(--seal); font-weight: 600;
}
.shop-meta { font-size: 12.5px; color: var(--text-muted); font-variant-numeric: tabular-nums; }

.ta-field { display: grid; gap: 5px; }
.ta-label { font-size: 12px; color: var(--muted); font-weight: 600; }
.scan-banner { padding: 9px 12px; border-radius: 9px; font-size: 13px; font-weight: 700; display: flex; justify-content: space-between; align-items: center; }
.scan-banner.hit { background: rgba(45,106,66,0.14); border: 1px solid var(--ok); color: var(--ok); }
.scan-banner.idle { background: var(--surface-alt); border: 1px solid var(--line); color: var(--muted); }
.adv-pill { display: inline-flex; align-items: center; gap: 4px; font-size: 11px; padding: 2px 8px; border-radius: 999px; background: rgba(156,114,56,0.16); color: var(--accent-ink); font-weight: 600; }
.hint-box {
  background: var(--bg-card-soft);
  border-left: 3px solid var(--border-strong);
  border-radius: 0 6px 6px 0;
  padding: 7px 10px;
  margin: 6px 0;
  font-size: 13px;
  color: var(--text);
}
.price-hero {
  background: var(--bg-hero);
  border: 1.5px solid var(--border-strong);
  border-radius: 10px;
  padding: 13px 15px;
  margin: 10px 0;
  font-variant-numeric: tabular-nums;
  position: relative;
}
.price-hero::before {
  content: "";
  position: absolute;
  inset: 3px;
  border: 1px dashed var(--border);
  border-radius: 7px;
  pointer-events: none;
  opacity: 0.65;
}
.price-hero-title { font-size: 12.5px; color: var(--text-muted); letter-spacing: 0.6px; margin-bottom: 4px; }
.price-hero strong {
  font: 700 22px Georgia, "Songti SC", serif;
  color: var(--accent);
}
.kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 8px;
  margin: 10px 0;
  font-variant-numeric: tabular-nums;
}
.kpi-cell {
  background: var(--bg-card-soft);
  border: 1px solid var(--divider);
  border-radius: 7px;
  padding: 7px 10px;
}
.kpi-cell small { display: block; font-size: 11.5px; color: var(--text-muted); }
.kpi-cell b { font-size: 15px; color: var(--text); }
.kpi-cell.highlight b { color: var(--accent); font-size: 16.5px; }

.line {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
  gap: 8px;
  align-items: end;
  border-bottom: 1px solid var(--divider);
  padding: 4px 0 9px;
}
.line button { align-self: center; }

pre {
  font: 13px/1.55 ui-monospace, Consolas, monospace;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  background: var(--bg-code);
  border: 1px solid var(--divider);
  color: var(--text);
  padding: 10px 12px;
  border-radius: 7px;
  margin: 8px 0;
}
small { color: var(--text-muted); }
section { margin: 10px 0; }
details {
  border: 1px solid var(--divider);
  border-radius: 8px;
  padding: 7px 11px;
  margin: 8px 0;
  background: var(--bg-card-soft);
}
summary { cursor: pointer; color: var(--text); font-weight: 600; font-size: 13.5px; }
output {
  display: block;
  min-height: 20px;
  margin-top: 8px;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--seal);
}
.setting-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  padding: 10px 0;
  border-bottom: 1px solid var(--divider);
}
.setting-row:last-child { border-bottom: 0; }
.setting-title { font-weight: 600; color: var(--text); }
.setting-desc { font-size: 12.5px; color: var(--text-muted); display: block; }
@media (max-width: 560px) {
  main { padding: 12px; }
  .shop-grid { grid-template-columns: 1fr; }
  .line { grid-template-columns: 1fr 1fr; }
}
`;

function openPanel() {
  if (!doc?.body) return;
  closePanel();
  ui = doc.createElement('dialog');
  ui.style.cssText = 'border:1.5px solid #9c7238;border-radius:14px;padding:0;background:transparent;width:min(840px,95vw);max-height:88vh;overflow:auto;box-shadow:0 20px 70px rgba(0,0,0,0.52)';
  doc.body.append(ui);
  const surface = doc.createElement('div');
  ui.append(surface);
  for (const evName of ['keydown', 'keyup', 'keypress']) {
    surface.addEventListener(evName, e => { if (e.key !== 'Escape') e.stopPropagation(); });
  }
  const root = surface.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>${PANEL_CSS}</style><main><header><div class="brand"><span class="brand-seal">€</span><h2>阿一串经济学</h2><span class="ver-pill">v${VERSION}</span></div><div class="head-actions"><button id="themeBtn" type="button" class="chip"></button><button id="close" type="button">关闭</button></div></header><div class="status-strip" id="strip"></div><nav></nav><article></article><output role="status" aria-live="polite"></output></main>`;

  const el = (tag, text) => { const x = doc.createElement(tag); if (text != null) x.textContent = text; return x; };
  const area = root.querySelector('article'), nav = root.querySelector('nav'), status = root.querySelector('output');
  const strip = root.querySelector('#strip'), themeBtn = root.querySelector('#themeBtn');
  const add = (parent, tag, text) => { const x = el(tag, text); parent.append(x); return x; };
  const wrap = (parent, cls) => { const x = add(parent, 'div'); x.className = cls; return x; };
  const info = s => { status.textContent = s; };
  let busy = false;
  let activeTab = '产业';
  let onThemeSynced = null;

  const applyThemeToPanel = t => {
    root.host.setAttribute('data-theme', t);
    ui.style.borderColor = t === 'dark' ? '#c89d58' : '#9c7238';
    themeBtn.textContent = t === 'dark' ? '☀ 羊皮纸' : '☾ 古书暗夜';
    if (typeof onThemeSynced === 'function') onThemeSynced();
  };
  ui._applyTheme = applyThemeToPanel;
  applyThemeToPanel(currentTheme);
  themeBtn.onclick = () => saveTheme(currentTheme === 'dark' ? 'light' : 'dark');

  function updateStatusStrip() {
    const ctx = context(), chat = ctx.chat || [], snap = snapshot(chat);
    const money = snap.state?.主角?.金钱;
    const moneyText = Number.isSafeInteger(money) ? money.toLocaleString('en-US') + ' 泰珂金' : '未读到钱袋';
    const dateText = snap.state?.世界?.时间 || '日期未识别';
    const mkt = localMarket(snap.location || '');
    const locShort = snap.location ? `${safeLabel(snap.location).slice(0, 18)}（${mkt.pct > 0 ? '+' : ''}${mkt.pct}%）` : mkt.label;
    strip.innerHTML = '';
    const i1 = wrap(strip, 'strip-item'); i1.innerHTML = `<span>€</span><b>${moneyText}</b>`;
    add(strip, 'span', '｜').className = 'strip-sep';
    const i2 = wrap(strip, 'strip-item'); i2.textContent = dateText;
    add(strip, 'span', '｜').className = 'strip-sep';
    const i3 = wrap(strip, 'strip-item'); i3.textContent = locShort;
    if (attachment && attachment.scope === scope(ctx)) {
      const b = add(strip, 'span', '已挂待发报价');
      b.className = 'strip-badge';
    }
    refreshFabBadge();
    refreshNavDots();
  }

  function button(parent, s, fn, main = false) {
    const b = add(parent, 'button', s);
    b.type = 'button';
    if (main) b.className = 'primary';
    b.onclick = async () => {
      if (busy) { info('上一项写入正在处理中，请稍候…'); return; }
      info('');
      busy = true;
      b.disabled = true;
      try { await fn(); }
      catch (e) { info(e?.message || String(e)); }
      finally { busy = false; b.disabled = false; }
    };
    return b;
  }

  function field(parent, label, values, val, kind = 'text') {
    const l = add(parent, kind === 'textarea' ? 'div' : 'label', kind === 'textarea' ? null : label);
    if (kind === 'textarea') { l.className = 'ta-field'; add(l, 'span', label).className = 'ta-label'; }
    const x = add(l, values ? 'select' : kind === 'textarea' ? 'textarea' : 'input');
    if (values) {
      for (const o of values) {
        if (o && typeof o === 'object' && Array.isArray(o.options)) {
          const og = add(x, 'optgroup');
          og.label = o.group;
          for (const sub of o.options) {
            const opt = add(og, 'option', typeof sub === 'string' ? sub : sub.label);
            opt.value = typeof sub === 'string' ? sub : sub.value;
          }
        } else if (o && typeof o === 'object') {
          const opt = add(x, 'option', o.label);
          opt.value = o.value;
        } else {
          const opt = add(x, 'option', o);
          opt.value = o;
        }
      }
    } else if (kind !== 'textarea') {
      x.type = kind;
    }
    if (val != null) x.value = val;
    return x;
  }

  function checkBox(parent, label, val = false) {
    const l = add(parent, 'label');
    l.className = 'check';
    const x = add(l, 'input');
    x.type = 'checkbox'; x.checked = val;
    add(l, 'span', label);
    return x;
  }
  const readonly = (parent, text = '') => add(parent, 'pre', text);
  const skills = ['学徒', '中坚', '大师', '偏下', '均线', '拔尖'];

  const craftSelectGroups = CRAFT_GROUPS.map(g => ({
    group: g.group,
    options: g.items.filter(k => profiles.has(k))
  }));

  const industrySelectGroups = [];
  for (const item of INDUSTRY_CATALOG) {
    let g = industrySelectGroups.find(x => x.group === item.group);
    if (!g) { g = { group: item.group, options: [] }; industrySelectGroups.push(g); }
    g.options.push({ value: item.id, label: item.label });
  }

  // ==================== 入口 1：产业（总览卡片 + 一键收款 + 展开编辑） ====================
  function industryPage(selectedShopId = '__auto__') {
    const ctx = context(), chat = ctx.chat || [], snap = snapshot(chat), expected = stamp(ctx);
    const shops = snap.book.shops || [];

    // 顶部总览卡片区
    const topBar = wrap(area, 'bar');
    add(topBar, 'small', shops.length ? `名下产业（${shops.length}）` : '暂无已登记产业');
    const newBtn = button(topBar, '+ 新建 / 登记产业', () => {
      selectedId = '__new__';
      renderEditor();
      highlightCards();
    }, !shops.length);
    newBtn.style.marginLeft = 'auto';

    let selectedId = selectedShopId === '__auto__' ? (shops[0]?.id || '__new__') : selectedShopId;
    const cardsWrap = wrap(area, 'shop-grid');
    const cardMap = new Map();

    function highlightCards() {
      for (const [id, c] of cardMap.entries()) c.classList.toggle('is-selected', id === selectedId);
    }

    for (const sh of shops) {
      const c = wrap(cardsWrap, 'shop-card');
      cardMap.set(sh.id, c);
      let due = null, q = null;
      try { q = shopQuote(sh, shops); due = bill(sh, snap.date, shops); } catch {}
      if (due) c.classList.add('has-due');

      const head = wrap(c, 'shop-head');
      add(head, 'span', sh.name).className = 'shop-name';
      if (due) add(head, 'span', `待收 ${due.amount}`).className = 'shop-due-pill';
      else add(head, 'span', industryMeta(sh.industry).nature).className = 'shop-tag';

      const m1 = wrap(c, 'shop-meta');
      const _adv = clampStoryAdv(sh.advantagePct ?? 0), _syn = computeChainSynergy(sh, shops).pct;
      m1.textContent = `${industryMeta(sh.industry).label} · 地区 ${sh.regionPct || 0}%` + ((_adv || _syn) ? ` · 优势 ${_adv >= 0 ? "+" : ""}${_adv}%` + (_syn ? `+链${_syn}%` : "") : "");
      const m2 = wrap(c, 'shop-meta');
      m2.textContent = q
        ? `月所得 ${q[businessExact].floor()} ｜ ${due ? due.desc : '下次 ' + period(sh.next) + sh.day + '日'}`
        : '数据异常（请点击检查编制）';

      if (due) {
        const payBar = wrap(c, 'bar');
        const payBtn = button(payBar, `一键收款 ${due.amount}`, async () => {
          const txId = `pay:${sh.id}:${due.last}:${due.amount}`;
          const res = await transact((book, s) => {
            const target = book.shops.find(x => x.id === sh.id), v = bill(target, s.date, book.shops);
            check(v && v.last === due.last && v.amount === due.amount, '账期或金额已变化，请重新核对。');
            target.next = Math.max(target.next, v.last + 1);
            delete target.arrears;
            return v.amount;
          }, expected, { redraw: true, txId });
          updateStatusStrip();
          switchPage('产业', sh.id);
          info(res.saveWarning ? ('已收款 ' + due.amount + '，但' + res.saveWarning) : ('已收款 ' + due.amount + ' 泰珂金，钱袋与状态栏已同步。'));
        }, true);
        payBtn.className = 'primary chip';
        payBtn.addEventListener('click', e => e.stopPropagation());
      }

      c.onclick = () => { selectedId = sh.id; renderEditor(); highlightCards(); };
    }
    if (!shops.length) cardsWrap.style.display = 'none';
    highlightCards();

    const editorCard = wrap(area, 'card');

    function renderEditor() {
      editorCard.replaceChildren();
      const shop = shops.find(x => x.id === selectedId) || null;
      const headLine = wrap(editorCard, 'bar');
      add(headLine, 'strong', shop ? `编辑产业：${shop.name}` : '新建 / 筹建产业测算');
      const before = shop ? (() => { try { return shopQuote(shop, shops); } catch { return null; } })() : null;

      const title = field(editorCard, '产业名', null, shop?.name || '黑铁佣兵团');
      const opts = wrap(editorCard, 'line');
      const currentInd = suggestedIndustry(shop);
      const shopIndustryOptions = (!INDUSTRY_BY_ID.has(currentInd) && profiles.has(currentInd))
        ? [{ group: '原登记行业', options: [{ value: currentInd, label: `原登记行业：${currentInd}` }] }, ...industrySelectGroups]
        : industrySelectGroups;
      const industryType = field(opts, '经营业态', shopIndustryOptions, currentInd);
      const day = field(opts, '每月收账日', null, shop?.day ?? 1, 'number');
      const region = field(opts, '经营地物价 %', null, shop?.regionPct ?? localMarket(snap.location).pct, 'number');
      const firstCycle = !shop ? field(opts, '首期收账起算', ['次月起算（新店默认）', '本月起算（已有老店）'], '次月起算（新店默认）') : null;
      const advInput = field(opts, '剧情经营优势 %（-50～200）', null, clampStoryAdv(shop?.advantagePct ?? 0), 'number');
      const manages = checkBox(editorCard, '老板亲自管理', shop?.manages ?? false);

      const metaHint = wrap(editorCard, 'hint-box');
      const updateMetaHint = () => {
        const m = industryMeta(industryType.value);
        const syn = computeChainSynergy({ id: shop?.id, name: title.value.trim(), industry: industryType.value }, shops);
        const synTxt = syn.pct > 0 ? ` ｜ ✦ 产业链自动协同 +${syn.pct}%（${syn.links.map(l => l.label + '←' + l.partner).join('、')}）` : '';
        metaHint.textContent = `${m.nature} · ${m.desc}${synTxt}`;
      };
      updateMetaHint();

      if (shop && before) {
        add(editorCard, 'small', `当前已存编制：${before.编制前提} ｜ 参考估值 ${before.产业估值}`);
      }

      const list = add(editorCard, 'section'), rows = [];
      function addRow(d = {}) {
        check(rows.length < 100, '最多 100 组编制。');
        const box = wrap(list, 'line');
        const job = field(box, '劳动类型', ['随产业', ...jobs], d.job || legacyJob(d));
        const tier = field(box, '员工层级', TIERS.slice(0, 5), d.tier || 'T2');
        const count = field(box, '总人数', null, d.count ?? 3, 'number');
        const adv = add(box, 'details'); add(adv, 'summary', '熟练度与本人上岗');
        const skill = field(adv, '熟练度', skills, d.skill || '中坚');
        const ownSeat = checkBox(adv, '含老板本人一席', Boolean(+d.ownCount));
        const hours = field(adv, '月人时（留空额定）', null, d.paidHours ?? '', 'number');
        const row = () => ({ job: job.value, tier: tier.value, skill: skill.value, count: count.value, ownCount: +ownSeat.checked, ...(hours.value ? { paidHours: hours.value } : {}) });
        rows.push(row);
        button(box, '移除', () => { rows.splice(rows.indexOf(row), 1); box.remove(); refresh(); });
      }
      for (const d of shop?.staff || [{}]) addRow(d);

      const kpiWrap = wrap(editorCard, 'kpi-grid');
      const errNote = add(editorCard, 'small', '');
      const act = wrap(editorCard, 'bar');

      function collect() {
        return { id: shop?.id, name: title.value.trim(), industry: industryType.value, day: +day.value, regionPct: region.value, manages: manages.checked, advantagePct: clampStoryAdv(advInput.value), staff: rows.map(f => f()) };
      }

      function refresh() {
        updateMetaHint();
        kpiWrap.replaceChildren();
        errNote.textContent = '';
        try {
          const r = shopQuote(collect(), shops);
          const cells = [
            ['全资老板月所得', r.全资老板月所得, true],
            ['自管 / 托管年化', `${r.全资自管年化} / ${r.托管产权年化}`, true],
            ['整体参考估值', r.产业估值, false],
            ['产业优势（剧情+链）', `${r.产业优势总计}（${r.剧情优势百分数}% + ${r.产业链协同百分数}%）`, false],
            ['固定投资（设备/驻地）', r.固定投资, false],
            ['月生产工资 / 折旧', `${r.月生产工资池} / ${r.月折旧}`, false]
          ];
          for (const [k, v, hi] of cells) {
            const cell = wrap(kpiWrap, 'kpi-cell' + (hi ? ' highlight' : ''));
            add(cell, 'small', k);
            add(cell, 'b', v);
          }
        } catch (e) {
          errNote.textContent = '测算提示：' + (e?.message || e);
        }
      }

      editorCard.oninput = refresh;
      industryType.onchange = refresh;
      button(act, '+ 添加岗位组', () => { addRow(); refresh(); });

      function draft(text) {
        const ta = doc.querySelector('#send_textarea'); check(ta, '未找到酒馆输入框。');
        ta.value += (ta.value ? '\n' : '') + text;
        ta.dispatchEvent(new host.Event('input', { bubbles: true }));
        info('草稿已追加到酒馆输入框。');
      }

      button(act, shop ? '拟定改造行动' : '拟定筹建行动', () => {
        const d = collect(), r = shopQuote(d, shops), meta = industryMeta(d.industry);
        const change = shop && before
          ? '我打算改造「' + shop.name + '」，现有编制 ' + before.编制前提 + '，固定投资差额 ' + num(r.固定投资).sub(before.固定投资).show(2) + '，估值从 ' + before.产业估值 + ' 调整至 ' + r.产业估值
          : '我打算筹建「' + d.name + '」（' + meta.label + '），设备与驻地预算 ' + r.固定投资 + '，建成后参考估值 ' + r.产业估值;
        draft(change + '。拟配置 ' + r.编制前提 + '，预计每月可分经营净收益 ' + r.可分经营净额 + '。实际成交时再确认收付。');
      });

      button(act, shop ? '拟定出售行动' : '拟定收购行动', () => {
        const d = shop || collect(), r = (shop && before) ? before : shopQuote(d, shops), meta = industryMeta(d.industry);
        draft('我打算' + (shop ? '出售' : '收购') + '「' + d.name + '」（' + meta.label + '）整体产业，编制 ' + r.编制前提 + '，固定投资 ' + r.固定投资 + '，整体参考估值 ' + r.产业估值 + '。先谈成交条件和实际转让价。');
      });

      button(act, shop ? '保存编制' : '登记已有产业', async () => {
        const d = collect(); shopQuote(d, shops);
        const startThisMonth = firstCycle && firstCycle.value.startsWith('本月');
        let createdId = shop?.id || '';
        const res = await transact((book, s) => {
          check(s.date, '无法读取游戏日历，请等待角色卡写入日期。');
          if (shop) {
            const target = book.shops.find(x => x.id === shop.id); check(target, '产业不存在。');
            remodel(target, d, s.date, book.shops);
          } else {
            const nextMonth = startThisMonth ? s.date.month : s.date.month + 1;
            const uid = host.crypto?.randomUUID ? host.crypto.randomUUID() : 'shop_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
            createdId = uid;
            settleAllShopsAccrued(book.shops, s.date);
            book.shops.push({ ...d, id: uid, next: nextMonth });
          }
          return null;
        }, expected, { redraw: false });
        updateStatusStrip();
        switchPage('产业', createdId);
        info(res.saveWarning ? ('编制已更新，但' + res.saveWarning) : (shop ? '产业编制已保存并存档。' : ('产业已登记并存档（' + (startThisMonth ? '本月' : '次月') + '约定日开始结算）。')));
      }, true);

      if (shop) {
        let confirmDelete = false;
        const due = (() => { try { return bill(shop, snap.date, shops); } catch { return null; } })();
        const remove = button(act, '删除登记', async () => {
          if (!confirmDelete) {
            confirmDelete = true;
            remove.textContent = '确认删除「' + shop.name + '」';
            remove.className = 'danger';
            info('仅移除登记，钱袋照旧。' + (due ? '尚未领取 ' + due.amount + '，删除将放弃该笔待收款。' : ''));
            return;
          }
          const res = await transact((book, s) => {
            const i = book.shops.findIndex(x => x.id === shop.id); check(i >= 0, '产业不存在。');
            settleAllShopsAccrued(book.shops, s.date);
            book.shops.splice(i, 1); return null;
          }, expected, { redraw: false });
          updateStatusStrip();
          switchPage('产业', '__auto__');
          info(res.saveWarning ? ('已移除登记，但' + res.saveWarning) : '已移除产业登记并存档。');
        });
        remove.className = 'danger';
      }
      if (shop && Array.isArray(shop.advLogs) && shop.advLogs.length) {
        const logDet = add(editorCard, 'details');
        add(logDet, 'summary', `近期产业优势变动记录（${shop.advLogs.length} 条）`);
        const ul = add(logDet, 'div');
        ul.style.cssText = 'display:grid;gap:4px;margin-top:6px;font-size:12px;color:var(--muted)';
        for (const lg of shop.advLogs.slice(0, 8)) {
          add(ul, 'div', `· ${lg.delta >= 0 ? '+' : ''}${lg.delta}% → 累计 ${lg.next >= 0 ? '+' : ''}${lg.next}%｜${lg.reason}`);
        }
      }
      refresh();
    }
    renderEditor();
  }

  // ==================== 入口 2：精算（羊皮纸估价单三模式） ====================
  function calculatorPage() {
    const defaultRegionPct = localMarket(snapshot(context().chat || []).location).pct;
    const subnav = wrap(area, 'subnav');
    const bodyBox = wrap(area, 'card');
    let subMode = 'quick';
    const subButtons = [];

    function renderSub() {
      bodyBox.replaceChildren();
      for (const [key, b] of subButtons) b.setAttribute('aria-selected', String(key === subMode));
      if (subMode === 'quick') renderQuickSingle();
      else if (subMode === 'combo') renderComboCraft();
      else renderSpecialForm();
    }

    for (const [key, label] of [
      ['quick', '① 单件速查'],
      ['combo', '② 多工序组合'],
      ['special', '③ 房产 / 雇人 / 悬赏']
    ]) {
      const b = button(subnav, label, () => { subMode = key; renderSub(); });
      subButtons.push([key, b]);
    }

    function attachAndRefresh(text) {
      attachQuote(text);
      updateStatusStrip();
      info('已挂载核准估价单至下一条玩家消息。');
    }
    function detachAndRefresh() {
      attachment = null;
      updateStatusStrip();
      info('已撤下待发报价单。');
    }

    function renderQuickSingle() {
      // 精简首屏
      const row1 = wrap(bodyBox, 'line');
      const cat = field(row1, '想要什么', craftSelectGroups, '标准剑');
      const tier = field(row1, '品阶', TIERS.slice(0, 5), 'T2');
      const skill = field(row1, '匠人水平', ['学徒', '中坚', '大师'], '中坚');
      const qty = field(row1, '数量', null, '1', 'number');

      const row2 = wrap(bodyBox, 'line');
      const sizeMode = field(row2, '体量 / 复杂度', [
        { value: '1', label: '标准尺寸（1×）' },
        { value: '0.3', label: '极小件 / 配件（0.3×）' },
        { value: '2', label: '大型 / 繁复件（2.0×）' },
        { value: 'custom', label: '自定义人时（进阶）' }
      ], '1');
      const customHours = field(row2, '单件人时', null, '20', 'number');
      const matMode = field(row2, '材料由谁出', [
        { value: 'full', label: '老板包料（默认）' },
        { value: 'bringAll', label: '我自带全料（只付工费）' },
        { value: 'partial', label: '自带部分材料' }
      ], 'full');
      const partVal = field(row2, '自带材料标准价', null, '0', 'number');

      const nameRow = wrap(bodyBox, 'line');
      const customTitle = field(nameRow, '自定义品名（选填，留空用默认名）', null, '');

      const adv = add(bodyBox, 'details');
      add(adv, 'summary', '地区物价与议价微调（默认按当前地点平价）');
      const presetBar = wrap(adv, 'bar');
      const adjRow = wrap(adv, 'line');
      const region = field(adjRow, '地区涨跌 %', null, defaultRegionPct, 'number');
      const scene = field(adjRow, '情境加减 %', null, '0', 'number');
      const oral = field(adjRow, '砍价 / 折扣 %', null, '0', 'number');
      const why = field(adjRow, '备注（选填）', null, '');
      for (const [lbl, sVal, oVal] of [['平价 0%', 0, 0], ['熟人 -10%', 0, -10], ['狠砍 -20%', 0, -20], ['加急 +20%', 20, 0]]) {
        const cb = button(presetBar, lbl, () => { scene.value = sVal; oral.value = oVal; refresh(); });
        cb.className = 'chip';
      }

      const hero = wrap(bodyBox, 'price-hero');
      add(hero, 'div', '核准估价单').className = 'price-hero-title';
      const heroTitle = add(hero, 'div');
      const heroSub = add(hero, 'small');
      const actions = wrap(bodyBox, 'bar');

      function syncOptions() {
        const p = profiles.get(cat.value);
        const validT = validTiersForProfile(p);
        const prevT = tier.value;
        tier.replaceChildren();
        for (const t of validT) { const opt = add(tier, 'option', t); opt.value = t; }
        tier.value = validT.includes(prevT) ? prevT : validT[0];

        const rankList = p.fixedRank != null ? [rankNames(tier.value)[p.fixedRank]] : rankNames(tier.value);
        const prevSk = skill.value;
        skill.replaceChildren();
        for (const sk of rankList) { const opt = add(skill, 'option', sk); opt.value = sk; }
        skill.value = rankList.includes(prevSk) ? prevSk : (rankList[1] || rankList[0]);

        const showCustom = sizeMode.value === 'custom';
        customHours.parentElement.style.display = showCustom ? 'grid' : 'none';
        if (!showCustom) customHours.value = defaultHoursFor(p, gradeIndex(tier.value)).show(2);
        customHours.parentElement.firstChild.textContent = `单件人时（${spanTextFor(p, tier.value)}）`;

        matMode.parentElement.style.display = p.dualMat ? 'grid' : 'none';
        partVal.parentElement.style.display = p.dualMat && matMode.value === 'partial' ? 'grid' : 'none';
      }

      function buildQuote() {
        const p = profiles.get(cat.value);
        const ti = gradeIndex(tier.value);
        const baseH = defaultHoursFor(p, ti);
        const hours = sizeMode.value === 'custom' ? customHours.value : baseH.mul(sizeMode.value).show(4);
        const details = !p.dualMat ? {} : (matMode.value === 'bringAll' ? { bringAll: true } : matMode.value === 'partial' ? { clientMaterials: partVal.value } : {});
        const sVal = Number(scene.value || 0), oVal = Number(oral.value || 0);
        return runSingle({
          item: customTitle.value.trim() || `${tier.value}${p.name}`,
          category: p.name, tier: tier.value, skill: skill.value, hours,
          quantity: integer(qty.value || 1, '数量').show(),
          regionPct: region.value || 0, scenePct: sVal, oralPct: oVal,
          sceneReason: why.value.trim() || (sVal ? '玩家设定情境调幅' : ''),
          oralReason: why.value.trim() || (oVal ? '玩家设定议价调幅' : ''),
          basis: sizeMode.value === '1' ? '标准体量中点' : `体量倍率 ${sizeMode.value}×`,
          details
        }, true);
      }

      function refresh() {
        try {
          const r = buildQuote();
          heroTitle.innerHTML = '';
          add(heroTitle, 'strong', `€ ${r.整单报价} 泰珂金`);
          add(heroTitle, 'span', `　（单价 ${r.成交单价} / ${r.单位}，共 ${r.数量} ${r.单位}）`);
          const dualInfo = r.双轨材料可比 ? `\n对照：全包料 ${r.店供全料整单报价} ／ 全客供纯工费 ${r.客供全料整单报价}` : '';
          heroSub.style.whiteSpace = 'pre-line';
          heroSub.textContent = `${r.层级} · ${r.熟练度} · ${r.类目} · 工时 ${r.单位标准人时} · ${r.材料归属假设} · 地区 ${r.地区物价百分数 || 0}%${dualInfo}`;
        } catch (e) {
          heroTitle.textContent = '无法试算：' + (e?.message || e);
          heroSub.textContent = '';
        }
      }

      cat.onchange = () => { syncOptions(); refresh(); };
      tier.onchange = () => { syncOptions(); refresh(); };
      sizeMode.onchange = () => { syncOptions(); refresh(); };
      matMode.onchange = () => { syncOptions(); refresh(); };
      bodyBox.oninput = refresh;

      button(actions, '附入下轮对话', () => attachAndRefresh(quoteBlock(buildQuote())), true);
      button(actions, '撤下待发报价', detachAndRefresh);
      syncOptions();
      refresh();
    }

    function renderComboCraft() {
      // 精简多工序说明
      const tplBar = wrap(bodyBox, 'bar');
      const title = field(bodyBox, '定制成品名', null, '二阶附魔长剑');
      const top = wrap(bodyBox, 'line');
      const qty = field(top, '件数', null, '1', 'number');
      const region = field(top, '地区涨跌 %', null, defaultRegionPct, 'number');

      const adv = add(bodyBox, 'details');
      add(adv, 'summary', '情境与议价微调（选填）');
      const adjRow = wrap(adv, 'line');
      const scene = field(adjRow, '情境 %', null, '0', 'number');
      const oral = field(adjRow, '议价 %', null, '0', 'number');
      const why = field(adjRow, '调价说明（选填）', null, '');

      const list = add(bodyBox, 'section'), rows = [];
      function addRow(init = {}) {
        check(rows.length < 40, '最多 40 道工序。');
        const box = wrap(list, 'line');
        const initCat = init.category || '标准剑';
        const cat = field(box, '工序品类', craftSelectGroups, initCat);
        const tier = field(box, '品阶', TIERS.slice(0, 5), init.tier || 'T2');
        const skill = field(box, '熟练度', skills, init.skill || '中坚');
        const defH = init.hours ?? defaultHoursFor(profiles.get(initCat), gradeIndex(init.tier || 'T2')).show(2);
        const hours = field(box, '单件人时', null, defH, 'number');
        const mode = field(box, '材料', ['店供', '客供全部', '部分客供'], init.mode || '店供');
        const part = field(box, '客供料值', null, init.part ?? 0, 'number');

        function updateDefaults(resetHours = false) {
          const p = profiles.get(cat.value);
          const validT = validTiersForProfile(p);
          if (!validT.includes(tier.value)) tier.value = validT[0];
          const rks = p.fixedRank != null ? [rankNames(tier.value)[p.fixedRank]] : rankNames(tier.value);
          if (!rks.includes(skill.value)) skill.value = rks[1] || rks[0];
          if (resetHours) hours.value = defaultHoursFor(p, gradeIndex(tier.value)).show(2);
          hours.parentElement.firstChild.textContent = `人时（${spanTextFor(p, tier.value)}）`;
          part.parentElement.style.display = mode.value === '部分客供' ? 'grid' : 'none';
        }
        cat.onchange = () => { updateDefaults(true); refresh(); };
        tier.onchange = () => { updateDefaults(true); refresh(); };
        mode.onchange = () => { updateDefaults(false); refresh(); };
        updateDefaults(false);

        const row = () => ({
          category: cat.value, tier: tier.value, skill: skill.value, hours: hours.value, basis: '玩家核定工时',
          details: mode.value === '客供全部' ? { bringAll: true } : mode.value === '部分客供' ? { clientMaterials: part.value } : {}
        });
        rows.push(row);
        button(box, '移除', () => { rows.splice(rows.indexOf(row), 1); box.remove(); refresh(); });
      }

      function loadTemplate(name, items) {
        list.replaceChildren(); rows.length = 0; title.value = name;
        for (const it of items) addRow(it);
        refresh();
      }
      const b1 = button(tplBar, '示范：打把剑 + 追加附魔', () => loadTemplate('二阶附魔长剑', [
        { category: '标准剑', tier: 'T2', skill: '中坚' },
        { category: '现成器具附魔', tier: 'T2', skill: '中坚' }
      ])); b1.className = 'chip';
      const b2 = button(tplBar, '示范：配件锻造 + 炼金组装', () => loadTemplate('炼金机械匣', [
        { category: '金属锻造', tier: 'T2', skill: '中坚', hours: '12' },
        { category: '炼金道具', tier: 'T2', skill: '中坚' }
      ])); b2.className = 'chip';
      const b3 = button(tplBar, '空白单道工序', () => loadTemplate('定制品', [{ category: '金属锻造', tier: 'T1', skill: '中坚' }])); b3.className = 'chip';

      const hero = wrap(bodyBox, 'price-hero');
      add(hero, 'div', '多工序合计估价单').className = 'price-hero-title';
      const heroMain = add(hero, 'div'), heroSub = add(hero, 'small');
      const actions = wrap(bodyBox, 'bar');

      function calculate() {
        check(rows.length > 0, '请至少保留一道工序。');
        const sVal = Number(scene.value || 0), oVal = Number(oral.value || 0);
        const r = runSingle({
          item: title.value.trim() || '复合定制品', category: '组合工序',
          details: { lines: rows.map(f => f()) }, quantity: integer(qty.value || 1, '件数').show(),
          regionPct: region.value || 0, scenePct: sVal, oralPct: oVal,
          sceneReason: why.value.trim() || (sVal ? '玩家设定情境调幅' : ''),
          oralReason: why.value.trim() || (oVal ? '玩家设定议价调幅' : '')
        }, true);
        check(r.整单报价 !== undefined, r.原因 || '请检查工序规格。');
        return r;
      }

      function refresh() {
        try {
          const r = calculate();
          heroMain.innerHTML = '';
          add(heroMain, 'strong', `€ ${r.整单报价} 泰珂金`);
          add(heroMain, 'span', `　（${r.材料归属假设}，共 ${r.数量} 件）`);
          heroSub.style.whiteSpace = 'pre-line';
          heroSub.textContent = `${r.工序摘要}\n对照：全店供 ${r.店供全料整单报价} ｜ 全客供纯工费 ${r.客供全料整单报价}`;
        } catch (e) { heroMain.textContent = e.message; heroSub.textContent = ''; }
      }

      button(actions, '+ 添加工序', () => { addRow({ category: '现成器具附魔', tier: 'T2', skill: '中坚' }); refresh(); });
      button(actions, '附入下轮对话', () => attachAndRefresh(quoteBlock(calculate())), true);
      button(actions, '撤下待发报价', detachAndRefresh);
      bodyBox.oninput = refresh;
      loadTemplate('二阶附魔长剑', [
        { category: '标准剑', tier: 'T2', skill: '中坚' },
        { category: '现成器具附魔', tier: 'T2', skill: '中坚' }
      ]);
    }

    function renderSpecialForm() {
      // 精简专项说明
      const topLine = wrap(bodyBox, 'line');
      const kind = field(topLine, '要查哪类专项', [
        { value: 'estate', label: '房产 / 铺面 / 买裸地' },
        { value: 'hire', label: '雇员月薪 / 契约赎身' },
        { value: 'bounty', label: '地下悬赏（暗杀/绑架/情报）' },
        { value: 'quest', label: '冒险者公会委托' },
        { value: 'equip', label: '工坊设备购置 / 台位日租' }
      ], 'estate');
      const region = field(topLine, '地区涨跌 %', null, defaultRegionPct, 'number');

      const formBox = add(bodyBox, 'section');
      const hero = wrap(bodyBox, 'price-hero');
      add(hero, 'div', '专项核准估价单').className = 'price-hero-title';
      const heroMain = add(hero, 'div'), heroSub = add(hero, 'small');
      const actions = wrap(bodyBox, 'bar');

      let currentCalc = () => null, currentNote = () => '';

      function refresh() {
        try {
          const r = currentCalc();
          if (!r) return;
          if (r.状态 === '未定价') { heroMain.textContent = `未定价：${r.依据 || ''}`; heroSub.textContent = ''; return; }
          heroMain.innerHTML = '';
          if (r.月生产工资) {
            const extra = currentNote();
            add(heroMain, 'strong', `€ ${r.月生产工资} / 月`);
            heroSub.textContent = `${r.层级} ${r.熟练度}${r.岗位}｜地区 ${r.地区物价百分数 || 0}%${extra ? '｜' + extra : ''}`;
          } else if (r.房产规格假设) {
            add(heroMain, 'strong', `€ ${r.整单报价} 泰珂金`);
            add(heroMain, 'span', `　（月租 ${r.实结月租}）`);
            heroSub.textContent = `${r.房产规格假设}｜土地 ${r.土地分项} + 建筑 ${r.建筑分项}｜月净地租 ${r.月净地租}`;
          } else if (r.计价面积平方米) {
            add(heroMain, 'strong', `€ ${r.整单报价} 泰珂金`);
            add(heroMain, 'span', `　（月净地租 ${r.实结月净地租}）`);
            heroSub.textContent = `${r.地价来源} · ${r.计价面积平方米}㎡（单价 ${r.每平方米地价}/㎡）`;
          } else if (r.整队实结榜示) {
            add(heroMain, 'strong', `€ ${r.整队实结榜示} 泰珂金`);
            add(heroMain, 'span', `　（委托方实付 ${r.委托方实付总额}）`);
            heroSub.textContent = `${r.层级} ${r.熟练度}×${r.数量}人 · 工时 ${r.委托工时假设} · 单人净薪 ${r.本人实结净计薪}`;
          } else {
            add(heroMain, 'strong', `€ ${r.整单报价} 泰珂金`);
            add(heroMain, 'span', `　（单价 ${r.成交单价} / ${r.单位}）`);
            const bits = [r.悬赏类型 && `类型 ${r.悬赏类型}`, r.目标层级 && `目标 ${r.目标层级}`, r.风险倍率 && `风险 ${r.风险倍率}×`, r.市场渠道假设, r.专项前提].filter(Boolean);
            heroSub.textContent = bits.join('｜');
          }
        } catch (e) { heroMain.textContent = '请检查参数：' + (e?.message || e); heroSub.textContent = ''; }
      }

      function renderKind() {
        formBox.replaceChildren();
        currentNote = () => '';
        if (kind.value === 'estate') {
          const r1 = wrap(formBox, 'line');
          const mode = field(r1, '类型', [{ value: 'house', label: '买房 / 租房 / 商铺' }, { value: 'land', label: '买裸地 / 租地皮' }], 'house');
          const settlement = field(r1, '聚落规模', ['村庄', '村镇', '城镇', '城市核心'], '城镇');
          const grade = field(r1, '地段档次', ['低价', '普通', '高价'], '普通');
          const outskirts = checkBox(r1, '城郊外围（降一档）', false);
          const r2 = wrap(formBox, 'line');
          const bt = field(r2, '建筑类型', Object.keys(buildRates), '砖木房');
          const layout = field(r2, '形态', [{ value: 'detached', label: '独栋/沿街铺面' }, { value: 'apt', label: '多层公寓分摊' }], 'detached');
          const area1 = field(r2, '占地面积 ㎡', null, '60', 'number');
          const area2 = field(r2, '总建筑面积 ㎡', null, '80', 'number');
          const syncEstate = () => {
            const isHouse = mode.value === 'house';
            bt.parentElement.style.display = isHouse ? 'grid' : 'none';
            layout.parentElement.style.display = isHouse ? 'grid' : 'none';
            area2.parentElement.style.display = isHouse ? 'grid' : 'none';
            area1.parentElement.firstChild.textContent = !isHouse ? '地块面积 ㎡' : layout.value === 'apt' ? '单户面积 ㎡' : '占地面积 ㎡';
            area2.parentElement.firstChild.textContent = layout.value === 'apt' ? '建筑总层数' : '总建筑面积 ㎡';
            if (isHouse && layout.value === 'apt' && Number(area2.value) > 20) area2.value = '4';
          };
          mode.onchange = () => { syncEstate(); refresh(); };
          layout.onchange = () => { syncEstate(); refresh(); };
          syncEstate();
          currentCalc = () => {
            const d = { settlement: settlement.value, grade: grade.value, outskirts: outskirts.checked };
            if (mode.value === 'land') { d.landArea = area1.value; return runSingle({ item: `${settlement.value}${area1.value}㎡地皮`, category: '地皮', regionPct: region.value || 0, details: d }, true); }
            d.buildingType = bt.value;
            if (layout.value === 'apt') { d.area = area1.value; d.floors = area2.value; } else { d.landArea = area1.value; d.floorArea = area2.value; }
            return runSingle({ item: `${settlement.value}${bt.value}`, category: '房产', regionPct: region.value || 0, details: d }, true);
          };
        } else if (kind.value === 'hire') {
          const r1 = wrap(formBox, 'line');
          const mode = field(r1, '方式', [{ value: 'wage', label: '按月雇佣（发月薪）' }, { value: 'ransom', label: '买断契约 / 赎身' }], 'wage');
          const job = field(r1, '岗位', ['体力', '工匠', '魔炼', '冒险', '驻守'], '工匠');
          const tier = field(r1, '层级', ['T1', 'T2', 'T3', 'T4', 'T5'], 'T2');
          const skill = field(r1, '熟练度', ['学徒', '中坚', '大师'], '中坚');
          const count = field(r1, '人数', null, '1', 'number');
          const illegal = checkBox(r1, '非法异族黑市渠道（50倍）', false);
          const syncHire = () => {
            const isRansom = mode.value === 'ransom';
            illegal.parentElement.style.display = isRansom ? 'flex' : 'none';
            const maxT = isRansom ? ['T1', 'T2', 'T3'] : (job.value === '体力' ? ['T1', 'T2', 'T3'] : ['T1', 'T2', 'T3', 'T4', 'T5']);
            const prev = tier.value; tier.replaceChildren();
            for (const t of maxT) { const opt = add(tier, 'option', t); opt.value = t; }
            tier.value = maxT.includes(prev) ? prev : maxT[0];
            const rks = rankNames(tier.value), prevSk = skill.value; skill.replaceChildren();
            for (const sk of rks) { const opt = add(skill, 'option', sk); opt.value = sk; }
            skill.value = rks.includes(prevSk) ? prevSk : (rks[1] || rks[0]);
          };
          mode.onchange = () => { syncHire(); refresh(); };
          job.onchange = () => { syncHire(); refresh(); };
          tier.onchange = () => { syncHire(); refresh(); };
          syncHire();
          currentNote = () => {
            const n = Math.max(1, Number(count.value || 1));
            if (mode.value !== 'wage' || n <= 1) return '';
            const one = runSingle({ category: '岗位工资', tier: tier.value, skill: skill.value, regionPct: region.value || 0, details: { job: job.value } }, true);
            return `${n} 人合计月薪 ${num(one.月生产工资).mul(n).show(2)}`;
          };
          currentCalc = () => runSingle({
            item: mode.value === 'wage' ? `${tier.value}${job.value}雇佣月薪` : `${tier.value}${job.value}契约赎身`,
            category: mode.value === 'wage' ? '岗位工资' : '契约赎身', tier: tier.value, skill: skill.value,
            quantity: count.value || 1, regionPct: region.value || 0, details: { job: job.value, illegal: illegal.checked }
          }, true);
        } else if (kind.value === 'bounty') {
          const r1 = wrap(formBox, 'line');
          const bKind = field(r1, '行动类型', ['暗杀', '绑架', '情报'], '暗杀');
          const tier = field(r1, '目标层级', ['T1', 'T2', 'T3', 'T4'], 'T2');
          const factor = field(r1, '风险倍率（0.1～10）', null, '1', 'number');
          const chips = wrap(formBox, 'bar');
          for (const [lbl, f] of [['低防卫 0.5×', 0.5], ['标准 1×', 1], ['活捉/高危 2×', 2], ['严密守卫 5×', 5]]) {
            const b = button(chips, lbl, () => { factor.value = f; refresh(); }); b.className = 'chip';
          }
          bKind.onchange = () => { if (bKind.value === '绑架' && factor.value === '1') factor.value = '2'; refresh(); };
          currentCalc = () => runSingle({ item: `${tier.value}目标${bKind.value}悬赏`, category: '地下悬赏', tier: tier.value, regionPct: region.value || 0, details: { kind: bKind.value, factor: factor.value || 1 } }, true);
        } else if (kind.value === 'quest') {
          const r1 = wrap(formBox, 'line');
          const tier = field(r1, '任务层级', ['T1', 'T2', 'T3', 'T4', 'T5'], 'T2');
          const skill = field(r1, '接单熟练度', ['学徒', '中坚', '大师'], '中坚');
          const count = field(r1, '执行人数', null, '4', 'number');
          const hours = field(r1, '预计工时（留空按中点）', null, '', 'number');
          tier.onchange = () => {
            const rks = rankNames(tier.value); skill.replaceChildren();
            for (const sk of rks) { const opt = add(skill, 'option', sk); opt.value = sk; }
            skill.value = rks[1] || rks[0]; refresh();
          };
          currentCalc = () => runSingle({ item: `${tier.value}公会委托`, category: '公会委托', tier: tier.value, skill: skill.value, quantity: count.value || 1, ...(hours.value.trim() ? { hours: hours.value } : {}), regionPct: region.value || 0 }, true);
        } else {
          const r1 = wrap(formBox, 'line');
          const mode = field(r1, '方式', [{ value: 'buy', label: '买整套设备' }, { value: 'rent', label: '台位短租（按日）' }], 'buy');
          const ind = field(r1, '配套业态', industrySelectGroups, '金属锻造');
          const tier = field(r1, '设备层级', ['T1', 'T2', 'T3', 'T4', 'T5'], 'T2');
          const cap = field(r1, '配套工位数', null, '1', 'number');
          mode.onchange = () => { cap.parentElement.firstChild.textContent = mode.value === 'buy' ? '配套工位数' : '租用天数'; refresh(); };
          currentCalc = () => {
            const eq = runSingle({ item: `${tier.value}${industryMeta(ind.value).label}设备`, category: '设备购置', tier: tier.value, skill: tier.value === 'T5' ? '均线' : '中坚', regionPct: region.value || 0, details: { industry: ind.value, capacity: mode.value === 'buy' ? (cap.value || 1) : 1 } }, true);
            if (mode.value === 'buy') return eq;
            return runSingle({ item: `${tier.value}${industryMeta(ind.value).label}台位短租`, category: '台位短租', quantity: cap.value || 1, regionPct: 0, details: { value: eq[exactBase].show(2) } }, true);
          };
        }
        refresh();
      }

      kind.onchange = renderKind;
      bodyBox.oninput = refresh;
      button(actions, '附入下轮对话', () => {
        const r = currentCalc();
        check(r && r.状态 !== '未定价', '当前专项未定价，无法附单。');
        attachAndRefresh(quoteBlock(r, currentNote()));
      }, true);
      button(actions, '撤下待发报价', detachAndRefresh);

      // 开发者 JSON 调试已统一收纳至设置页
      renderKind();
    }

    renderSub();
  }

  // ==================== 入口 3：设置（主题 / 入口 / 悬浮球重置 + 子选项「扫描测试」） ====================
  function settingsPage() {
    const subnav = wrap(area, 'subnav');
    const subBody = add(area, 'section');
    let subTab = 'prefs';
    const subBtns = [];

    function renderSub() {
      onThemeSynced = null;
      subBody.replaceChildren();
      for (const [k, b] of subBtns) b.setAttribute('aria-selected', String(k === subTab));
      if (subTab === 'prefs') renderPrefs();
      else renderScanTest(subBody);
    }

    for (const [k, lbl] of [['prefs', '界面与入口'], ['scanner', '扫描测试']]) {
      const b = button(subnav, lbl, () => { subTab = k; renderSub(); });
      subBtns.push([k, b]);
    }

    function renderPrefs() {
      subBody.replaceChildren();
      const card = wrap(subBody, 'card');

      // 1. 主题切换（即时更新选中态，不堆叠）
      const r1 = wrap(card, 'setting-row');
      const l1 = add(r1, 'div');
      add(l1, 'span', '界面主题').className = 'setting-title';
      add(l1, 'span', '切换亮色羊皮纸与暗色古书外观。').className = 'setting-desc';
      const g1 = wrap(r1, 'bar');
      const bLight = button(g1, '☀ 羊皮纸 · 亮色', () => { saveTheme('light'); syncPrefStates(); info('已切换为亮色羊皮纸主题。'); });
      const bDark = button(g1, '☾ 古书 · 暗色', () => { saveTheme('dark'); syncPrefStates(); info('已切换为暗色古书主题。'); });

      // 2. 入口模式（即时更新选中态）
      const r2 = wrap(card, 'setting-row');
      const l2 = add(r2, 'div');
      add(l2, 'span', '入口显示位置').className = 'setting-title';
      add(l2, 'span', '选择在屏幕悬浮显示或收纳进扩展菜单。').className = 'setting-desc';
      const g2 = wrap(r2, 'bar');
      const bFloat = button(g2, '圆形 € 悬浮窗', () => { placeEntry('float', true); syncPrefStates(); info('已切换为圆形 € 悬浮窗。'); });
      const bMenu = button(g2, '魔法棒菜单', () => { placeEntry('menu', true); syncPrefStates(); info('已收进魔法棒扩展菜单。'); });
      if (!doc.querySelector('#extensionsMenu')) bMenu.disabled = true;

      // 2.5 产业优势楼层提示条
      const rAdv = wrap(card, 'setting-row');
      const lAdv = add(rAdv, 'div');
      add(lAdv, 'span', '产业优势变动通知').className = 'setting-title';
      add(lAdv, 'span', '模型在幕后调整产业优势后，在屏幕右下角弹出磨砂暗金浮窗提示（完全不侵入聊天正文与状态栏），或纯静默记入账本。').className = 'setting-desc';
      const advSeg = wrap(rAdv, 'seg');
      const bAdvShow = button(advSeg, '角落浮窗通知', () => { saveAdvCapsuleMode('show'); syncPrefStates(); info('已开启右下角磨砂浮窗通知。'); });
      const bAdvSilent = button(advSeg, '纯静默记录', () => { saveAdvCapsuleMode('silent'); syncPrefStates(); info('已切换为纯静默记录，仅在产业面板中留档。'); });

            // 3. 重置悬浮球位置
      const r3 = wrap(card, 'setting-row');
      const l3 = add(r3, 'div');
      add(l3, 'span', '悬浮窗位置').className = 'setting-title';
      add(l3, 'span', '将圆形 € 悬浮窗归位到右下角。').className = 'setting-desc';
      button(r3, '重置位置', () => { resetFabPos(); info('悬浮窗已归位。'); });

      // 4. 极简版本栏（无原理参数）
      const infoCard = wrap(subBody, 'card');
      add(infoCard, 'div', '阿一串经济学 · 正式版 v' + VERSION).className = 'setting-title';

      function syncPrefStates() {
        bLight.setAttribute('aria-selected', String(currentTheme === 'light'));
        bDark.setAttribute('aria-selected', String(currentTheme === 'dark'));
        bFloat.setAttribute('aria-selected', String(entryMode === 'float'));
        bMenu.setAttribute('aria-selected', String(entryMode === 'menu'));
        bAdvShow.setAttribute('aria-selected', String(advCapsuleMode === 'show'));
        bAdvSilent.setAttribute('aria-selected', String(advCapsuleMode === 'silent'));
      }
      onThemeSynced = syncPrefStates;
      syncPrefStates();
    }

    function renderScanTest(container) {
      container.replaceChildren();
      const card = wrap(container, 'card');
      const banner = wrap(card, 'scan-banner idle');
      const bannerTitle = add(banner, 'span', '⚪ 尚未执行扫描（可输入任意测试句，按 Ctrl+Enter 或点「扫描预览」）');
      const bannerScore = add(banner, 'small', '');

      const user = field(card, '本轮玩家文字（必填，可粘贴任意台词测试）', null, '', 'textarea');
      const body = field(card, '上一段角色正文（选填，用于商铺语境与代词回指）', null, '', 'textarea');
      const topBar = wrap(card, 'line');
      const loc = field(topBar, '当前地点（选填）', null, '');
      const pctOverride = field(topBar, '测试物价涨跌 %（留空自动）', null, '', 'number');
      const previous = field(card, '更早一轮玩家文字（选填）', null, '');
      const controls = wrap(card, 'bar');
      let currentSnapshot = { book: { shops: [] }, date: null }, raw = '', loadedInput = null;
      const debug = readonly(card, '尚未扫描'), show = readonly(card, '这里显示实际呈递文本。');

      const display = r => {
        raw = r.presented || '';
        const triggered = Boolean(r.hits && r.hits.length);
        banner.className = 'scan-banner ' + (triggered ? 'hit' : 'idle');
        bannerTitle.textContent = triggered
          ? `✅ 已触发计价参考（命中 ${r.hits.length} 项：${r.hits.map(h => h.category).join('、')}）`
          : `⚪ 本轮静默（${r.reason || '不注入价格表'}）`;
        bannerScore.textContent = `意图分：${r.intentScore ?? 0}/80`;
        debug.textContent = [
          r.reason,
          ...(r.intentDetail ? ['意图解析：' + r.intentDetail] : []),
          ...(r.trigger ? ['主触发词：「' + r.trigger + '」'] : []),
          '物价口径：' + (r.market?.label || '平价区 0%'),
          ...(r.hits || []).map(h => h.source + '「' + h.word + '」 → ' + h.category + (h.resale ? ' [回收]' : '')),
          ...(r.omitted?.length ? ['超过三类上限：' + r.omitted.join('、')] : [])
        ].join('\n');
        show.textContent = raw || '（本轮不注入价格表）';
      };

      const runPreview = () => {
        const ctx = context();
        const hasOv = pctOverride.value.trim() !== '';
        const ovPct = hasOv ? Number(pctOverride.value) : 0;
        const draft = {
          body: body.value, previous: previous.value, user: user.value, location: loc.value, snap: currentSnapshot,
          ...(hasOv && Number.isFinite(ovPct) ? { overrideMarket: { pct: ovPct, label: `手动物价 ${ovPct > 0 ? '+' : ''}${ovPct}%` } } : {})
        };
        let attached = '';
        try { if (loadedInput) attached = boundAttachment(ctx, loadedInput, true); } catch {}
        const sysMsgs = (ctx.chat || []).filter(m => m && m.is_system && typeof m.mes === 'string').map(m => ({ role: 'system', content: m.mes }));
        const res = compose(draft, attached, sysMsgs);
        display(res);
        info('扫描预览已完成。');
      };

      const readDraftAndLatest = () => {
        const ctx = context(), chat = ctx.chat || [];
        const visible = chat.filter(m => m && !m.is_system && typeof m.mes === 'string');
        const snap = snapshot(chat);
        const draftTxt = getDraft();
        body.value = visible.findLast(m => !m.is_user)?.mes || '';
        user.value = draftTxt;
        previous.value = visible.findLast(m => m.is_user)?.mes || '';
        loc.value = snap.location || '';
        currentSnapshot = snap;
        loadedInput = inputs(chat, true);
        if (draftTxt.trim()) runPreview();
        else info('已读取最新角色回复与输入框草稿（输入框当前为空，可直接填入测试句或点「回填上一轮对话」）。');
      };

      const readLastTurn = () => {
        const ctx = context(), chat = ctx.chat || [];
        const visible = chat.filter(m => m && !m.is_system && typeof m.mes === 'string');
        const lastUIdx = visible.findLastIndex(m => m.is_user);
        const snap = snapshot(chat);
        if (lastUIdx < 0) { info('当前聊天中尚未找到已发送的玩家消息。'); return; }
        user.value = visible[lastUIdx].mes;
        const beforeU = visible.slice(0, lastUIdx);
        body.value = beforeU.findLast(m => !m.is_user)?.mes || '';
        previous.value = beforeU.findLast(m => m.is_user)?.mes || '';
        loc.value = snap.location || '';
        currentSnapshot = snap;
        loadedInput = null;
        runPreview();
      };

      const clearAll = () => {
        user.value = ''; body.value = ''; previous.value = ''; loc.value = ''; pctOverride.value = '';
        loadedInput = null; raw = '';
        banner.className = 'scan-banner idle';
        bannerTitle.textContent = '⚪ 已清空测试框，可直接粘贴台词测试';
        bannerScore.textContent = '';
        debug.textContent = '尚未扫描';
        show.textContent = '这里显示实际呈递文本。';
        user.focus();
        info('测试框已清空。');
      };

      user.addEventListener('keydown', e => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); runPreview(); }
      });

      button(controls, '扫描预览', runPreview, true);
      button(controls, '读取当前输入与上文', readDraftAndLatest);
      button(controls, '回填上一轮对话', readLastTurn);
      button(controls, '清空测试框', clearAll);
      button(controls, '上次正式呈递', () => { check(lastTrace, '尚无正式呈递记录。'); display(lastTrace); });
      button(controls, '复制呈递', async () => {
        check(raw, '没有可复制的呈递。');
        try { await host.navigator.clipboard.writeText(raw); info('已复制。'); }
        catch { show.focus(); info('可在下方直接选取复制。'); }
      });

      readDraftAndLatest();
    }

    renderSub();
  }

  const tabs = { '产业': industryPage, '精算': calculatorPage, '设置': settingsPage };
  const navButtons = new Map();

  function refreshNavDots() {
    const indBtn = navButtons.get('产业');
    if (indBtn) {
      let hasDue = false;
      try {
        const snap = snapshot(context().chat || []);
        hasDue = Boolean(snap.date && (snap.book?.shops || []).some(sh => { try { return Boolean(bill(sh, snap.date, snap.book.shops)); } catch { return false; } }));
      } catch {}
      indBtn.innerHTML = '产业' + (hasDue ? '<span class="nav-dot" title="有到期可收账款"></span>' : '');
    }
    const calcBtn = navButtons.get('精算');
    if (calcBtn) {
      const hasAtt = Boolean(attachment && attachment.scope === scope(context()));
      calcBtn.innerHTML = '精算' + (hasAtt ? '<span class="nav-dot" title="已挂载待发核准报价"></span>' : '');
    }
  }

  function switchPage(name, arg) {
    activeTab = name;
    onThemeSynced = null;
    area.oninput = null;
    area.replaceChildren();
    info('');
    for (const [k, b] of navButtons.entries()) b.setAttribute('aria-selected', String(k === name));
    tabs[name](arg);
    updateStatusStrip();
  }

  for (const name of Object.keys(tabs)) {
    const b = button(nav, name, () => switchPage(name));
    navButtons.set(name, b);
  }

  root.querySelector('#close').onclick = closePanel;
  ui.addEventListener('cancel', e => { e.preventDefault(); closePanel(); });
  ui.addEventListener('click', e => { if (e.target === ui) closePanel(); });
  ui._openShop = shopId => switchPage('产业', shopId);
  switchPage('产业');
  ui.showModal();
}


mount();

host.destinyEconomy = {
  version: VERSION,
  get lastTrace() { return lastTrace; },
  industryCatalog: INDUSTRY_CATALOG,
  lexiconStats: { exactWordCount: words.length, suffixRuleCount: LEXICON_CONFIG.suffixRules.length, blacklistCount: LEXICON_CONFIG.noiseBlacklist.size },
  quote: (args, lenient = false) => safeRun(args, lenient),
  scan: (input, messages = []) => scan(input, messages),
  compose: (input, attached = '', messages = []) => compose(input, attached, messages),
  transact,
  openPanel,
  closePanel,
  setTheme: saveTheme,
  getTheme: () => currentTheme,
  resetFabPos,
  refreshBadge: refreshFabBadge,
  parseAdvTags,
  computeChainSynergy,
  processLatestAdvTags,
  renderAllAdvCapsules,
  findPromptInsertIndex,
  showAdvToast
};
})();
