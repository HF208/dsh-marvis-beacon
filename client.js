/**
 * dsh-marvis-beacon — Web 客户端（侧边栏面板）。
 *
 * 注册两处：
 *   - `sidebar.panellist`：侧边栏图标，点开下面板；
 *   - `main`：面板主体（key = `marvis-beacon-manager`）。
 *
 * 样式全部走 DSH 的主题 token（`--dsw-alias-*`），只有确实需要 hover / 过渡时才用
 * 注入的样式表 —— 内联样式写不了 `:hover`，硬写会得到一堆没有反馈的死按钮。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-marvis-beacon',
  factory(require) {
    var React = require('react');
    var h = React.createElement;

    var PANEL_KEY = 'marvis-beacon-manager';
    var API = '/dsh-marvis-beacon/api';

    var zh = {
      title: 'Marvis 账号',
      subtitle: '腾讯 Marvis 账号管理与扫码登录',
      addQq: 'QQ 登录',
      addWechat: '微信登录',
      loggingIn: '等待扫码…',
      loginHint: '授权页已打开，请在弹出的浏览器窗口里完成扫码；成功后窗口会自动关闭。',
      refresh: '续期',
      remove: '删除',
      probeNow: '立即探测',
      probing: '探测中…',
      empty: '还没有账号',
      emptyHint: '点上面的「QQ 登录」或「微信登录」添加第一个账号。',
      loading: '加载中…',
      expired: '已过期',
      valid: '有效',
      noRefresh: '不可续期',
      accounts: '账号',
      usable: '可用',
      remaining: '未用尽',
      exhausted: '已用尽',
      probeTitle: '风控探针',
      probeOn: '运行中',
      probeOff: '已暂停',
      probeEnable: '开启',
      probeDisable: '暂停',
      probeLastRun: '上次探测',
      probeLastOk: '上次成功',
      probeNext: '下次探测',
      probeStrikes: '连续失败',
      probeBlocked: '仍被风控拦截',
      probeNormal: '正常',
      probeNever: '尚未探测',
      beaconMissing: '缺少 Beacon 组件：~/.dsh/marvis-native/beacon_napi.node 不可用，无法签发 uskey。',
      browserMissing: '未找到 Chrome / Edge，无法进行扫码登录。',
      confirmRemove: '确定删除这个账号？删除后需要重新扫码登录。',
      needRelogin: '需要重新登录',
      neverExpires: '长期有效',
      inUse: '使用中',
      exhaustedTag: '已用尽',
      useThis: '切到此账号',
      markExhausted: '标记用尽',
      resetAccount: '重置',
      autoMode: '回到自动',
      serialMode: '串行使用',
      serialHint: '固定一个账号，额度耗尽后自动切到下一个。风控不会触发换号 —— 换号只会让请求密度变大。',
      resetAll: '全部重置',
      currentAccount: '当前账号',
      none: '无',
      allExhaustedWarn: '所有账号都已用尽。请「重置」某个账号，或登录新账号。',
      justNow: '刚刚',
      minutesAgo: ' 分钟前',
      hoursAgo: ' 小时前',
    };

    var en = {
      title: 'Marvis accounts',
      subtitle: 'Manage and sign in Tencent Marvis accounts',
      addQq: 'QQ sign-in',
      addWechat: 'WeChat sign-in',
      loggingIn: 'Waiting for scan…',
      loginHint: 'The authorization page is open. Complete the scan in that browser window; it closes automatically.',
      refresh: 'Refresh',
      remove: 'Remove',
      probeNow: 'Probe now',
      probing: 'Probing…',
      empty: 'No accounts yet',
      emptyHint: 'Use “QQ sign-in” or “WeChat sign-in” above to add the first account.',
      loading: 'Loading…',
      expired: 'Expired',
      valid: 'Valid',
      noRefresh: 'Not refreshable',
      accounts: 'Accounts',
      usable: 'Usable',
      remaining: 'Remaining',
      exhausted: 'Exhausted',
      probeTitle: 'Risk probe',
      probeOn: 'Running',
      probeOff: 'Paused',
      probeEnable: 'Enable',
      probeDisable: 'Pause',
      probeLastRun: 'Last probe',
      probeLastOk: 'Last success',
      probeNext: 'Next probe',
      probeStrikes: 'Failed in a row',
      probeBlocked: 'Still blocked',
      probeNormal: 'Healthy',
      probeNever: 'Not probed yet',
      beaconMissing: 'Beacon addon missing: ~/.dsh/marvis-native/beacon_napi.node is unavailable, so no uskey can be signed.',
      browserMissing: 'No Chrome / Edge found, so scan sign-in is unavailable.',
      confirmRemove: 'Remove this account? You will need to scan again to add it back.',
      needRelogin: 'Sign-in required',
      neverExpires: 'No expiry',
      inUse: 'In use',
      exhaustedTag: 'Exhausted',
      useThis: 'Use this one',
      markExhausted: 'Mark exhausted',
      resetAccount: 'Reset',
      autoMode: 'Back to auto',
      serialMode: 'Serial use',
      serialHint: 'Stick to one account and move on when its quota runs out. Risk control never switches accounts — switching only raises request density.',
      resetAll: 'Reset all',
      currentAccount: 'Current',
      none: 'None',
      allExhaustedWarn: 'Every account is exhausted. Reset one, or sign in a new account.',
      justNow: 'just now',
      minutesAgo: ' min ago',
      hoursAgo: ' h ago',
    };

    function useT() {
      var locale = React.useMemo(function () {
        try {
          var lang = (typeof navigator !== 'undefined' && navigator.language) || 'zh';
          return String(lang).toLowerCase().indexOf('zh') === 0 ? zh : en;
        } catch (e) {
          return zh;
        }
      }, []);
      return function (key) { return locale[key] || key; };
    }

    function call(action, payload) {
      return fetch(API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign({ action: action }, payload || {})),
      }).then(function (r) { return r.json(); });
    }

    function pad(n) { return String(n).padStart(2, '0'); }

    function fmtDate(ms) {
      if (!ms) return '—';
      try {
        var d = new Date(ms);
        return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
          + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
      } catch (e) { return '—'; }
    }

    function fmtRelative(ms, t) {
      if (!ms) return '—';
      var diff = Date.now() - ms;
      if (diff < 60_000) return t('justNow');
      if (diff < 3600_000) return Math.round(diff / 60_000) + t('minutesAgo');
      if (diff < 86400_000) return Math.round(diff / 3600_000) + t('hoursAgo');
      return fmtDate(ms);
    }

    function fmtIn(ms) {
      if (!ms || ms <= 0) return '—';
      var min = Math.round(ms / 60_000);
      if (min < 1) return '<1 分钟';
      if (min < 60) return min + ' 分钟';
      return Math.round(min / 60) + ' 小时';
    }

    /**
     * 注入样式表：只放内联写不了的东西（hover / 过渡 / 伪元素 / 渐变边框）。
     *
     * ## 边框为什么这样做
     * 单色 `border: 1px solid` 在深色主题下几乎看不见、在浅色主题下又偏硬。
     * 这里用**双背景**实现渐变描边：
     *   `linear-gradient(内层颜色) padding-box` 铺在内容区，
     *   `linear-gradient(描边颜色) border-box` 透出 1px 的边缘，
     * 两层叠加后，边框就是一条从左上到右下渐变的细线。
     * 再叠一层 `inset` 高光，让卡片有"被光从上方照到"的立体感。
     */
    var CSS = [
      /* ── 基础 ─────────────────────────────────────────────────── */
      '.mvb-root{',
      '  height:100%;width:100%;box-sizing:border-box;overflow-y:auto;overflow-x:hidden;',
      '  background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);',
      '  font-size:13px;line-height:1.55;',
      '  -webkit-font-smoothing:antialiased;',
      '}',
      '.mvb-inner{max-width:1100px;margin:0 auto;padding:30px 32px 60px;}',

      /* ── 页头 ─────────────────────────────────────────────────── */
      '.mvb-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;margin-bottom:24px;}',
      '.mvb-title{',
      '  font-size:20px;font-weight:650;margin:0;letter-spacing:-.02em;',
      '  background:linear-gradient(135deg,var(--dsw-alias-label-primary) 30%,var(--dsw-alias-label-secondary));',
      '  -webkit-background-clip:text;background-clip:text;',
      '  -webkit-text-fill-color:transparent;',
      '}',
      '.mvb-sub{font-size:12.5px;color:var(--dsw-alias-label-secondary);margin:4px 0 0;}',

      /* ── 通用面板表面：渐变描边 + 内嵌高光 ─────────────────────── */
      '.mvb-surface{',
      '  position:relative;',
      '  border:1.5px solid transparent;border-radius:12px;',
      '  background:',
      '    linear-gradient(var(--dsw-alias-bg-layer-1),var(--dsw-alias-bg-layer-1)) padding-box,',
      '    linear-gradient(135deg,',
      '      var(--dsw-alias-border-l2) 0%,',
      '      color-mix(in srgb,var(--dsw-alias-border-l2) 72%,transparent) 45%,',
      '      color-mix(in srgb,var(--dsw-alias-border-l2) 45%,transparent) 100%) border-box;',
      '  box-shadow:',
      '    inset 0 1px 0 color-mix(in srgb,#fff 8%,transparent),',
      '    0 1px 3px color-mix(in srgb,#000 8%,transparent);',
      '  transition:background .16s,box-shadow .16s;',
      '}',
      '.mvb-surface:hover{',
      '  background:',
      '    linear-gradient(var(--dsw-alias-bg-layer-1),var(--dsw-alias-bg-layer-1)) padding-box,',
      '    linear-gradient(135deg,',
      '      color-mix(in srgb,var(--dsw-alias-brand-primary) 42%,var(--dsw-alias-border-l2)) 0%,',
      '      color-mix(in srgb,var(--dsw-alias-border-l2) 82%,transparent) 50%,',
      '      color-mix(in srgb,var(--dsw-alias-border-l2) 55%,transparent) 100%) border-box;',
      '  box-shadow:',
      '    inset 0 1px 0 color-mix(in srgb,#fff 10%,transparent),',
      '    0 3px 12px color-mix(in srgb,#000 11%,transparent);',
      '}',

      /* ── 统计卡 ───────────────────────────────────────────────── */
      '.mvb-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(122px,1fr));gap:10px;margin-bottom:16px;}',
      '.mvb-stat{',
      '  position:relative;border:1px solid transparent;border-radius:11px;',
      '  background:',
      '    linear-gradient(var(--dsw-alias-bg-layer-1),var(--dsw-alias-bg-layer-1)) padding-box,',
      '    linear-gradient(150deg,',
      '      var(--dsw-alias-border-l2) 0%,',
      '      color-mix(in srgb,var(--dsw-alias-border-l2) 62%,transparent) 55%,',
      '      color-mix(in srgb,var(--dsw-alias-border-l2) 38%,transparent) 100%) border-box;',
      '  box-shadow:inset 0 1px 0 color-mix(in srgb,#fff 8%,transparent),',
      '    0 1px 3px color-mix(in srgb,#000 7%,transparent);',
      '  padding:11px 14px 12px;display:flex;flex-direction:column;gap:2px;min-width:0;',
      '  overflow:hidden;transition:box-shadow .16s,background .16s;',
      '}',
      /* 顶部一道极淡的品牌色高光，让数字卡不显得平 */
      '.mvb-stat::before{',
      '  content:"";position:absolute;inset:0 0 auto;height:1px;',
      '  background:linear-gradient(90deg,transparent,',
      '    color-mix(in srgb,var(--dsw-alias-brand-primary) 75%,transparent),transparent);',
      '  opacity:.75;',
      '}',
      '.mvb-stat:hover{box-shadow:inset 0 1px 0 color-mix(in srgb,#fff 10%,transparent),',
      '  0 2px 9px color-mix(in srgb,#000 10%,transparent);}',
      '.mvb-stat-k{',
      '  font-size:11px;color:var(--dsw-alias-label-secondary);',
      '  white-space:nowrap;overflow:hidden;text-overflow:ellipsis;letter-spacing:.01em;',
      '}',
      '.mvb-stat-v{font-size:20px;font-weight:650;line-height:1.2;font-variant-numeric:tabular-nums;letter-spacing:-.01em;}',
      '.mvb-stat-v.ok{color:var(--dsw-alias-state-success-primary);}',
      '.mvb-stat-v.err{color:var(--dsw-alias-state-error-primary);}',
      '.mvb-stat-v.dim{color:var(--dsw-alias-label-secondary);}',
      '.mvb-stat-v.sm{font-size:13px;font-weight:500;}',

      /* ── 区块 ─────────────────────────────────────────────────── */
      '.mvb-section{padding:17px 19px;margin-bottom:14px;}',
      '.mvb-section-head{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;}',
      '.mvb-section-title{font-size:13.5px;font-weight:600;display:flex;align-items:center;gap:9px;flex-wrap:wrap;}',
      '.mvb-section-hint{font-size:12px;color:var(--dsw-alias-label-secondary);margin:8px 0 0;line-height:1.6;}',
      '.mvb-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}',
      '.mvb-row-tight{gap:6px;}',

      /* ── 状态点 ───────────────────────────────────────────────── */
      '.mvb-dot{width:6px;height:6px;border-radius:50%;flex:none;display:inline-block;}',
      '.mvb-dot.ok{background:var(--dsw-alias-state-success-primary);box-shadow:0 0 0 2.5px color-mix(in srgb,var(--dsw-alias-state-success-primary) 16%,transparent);}',
      '.mvb-dot.err{background:var(--dsw-alias-state-error-primary);box-shadow:0 0 0 2.5px color-mix(in srgb,var(--dsw-alias-state-error-primary) 16%,transparent);}',
      '.mvb-dot.warn{background:var(--dsw-alias-state-warn-primary);box-shadow:0 0 0 2.5px color-mix(in srgb,var(--dsw-alias-state-warn-primary) 16%,transparent);}',
      '.mvb-dot.idle{background:var(--dsw-alias-state-idle-primary);}',

      /* ── 胶囊 ─────────────────────────────────────────────────── */
      '.mvb-pill{',
      '  display:inline-flex;align-items:center;gap:5px;font-size:11.5px;',
      '  padding:2px 9px;border-radius:999px;white-space:nowrap;',
      '  border:1px solid transparent;color:var(--dsw-alias-label-secondary);',
      '  background:',
      '    linear-gradient(var(--dsw-alias-bg-base),var(--dsw-alias-bg-base)) padding-box,',
      '    linear-gradient(135deg,',
      '      var(--dsw-alias-border-l2),',
      '      color-mix(in srgb,var(--dsw-alias-border-l2) 48%,transparent)) border-box;',
      '}',
      '.mvb-pill.brand{',
      '  border-color:transparent;color:#fff;',
      '  background:linear-gradient(135deg,',
      '    color-mix(in srgb,var(--dsw-alias-brand-primary) 100%,#fff 12%),',
      '    var(--dsw-alias-brand-primary));',
      '  box-shadow:0 1px 3px color-mix(in srgb,var(--dsw-alias-brand-primary) 32%,transparent);',
      '}',
      '.mvb-pill.err{',
      '  border-color:transparent;color:var(--dsw-alias-state-error-primary);',
      '  background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 13%,transparent);',
      '}',
      '.mvb-pill.warn{',
      '  border-color:transparent;color:var(--dsw-alias-state-warn-primary);',
      '  background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 13%,transparent);',
      '}',

      /* ── 按钮 ─────────────────────────────────────────────────── */
      '.mvb-btn{',
      '  font:inherit;font-size:12.5px;padding:6px 13px;border-radius:8px;cursor:pointer;',
      '  position:relative;border:1px solid transparent;background:',
      '    linear-gradient(var(--dsw-alias-bg-layer-2),var(--dsw-alias-bg-layer-2)) padding-box,',
      '    linear-gradient(135deg,',
      '      var(--dsw-alias-border-l2),',
      '      color-mix(in srgb,var(--dsw-alias-border-l2) 62%,transparent)) border-box;',
      '  color:var(--dsw-alias-label-primary);',
      '  box-shadow:inset 0 1px 0 color-mix(in srgb,#fff 8%,transparent),',
      '    0 1px 2px color-mix(in srgb,#000 6%,transparent);',
      '  transition:box-shadow .14s,filter .14s,transform .06s,opacity .14s;',
      '  white-space:nowrap;',
      '}',
      '.mvb-btn:hover:not(:disabled){',
      '  background:',
      '    linear-gradient(var(--dsw-alias-bg-layer-1),var(--dsw-alias-bg-layer-1)) padding-box,',
      '    linear-gradient(135deg,',
      '      color-mix(in srgb,var(--dsw-alias-brand-primary) 78%,var(--dsw-alias-border-l2)),',
      '      color-mix(in srgb,var(--dsw-alias-brand-primary) 42%,var(--dsw-alias-border-l2))) border-box;',
      '  box-shadow:inset 0 1px 0 color-mix(in srgb,#fff 10%,transparent),',
      '    0 2px 7px color-mix(in srgb,#000 13%,transparent);',
      '}',
      '.mvb-btn:active:not(:disabled){transform:translateY(.5px);}',
      '.mvb-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px;}',
      '.mvb-btn:disabled{opacity:.4;cursor:default;box-shadow:none;}',
      '.mvb-btn.primary{',
      '  border-color:transparent;color:#fff;font-weight:550;',
      '  background:linear-gradient(135deg,',
      '    color-mix(in srgb,var(--dsw-alias-brand-primary) 92%,#fff 18%) 0%,',
      '    var(--dsw-alias-brand-primary) 55%,',
      '    color-mix(in srgb,var(--dsw-alias-brand-primary) 88%,#000 12%) 100%);',
      '  box-shadow:inset 0 1px 0 color-mix(in srgb,#fff 22%,transparent),',
      '    0 1px 5px color-mix(in srgb,var(--dsw-alias-brand-primary) 30%,transparent);',
      '}',
      '.mvb-btn.primary:hover:not(:disabled){',
      '  filter:brightness(1.08);',
      '  box-shadow:inset 0 1px 0 color-mix(in srgb,#fff 26%,transparent),',
      '    0 2px 10px color-mix(in srgb,var(--dsw-alias-brand-primary) 42%,transparent);',
      '}',
      '.mvb-btn.danger{color:var(--dsw-alias-state-error-primary);}',
      '.mvb-btn.danger:hover:not(:disabled){',
      '  color:var(--dsw-alias-state-error-primary);',
      '  background:',
      '    linear-gradient(color-mix(in srgb,var(--dsw-alias-state-error-primary) 8%,var(--dsw-alias-bg-layer-2)),color-mix(in srgb,var(--dsw-alias-state-error-primary) 8%,var(--dsw-alias-bg-layer-2))) padding-box,',
      '    linear-gradient(135deg,',
      '      color-mix(in srgb,var(--dsw-alias-state-error-primary) 70%,transparent),',
      '      color-mix(in srgb,var(--dsw-alias-state-error-primary) 32%,transparent)) border-box;',
      '}',
      '.mvb-btn.sm{font-size:12px;padding:4px 10px;border-radius:7px;}',

      /* ── 账号网格 ─────────────────────────────────────────────── */
      '.mvb-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(322px,1fr));gap:11px;}',
      '.mvb-card{',
      '  position:relative;border:1.5px solid transparent;border-radius:12px;',
      '  background:',
      '    linear-gradient(var(--dsw-alias-bg-layer-2),var(--dsw-alias-bg-layer-2)) padding-box,',
      '    linear-gradient(140deg,',
      '      var(--dsw-alias-border-l2) 0%,',
      '      color-mix(in srgb,var(--dsw-alias-border-l2) 70%,transparent) 48%,',
      '      color-mix(in srgb,var(--dsw-alias-border-l2) 40%,transparent) 100%) border-box;',
      '  box-shadow:inset 0 1px 0 color-mix(in srgb,#fff 7%,transparent),',
      '    0 1px 3px color-mix(in srgb,#000 8%,transparent);',
      '  padding:14px 16px;display:flex;flex-direction:column;gap:9px;',
      '  transition:box-shadow .17s,opacity .17s,transform .17s;',
      '}',
      '.mvb-card:hover{',
      '  background:',
      '    linear-gradient(var(--dsw-alias-bg-layer-2),var(--dsw-alias-bg-layer-2)) padding-box,',
      '    linear-gradient(140deg,',
      '      color-mix(in srgb,var(--dsw-alias-brand-primary) 45%,var(--dsw-alias-border-l2)) 0%,',
      '      color-mix(in srgb,var(--dsw-alias-border-l2) 85%,transparent) 55%,',
      '      color-mix(in srgb,var(--dsw-alias-border-l2) 55%,transparent) 100%) border-box;',
      '  box-shadow:inset 0 1px 0 color-mix(in srgb,#fff 10%,transparent),',
      '    0 4px 16px color-mix(in srgb,#000 14%,transparent);',
      '  transform:translateY(-1px);',
      '}',
      /* 使用中：品牌色渐变描边 + 柔和光晕 */
      '.mvb-card.active{',
      '  border-width:2px;',
      '  background:',
      '    linear-gradient(var(--dsw-alias-bg-layer-2),var(--dsw-alias-bg-layer-2)) padding-box,',
      '    linear-gradient(140deg,',
      '      color-mix(in srgb,var(--dsw-alias-brand-primary) 88%,#fff 24%) 0%,',
      '      var(--dsw-alias-brand-primary) 45%,',
      '      color-mix(in srgb,var(--dsw-alias-brand-primary) 62%,transparent) 100%) border-box;',
      '  box-shadow:inset 0 1px 0 color-mix(in srgb,#fff 13%,transparent),',
      '    0 3px 20px color-mix(in srgb,var(--dsw-alias-brand-primary) 34%,transparent);',
      '}',
      '.mvb-card.active:hover{',
      '  box-shadow:inset 0 1px 0 color-mix(in srgb,#fff 16%,transparent),',
      '    0 6px 28px color-mix(in srgb,var(--dsw-alias-brand-primary) 46%,transparent);',
      '}',
      '.mvb-card.dead{opacity:.55;}',
      '.mvb-card.dead:hover{opacity:.8;transform:none;}',
      '.mvb-card-top{display:flex;align-items:center;gap:7px;min-width:0;}',
      '.mvb-name{',
      '  font-size:13.5px;font-weight:600;min-width:0;letter-spacing:-.005em;',
      '  overflow:hidden;text-overflow:ellipsis;white-space:nowrap;',
      '}',
      '.mvb-meta{font-size:11.5px;color:var(--dsw-alias-label-secondary);word-break:break-all;}',
      '.mvb-card-actions{display:flex;gap:6px;flex-wrap:wrap;margin-top:2px;}',

      /* ── 空状态 ───────────────────────────────────────────────── */
      '.mvb-empty{',
      '  border-radius:12px;padding:38px 22px;text-align:center;',
      '  color:var(--dsw-alias-label-secondary);',
      '  border:1px dashed color-mix(in srgb,var(--dsw-alias-border-l2) 70%,transparent);',
      '  background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 55%,transparent);',
      '}',
      '.mvb-empty-t{font-size:13.5px;font-weight:600;color:var(--dsw-alias-label-primary);margin-bottom:5px;}',

      /* ── 提示条 ───────────────────────────────────────────────── */
      '.mvb-alert{',
      '  display:flex;gap:9px;align-items:flex-start;font-size:12.5px;',
      '  border-radius:10px;padding:11px 14px;margin-bottom:12px;border:1.5px solid transparent;',
      '  background:',
      '    linear-gradient(var(--dsw-alias-bg-layer-1),var(--dsw-alias-bg-layer-1)) padding-box,',
      '    linear-gradient(135deg,',
      '      var(--dsw-alias-border-l2),',
      '      color-mix(in srgb,var(--dsw-alias-border-l2) 52%,transparent)) border-box;',
      '}',
      '.mvb-alert.err{',
      '  color:var(--dsw-alias-state-error-primary);',
      '  background:',
      '    linear-gradient(color-mix(in srgb,var(--dsw-alias-state-error-primary) 6%,var(--dsw-alias-bg-layer-1)),color-mix(in srgb,var(--dsw-alias-state-error-primary) 6%,var(--dsw-alias-bg-layer-1))) padding-box,',
      '    linear-gradient(135deg,',
      '      color-mix(in srgb,var(--dsw-alias-state-error-primary) 55%,transparent),',
      '      color-mix(in srgb,var(--dsw-alias-state-error-primary) 20%,transparent)) border-box;',
      '}',
      '.mvb-alert.warn{',
      '  background:',
      '    linear-gradient(color-mix(in srgb,var(--dsw-alias-state-warn-primary) 7%,var(--dsw-alias-bg-layer-1)),color-mix(in srgb,var(--dsw-alias-state-warn-primary) 7%,var(--dsw-alias-bg-layer-1))) padding-box,',
      '    linear-gradient(135deg,',
      '      color-mix(in srgb,var(--dsw-alias-state-warn-primary) 55%,transparent),',
      '      color-mix(in srgb,var(--dsw-alias-state-warn-primary) 20%,transparent)) border-box;',
      '}',

      /* ── 旋转指示器 ───────────────────────────────────────────── */
      '.mvb-spin{',
      '  width:11px;height:11px;border-radius:50%;flex:none;',
      '  border:1.6px solid color-mix(in srgb,var(--dsw-alias-border-l2) 80%,transparent);',
      '  border-top-color:var(--dsw-alias-brand-primary);',
      '  animation:mvb-spin .7s linear infinite;',
      '}',
      '@keyframes mvb-spin{to{transform:rotate(360deg);}}',

      /* ── 响应式 ───────────────────────────────────────────────── */
      '@media (max-width:640px){',
      '  .mvb-inner{padding:18px 15px 40px;}',
      '  .mvb-head{flex-direction:column;gap:12px;}',
      '  .mvb-grid{grid-template-columns:1fr;}',
      '  .mvb-title{font-size:18px;}',
      '}',
      '@media (prefers-reduced-motion:reduce){',
      '  .mvb-card,.mvb-btn,.mvb-stat{transition:none;}',
      '  .mvb-card:hover{transform:none;}',
      '  .mvb-spin{animation-duration:2.4s;}',
      '}',
    ].join('\n');

    function StyleTag() {
      return h('style', { 'data-marvis-beacon': '' }, CSS);
    }

    /** 一个统计单元。 */
    function Stat(props) {
      return h('div', { className: 'mvb-stat' },
        h('span', { className: 'mvb-stat-k' }, props.label),
        h('span', { className: 'mvb-stat-v' + (props.tone ? ' ' + props.tone : '') + (props.small ? ' sm' : '') },
          props.children)
      );
    }

    function AccountCard(props) {
      var t = props.t;
      var a = props.account;
      var busy = props.busy;
      var cls = 'mvb-card' + (a.active ? ' active' : '') + (a.exhausted ? ' dead' : '');
      var platform = a.loginType === '2' ? '微信' : 'QQ';

      return h('div', { className: cls },
        h('div', { className: 'mvb-card-top' },
          h('span', { className: 'mvb-dot ' + (a.expired ? 'err' : (a.exhausted ? 'warn' : 'ok')) }),
          h('span', { className: 'mvb-name' }, a.nickname || platform),
          a.active ? h('span', { className: 'mvb-pill brand' }, t('inUse')) : null,
          a.exhausted ? h('span', { className: 'mvb-pill err' }, t('exhaustedTag')) : null,
          a.expired ? h('span', { className: 'mvb-pill err' }, t('expired')) : null,
          h('span', { className: 'mvb-pill' }, platform)
        ),
        h('div', { className: 'mvb-meta' },
          (a.expiresAt ? fmtDate(a.expiresAt) : t('neverExpires')) + ' · ' + a.openidMasked
        ),
        (a.hasRefresh === false || (a.exhausted && a.exhaustedReason))
          ? h('div', { className: 'mvb-meta' },
            [a.hasRefresh === false ? t('noRefresh') : null, a.exhaustedReason || null].filter(Boolean).join(' · '))
          : null,
        h('div', { className: 'mvb-card-actions' },
          !a.active && !a.expired && !a.exhausted
            ? h('button', {
              className: 'mvb-btn sm primary', disabled: busy,
              onClick: function () { props.onSwitch(a.id); },
            }, t('useThis'))
            : null,
          a.exhausted
            ? h('button', {
              className: 'mvb-btn sm', disabled: busy,
              onClick: function () { props.onReset(a.id); },
            }, t('resetAccount'))
            : h('button', {
              className: 'mvb-btn sm', disabled: busy || !a.hasRefresh,
              title: a.hasRefresh ? '' : t('noRefresh'),
              onClick: function () { props.onRefresh(a.id); },
            }, t('refresh')),
          !a.exhausted && !a.active
            ? h('button', {
              className: 'mvb-btn sm', disabled: busy,
              onClick: function () { props.onExhaust(a.id); },
            }, t('markExhausted'))
            : null,
          h('button', {
            className: 'mvb-btn sm danger', disabled: busy,
            onClick: function () { props.onRemove(a.id); },
          }, t('remove'))
        )
      );
    }

    function Panel() {
      var t = useT();
      var s0 = React.useState(null); var data = s0[0]; var setData = s0[1];
      var s1 = React.useState(false); var busy = s1[0]; var setBusy = s1[1];
      var s2 = React.useState(null); var error = s2[0]; var setError = s2[1];
      var s3 = React.useState(false); var loggingIn = s3[0]; var setLoggingIn = s3[1];

      var load = React.useCallback(function () {
        call('status').then(function (r) {
          if (r && r.ok !== false) { setData(r); setError(null); }
          else setError((r && r.error) || String(r));
        }).catch(function (e) {
          setError(String((e && e.message) || e));
        });
      }, []);

      React.useEffect(function () { load(); }, [load]);

      // 登录进行中：轮询状态，直到后端报 running=false
      React.useEffect(function () {
        if (!loggingIn) return undefined;
        var timer = setInterval(function () {
          call('status').then(function (r) {
            if (!r) return;
            if (r.login && r.login.running === false) {
              setLoggingIn(false);
              if (r.login.last && r.login.last.ok === false) {
                setError(r.login.last.error || '登录失败');
              }
              load();
            } else if (r.ok !== false) {
              setData(r);
            }
          }).catch(function () { /* 下一次再试 */ });
        }, 1200);
        return function () { clearInterval(timer); };
      }, [loggingIn, load]);

      function run(promise, after) {
        setBusy(true);
        setError(null);
        return promise
          .then(function (r) {
            if (r && r.accounts) setData(r);
            if (r && r.ok === false) setError(r.error || '操作失败');
            if (after) after(r);
            return r;
          })
          .catch(function (e) { setError(String((e && e.message) || e)); })
          .then(function () { setBusy(false); });
      }

      function doLogin(loginType) {
        setBusy(true);
        setError(null);
        setLoggingIn(true);
        call('login', { loginType: loginType })
          .then(function (r) {
            setLoggingIn(false);
            if (r && r.accounts) setData(r);
            if (!r || r.ok === false) setError((r && r.error) || '登录失败');
          })
          .catch(function (e) { setLoggingIn(false); setError(String((e && e.message) || e)); })
          .then(function () { setBusy(false); });
      }

      function doProbe() {
        run(call('probe'), function (r) {
          if (r && r.probe && r.probe.lastResult !== 'ok') setError(t('probeBlocked'));
        });
      }

      function doSwitch(id) { run(call('switch', { id: id })); }
      function doSwitchAuto() { run(call('switch', { id: null })); }
      function doExhaust(id) { run(call('exhaust', { id: id })); }
      function doReset(id) { run(call('reset', { id: id })); }
      function doResetAll() { run(call('reset-all')); }
      function doRefresh(id) {
        run(call('refresh', { id: id }), function (r) {
          if (r && r.needRelogin) setError(t('needRelogin') + '：' + (r.error || ''));
        });
      }
      function doProbeConfig(enabled) { run(call('probe-config', { enabled: enabled })); }
      function doRemove(id) {
        var ok = true;
        try {
          ok = typeof window === 'undefined' ? true : window.confirm(t('confirmRemove'));
        } catch (e) {
          ok = true;
        }
        if (!ok) return;
        run(call('remove', { id: id }));
      }

      if (data === null) {
        return h('div', { className: 'mvb-root' },
          h(StyleTag),
          h('div', { className: 'mvb-inner' },
            h('div', { className: 'mvb-row' },
              error ? null : h('span', { className: 'mvb-spin' }),
              h('span', { className: 'mvb-meta' }, error || t('loading')))));
      }

      var accounts = data.accounts || [];
      var probe = data.probe || {};
      var current = accounts.filter(function (x) { return x.active; })[0];
      var fresh = data.fresh || 0;
      var exhaustedCount = data.exhaustedCount || 0;
      var probeOk = probe.lastResult === 'ok';

      return h('div', { className: 'mvb-root' },
        h(StyleTag),
        h('div', { className: 'mvb-inner' },

          // ── 页头 ────────────────────────────────────────────────────
          h('div', { className: 'mvb-head' },
            h('div', {},
              h('h1', { className: 'mvb-title' }, t('title')),
              h('p', { className: 'mvb-sub' }, t('subtitle'))),
            h('div', { className: 'mvb-row' },
              loggingIn ? h('span', { className: 'mvb-pill' }, h('span', { className: 'mvb-spin' }), t('loggingIn')) : null,
              h('button', {
                className: 'mvb-btn primary', disabled: busy || loggingIn,
                onClick: function () { doLogin('1'); },
              }, t('addQq')),
              h('button', {
                className: 'mvb-btn primary', disabled: busy || loggingIn,
                onClick: function () { doLogin('2'); },
              }, t('addWechat')))
          ),

          // ── 环境告警 ────────────────────────────────────────────────
          data.beaconReady === false
            ? h('div', { className: 'mvb-alert err' }, h('span', { className: 'mvb-dot err' }), h('span', {}, t('beaconMissing')))
            : null,
          data.browserReady === false
            ? h('div', { className: 'mvb-alert err' }, h('span', { className: 'mvb-dot err' }), h('span', {}, t('browserMissing')))
            : null,
          loggingIn
            ? h('div', { className: 'mvb-alert' }, h('span', { className: 'mvb-spin' }), h('span', {}, t('loginHint')))
            : null,
          error
            ? h('div', { className: 'mvb-alert err' }, h('span', { className: 'mvb-dot err' }), h('span', {}, error))
            : null,
          data.allExhausted
            ? h('div', { className: 'mvb-alert warn' }, h('span', { className: 'mvb-dot warn' }), h('span', {}, t('allExhaustedWarn')))
            : null,

          // ── 统计 ────────────────────────────────────────────────────
          h('div', { className: 'mvb-stats' },
            h(Stat, { label: t('accounts') }, String(data.total || 0)),
            h(Stat, { label: t('remaining'), tone: fresh > 0 ? 'ok' : 'err' }, String(fresh)),
            h(Stat, { label: t('exhausted'), tone: exhaustedCount > 0 ? 'dim' : undefined }, String(exhaustedCount)),
            h(Stat, {
              label: t('probeTitle'),
              small: true,
              tone: probe.enabled ? (probeOk ? 'ok' : 'err') : 'dim',
            }, probe.enabled ? (probeOk ? t('probeNormal') : t('probeBlocked')) : t('probeOff'))
          ),

          // ── 串行策略 ────────────────────────────────────────────────
          h('div', { className: 'mvb-section mvb-surface' },
            h('div', { className: 'mvb-section-head' },
              h('div', { className: 'mvb-section-title' },
                t('serialMode'),
                h('span', { className: 'mvb-pill' },
                  h('span', { className: 'mvb-dot ' + (current ? 'ok' : 'idle') }),
                  t('currentAccount') + '：' + (current ? (current.nickname || '—') : t('none')))),
              h('div', { className: 'mvb-row mvb-row-tight' },
                data.manualActiveAccountId
                  ? h('button', { className: 'mvb-btn sm', disabled: busy, onClick: doSwitchAuto }, t('autoMode'))
                  : null,
                exhaustedCount > 0
                  ? h('button', { className: 'mvb-btn sm', disabled: busy, onClick: doResetAll }, t('resetAll'))
                  : null)),
            h('p', { className: 'mvb-section-hint' }, t('serialHint'))),

          // ── 账号列表 ────────────────────────────────────────────────
          accounts.length === 0
            ? h('div', { className: 'mvb-empty' },
              h('div', { className: 'mvb-empty-t' }, t('empty')),
              h('div', {}, t('emptyHint')))
            : h('div', { className: 'mvb-grid' },
              accounts.map(function (a) {
                return h(AccountCard, {
                  key: a.id, account: a, t: t, busy: busy,
                  onSwitch: doSwitch, onExhaust: doExhaust, onReset: doReset,
                  onRefresh: doRefresh, onRemove: doRemove,
                });
              })),

          // ── 探针 ────────────────────────────────────────────────────
          h('div', { className: 'mvb-section mvb-surface', style: { marginTop: 14 } },
            h('div', { className: 'mvb-section-head' },
              h('div', { className: 'mvb-section-title' },
                t('probeTitle'),
                h('span', { className: 'mvb-pill' },
                  h('span', { className: 'mvb-dot ' + (probe.enabled ? 'ok' : 'idle') }),
                  probe.enabled ? t('probeOn') : t('probeOff'))),
              h('div', { className: 'mvb-row mvb-row-tight' },
                h('button', { className: 'mvb-btn sm', disabled: busy, onClick: doProbe },
                  busy ? t('probing') : t('probeNow')),
                h('button', {
                  className: 'mvb-btn sm', disabled: busy,
                  onClick: function () { doProbeConfig(!probe.enabled); },
                }, probe.enabled ? t('probeDisable') : t('probeEnable')))),
            h('div', { className: 'mvb-stats', style: { marginTop: 12, marginBottom: 0 } },
              h(Stat, { label: t('probeLastRun'), small: true },
                probe.lastRunAt ? fmtRelative(probe.lastRunAt, t) : '—'),
              h(Stat, { label: t('probeLastOk'), small: true, tone: probe.lastOkAt ? 'ok' : 'dim' },
                probe.lastOkAt ? fmtRelative(probe.lastOkAt, t) : '—'),
              h(Stat, { label: t('probeNext'), small: true },
                probe.dueInMs > 0 ? fmtIn(probe.dueInMs) : '—'),
              h(Stat, { label: t('probeStrikes'), small: true, tone: (probe.strikes || 0) > 0 ? 'err' : 'dim' },
                String(probe.strikes || 0))),
            probe.lastResult === null || probe.lastResult === undefined
              ? h('p', { className: 'mvb-section-hint' }, t('probeNever'))
              : h('p', {
                className: 'mvb-section-hint',
                style: { color: probeOk ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-state-error-primary)' },
              }, (probeOk ? t('probeNormal') : t('probeBlocked'))
              + (probe.lastError ? ' · ' + String(probe.lastError).slice(0, 140) : '')))
        )
      );
    }

    function SidebarIcon(props) {
      var px = typeof props.size === 'number' && props.size > 0 ? props.size : 16;
      return h('svg', {
        width: px, height: px, viewBox: '0 0 16 16', fill: 'none',
        xmlns: 'http://www.w3.org/2000/svg', 'aria-hidden': 'true',
      },
        h('path', {
          d: 'M2.6 5.4c0-1.05.85-1.9 1.9-1.9h7c1.05 0 1.9.85 1.9 1.9v3.9c0 1.05-.85 1.9-1.9 1.9H7.7l-2.9 2.1v-2.1h-.3c-1.05 0-1.9-.85-1.9-1.9z',
          stroke: 'currentColor', strokeWidth: 1.3, strokeLinejoin: 'round',
        }),
        h('circle', { cx: 6.1, cy: 7.3, r: 0.8, fill: 'currentColor' }),
        h('circle', { cx: 9.9, cy: 7.3, r: 0.8, fill: 'currentColor' })
      );
    }

    return {
      name: '@local/dsh-marvis-beacon',
      inject: ['slots'],
      apply: function (ctx) {
        ctx.slots.inject('sidebar.panellist', function () {
          return ctx.slots.register({
            name: 'sidebar.panellist',
            id: PANEL_KEY,
            order: 21,
            label: function () { return 'Marvis'; },
          }, SidebarIcon);
        });

        ctx.slots.inject('main', function () {
          return ctx.slots.register({
            name: 'main',
            key: PANEL_KEY,
          }, Panel);
        });
      },
    };
  },
});
