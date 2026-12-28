window.__ModuleLoader__.load({
  id: 'dsh-cursor-agent',
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });
    const React = require('react');
    const PACKAGE_NAME = 'dsh-cursor-agent';
    const UPDATE_PATH = '/dsh-cursor-agent/update';
    const STATUS_PATH = '/dsh-cursor-agent/update-status';

    function isCursorBundle(subject) {
      return subject?.kind === 'bundle' && subject.pkg?.name === PACKAGE_NAME;
    }

    async function readJson(path, init) {
      const response = await fetch(path, { credentials: 'same-origin', ...init });
      const body = await response.json().catch(() => ({}));
      return { ok: response.ok, status: response.status, body };
    }

    function UpdateSection() {
      const [check, setCheck] = React.useState(null);
      const [status, setStatus] = React.useState(null);
      const [busy, setBusy] = React.useState('');
      const [error, setError] = React.useState('');

      const refreshStatus = React.useCallback(async () => {
        try {
          const answer = await readJson(STATUS_PATH);
          if (answer.ok) setStatus(answer.body);
        } catch {
          // The host route disappears while this plugin is being replaced.
        }
      }, []);

      const checkLatest = React.useCallback(async () => {
        setBusy('check');
        setError('');
        try {
          const answer = await readJson(UPDATE_PATH);
          if (!answer.ok) throw new Error(answer.body.message || '检查最新版本失败。');
          setCheck(answer.body);
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        } finally {
          setBusy('');
        }
      }, []);

      React.useEffect(() => {
        void checkLatest();
        void refreshStatus();
      }, [checkLatest, refreshStatus]);

      React.useEffect(() => {
        if (status?.state !== 'starting' && status?.state !== 'running') return undefined;
        const timer = setInterval(() => { void refreshStatus(); }, 1500);
        return () => clearInterval(timer);
      }, [status?.state, refreshStatus]);

      const startUpdate = async () => {
        setBusy('update');
        setError('');
        try {
          const answer = await readJson(UPDATE_PATH, { method: 'POST' });
          if (!answer.ok && answer.status !== 202) throw new Error(answer.body.message || '在线更新失败。');
          setCheck(answer.body);
          setStatus({ state: 'starting', message: answer.body.message });
          await refreshStatus();
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        } finally {
          setBusy('');
        }
      };

      const installed = check?.installed?.version || '';
      const latest = check?.latest?.version || '';
      return React.createElement('section', { style: { display: 'grid', gap: '8px' } },
        React.createElement('h3', { style: { margin: 0, fontSize: '13px' } }, '版本信息'),
        React.createElement('div', { style: { fontSize: '12px', lineHeight: 1.6 } },
          installed ? `当前版本 ${installed}` : '正在读取当前版本。',
          latest ? `，仓库最新版本 ${latest}` : '',
        ),
        check?.message ? React.createElement('div', { style: { fontSize: '12px', lineHeight: 1.6 } }, check.message) : null,
        status?.message && status.state !== 'idle'
          ? React.createElement('div', { style: { fontSize: '12px', lineHeight: 1.6 } }, status.message)
          : null,
        error ? React.createElement('div', { style: { fontSize: '12px', lineHeight: 1.6 } }, error) : null,
        React.createElement('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
          React.createElement('button', {
            type: 'button',
            disabled: Boolean(busy),
            onClick: () => { void checkLatest(); },
          }, busy === 'check' ? '正在检查…' : '检查最新版本'),
          check?.canUpdate ? React.createElement('button', {
            type: 'button',
            disabled: Boolean(busy) || status?.state === 'starting' || status?.state === 'running',
            onClick: () => { void startUpdate(); },
          }, busy === 'update' ? '正在更新…' : '在线更新') : null,
        ),
      );
    }

    function UpdateBadge({ subject }) {
      const [available, setAvailable] = React.useState(false);
      React.useEffect(() => {
        if (!isCursorBundle(subject)) return undefined;
        let cancelled = false;
        readJson(UPDATE_PATH).then((answer) => {
          if (!cancelled && answer.ok && answer.body.available) setAvailable(true);
        }).catch(() => {});
        return () => { cancelled = true; };
      }, [subject]);
      if (!isCursorBundle(subject) || !available) return null;
      return React.createElement('span', { style: { fontSize: '12px' } }, '有更新');
    }

    exports.inject = ['slots'];
    exports.apply = function apply(ctx) {
      ctx.slots.inject('plugins.detail.section', () => ctx.slots.register({
        name: 'plugins.detail.section',
        id: 'dsh-cursor-agent-update',
        order: 20,
      }, (ownerProps = {}) => isCursorBundle(ownerProps.subject)
        ? React.createElement(UpdateSection)
        : null));
      ctx.slots.inject('plugins.detail.badge', () => ctx.slots.register({
        name: 'plugins.detail.badge',
        id: 'dsh-cursor-agent-update-badge',
        order: 20,
      }, (ownerProps = {}) => React.createElement(UpdateBadge, { subject: ownerProps.subject })));
    };
    return module.exports;
  },
});
