window.__ModuleLoader__.load({
  id: 'dsh-auto-update',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const API = 'api/dsh-auto-update/status';
    const DISMISS_KEY = 'dsh-auto-update-dismissed-finishedAt';
    const ACTIVE_STALE_MS = 2 * 60 * 1000;
    const DONE_TTL_MS = 10 * 60 * 1000;

    function StatusBanner() {
      const [status, setStatus] = React.useState(null);
      const [dismissedAt, setDismissedAt] = React.useState(() => {
        try { return localStorage.getItem(DISMISS_KEY) || ''; } catch { return ''; }
      });

      React.useEffect(() => {
        let alive = true;
        let controller, expiry;
        async function poll() {
          if (controller) return;
          controller = new AbortController();
          const timeout = setTimeout(() => controller?.abort(), 5000);
          try {
            const res = await fetch(API, { cache: 'no-store', signal: controller.signal });
            if (!res.ok) return;
            const data = await res.json();
            if (!alive) return;
            clearTimeout(expiry);
            const active = data?.state === 'active';
            const age = Date.now() - Number(active ? data.updatedAt : data?.finishedAt);
            const remaining = (active ? ACTIVE_STALE_MS : DONE_TTL_MS) - age;
            if ((!active && data?.state !== 'done') || !(age >= -5000 && remaining > 0)) {
              setStatus(null);
              return;
            }
            setStatus(data);
            // Age out even if the host goes offline or all subsequent polls fail.
            expiry = setTimeout(() => setStatus(null), remaining);
          } catch {} finally { clearTimeout(timeout); controller = null; }
        }
        poll();
        const id = setInterval(poll, 2500);
        return () => { alive = false; clearInterval(id); clearTimeout(expiry); controller?.abort(); };
      }, []);

      const restartAt = status?.phase === 'restart' ? status.restartAt : undefined;
      const [seconds, setSeconds] = React.useState(null);
      React.useEffect(() => {
        if (!restartAt) return;
        const tick = () => setSeconds(Math.max(0, Math.ceil((restartAt - Date.now()) / 1000)));
        tick();
        const timer = setInterval(tick, 1000);
        return () => clearInterval(timer);
      }, [restartAt]);

      if (!status) return null;
      const isActive = status.state === 'active';
      const isDone = status.state === 'done';
      const resultId = String(status.runId || status.finishedAt);
      if (isDone && resultId === dismissedAt) return null;
      const accent = isActive ? '#3b82f6' : status.warning ? '#fbbf24' : '#22c55e';
      const title = restartAt && seconds !== null
        ? (seconds ? `DSH 将在 ${seconds} 秒后自动重启，请暂停输入` : 'DSH 正在重启，请暂停输入')
        : status.title || (isActive ? '正在更新 DSH，请暂时不要使用' : 'DSH 更新已完成');
      const detail = status.detail || '';

      const card = h('div', {
        role: 'status',
        'aria-live': 'polite',
        style: {
          position: 'fixed',
          top: '20px',
          left: '50%',
          transform: 'translateX(-50%)',
          zIndex: 2147483000,
          width: 'min(640px, calc(100vw - 48px))',
          maxHeight: 'calc(100vh - 40px)', overflowY: 'auto', overflowWrap: 'anywhere',
          boxSizing: 'border-box',
          background: '#1c2230',
          color: '#f8fafc',
          border: '1.5px solid ' + accent,
          borderLeft: '6px solid ' + accent,
          borderRadius: '12px',
          boxShadow: '0 16px 40px rgba(0,0,0,0.35)',
          padding: '14px 18px',
          display: 'flex',
          alignItems: 'flex-start',
          gap: '12px',
          fontFamily: 'system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif',
          pointerEvents: 'auto',
        },
      },
        isActive
          ? h('span', {
              key: 'spin',
              style: {
                width: '18px', height: '18px', marginTop: '2px', flexShrink: 0,
                borderRadius: '50%', border: '2.5px solid rgba(59,130,246,0.3)', borderTopColor: accent,
                animation: 'dsh-auto-update-spin 0.9s linear infinite', boxSizing: 'border-box', display: 'block',
              },
            })
          : h('span', { key: 'ok', style: { color: accent, fontWeight: 700, fontSize: '18px', lineHeight: '20px', flexShrink: 0 } }, status.warning ? '!' : '✓'),
        h('div', { key: 'text', style: { flex: 1, minWidth: 0 } },
          h('div', { style: { fontSize: '15px', fontWeight: 700, lineHeight: 1.45, letterSpacing: '0.01em' } }, title),
          detail ? h('div', { style: { marginTop: '5px', fontSize: '13px', lineHeight: 1.55, color: '#cbd5e1' } }, detail) : null,
          isActive ? h('div', { style: { marginTop: '7px', fontSize: '12px', color: '#93c5fd' } }, status.noRestart ? '本次更新不会自动重启。' : '正在自动更新并重启，无需任何确认操作。') : null,
        ),
        isDone
          ? h('button', {
              type: 'button',
              'aria-label': '关闭提示',
              onClick: () => {
                try { localStorage.setItem(DISMISS_KEY, resultId); } catch {}
                setDismissedAt(resultId);
              },
              style: { background: 'transparent', border: 'none', color: '#94a3b8', fontSize: '20px', lineHeight: 1, cursor: 'pointer', padding: '0 2px', flexShrink: 0 },
            }, '×')
          : null,
      );

      return h(React.Fragment, null,
        h('style', null, '@keyframes dsh-auto-update-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }'),
        card,
      );
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay', id: 'dsh-auto-update-status', order: 100,
        }, StatusBanner));
      },
    };
  },
});
