/**
 * 自动唤醒的单元验证：直接驱动 Proactive 类，一次 tick 一步，不靠定时器。
 *
 * 为什么不用真的 apply() + setInterval：检查间隔生产下限 5 秒，
 * 全部场景跑下来要半分钟，还容易被「第一轮基线用的是偏移后的时间」坑到。
 * 直接调 tick()，配合 Date.now 偏移，几毫秒跑完。
 *
 * 跑：node test.mjs
 */
import { apply, Proactive } from './index.js';

let passed = 0;
let failed = 0;

function check(name, ok, detail) {
  if (ok) {
    passed += 1;
    console.log('  ✓ ' + name);
  } else {
    failed += 1;
    console.log('  ✗ ' + name + (detail ? ' — ' + detail : ''));
  }
}

const realNow = Date.now;
let skew = 0;
Date.now = () => realNow() + skew;

const CFG = {
  mode: 'act',
  intervalMin: 1,
  idleMin: 1,
  maxPerDay: 8,
  tickSec: 20,
  sessions: {},
};

function makeCtx(agents) {
  const served = [];
  const tools = [];
  const list = (Array.isArray(agents) ? agents : [agents]).filter(Boolean);
  return {
    served,
    tools,
    ctx: {
      effect(fn) { fn(); return () => {}; },
      get(key) {
        if (key === 'agents') return { list: () => list.slice() };
        if (key === 'webServer') {
          return { register: (route) => { served.push(route.path); return () => {}; } };
        }
        if (key === 'connection') return { requestRejection: () => false };
        if (key === 'tools') return { register(def) { tools.push(def); return () => {}; } };
        return undefined;
      },
      tools: { register(def) { tools.push(def); return () => {}; } },
      logger: { warn(message) { console.log('    [warn] ' + message); }, info() {} },
    },
  };
}

function makeAgent(id, status, extra) {
  const fired = [];
  const agent = {
    id,
    status,
    fired,
    followup(message) { fired.push(message); },
    ...(extra || {}),
  };
  return agent;
}

/** 跑一次 tick，时间往前推 ms 毫秒。 */
function step(proactive, ms) {
  skew += ms;
  proactive.tick();
}

function textOf(message) {
  return (message && message.content && message.content[0] && message.content[0].text) || '';
}

async function main() {
  // ---------- 1. 会话开着 + 空闲够久 → 唤醒一次 ----------
  console.log('\n[1] 会话开着 + 空闲够久 → 唤醒一次');
  {
    skew = 0;
    const agent = makeAgent('s-main', 'idle');
    const { ctx } = makeCtx(agent);
    const proactive = new Proactive(ctx, { ...CFG, sessions: { 's-main': true } });

    proactive.tick();
    check('刚启动不唤醒', agent.fired.length === 0, '启动就说话会吓人');

    step(proactive, 61 * 1000);
    check('空闲够久后唤醒了', agent.fired.length === 1, '实际 ' + agent.fired.length + ' 次');

    const message = agent.fired[0];
    check('消息结构对（user + text）',
      Boolean(message && message.role === 'user' && Array.isArray(message.content) && message.content[0].type === 'text'));
    check('来源标成了 proactive', Boolean(message && message.source && message.source.kind === 'proactive'));
    const text = textOf(message);
    check('唤醒词说明是自动唤醒', text.includes('自动唤醒'), text.slice(0, 60));
    check('act 模式放开操作范围', text.includes('修改内容'), text.slice(0, 120));

    step(proactive, 30 * 1000);
    check('间隔没到不重复唤醒', agent.fired.length === 1, '实际 ' + agent.fired.length + ' 次');

    step(proactive, 31 * 1000);
    check('间隔到了再唤一次', agent.fired.length === 2, '实际 ' + agent.fired.length + ' 次');
  }

  // ---------- 2. 新会话默认关闭 ----------
  console.log('\n[2] 新会话默认关闭');
  {
    skew = 0;
    const agent = makeAgent('s-new', 'idle');
    const { ctx } = makeCtx(agent);
    const proactive = new Proactive(ctx, { ...CFG, sessions: {} });
    proactive.tick();
    step(proactive, 10 * 60 * 1000);
    check('没开过的会话不唤醒', agent.fired.length === 0, '实际 ' + agent.fired.length + ' 次');
    check('sessionEnabled 默认 false', proactive.sessionEnabled('s-new') === false);
  }

  // ---------- 3. 多会话：只唤醒开着的那个 ----------
  console.log('\n[3] 多会话');
  {
    skew = 0;
    const a = makeAgent('s-a', 'idle');
    const b = makeAgent('s-b', 'idle');
    const { ctx } = makeCtx([a, b]);
    const proactive = new Proactive(ctx, { ...CFG, sessions: { 's-b': true } });
    proactive.tick();
    step(proactive, 61 * 1000);
    check('只叫开了的那个', a.fired.length === 0 && b.fired.length === 1,
      'a=' + a.fired.length + ' b=' + b.fired.length);
  }

  // ---------- 4. 正在干活：不插话 ----------
  console.log('\n[4] 正在干活 → 不插话');
  {
    skew = 0;
    const agent = makeAgent('s-run', 'running');
    const { ctx } = makeCtx(agent);
    const proactive = new Proactive(ctx, { ...CFG, sessions: { 's-run': true } });
    proactive.tick();
    step(proactive, 10 * 60 * 1000);
    check('running 时闭嘴', agent.fired.length === 0, '实际 ' + agent.fired.length + ' 次');

    agent.status = 'idle';
    proactive.tick();
    step(proactive, 61 * 1000);
    check('转 idle 且空闲够久后开口', agent.fired.length === 1, '实际 ' + agent.fired.length + ' 次');
  }

  // ---------- 5. 子代理：跳过 ----------
  console.log('\n[5] 只有子代理 → 跳过');
  {
    skew = 0;
    const agent = makeAgent('s-child', 'idle', { parent: { id: 's-main' } });
    const { ctx } = makeCtx(agent);
    const proactive = new Proactive(ctx, { ...CFG, sessions: { 's-child': true } });
    proactive.tick();
    step(proactive, 10 * 60 * 1000);
    check('子代理不接管', agent.fired.length === 0, '实际 ' + agent.fired.length + ' 次');
  }

  // ---------- 6. talk 模式文案 ----------
  console.log('\n[6] talk 模式文案');
  {
    skew = 0;
    const agent = makeAgent('s-talk', 'idle');
    const { ctx } = makeCtx(agent);
    const proactive = new Proactive(ctx, { ...CFG, mode: 'talk', sessions: { 's-talk': true } });
    proactive.tick();
    step(proactive, 61 * 1000);
    const text = textOf(agent.fired[0]);
    check('talk 模式禁止改东西', text.includes('仅允许输出文字'), text.slice(0, 120));
    check('talk 模式不授予执行权限', !text.includes('执行命令'));
  }

  // ---------- 7. 每日上限 ----------
  console.log('\n[7] 每日上限');
  {
    skew = 0;
    const agent = makeAgent('s-cap', 'idle');
    const { ctx } = makeCtx(agent);
    const proactive = new Proactive(ctx, { ...CFG, maxPerDay: 1, sessions: { 's-cap': true } });
    proactive.tick();
    step(proactive, 61 * 1000);
    const first = agent.fired.length;
    step(proactive, 61 * 1000);
    step(proactive, 61 * 1000);
    check('上限 1：只唤一次', first === 1 && agent.fired.length === 1,
      '第一次 ' + first + ' 次，共 ' + agent.fired.length + ' 次');
  }

  // ---------- 8. 手动触发 ----------
  console.log('\n[8] 手动触发（设置页按钮）');
  {
    skew = 0;
    const agent = makeAgent('s-manual', 'idle');
    const { ctx } = makeCtx(agent);
    const proactive = new Proactive(ctx, { ...CFG, sessions: { 's-manual': true } });
    proactive.tick();
    const result = proactive.triggerNow();
    check('不受间隔限制，立刻唤一次', result.ok === true && agent.fired.length === 1,
      JSON.stringify(result));

    const offProactive = new Proactive(ctx, { ...CFG, sessions: {} });
    const off = offProactive.triggerNow();
    check('没开会话时说明原因', off.ok === false && typeof off.error === 'string', JSON.stringify(off));

    const asked = proactive.triggerNow('s-manual');
    check('可以点名某个会话', asked.ok === true && agent.fired.length === 2, JSON.stringify(asked));

    const wrong = proactive.triggerNow('s-nobody');
    check('点名的会话不在线时拒绝', wrong.ok === false, JSON.stringify(wrong));
  }

  // ---------- 9. 会话开关读写 ----------
  console.log('\n[9] 会话开关');
  {
    skew = 0;
    const agent = makeAgent('s-tog', 'idle');
    const { ctx } = makeCtx(agent);
    const proactive = new Proactive(ctx, { ...CFG });
    check('默认关', proactive.sessionEnabled('s-tog') === false);
    proactive.setSession('s-tog', true);
    check('打开后生效', proactive.sessionEnabled('s-tog') === true);
    proactive.tick();
    step(proactive, 61 * 1000);
    check('打开后能唤醒', agent.fired.length === 1, '实际 ' + agent.fired.length + ' 次');

    proactive.setSession('s-tog', false);
    check('关闭后生效', proactive.sessionEnabled('s-tog') === false);
    check('关闭是删键而不是存 false', Object.prototype.hasOwnProperty.call(proactive.cfg.sessions, 's-tog') === false);
  }

  // ---------- 10. apply() 挂路由 ----------
  console.log('\n[10] apply() 挂载');
  {
    skew = 0;
    const agent = makeAgent('s-apply', 'idle');
    const { ctx, served } = makeCtx(agent);
    apply(ctx, { ...CFG, sessions: { 's-apply': true } });
    check('注册了 state 路由', served.includes('/dsh-auto-wake/state'), JSON.stringify(served));
    check('注册了 config 路由', served.includes('/dsh-auto-wake/config'), JSON.stringify(served));
  }

  // ---------- 11. 模型工具 auto_wake_set ----------
  console.log('\n[11] 模型工具 auto_wake_set');
  {
    skew = 0;
    const agent = makeAgent('s-tool', 'idle');
    const { ctx, tools } = makeCtx(agent);
    apply(ctx, { ...CFG, sessions: {} });
    const tool = tools.find((t) => t.name === 'auto_wake_set');
    check('注册了 auto_wake_set', !!tool);
    const on = await tool.execute({ enabled: true }, { agent: { id: 's-tool' } });
    check('开启当前会话', on.ok === true && on.enabled === true && on.sessionId === 's-tool', JSON.stringify(on));
    const off = await tool.execute({ enabled: false }, { agent: { id: 's-tool' } });
    check('关闭当前会话', off.ok === true && off.enabled === false, JSON.stringify(off));
    const none = await tool.execute({ enabled: true }, {});
    check('没有 agent 时不动', none.ok === false && none.sessionId === '', JSON.stringify(none));
  }

  Date.now = realNow;
  console.log('\n结果：' + passed + ' 过 / ' + failed + ' 挂');
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
