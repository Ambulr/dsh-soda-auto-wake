// Client 半：会话工具行里的开关 + 会话栏的开启标识 + 设置页 / 插件详情页的配置面板。
//
// ⚠️ id 必须等于 package.json 的 name（DSH 0.2.2 起严格校验）。
//
// 数据走 DSH 自己的 webServer 路由（Host 半注册）：
//   GET  /dsh-auto-wake/state   运行态快照（每个会话开没开、今天几次、下次判定）
//   GET  /dsh-auto-wake/config  当前配置 + 默认值
//   POST /dsh-auto-wake/config  { action:'session', sessionId, value }
//                               { action:'trigger', sessionId? }
//                               { action:'reset' } | { patch }
//
// 没有全局总闸：插件启停归 DSH 插件管理器，装上了就按会话走，新会话一律默认关闭。
//
// 会话栏可能同时渲染几十行，每行各开一个 3 秒轮询会把网关打满，
// 所以状态走模块级共享 store：一份轮询，所有订阅者共用。
window.__ModuleLoader__.load({
  id: 'dsh-soda-auto-wake',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const BASE = '/dsh-auto-wake';
    const LS_CHIP = 'dpr.chip';
    const POLL_MS = 3000;

    const CSS = [
      /* 工具行里的胶囊：关 = 空心圈 + 灰字；开 = 品牌色淡底 + 实心点 + 品牌色字。
         工具有限，靠「实心/空心 + 有没有底色」两重视觉差一眼分辨。 */
      '.dpr-chip{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 9px;border-radius:12px;',
      'border:1px solid var(--dsw-alias-border-l1);background:transparent;',
      'color:var(--dsw-alias-label-secondary);font-size:11px;line-height:1;cursor:pointer;white-space:nowrap;',
      'font-family:inherit;transition:background .12s ease,border-color .12s ease,color .12s ease;}',
      '.dpr-chip:hover{border-color:var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary);}',
      '.dpr-chip.on{background:var(--dsw-alias-bg-layer-2);',
      'background:color-mix(in srgb,var(--dsw-alias-brand-primary) 16%,transparent);',
      'border-color:var(--dsw-alias-brand-primary);',
      'border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 60%,transparent);',
      'color:var(--dsw-alias-brand-primary);font-weight:600;}',
      '.dpr-chip.on:hover{color:var(--dsw-alias-brand-primary);',
      'background:color-mix(in srgb,var(--dsw-alias-brand-primary) 24%,transparent);}',
      '.dpr-chip.busy{opacity:.6;cursor:default;}',
      '.dpr-chip:disabled{cursor:default;opacity:.55;}',
      /* 空心圈 / 实心点 */
      '.dpr-dot{width:7px;height:7px;border-radius:50%;flex:0 0 auto;box-sizing:border-box;',
      'background:transparent;border:1.5px solid currentColor;}',
      '.dpr-chip.on .dpr-dot{background:var(--dsw-alias-brand-primary);border-color:transparent;',
      'box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-brand-primary) 26%,transparent);}',
      /* 会话栏行尾标识：非交互，只告诉人「这个会话开着」 */
      '.dpr-row-dot{display:inline-block;width:5px;height:5px;border-radius:50%;margin-left:4px;',
      'vertical-align:middle;background:var(--dsw-alias-brand-primary);flex:0 0 auto;}',
      /* 设置面板 */
      '.dpr-set{max-width:760px;color:var(--dsw-alias-label-primary);font-size:13px;}',
      '.dpr-set h3{margin:0 0 4px;font-size:15px;font-weight:600;}',
      '.dpr-set h4{margin:16px 0 6px;font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary);}',
      '.dpr-set .lead{margin:0 0 14px;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-secondary);}',
      '.dpr-card{border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);',
      'padding:4px 14px;margin:0 0 14px;}',
      '.dpr-row{display:flex;align-items:center;gap:16px;padding:10px 0;border-top:1px solid var(--dsw-alias-border-l1);}',
      '.dpr-row:first-child{border-top:none;}',
      '.dpr-label{flex:1 1 auto;min-width:0;line-height:1.5;}',
      '.dpr-hint{margin-top:2px;font-size:11px;color:var(--dsw-alias-label-secondary);line-height:1.5;}',
      '.dpr-ctl{flex:0 0 auto;display:flex;align-items:center;gap:6px;}',
      '.dpr-num{width:88px;padding:4px 8px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1);',
      'background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:12px;',
      'font-variant-numeric:tabular-nums;text-align:right;outline:none;}',
      '.dpr-num:focus{border-color:var(--dsw-alias-border-l2);}',
      '.dpr-unit{font-size:11px;color:var(--dsw-alias-label-secondary);width:44px;}',
      '.dpr-check{width:16px;height:16px;margin:0;cursor:pointer;accent-color:var(--dsw-alias-label-primary);',
      'flex:0 0 auto;vertical-align:middle;}',
      '.dpr-seg{display:inline-flex;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;overflow:hidden;}',
      '.dpr-seg button{border:none;background:transparent;color:var(--dsw-alias-label-secondary);',
      'font-size:12px;padding:5px 12px;cursor:pointer;font-family:inherit;}',
      '.dpr-seg button:hover{color:var(--dsw-alias-label-primary);}',
      '.dpr-seg button.sel{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-weight:600;}',
      '.dpr-actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap;}',
      '.dpr-btn{border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:6px 16px;font-size:12px;',
      'background:transparent;color:var(--dsw-alias-label-primary);cursor:pointer;font-family:inherit;}',
      '.dpr-btn:hover{border-color:var(--dsw-alias-border-l2);}',
      '.dpr-btn.primary{border-color:var(--dsw-alias-label-primary);font-weight:600;}',
      '.dpr-btn:disabled{opacity:.5;cursor:default;}',
      '.dpr-note{font-size:11px;color:var(--dsw-alias-label-secondary);line-height:1.6;}',
      '.dpr-note.err{color:var(--dsw-alias-state-error-primary);}',
      '.dpr-note.ok{color:var(--dsw-alias-state-success-primary);}',
      '.dpr-status{margin-top:2px;font-size:11px;color:var(--dsw-alias-label-secondary);line-height:1.7;',
      'font-variant-numeric:tabular-nums;}',
      '.dpr-sess{font-size:12px;line-height:1.4;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '.dpr-sess-id{font-size:10px;color:var(--dsw-alias-label-secondary);font-family:ui-monospace,monospace;}',
      '.dpr-empty{font-size:11px;color:var(--dsw-alias-label-secondary);padding:8px 0;}',
    ].join('');

    async function getJson(path) {
      const res = await fetch(BASE + path, { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    }

    async function postJson(path, payload) {
      const res = await fetch(BASE + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return res.json();
    }

    /* ---------------- 共享状态 ---------------- */

    const store = (function () {
      let snapshot = null;
      const listeners = new Set();
      let started = false;

      const publish = function (data) {
        snapshot = data;
        for (const listener of Array.from(listeners)) {
          try { listener(); } catch {}
        }
      };

      const load = function () {
        getJson('/state')
          .then(publish)
          .catch(function (err) {
            try { console.warn('[自动唤醒] 读取 /dsh-auto-wake/state 失败：', err); } catch {}
          })
          .finally(function () {
            // 没人订阅了就停，别让后台空转。
            if (started && listeners.size > 0) window.setTimeout(load, POLL_MS);
            else started = false;
          });
      };

      return {
        subscribe(listener) {
          listeners.add(listener);
          if (!started) {
            started = true;
            load();
          }
          return function () { listeners.delete(listener); };
        },
        get() { return snapshot; },
        apply(data) { if (data) publish(data); },
        refresh() { if (!started) started = true; load(); },
      };
    })();

    function useProactive() {
      const [snap, setSnap] = React.useState(store.get());
      React.useEffect(function () {
        return store.subscribe(function () { setSnap(store.get()); });
      }, []);
      return snap;
    }

    function isSessionOn(state, sessionId) {
      if (!state || !sessionId) return false;
      return Boolean(state.sessions && state.sessions[sessionId] === true);
    }

    function sessionIdOf(props) {
      if (!props) return null;
      if (typeof props.sessionId === 'string' && props.sessionId) return props.sessionId;
      if (props.session && typeof props.session.id === 'string' && props.session.id) return props.session.id;
      return null;
    }

    function setSession(sessionId, value) {
      return postJson('/config', { action: 'session', sessionId, value });
    }

    /* ---------------- 设置面板 ---------------- */

    const FIELDS = [
      {
        key: 'intervalMin', label: '触发间隔', unit: '分钟', min: 1, step: 5,
        hint: '两次自动唤醒之间的最小间隔。调小会更活跃，token 消耗也更高。',
      },
      {
        key: 'idleMin', label: '空闲门槛', unit: '分钟', min: 1, step: 1,
        hint: '会话需空闲满该时长才会触发，正在执行时不插话。',
      },
      {
        key: 'maxPerDay', label: '每日上限', unit: '次', min: 1, step: 1,
        hint: '所有会话合计的每日上限，达到后当天不再触发，次日零点重置。',
      },
      {
        key: 'tickSec', label: '检查间隔', unit: '秒', min: 5, step: 5,
        hint: '多久检查一次触发条件。只影响判定精度，不影响触发频率。',
      },
    ];

    function Check(props) {
      return h('input', {
        type: 'checkbox',
        className: 'dpr-check',
        checked: props.value === true,
        disabled: props.disabled === true,
        'aria-label': props.label || '',
        onChange: function (event) { props.onChange(event.target.checked); },
      });
    }

    function SettingsPanel() {
      const state = useProactive();
      const [config, setConfig] = React.useState(null);
      const [error, setError] = React.useState(null);
      const [draft, setDraft] = React.useState(null);
      const [notice, setNotice] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [triggerBusy, setTriggerBusy] = React.useState(false);
      const [showChip, setShowChip] = React.useState(function () {
        try { return window.localStorage.getItem(LS_CHIP) !== '0'; } catch { return true; }
      });

      const reload = React.useCallback(function () {
        getJson('/config')
          .then(function (data) {
            if (!data || data.ok !== true) throw new Error('bad payload');
            setConfig(data.config);
            setError(null);
          })
          .catch(function (err) { setError(String((err && err.message) || err)); });
      }, []);

      React.useEffect(function () { reload(); }, [reload]);
      React.useEffect(function () {
        if (config && !draft) setDraft(Object.assign({}, config));
      }, [config, draft]);

      const persistShowChip = function (next) {
        setShowChip(next);
        try { window.localStorage.setItem(LS_CHIP, next ? '1' : '0'); } catch {}
        try { window.dispatchEvent(new Event('dpr-chip')); } catch {}
      };

      if (error) {
        return h('div', { className: 'dpr-set' },
          h('h3', null, '自动唤醒'),
          h('p', { className: 'dpr-note err' }, '读不到配置：' + error),
          h('button', { className: 'dpr-btn', type: 'button', onClick: reload }, '重试'));
      }
      if (!draft) {
        return h('div', { className: 'dpr-set' },
          h('h3', null, '自动唤醒'),
          h('p', { className: 'dpr-note' }, '读取配置中…'));
      }

      const setValue = function (key, value) {
        setDraft(function (prev) { const next = Object.assign({}, prev); next[key] = value; return next; });
        setNotice(null);
      };

      const save = function () {
        setBusy(true);
        postJson('/config', { patch: draft })
          .then(function (data) {
            if (!data || data.ok !== true) throw new Error((data && data.error) || '保存失败');
            setDraft(Object.assign({}, data.config));
            store.apply(data.state);
            setNotice({ kind: 'ok', text: '已保存，立即生效。' });
          })
          .catch(function (err) {
            setNotice({ kind: 'err', text: '保存失败：' + String((err && err.message) || err) });
          })
          .finally(function () { setBusy(false); });
      };

      const reset = function () {
        setBusy(true);
        postJson('/config', { action: 'reset' })
          .then(function (data) {
            if (!data || data.ok !== true) throw new Error('恢复失败');
            setDraft(Object.assign({}, data.config));
            store.refresh();
            setNotice({ kind: 'ok', text: '已恢复默认值（会话开关一并清空）。' });
          })
          .catch(function (err) {
            setNotice({ kind: 'err', text: '恢复失败：' + String((err && err.message) || err) });
          })
          .finally(function () { setBusy(false); });
      };

      const triggerNow = function () {
        setTriggerBusy(true);
        setNotice(null);
        postJson('/config', { action: 'trigger' })
          .then(function (data) {
            store.apply(data && data.state);
            if (data && data.ok === true) {
              setNotice({ kind: 'ok', text: '已触发一次，请在会话中查看。' });
            } else {
              setNotice({ kind: 'err', text: (data && data.error) || '触发失败' });
            }
          })
          .catch(function (err) {
            setNotice({ kind: 'err', text: '触发失败：' + String((err && err.message) || err) });
          })
          .finally(function () { setTriggerBusy(false); });
      };

      const toggleSession = function (sessionId, next) {
        setNotice(null);
        setSession(sessionId, next)
          .then(function (data) {
            if (!data || data.ok !== true) throw new Error((data && data.error) || '保存失败');
            store.apply(data.state);
          })
          .catch(function (err) {
            setNotice({ kind: 'err', text: '会话开关保存失败：' + String((err && err.message) || err) });
          });
      };

      const numRows = FIELDS.map(function (field) {
        const value = draft[field.key];
        return h('div', { className: 'dpr-row', key: field.key },
          h('div', { className: 'dpr-label' },
            field.label,
            field.hint ? h('div', { className: 'dpr-hint' }, field.hint) : null),
          h('div', { className: 'dpr-ctl' },
            h('input', {
              className: 'dpr-num',
              type: 'number',
              value: value == null ? '' : value,
              min: field.min,
              step: field.step,
              onChange: function (event) {
                const raw = event.target.value;
                setValue(field.key, raw === '' ? 0 : Number(raw));
              },
            }),
            h('span', { className: 'dpr-unit' }, field.unit)));
      });

      const modeSeg = h('div', { className: 'dpr-seg' },
        h('button', {
          type: 'button',
          className: draft.mode === 'talk' ? 'sel' : '',
          onClick: function () { setValue('mode', 'talk'); },
        }, '只说话'),
        h('button', {
          type: 'button',
          className: draft.mode === 'act' ? 'sel' : '',
          onClick: function () { setValue('mode', 'act'); },
        }, '可操作'));

      // 会话列表：在线的 + 已开启但没打开的
      const sessionRows = [];
      if (state) {
        const live = state.agents || [];
        for (const agent of live) {
          const on = isSessionOn(state, agent.id);
          const quiet = agent.quietMin == null ? '刚启动' : '已闲置 ' + agent.quietMin + ' 分钟';
          const status = (agent.status === 'idle' ? '空闲' : '执行中') + '，' + quiet;
          sessionRows.push(h('div', { className: 'dpr-row', key: 'live-' + agent.id },
            h('div', { className: 'dpr-label' },
              h('div', { className: 'dpr-sess' }, agent.title || '未命名会话'),
              h('div', { className: 'dpr-hint' },
                status + ' · ',
                h('span', { className: 'dpr-sess-id' }, String(agent.id).slice(0, 8)))),
            h('div', { className: 'dpr-ctl' },
              h(Check, {
                value: on,
                label: '会话开关',
                onChange: function (next) { toggleSession(agent.id, next); },
              }))));
        }
        const liveIds = new Set(live.map(function (agent) { return agent.id; }));
        for (const id of Object.keys(state.sessions || {})) {
          if (liveIds.has(id)) continue;
          sessionRows.push(h('div', { className: 'dpr-row', key: 'off-' + id },
            h('div', { className: 'dpr-label' },
              h('div', { className: 'dpr-sess' }, '未打开的会话'),
              h('div', { className: 'dpr-hint' }, '已开启，但当前不在线 · ',
                h('span', { className: 'dpr-sess-id' }, String(id).slice(0, 8)))),
            h('div', { className: 'dpr-ctl' },
              h(Check, {
                value: true,
                label: '会话开关',
                onChange: function (next) { toggleSession(id, next); },
              }))));
        }
      }

      const statusLines = [];
      if (state) {
        statusLines.push('今日已触发 ' + state.firedToday + ' 次（上限 ' + state.config.maxPerDay + ' 次）');
        if (state.nextInMin != null) {
          statusLines.push(state.nextInMin <= 0
            ? '下一次判定即将进行（还需有已开启的会话处于空闲状态）'
            : '下一次判定约 ' + state.nextInMin + ' 分钟后');
        }
        const onCount = Object.keys(state.sessions || {}).length;
        if (onCount === 0) statusLines.push('当前没有任何会话开启自动唤醒');
        if (state.lastError) statusLines.push('最近错误：' + state.lastError);
      }

      return h('div', { className: 'dpr-set' },
        h('style', null, CSS),
        h('h3', null, '自动唤醒'),
        h('p', { className: 'lead' },
          '按会话独立开关：某个会话开着、并且空闲够久时，插件会唤醒它一次，由模型自行判断要说什么、要不要继续做事。',
          '新会话默认关闭，用对话框工具行的按钮为某个会话单独开启。'),

        h('div', { className: 'dpr-card' },
          h('div', { className: 'dpr-row' },
            h('div', { className: 'dpr-label' },
              '行为模式',
              h('div', { className: 'dpr-hint' },
                '只说话：仅输出文字，可查看但不修改任何文件。可操作：可读取文件、执行命令、修改内容。')),
            h('div', { className: 'dpr-ctl' }, modeSeg)),
          h('div', { className: 'dpr-row' },
            h('div', { className: 'dpr-label' },
              '工具行按钮',
              h('div', { className: 'dpr-hint' }, '是否在对话框工具行显示会话开关按钮（仅影响当前浏览器）。')),
            h('div', { className: 'dpr-ctl' },
              h(Check, { value: showChip, label: '工具行按钮', onChange: persistShowChip }))),
          numRows),

        h('h4', null, '会话'),
        h('div', { className: 'dpr-card' },
          sessionRows.length
            ? sessionRows
            : h('div', { className: 'dpr-empty' }, '当前没有打开的会话。打开一个会话后，可在对话框工具行或这里为它单独开启。')),

        h('div', { className: 'dpr-actions' },
          h('button', { className: 'dpr-btn primary', type: 'button', disabled: busy, onClick: save },
            busy ? '保存中…' : '保存'),
          h('button', { className: 'dpr-btn', type: 'button', disabled: busy, onClick: reset }, '恢复默认'),
          h('button', { className: 'dpr-btn', type: 'button', disabled: triggerBusy, onClick: triggerNow },
            triggerBusy ? '触发中…' : '立即触发一次'),
          notice ? h('span', { className: 'dpr-note ' + notice.kind }, notice.text) : null),

        statusLines.length ? h('div', { className: 'dpr-status' }, statusLines.map(function (line, i) {
          return h('div', { key: i }, line);
        })) : null);
    }

    /* ---------------- 工具行按钮（当前会话） ---------------- */

    function Chip(props) {
      const state = useProactive();
      const [show, setShow] = React.useState(function () {
        try { return window.localStorage.getItem(LS_CHIP) !== '0'; } catch { return true; }
      });
      const [busy, setBusy] = React.useState(false);
      // 本地乐观值：点下去立刻变样，别等下一轮轮询。
      const [overlay, setOverlay] = React.useState(null);

      React.useEffect(function () {
        const sync = function () {
          try { setShow(window.localStorage.getItem(LS_CHIP) !== '0'); } catch {}
        };
        window.addEventListener('dpr-chip', sync);
        window.addEventListener('storage', sync);
        return function () {
          window.removeEventListener('dpr-chip', sync);
          window.removeEventListener('storage', sync);
        };
      }, []);

      React.useEffect(function () {
        if (state) setOverlay(null);
      }, [state]);

      if (!show) return null;

      const sessionId = sessionIdOf(props);
      const on = overlay !== null ? overlay : isSessionOn(state, sessionId);

      const titleLines = sessionId
        ? [
          '自动唤醒 · 本会话' + (on ? '已开启' : '未开启') + '，点击' + (on ? '关闭' : '开启'),
          ...(state
            ? [
              '今日已触发 ' + state.firedToday + '/' + state.config.maxPerDay + ' 次',
              state.nextInMin <= 0 ? '下一次判定即将进行' : '下一次判定约 ' + state.nextInMin + ' 分钟后',
            ]
            : []),
        ]
        : ['自动唤醒 · 未识别当前会话'];

      const toggle = function () {
        if (busy || !sessionId) return;
        const next = !on;
        setBusy(true);
        setOverlay(next);
        setSession(sessionId, next)
          .then(function (data) {
            if (!data || data.ok !== true) throw new Error((data && data.error) || '保存失败');
            store.apply(data.state);
          })
          .catch(function () { setOverlay(null); })
          .finally(function () { setBusy(false); });
      };

      return h(React.Fragment, null,
        h('style', null, CSS),
        h('button', {
          type: 'button',
          className: 'dpr-chip' + (on ? ' on' : '') + (busy ? ' busy' : ''),
          title: titleLines.join('\n'),
          'aria-pressed': on,
          disabled: !sessionId,
          onClick: toggle,
        },
          h('span', { className: 'dpr-dot' }),
          h('span', null, '自动唤醒')));
    }

    /* ---------------- 会话栏标识（非交互） ---------------- */

    function RowBadge(props) {
      const state = useProactive();
      const sessionId = props ? props.sessionId : null;
      if (!sessionId || !state) return null;
      if (!isSessionOn(state, sessionId)) return null;
      return h('span', { className: 'dpr-row-dot', title: '自动唤醒已开启' });
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        // 总设置页：设置 → 自动唤醒
        ctx.slots.inject('settings.section', function () {
          return ctx.slots.register(
            { name: 'settings.section', id: 'dsh-auto-wake', order: 36, label: '自动唤醒' },
            SettingsPanel
          );
        });
        // 插件详情页：配置卡片
        ctx.slots.inject('plugins.bundle.config', function () {
          return ctx.slots.register(
            { name: 'plugins.bundle.config', key: 'dsh-soda-auto-wake' },
            SettingsPanel
          );
        });
        // 对话框工具行：当前会话的开关
        ctx.slots.inject('conversation.input.left', function () {
          return ctx.slots.register({
            name: 'conversation.input.left',
            id: 'dsh-auto-wake',
            order: 40,
            label: '自动唤醒',
          }, Chip);
        });
        // 会话栏行尾：开着的会话挂一个小点
        ctx.slots.inject('sidebar.session.row.trailing', function () {
          return ctx.slots.register({
            name: 'sidebar.session.row.trailing',
            id: 'dsh-auto-wake',
            order: 60,
            label: '自动唤醒',
          }, RowBadge);
        });
      },
    };
  },
});
