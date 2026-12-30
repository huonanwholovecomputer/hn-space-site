/* =========================================================
   配色方案切换
   ---------------------------------------------------------
   7 套配色来自「7 组网页配色设计」，统一按 60 / 30 / 10 拆分
   （60% 铺底 / 30% 结构与文字 / 10% 点睛），色值见
   assets/css/extended/palettes.css 的同名块。

   三条硬约束（改这个文件前先看）：
   1. **偏好必须在首帧之前生效**——真正"还原"的那一步在 extend_head.html 的
      内联脚本里（读 localStorage 直接写 data-palette）。本文件只负责「换」，
      不要指望它来「还原」，否则每次进站都会先闪一帧默认蓝。
   2. 面板挂在 body 上、位置用 getBoundingClientRect 现算：导航是 fixed 灵动岛，
      面板若嵌在 <header> 里会被胶囊的层叠上下文与宽度裁切。PJAX 只替换
      <main>，所以面板与按钮换页后都不用重建。
   3. 切换走 View Transition（与主题按钮同一套降级策略）：不支持时退回逐元素
      过渡类，减少动态偏好下直接硬切。
   ========================================================= */
(function () {
  'use strict';

  var KEY = 'hn-palette';
  var ATTR = 'data-palette';

  /* id 必须与 palettes.css 里的 :root[data-palette="…"] 一一对应；
     swatch 取的是 60 / 30 / 10 的原色，仅用于色条展示。 */
  var LIST = [
    { id: 'default', name: '默认蓝', c60: '#F7F8FA', c30: '#111318', c10: '#2563EB' },
    { id: 'ice', name: '冰蓝', c60: '#EAF4FC', c30: '#1E3A5F', c10: '#C24172' },
    { id: 'emerald', name: '翡翠', c60: '#EBF3F1', c30: '#123836', c10: '#C24B1E' },
    { id: 'forest', name: '森林', c60: '#ECF4EE', c30: '#163522', c10: '#237A47' },
    { id: 'mist', name: '雾蓝', c60: '#EDF2F7', c30: '#15294A', c10: '#D92D20' },
    { id: 'mint', name: '薄荷', c60: '#EAF6F1', c30: '#10352D', c10: '#6D28D9' },
    { id: 'flame', name: '烈焰', c60: '#F7EFEA', c30: '#2A1E1A', c10: '#D9480F' },
    { id: 'dawn', name: '晨雾', c60: '#ECF4FB', c30: '#153A5B', c10: '#B4690E' }
  ];

  var IDS = LIST.map(function (o) { return o.id; });

  var btn = null;
  var pop = null;
  var items = [];
  var open = false;
  var trackRaf = 0;
  var trackUntil = 0;
  var lastScrolled = null;

  function readPref() {
    try {
      var v = localStorage.getItem(KEY);
      return IDS.indexOf(v) > -1 ? v : 'default';
    } catch (err) {
      return 'default';
    }
  }

  function writePref(id) {
    try {
      if (id === 'default') localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, id);
    } catch (err) { /* 隐私模式：本次生效，不持久 */ }
  }

  function currentId() {
    var v = document.documentElement.getAttribute(ATTR);
    return IDS.indexOf(v) > -1 ? v : 'default';
  }

  /* 只改状态，不含动画：<html data-palette> + localStorage + 画布配色 */
  function apply(id) {
    var html = document.documentElement;
    if (id === 'default') html.removeAttribute(ATTR);
    else html.setAttribute(ATTR, id);
    writePref(id);
    syncChecked(id);
    /* URL 上带着 ?palette=… 时（分享/预览链接）要同步掉，否则刷新后又被参数拽回旧配色 */
    try {
      var u = new URL(location.href);
      if (u.searchParams.has('palette')) {
        if (id === 'default') u.searchParams.delete('palette');
        else u.searchParams.set('palette', id);
        history.replaceState(history.state, '', u);
      }
    } catch (err) { /* 老浏览器：忽略 */ }
    /* 首页液态/波浪画布的颜色写死在 JS 里，换配色要它重新读一次 CSS 变量 */
    if (typeof window.__hnRefreshEffectColors === 'function') {
      window.__hnRefreshEffectColors();
    }
    if (window.__hnTrack) window.__hnTrack('palette', { id: id });
  }

  function syncChecked(id) {
    for (var i = 0; i < items.length; i++) {
      var el = items[i];
      el.setAttribute('aria-checked', el.dataset.pal === id ? 'true' : 'false');
    }
  }

  function switchTo(id) {
    if (id === currentId()) { close(); return; }
    var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var html = document.documentElement;

    if (document.startViewTransition && !reduce) {
      /* 与主题按钮同策略：切换瞬间关掉逐元素过渡，免得新快照截到过渡起点 */
      var vt = document.startViewTransition(function () {
        html.classList.add('theme-vt');
        apply(id);
      });
      var done = function () { html.classList.remove('theme-vt'); };
      if (vt && vt.finished) vt.finished.then(done, done);
      else window.setTimeout(done, 500);
    } else if (!reduce && html.classList) {
      html.classList.add('theme-transition');
      window.setTimeout(function () { html.classList.remove('theme-transition'); }, 700);
      apply(id);
    } else {
      apply(id);
    }
  }

  /* ---------- 面板 ---------- */
  function buildItem(o) {
    var el = document.createElement('button');
    el.type = 'button';
    el.className = 'palette-item';
    el.dataset.pal = o.id;
    el.setAttribute('role', 'radio');
    el.setAttribute('aria-checked', 'false');
    el.innerHTML =
      '<span class="palette-item__bar" aria-hidden="true">' +
      '<i style="background:' + o.c60 + '"></i>' +
      '<i style="background:' + o.c30 + '"></i>' +
      '<i style="background:' + o.c10 + '"></i>' +
      '</span>' +
      '<span class="palette-item__name">' + o.name + '</span>' +
      '<span class="palette-item__tick" aria-hidden="true">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.5" ' +
      'stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>' +
      '</span>';
    el.addEventListener('click', function () {
      switchTo(o.id);
      /* 选完立刻收起：面板只是"看一眼效果"的工具，不占视野 */
      close(true);
    });
    return el;
  }

  function buildPanel() {
    var el = document.createElement('div');
    el.className = 'palette-pop';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', '配色方案');
    el.innerHTML =
      '<div class="palette-pop__head">' +
      '<span class="palette-pop__title">配色方案</span>' +
      '</div>' +
      '<div class="palette-pop__list" role="radiogroup" aria-label="选择配色"></div>';

    var list = el.querySelector('.palette-pop__list');
    for (var i = 0; i < LIST.length; i++) {
      var it = buildItem(LIST[i]);
      items.push(it);
      list.appendChild(it);
    }

    /* 键盘：上下切换、Home/End 首尾、Esc 关闭 */
    list.addEventListener('keydown', function (e) {
      var idx = items.indexOf(document.activeElement);
      if (idx < 0) return;
      var next = -1;
      if (e.key === 'ArrowDown') next = (idx + 1) % items.length;
      else if (e.key === 'ArrowUp') next = (idx - 1 + items.length) % items.length;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = items.length - 1;
      if (next < 0) return;
      e.preventDefault();
      items[next].focus();
    });

    document.body.appendChild(el);
    return el;
  }

  function position() {
    if (!btn || !pop) return;
    var r = btn.getBoundingClientRect();
    var vw = window.innerWidth;
    var vh = window.innerHeight;
    var w = pop.offsetWidth;
    var h = pop.offsetHeight;

    /* 手机（<=768px）由 CSS 接管成整宽贴边，只给 top */
    if (vw <= 768) {
      pop.style.left = '';
      pop.style.right = '';
      pop.style.top = Math.round(Math.min(r.bottom + 8, vh - h - 12)) + 'px';
      return;
    }

    /* 右边缘对齐按钮右边缘；贴边时再夹回视口内（面板比按钮宽得多） */
    var right = Math.round(vw - r.right);
    right = Math.max(12, Math.min(right, vw - w - 12));
    pop.style.right = right + 'px';
    pop.style.left = 'auto';
    var top = Math.round(r.bottom + 10);
    if (top + h > vh - 12) top = Math.max(12, vh - h - 12);
    pop.style.top = top + 'px';
  }

  /* 跟随灵动岛宽度过渡（width 0.5s）：打开瞬间或跨过 80px 收缩阈值时，
     在 550ms 窗口内逐帧同步按钮坐标，避免面板脱节，同时绝不因惯性滚动闪退。 */
  function startTrack(ms) {
    trackUntil = Math.max(trackUntil, performance.now() + (ms || 550));
    if (trackRaf) return;
    function step(now) {
      if (!open) {
        trackRaf = 0;
        return;
      }
      position();
      if (now < trackUntil) {
        trackRaf = window.requestAnimationFrame(step);
      } else {
        trackRaf = 0;
      }
    }
    trackRaf = window.requestAnimationFrame(step);
  }

  function stopTrack() {
    if (trackRaf) {
      window.cancelAnimationFrame(trackRaf);
      trackRaf = 0;
    }
    trackUntil = 0;
  }

  function openPanel() {
    if (!pop) return;
    /* 弹窗互斥：打开配色面板前关掉其它浮层（导航/特效面板），杜绝弹窗套弹窗 */
    window.dispatchEvent(new CustomEvent('hn:close-popovers', { detail: { except: 'palette' } }));
    var hdr = document.querySelector('.header');
    if (hdr && hdr.classList.contains('is-open')) {
      hdr.classList.remove('is-open');
      var nt = document.getElementById('nav-toggle');
      if (nt) nt.setAttribute('aria-expanded', 'false');
    }
    open = true;
    lastScrolled = hdr ? hdr.classList.contains('is-scrolled') : false;
    btn.setAttribute('aria-expanded', 'true');
    pop.classList.add('is-open');
    position();
    /* 若点击时导航正好处于 80px 收缩/展开过渡中，短时逐帧对齐按钮 */
    startTrack(560);
    var cur = pop.querySelector('.palette-item[aria-checked="true"]') || items[0];
    if (cur) cur.focus({ preventScroll: true });
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', position);
    window.addEventListener('scroll', onScroll, { passive: true });
  }

  function close(returnFocus) {
    if (!open || !pop) return;
    open = false;
    stopTrack();
    btn.setAttribute('aria-expanded', 'false');
    pop.classList.remove('is-open');
    document.removeEventListener('pointerdown', onOutside, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', position);
    window.removeEventListener('scroll', onScroll);
    if (returnFocus) btn.focus({ preventScroll: true });
  }

  function onOutside(e) {
    if (pop.contains(e.target) || btn.contains(e.target)) return;
    close();
  }

  function onKey(e) {
    if (e.key === 'Escape' || e.key === 'Esc') {
      e.preventDefault();
      close(true);
    }
  }

  /* 滚动时不再强行关闭（惯性滚动会持续派发 scroll，曾导致点开即闪退）：
     导航栏本身 fixed 固定，仅在跨过 80px 导致灵动岛宽度过渡时追帧重算位置。 */
  function onScroll() {
    if (!open) return;
    var hdr = document.querySelector('.header');
    var scrolled = hdr ? hdr.classList.contains('is-scrolled') : false;
    if (scrolled !== lastScrolled) {
      lastScrolled = scrolled;
      startTrack(560);
    } else {
      position();
    }
  }

  function bind() {
    /* 幂等：脚本被重复注入（或 PJAX 场景下有人再插一次）时不要长出第二个面板 */
    if (window.__hnPalette) return true;
    btn = document.getElementById('palette-toggle');
    if (!btn) return false;
    pop = buildPanel();
    syncChecked(currentId());

    btn.addEventListener('click', function (e) {
      e.preventDefault();
      if (open) close();
      else openPanel();
    });

    window.addEventListener('hn:close-popovers', function (e) {
      if (e && e.detail && e.detail.except === 'palette') return;
      if (open) close();
    });

    /* 外部（如 PJAX 换页后重新绑定、或别处代码）也能改：暴露一个窄接口 */
    window.__hnPalette = {
      set: function (id) { if (IDS.indexOf(id) > -1) apply(id); },
      get: currentId,
      list: LIST
    };
    return true;
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bind);
  } else {
    bind();
  }
})();
