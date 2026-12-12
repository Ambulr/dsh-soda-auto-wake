/**
 * dsh-auto-wake — DSH 自动唤醒（Host 半）
 *
 * 做什么：给「会话」装一个独立的自启开关。某个会话开着、并且闲得够久时，
 * 插件顺着官方通道把它唤醒一次，由模型自己决定要不要说话、要不要继续干活。
 *
 * 分两层：
 *   enabled   —— 全局总闸，插件页/设置页那个。关掉就整个插件都不唤醒。
 *   sessions  —— 每个会话自己的开关。工具行按钮改的是当前会话这一项。
 * 两者都满足才会触发。
 *
 * 怎么唤醒：不编新事件类型、不碰会话日志，走官方通道——
 *   ctx.agents.list() 找到实时 agent → 判 idle + 安静够久 → agent.followup(message)。
 * `followup()` 是「排队一条下一轮提示词并唤醒驱动器」；`inject()` 只塞上下文不唤醒，
 * 那是「等下次用户说话才看到」，不算主动。
 *
 * 为什么用轮询而不是事件：需要的是「这个 agent 安静了多久」。轮询时只要它
 * 不是 idle 就把时间戳刷成 now，一旦转 idle 时间戳就停住，差值就是安静时长；
 * 不依赖 agent/status 的载荷结构，升级也不会踩空。
 *
 * 关掉（enabled=false）时**仍然**注册路由与巡视循环，只是不唤醒——
 * 否则设置页和对话框按钮都没有入口把它再打开。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
const CONFIG_FILE = path.join(DSH_HOME, 'dsh-auto-wake.json');
const ROUTE_BASE = '/dsh-auto-wake';

export const name = 'dsh-auto-wake';
// webServer/connection 用来挂状态与设置路由；没有它们的 profile 里插件仍能巡视，只是没有界面。
export const inject = ['agents', 'webServer', 'connection', 'tools'];

const DEFAULTS = {
  mode: 'act',
  intervalMin: 30,
  idleMin: 10,
  maxPerDay: 8,
  tickSec: 20,
  /**
   * sessionId -> true。只记「开着的」那些。
   * 没有全局总闸：插件装不装由 DSH 插件管理器决定，装上了就按会话走；
   * 新会话一律默认关闭，要在工具行按钮或设置页里手动开。
   */
  sessions: {},
};

export function apply(ctx, config) {
  const patchConfig = config && typeof config === 'object' ? config : {};
  // 设置页写的那份优先于 patch；patch 优先于内置默认值。
  const cfg = normalize({ ...DEFAULTS, ...patchConfig, ...readConfigFile() });
  const proactive = new Proactive(ctx, cfg, patchConfig);
  ctx.effect(() => proactive.start());
  ctx.tools.register(makeAutoWakeTool(proactive));
}

function normalize(config) {
  const raw = { ...DEFAULTS, ...(config && typeof config === 'object' ? config : {}) };
  const num = (value, fallback, min) => {
    const n = Number(value);
    return Number.isFinite(n) && n >= min ? n : fallback;
  };
  return {
    mode: raw.mode === 'talk' ? 'talk' : 'act',
    intervalMin: Math.max(1, Math.trunc(num(raw.intervalMin, DEFAULTS.intervalMin, 1))),
    idleMin: Math.max(1, Math.trunc(num(raw.idleMin, DEFAULTS.idleMin, 1))),
    maxPerDay: Math.max(1, Math.trunc(num(raw.maxPerDay, DEFAULTS.maxPerDay, 1))),
    tickSec: Math.max(5, Math.trunc(num(raw.tickSec, DEFAULTS.tickSec, 5))),
    sessions: normalizeSessions(raw.sessions),
  };
}

/** 只留 true 的那些；字符串、数字、对象一律丢掉，免得旧配置把你带沟里。 */
function normalizeSessions(value) {
  const out = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [key, flag] of Object.entries(value)) {
    if (typeof key !== 'string' || !key) continue;
    if (flag === true) out[key] = true;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* 主体                                                                */
/* ------------------------------------------------------------------ */

export class Proactive {
  constructor(ctx, cfg, patchConfig = {}) {
    this.ctx = ctx;
    this.cfg = cfg;
    this.patchConfig = patchConfig;
    this.timer = null;
    /** agentId -> 最后一次「不是 idle」的时间戳 */
    this.lastActive = new Map();
    this.lastFireAt = Date.now();
    this.dayKey = dayKeyOf(Date.now());
    this.firedToday = 0;
    /** sessionId -> 最近一次唤醒的时间戳 */
    this.lastFireBySession = new Map();
    this.history = [];
    this.lastError = null;
  }

  start() {
    this.startTimer();
    const disposeRoutes = this.registerRoutes();
    return () => {
      try {
        clearInterval(this.timer);
      } catch {}
      this.timer = null;
      try {
        disposeRoutes();
      } catch {}
      this.lastActive.clear();
    };
  }

  startTimer() {
    if (this.timer) {
      try {
        clearInterval(this.timer);
      } catch {}
    }
    this.timer = setInterval(() => {
      try {
        this.tick();
      } catch (error) {
        const text = String(error?.message || error);
        this.lastError = text;
        try {
          this.ctx?.logger?.warn?.('[proactive] 巡视出错：' + text);
        } catch {}
      }
    }, this.cfg.tickSec * 1000);
    this.timer.unref?.();
  }

  /* ---------------- 会话开关 ---------------- */

  /** 新会话一律默认关闭：没在 sessions 里出现过的就是关的。 */
  sessionEnabled(sessionId) {
    if (!sessionId) return false;
    return this.cfg.sessions[sessionId] === true;
  }

  setSession(sessionId, value) {
    if (!sessionId) return false;
    const next = { ...this.cfg.sessions };
    if (value === true) next[sessionId] = true;
    else delete next[sessionId];
    this.cfg = normalize({ ...this.cfg, sessions: next });
    this.persist();
    return true;
  }

  persist() {
    try {
      const saved = { ...publicConfig(this.cfg) };
      writeConfigFile(saved);
    } catch {}
  }

  /* ---------------- 巡视 ---------------- */

  tick() {
    const now = Date.now();
    this.rollDay(now);
    const agents = this.liveAgents();
    for (const agent of agents) {
      const id = agentIdOf(agent);
      if (!id) continue;
      if (agent.status !== 'idle') this.lastActive.set(id, now);
      else if (!this.lastActive.has(id)) this.lastActive.set(id, now);
    }

    if (now - this.lastFireAt < this.cfg.intervalMin * 60000) return;
    if (this.firedToday >= this.cfg.maxPerDay) return;

    const target = this.pickTarget(agents);
    if (!target) return;
    const id = agentIdOf(target);
    const quietMs = now - (this.lastActive.get(id) ?? now);
    if (quietMs < this.cfg.idleMin * 60000) return;

    this.fire(target, now, quietMs);
  }

  liveAgents() {
    let list = [];
    try {
      const service = this.service('agents');
      if (service && typeof service.list === 'function') list = service.list() || [];
    } catch (error) {
      this.lastError = String(error?.message || error);
    }
    return list.filter((agent) => agent && !isSubagent(agent));
  }

  pickTarget(agents) {
    // 只挑「会话自己开着」的那些；总闸在后面由 tick 统一判。
    const idle = agents.filter((agent) => {
      const id = agentIdOf(agent);
      return agent.status === 'idle' && id && this.sessionEnabled(id);
    });
    if (idle.length === 0) return null;
    // 最近活跃的优先。多会话时把话喊给一个你根本没在看的旧会话，既看不见又白烧一轮。
    idle.sort((a, b) => {
      const ta = this.lastActive.get(agentIdOf(a)) ?? 0;
      const tb = this.lastActive.get(agentIdOf(b)) ?? 0;
      return tb - ta;
    });
    return idle[0];
  }

  fire(agent, now, quietMs) {
    const text = buildPrompt(this.cfg, now, quietMs, this.firedToday + 1);
    const message = createUserMessage(text);
    let ok = false;
    let error = null;
    try {
      if (typeof agent.followup === 'function') {
        agent.followup(message);
        ok = true;
      } else {
        error = 'agent.followup 不可用';
      }
    } catch (err) {
      error = String(err?.message || err);
    }
    if (!ok) {
      this.lastError = error;
      return false;
    }
    this.lastFireAt = now;
    this.firedToday += 1;
    const id = agentIdOf(agent);
    if (id) {
      this.lastActive.set(id, now);
      this.lastFireBySession.set(id, now);
    }
    this.history.push({
      at: now,
      quietMin: Math.max(1, Math.round(quietMs / 60000)),
      nth: this.firedToday,
      sessionId: id,
      ok: true,
    });
    if (this.history.length > 40) this.history.shift();
    return true;
  }

  /** 手动来一次（设置页按钮）。不受间隔与每日上限约束，但仍只挑开着的会话。 */
  triggerNow(sessionId) {
    const agents = this.liveAgents();
    let target = null;
    if (sessionId) {
      target = agents.find((agent) => agentIdOf(agent) === sessionId && agent.status === 'idle') || null;
      if (!target) return { ok: false, error: '该会话当前不处于空闲状态，无法触发' };
      if (!this.sessionEnabled(sessionId)) return { ok: false, error: '该会话尚未开启自动唤醒' };
    } else {
      target = this.pickTarget(agents);
      if (!target) return { ok: false, error: '当前没有已开启且空闲的会话，无法触发' };
    }
    const now = Date.now();
    const id = agentIdOf(target);
    const quietMs = now - (this.lastActive.get(id) ?? now);
    const fired = this.fire(target, now, quietMs);
    return fired
      ? { ok: true, quietMin: Math.max(1, Math.round(quietMs / 60000)) }
      : { ok: false, error: this.lastError || '唤醒失败' };
  }

  rollDay(now) {
    const key = dayKeyOf(now);
    if (key === this.dayKey) return;
    this.dayKey = key;
    this.firedToday = 0;
  }

  /* ---------------- 状态快照 ---------------- */

  snapshot() {
    const now = Date.now();
    const agents = this.liveAgents().map((agent) => {
      const id = agentIdOf(agent);
      const last = this.lastActive.get(id) ?? null;
      return {
        id,
        title: titleOf(agent),
        status: agent.status ?? null,
        quietMin: last === null ? null : Math.max(0, Math.round((now - last) / 60000)),
        enabled: this.sessionEnabled(id),
      };
    });
    const intervalMs = this.cfg.intervalMin * 60000;
    const nextFireAt = this.lastFireAt + intervalMs;
    const configured = Object.keys(this.cfg.sessions);
    return {
      ok: true,
      updatedAt: now,
      config: publicConfig(this.cfg),
      firedToday: this.firedToday,
      dayKey: this.dayKey,
      nextFireAt,
      nextInMin: Math.max(0, Math.round((nextFireAt - now) / 60000)),
      agents,
      /** 会话栏标识直接查这个。 */
      enabledSessions: configured.filter((id) => this.cfg.sessions[id] === true),
      sessions: this.cfg.sessions,
      history: this.history.slice(-8),
      lastError: this.lastError,
    };
  }

  /* ---------------- 路由 ---------------- */

  service(key) {
    try {
      if (typeof this.ctx.get === 'function') {
        const value = this.ctx.get(key);
        if (value) return value;
      }
    } catch {}
    return this.ctx?.[key];
  }

  server() {
    return this.service('webServer');
  }

  rejectUntrusted(req, res) {
    try {
      const conn = this.service('connection');
      if (!conn || typeof conn.requestRejection !== 'function') return false;
      const code = conn.requestRejection(req);
      if (code === undefined || code === null || code === false) return false;
      res.statusCode = typeof code === 'number' ? code : 403;
      res.end();
      return true;
    } catch {
      return false;
    }
  }

  registerRoutes() {
    const server = this.server();
    if (!server || typeof server.register !== 'function') {
      this.ctx?.logger?.warn?.('[proactive] 当前 profile 没有 webServer：设置页和对话框按钮不可用（巡视本身照常）');
      return () => {};
    }
    const wrap = (route) => {
      const inner = route.handler;
      return {
        ...route,
        handler: async (req, res) => {
          if (this.rejectUntrusted(req, res)) return;
          try {
            return await inner(req, res);
          } catch (error) {
            this.sendJson(res, 500, { ok: false, error: String(error?.message || error) });
          }
        },
      };
    };
    const disposers = [];
    disposers.push(server.register(wrap({
      kind: 'exact',
      path: ROUTE_BASE + '/state',
      handler: (req, res) => this.sendJson(res, 200, this.snapshot()),
    })));
    disposers.push(server.register(wrap({
      kind: 'exact',
      path: ROUTE_BASE + '/config',
      handler: (req, res) => this.handleConfig(req, res),
    })));
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      for (const dispose of disposers) {
        try {
          dispose?.();
        } catch {}
      }
    };
  }

  sendJson(res, code, payload) {
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    res.writeHead(code, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': String(body.length),
    });
    res.end(body);
  }

  async handleConfig(req, res) {
    const method = String(req.method || 'GET').toUpperCase();
    if (method === 'GET') {
      this.sendJson(res, 200, {
        ok: true,
        config: publicConfig(this.cfg),
        defaults: publicConfig(normalize(DEFAULTS)),
      });
      return;
    }
    if (method !== 'POST') {
      this.sendJson(res, 405, { ok: false, error: 'method not allowed' });
      return;
    }
    const body = await readJson(req);
    if (!body || typeof body !== 'object') {
      this.sendJson(res, 400, { ok: false, error: 'invalid json' });
      return;
    }

    // 单个会话开关：会话栏与工具行按钮都走这条，避免整份 sessions 来回覆盖。
    if (body.action === 'session') {
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId : '';
      if (!sessionId) {
        this.sendJson(res, 400, { ok: false, error: '缺少 sessionId' });
        return;
      }
      this.setSession(sessionId, body.value === true ? true : body.value === false ? false : null);
      this.sendJson(res, 200, { ok: true, config: publicConfig(this.cfg), state: this.snapshot() });
      return;
    }

    if (body.action === 'reset') {
      const defaults = publicConfig(normalize(DEFAULTS));
      writeConfigFile(defaults);
      this.cfg = normalize({ ...DEFAULTS, ...this.patchConfig });
      this.lastFireAt = Date.now();
      this.startTimer();
      this.sendJson(res, 200, { ok: true, config: publicConfig(this.cfg), defaults });
      return;
    }

    if (body.action === 'trigger') {
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId : '';
      const result = this.triggerNow(sessionId || null);
      this.sendJson(res, result.ok ? 200 : 409, { ...result, state: this.snapshot() });
      return;
    }

    const patch = body.patch && typeof body.patch === 'object' ? body.patch : body;
    const next = { ...publicConfig(this.cfg), ...pickKnown(patch) };
    if (Object.prototype.hasOwnProperty.call(patch, 'sessions')) {
      next.sessions = normalizeSessions(patch.sessions);
    }
    const saved = writeConfigFile(next);
    this.cfg = normalize({ ...DEFAULTS, ...this.patchConfig, ...saved });
    this.startTimer();
    this.sendJson(res, 200, {
      ok: true,
      config: publicConfig(this.cfg),
      defaults: publicConfig(normalize(DEFAULTS)),
      state: this.snapshot(),
    });
  }
}

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

const CONFIG_KEYS = ['mode', 'intervalMin', 'idleMin', 'maxPerDay', 'tickSec', 'sessions'];

function publicConfig(cfg) {
  const out = {};
  for (const key of CONFIG_KEYS) out[key] = cfg[key];
  return out;
}

function pickKnown(patch) {
  const out = {};
  for (const key of CONFIG_KEYS) {
    if (Object.prototype.hasOwnProperty.call(patch, key)) out[key] = patch[key];
  }
  return out;
}

function readConfigFile() {
  try {
    const raw = fs.readFileSync(CONFIG_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeConfigFile(next) {
  try {
    fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true });
    const tmp = CONFIG_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
    fs.renameSync(tmp, CONFIG_FILE);
  } catch {}
  return next;
}

function createUserMessage(text) {
  return Object.freeze({
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: {
      kind: 'proactive',
      form: 'notice',
      summary: '自动唤醒',
    },
  });
}

/**
 * 唤醒词。这是写进会话历史的用户角色消息，用户也看得到，措辞按设置页标准来。
 * 三条要求：① 说明这是自动唤醒而不是用户提问；② 讲清当前允许的动作范围；
 * ③ 明确允许「无事可做」，否则每次都要硬凑内容。
 */
function buildPrompt(cfg, now, quietMs, nth) {
  const d = new Date(now);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const quiet = Math.max(1, Math.round(quietMs / 60000));
  const scope = cfg.mode === 'act'
    ? '当前允许：读取文件、执行命令、修改内容，也可以仅输出文字。'
    : '当前仅允许输出文字：可以查看，但不要修改任何文件。';
  return [
    `【自动唤醒 · ${hh}:${mm}】会话已空闲 ${quiet} 分钟，这是今天第 ${nth} 次自动唤醒，不是用户发来的提问。`,
    scope,
    '有想说的就说，有想做的就做；没有需要处理的事，简短说明一句即可，不必凑内容。',
  ].join('\n');
}

function agentIdOf(agent) {
  try {
    if (agent?.id != null) return String(agent.id);
  } catch {}
  return null;
}

/** 会话标题只用于设置页列表，拿不到就算了，别让它拖垮快照。 */
function titleOf(agent) {
  try {
    const session = agent?.session;
    const candidates = [
      session?.header?.title,
      session?.meta?.title,
      session?.title,
    ];
    for (const value of candidates) {
      if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 80);
    }
  } catch {}
  return null;
}

function isSubagent(agent) {
  try {
    if (agent.parent != null) return true;
    if (typeof agent.depth === 'number' && agent.depth > 0) return true;
    if (typeof agent.delegationDepth === 'number' && agent.delegationDepth > 0) return true;
    if (typeof agent.parentSessionId === 'string' && agent.parentSessionId) return true;
  } catch {}
  return false;
}

function dayKeyOf(ts) {
  const d = new Date(ts);
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${month}-${day}`;
}

/* ------------------------------------------------------------------ */
/* 工具：只开关「当前会话」的自动唤醒                                    */
/* 2026-12-13 加：QQ 自定义菜单发一句指令，模型调这个工具就能开/关当前会话 */
/* 不暴露任意 sessionId —— 只认 exec.agent 自己的 id，改不到别人的会话。     */
/* ------------------------------------------------------------------ */

function makeAutoWakeTool(proactive) {
  return {
    name: 'auto_wake_set',
    description:
      '开关当前会话的自动唤醒。开启后，当前会话空闲够久会被自动唤醒一次；关闭后不再自动唤醒。'
      + '只影响当前会话，不改其他会话，也不动全局设置。',
    parameters: {
      type: 'object',
      properties: {
        enabled: { type: 'boolean', description: 'true 开启，false 关闭' },
      },
      required: ['enabled'],
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          sessionId: { type: 'string' },
          enabled: { type: 'boolean' },
        },
        required: ['ok', 'sessionId', 'enabled'],
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.ok
          ? `当前会话的自动唤醒已${value.enabled ? '开启' : '关闭'}。`
          : '没拿到当前会话，自动唤醒没有改动。',
      }],
    },
    async execute(args, exec) {
      const enabled = args?.enabled === true;
      const sessionId = agentIdOf(exec?.agent);
      if (!sessionId) return { ok: false, sessionId: '', enabled: false };
      proactive.setSession(sessionId, enabled);
      return { ok: true, sessionId, enabled };
    },
  };
}

function readJson(req) {
  return new Promise((resolve) => {
    let data = '';
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 65536) {
        req.destroy();
        resolve(null);
        return;
      }
      data += chunk;
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(data || 'null'));
      } catch {
        resolve(null);
      }
    });
    req.on('error', () => resolve(null));
  });
}
