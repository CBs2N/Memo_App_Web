// 学科 & 职位定义
// 职位 -> { limit: 限额, level: 角色等级, perms: 特殊权限点（可选） }
//   level: 0=普通用户, 1=管理员, 2=超级管理员
//   perms: 按职位的专项授权，与等级无关（如 'duty'=编辑值日表）
// 电教委员自动成为超级管理员；班长限额2、课代表限额3、其余职位限额1；"我不是以上职位"无限制且为普通用户。
// 这里的 limit 只是"默认值"：电教委员可以在后台「职位名额」里改，覆盖值存 settings.positionLimits（见 server.js 的 effectiveLimits）。

const SUBJECTS = [
  '语文', '数学', '英语', '物理', '化学', '生物',
  '地理', '政治', '历史', '艺术', '信息', '心理',
];

const POSITIONS = {
  '班主任': { limit: 1, level: 2 }, // 超级管理员
  '班长': { limit: 2, level: 1 },
  '团支书': { limit: 1, level: 1 },
  '电教委员': { limit: 1, level: 2 }, // 超级管理员
  '学习委员': { limit: 1, level: 1 },
  '劳动委员': { limit: 1, level: 0, perms: ['duty'] }, // 只能编辑值日表，不能编辑备忘录
  '生活委员': { limit: 1, level: 1 }, // 管理员级别，负责班费管理
  // 各学科课代表（默认限额 3，可在后台「职位名额」里改）
  ...Object.fromEntries(SUBJECTS.map(s => [`${s}课代表`, { limit: 3, level: 1 }])),
  '我不是以上职位': { limit: Infinity, level: 0 },
};

// 下拉框里展示的顺序
const POSITION_ORDER = [
  '班主任', '班长', '团支书', '电教委员', '学习委员', '劳动委员', '生活委员',
  ...SUBJECTS.map(s => `${s}课代表`),
  '我不是以上职位',
];

// 允许在后台「职位名额」里改的职位：默认 limit 是 Infinity（不限）的"我不是以上职位"不在其中。
// 这份名单只维护在这里，server.js 直接引用，避免两边各写一遍导致对不上。
const CONFIGURABLE_POSITIONS = POSITION_ORDER.filter(p => POSITIONS[p] && POSITIONS[p].limit !== Infinity);

module.exports = { SUBJECTS, POSITIONS, POSITION_ORDER, CONFIGURABLE_POSITIONS };
