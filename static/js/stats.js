/* =========================================================
   /stats/ 站点统计页：读取 Umami 公开分享接口并渲染
   ---------------------------------------------------------
   为什么这么写：
   1) 不能用 iframe——Umami 的 CSP 是 frame-ancestors 'self'，博客域下嵌不进来；
      API 侧则开了 CORS（Access-Control-Allow-Origin: *），所以直接 fetch。
   2) pjax.js 用 innerHTML 换页，页内内联 <script> 不会执行 → 逻辑放全局文件，
      监听 pjax:done 重新初始化（与 site.js 的模式一致）。
   3) 数据获取与视图拼装分离：compose() 是纯函数（无 DOM），
      可直接用真实接口返回做单元测试；render() 只负责把结果写进 DOM。
   4) 每一个请求单独兜底，任何一个接口挂掉都不该让整页空掉。
   ========================================================= */
(function () {
  'use strict';

  /* ---------------- 纯函数层（可单测） ---------------- */

  /* Umami 的 totaltime 单位是秒 */
  function fmtDuration(seconds) {
    var s = Math.round(Number(seconds) || 0);
    if (s < 60) return s + ' 秒';
    var m = Math.floor(s / 60);
    if (m < 60) return m + ' 分 ' + (s % 60) + ' 秒';
    var h = Math.floor(m / 60);
    return h + ' 时 ' + (m % 60) + ' 分';
  }

  function fmtNumber(n) {
    var v = Number(n) || 0;
    return v.toLocaleString('zh-CN');
  }

  /* 百分比：whole 为 0 时返回 0，避免 NaN */
  function pct(part, whole) {
    var w = Number(whole) || 0;
    if (!w) return 0;
    return Math.round((Number(part) || 0) / w * 1000) / 10;
  }

  /* 与上一周期的对比：返回 null（无从比较）或 {dir:'up'|'down'|'flat', text:'+12.5%'} */
  function delta(current, previous) {
    var c = Number(current) || 0;
    var p = Number(previous) || 0;
    if (!p) return c ? { dir: 'up', text: '新增' } : null;
    var d = (c - p) / p * 100;
    var rounded = Math.round(d * 10) / 10;
    if (rounded === 0) return { dir: 'flat', text: '持平' };
    return { dir: rounded > 0 ? 'up' : 'down', text: (rounded > 0 ? '+' : '') + rounded + '%' };
  }

  /* 百分号编码路径还原为可读文本（与 track.js 的 readable() 同语义） */
  function readable(value) {
    var s = String(value == null ? '' : value);
    try {
      s = decodeURIComponent(s);
    } catch (err) { /* 保留原值 */ }
    return s.length > 120 ? s.slice(0, 120) + '…' : s;
  }

  var COUNTRY = {
    CN: '中国', US: '美国', JP: '日本', HK: '中国香港', TW: '中国台湾', SG: '新加坡',
    GB: '英国', DE: '德国', FR: '法国', CA: '加拿大', AU: '澳大利亚', RU: '俄罗斯',
    KR: '韩国', IN: '印度', BR: '巴西', NL: '荷兰', SE: '瑞典', CH: '瑞士',
    IT: '意大利', ES: '西班牙', MY: '马来西亚', TH: '泰国', VN: '越南', PH: '菲律宾',
  };

  /* metrics 接口统一返回 [{x,y}]；取出前 limit 条并算出相对最大值的条形宽度 */
  function toRows(list, limit, labeller) {
    var arr = Array.isArray(list) ? list.slice(0, limit) : [];
    var max = arr.reduce(function (m, r) { return Math.max(m, Number(r && r.y) || 0); }, 0);
    return arr.map(function (r) {
      var value = Number(r && r.y) || 0;
      var label = labeller ? labeller(r.x) : String(r && r.x);
      return {
        label: label,
        value: value,
        width: max ? Math.max(1, Math.round(value / max * 100)) : 0,
      };
    });
  }

  /* 把 8 个接口的返回拼成视图模型 */
  function compose(data) {
    var d = data || {};
    var stats = d.stats || {};
    var cmp = stats.comparison || {};
    var visits = Number(stats.visits) || 0;

    var cards = [
      { key: 'pageviews', label: '浏览量', value: fmtNumber(stats.pageviews), delta: delta(stats.pageviews, cmp.pageviews) },
      { key: 'visitors', label: '访客数', value: fmtNumber(stats.visitors), delta: delta(stats.visitors, cmp.visitors) },
      { key: 'visits', label: '会话数', value: fmtNumber(stats.visits), delta: delta(stats.visits, cmp.visits) },
      { key: 'bounces', label: '跳出率', value: pct(stats.bounces, visits) + '%', delta: null },
      { key: 'duration', label: '平均停留', value: fmtDuration(visits ? (Number(stats.totaltime) || 0) / visits : 0), delta: null },
    ];

    /* 趋势图：按天 */
    var pv = (d.pageviews && d.pageviews.pageviews) || [];
    var maxPv = pv.reduce(function (m, r) { return Math.max(m, Number(r.y) || 0); }, 0);
    var chart = pv.map(function (r) {
      var v = Number(r.y) || 0;
      return {
        label: String(r.x || '').slice(5, 10),
        value: v,
        height: maxPv ? Math.max(1, Math.round(v / maxPv * 100)) : 0,
      };
    });

    return {
      online: Number((d.active && d.active.visitors) || 0),
      cards: cards,
      chart: chart,
      chartRange: chart.length ? chart[0].label + ' – ' + chart[chart.length - 1].label : '',
      tables: [
        { title: '热门页面', icon: 'file', rows: toRows(d.path, 8, readable) },
        { title: '来源', icon: 'link', rows: toRows(d.referrer, 8, function (x) { return x ? readable(x) : '（直接访问）'; }) },
        { title: '地区', icon: 'globe', rows: toRows(d.country, 8, function (x) { return COUNTRY[x] ? COUNTRY[x] + ' · ' + x : x; }) },
        { title: '浏览器', icon: 'monitor', rows: toRows(d.browser, 6, String) },
        { title: '设备', icon: 'smartphone', rows: toRows(d.device, 4, function (x) { return x === 'mobile' ? '手机' : x === 'laptop' ? '笔记本' : x === 'desktop' ? '台式机' : x === 'tablet' ? '平板' : String(x); }) },
        { title: '事件', icon: 'target', rows: toRows(d.event, 8, String) },
      ].filter(function (t) { return t.rows.length > 0; }),
    };
  }

  /* ---------------- DOM 渲染层 ---------------- */

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* ---------------- NumberFlow 逐位数字滚轮 ----------------
     核心原理同 barvian/number-flow：
     · 每个数字位渲染 0..9 纵向轨道，靠 translateY(calc(var(--nf-d) * -10%)) 精准滚位；
     · 小数点、千分位、百分号、中文单位（秒/分/时）作为静态位稳稳对齐，绝不晃动；
     · 切换时间范围时优先原位更新现有轨道（从旧值直接滚到新值），位数变化时按旧值右对齐起滚；
     · 读屏器通过外层 aria-label 读完整可读值，轨道标 aria-hidden，不念 "0123456789"。 */
  var DIGIT_STACK = '<span>0</span><span>1</span><span>2</span><span>3</span><span>4</span><span>5</span><span>6</span><span>7</span><span>8</span><span>9</span>';

  function reduceMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function extractDigits(str) {
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c >= 48 && c <= 57) out.push(c - 48);
    }
    return out;
  }

  function structureKey(str) {
    return String(str).replace(/\d/g, '#');
  }

  function setNumberFlow(el, nextText, isInitial) {
    var text = String(nextText == null ? '' : nextText);
    el.setAttribute('aria-label', text);

    if (reduceMotion()) {
      el.textContent = text;
      el.dataset.nfText = text;
      return;
    }

    var prevText = el.dataset.nfText || '';
    var nextDigits = extractDigits(text);

    /* 无数字的文本直接写入 */
    if (!nextDigits.length) {
      el.textContent = text;
      el.dataset.nfText = text;
      return;
    }

    /* 结构完全一致（如 90.2% → 72.5%、308 → 148）：直接改 --nf-d 原位滚动，零 DOM 重建 */
    var existingTracks = el.querySelectorAll('.nf-track');
    if (prevText && structureKey(prevText) === structureKey(text) && existingTracks.length === nextDigits.length) {
      el.dataset.nfText = text;
      for (var k = 0; k < existingTracks.length; k++) {
        existingTracks[k].style.setProperty('--nf-d', String(nextDigits[k]));
      }
      return;
    }

    /* 结构或位数变化（或首次加载）：从旧值右对齐数字（首次则从 0）起滚到目标值 */
    var prevDigits = (!isInitial && prevText) ? extractDigits(prevText) : [];
    var html = '<span class="nf-wrap" aria-hidden="true">';
    var dIdx = 0;
    var totalD = nextDigits.length;
    var shift = totalD - prevDigits.length;

    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      var code = ch.charCodeAt(0);
      if (code >= 48 && code <= 57) {
        var prevIdx = dIdx - shift;
        var startD = (!isInitial && prevIdx >= 0 && prevIdx < prevDigits.length) ? prevDigits[prevIdx] : 0;
        var staggerIdx = totalD - 1 - dIdx; /* 低位先滚、高位略滞后，符合机械计数器手感 */
        html += '<span class="nf-digit"><span class="nf-track" style="--nf-d:' + startD + ';--nf-i:' + staggerIdx + '">' + DIGIT_STACK + '</span></span>';
        dIdx++;
      } else {
        html += '<span class="nf-static">' + esc(ch) + '</span>';
      }
    }
    html += '</span>';

    el.innerHTML = html;
    el.dataset.nfText = text;

    var tracks = el.querySelectorAll('.nf-track');
    /* 强制提交起点帧，再在下一帧切到目标值触发弹簧滚轮 */
    void el.offsetWidth;
    window.requestAnimationFrame(function () {
      for (var j = 0; j < tracks.length; j++) {
        tracks[j].style.setProperty('--nf-d', String(nextDigits[j]));
      }
    });
  }

  /* ---------------- 分段控件共享滑块（Motion layoutId 思路） ---------------- */
  function positionRangeThumb(root, instant) {
    var box = root && root.querySelector('.stats-ranges');
    var thumb = box && box.querySelector('.stats-range-thumb');
    var active = box && box.querySelector('.stats-range.is-active');
    if (!box || !thumb || !active) return;

    box.classList.add('has-thumb');
    if (instant || reduceMotion()) {
      thumb.style.transition = 'none';
    }
    thumb.style.width = active.offsetWidth + 'px';
    thumb.style.transform = 'translateX(' + active.offsetLeft + 'px)';
    thumb.classList.add('is-ready');
    if (instant || reduceMotion()) {
      void thumb.offsetWidth;
      thumb.style.transition = '';
    }
  }

  function cardsHtml(cards) {
    return cards.map(function (c) {
      var d = c.delta
        ? '<span class="stats-delta is-' + c.delta.dir + '">' + esc(c.delta.text) + '</span>'
        : '<span class="stats-delta"></span>';
      return '<div class="stats-card" data-stat-key="' + esc(c.key) + '"><span class="stats-card-label">' + esc(c.label) + '</span>' +
        '<span class="stats-card-value"></span>' + d + '</div>';
    }).join('');
  }

  function chartHtml(model) {
    if (!model.chart.length) return '<p class="stats-empty">这段时间还没有访问数据。</p>';
    var bars = model.chart.map(function (b) {
      return '<span class="stats-bar" style="height:' + b.height + '%" title="' + esc(b.label + ' · ' + b.value + ' 次浏览') + '"></span>';
    }).join('');
    return '<div class="stats-chart" role="img" aria-label="访问趋势 ' + esc(model.chartRange) + '">' + bars + '</div>' +
      '<div class="stats-chart-axis"><span>' + esc(model.chartRange.split(' – ')[0] || '') + '</span><span>' + esc(model.chartRange.split(' – ')[1] || '') + '</span></div>';
  }

  function tableHtml(t) {
    var rows = t.rows.map(function (r) {
      return '<tr><td class="stats-cell-label" title="' + esc(r.label) + '">' + esc(r.label) + '</td>' +
        '<td class="stats-cell-bar"><span style="width:' + r.width + '%"></span></td>' +
        '<td class="stats-cell-num">' + esc(fmtNumber(r.value)) + '</td></tr>';
    }).join('');
    return '<section class="stats-panel"><h2 class="stats-panel-title">' + esc(t.title) + '</h2>' +
      '<table class="stats-table"><tbody>' + rows + '</tbody></table></section>';
  }

  function skeletonHtml() {
    var cards = '';
    for (var i = 0; i < 5; i++) {
      cards += '<div class="stats-card stats-skel-card">' +
        '<span class="skel-bar skel-label"></span>' +
        '<span class="skel-bar skel-val"></span>' +
        '<span class="skel-bar skel-delta"></span></div>';
    }
    var heights = [36, 52, 44, 68, 58, 84, 62, 48, 74, 92, 66, 54, 78, 60, 88, 70];
    var cols = heights.map(function (h) {
      return '<span class="skel-bar skel-col" style="height:' + h + '%"></span>';
    }).join('');
    var rowWidths = [88, 72, 60, 44, 32];
    var panel = '<section class="stats-panel stats-skel-panel">' +
      '<div class="stats-panel-title"><span class="skel-bar skel-title"></span></div>' +
      '<div class="skel-rows">' +
      rowWidths.map(function (w) {
        return '<div class="skel-row">' +
          '<span class="skel-bar skel-row-lbl" style="width:' + w + '%"></span>' +
          '<span class="skel-bar skel-row-track"></span>' +
          '<span class="skel-bar skel-row-num"></span></div>';
      }).join('') +
      '</div></section>';
    return '<div class="stats-skeleton" aria-label="正在加载统计数据">' +
      '<div class="stats-cards">' + cards + '</div>' +
      '<section class="stats-panel stats-skel-panel">' +
        '<div class="stats-panel-title"><span class="skel-bar skel-title"></span></div>' +
        '<div class="stats-chart stats-skel-chart">' + cols + '</div>' +
        '<div class="stats-chart-axis"><span class="skel-bar skel-tick"></span><span class="skel-bar skel-tick"></span></div>' +
      '</section>' +
      '<div class="stats-grid">' + panel + panel + panel + panel + '</div>' +
    '</div>';
  }

  function render(root, model) {
    var body = root.querySelector('#stats-body');
    if (!body) return;
    body.setAttribute('aria-busy', 'false');
    body.classList.remove('is-fetching');

    var online = model.online > 0
      ? '<span class="stats-online"><i></i>当前在线 ' + model.online + ' 人</span>'
      : '';
    var existingCards = body.querySelector('.stats-cards:not(.stats-skeleton .stats-cards)');
    var trendBox = body.querySelector('[data-stats-trend]');
    var gridBox = body.querySelector('[data-stats-grid]');

    /* 原位更新路径：切换时间范围时不销毁指标卡 DOM，让数字直接从旧值滚向新值 */
    if (existingCards && trendBox && gridBox) {
      model.cards.forEach(function (c) {
        var cardEl = existingCards.querySelector('[data-stat-key="' + c.key + '"]');
        if (!cardEl) return;
        var valEl = cardEl.querySelector('.stats-card-value');
        if (valEl) setNumberFlow(valEl, c.value, false);
        var deltaEl = cardEl.querySelector('.stats-delta');
        if (deltaEl) {
          deltaEl.className = 'stats-delta' + (c.delta ? ' is-' + c.delta.dir : '');
          deltaEl.textContent = c.delta ? c.delta.text : '';
        }
      });
      trendBox.innerHTML = '<h2 class="stats-panel-title">访问趋势<span class="stats-panel-hint">按天 · ' + esc(model.chartRange) + '</span>' + online + '</h2>' + chartHtml(model);
      gridBox.innerHTML = model.tables.map(tableHtml).join('');
      return;
    }

    /* 首次渲染路径：替换骨架屏并从 0 滚位到真实数值 */
    body.innerHTML =
      '<div class="stats-cards">' + cardsHtml(model.cards) + '</div>' +
      '<section class="stats-panel" data-stats-trend><h2 class="stats-panel-title">访问趋势<span class="stats-panel-hint">按天 · ' + esc(model.chartRange) + '</span>' + online + '</h2>' + chartHtml(model) + '</section>' +
      '<div class="stats-grid" data-stats-grid>' + model.tables.map(tableHtml).join('') + '</div>';

    model.cards.forEach(function (c) {
      var valEl = body.querySelector('[data-stat-key="' + c.key + '"] .stats-card-value');
      if (valEl) setNumberFlow(valEl, c.value, true);
    });
  }

  function fail(root, message, shareUrl) {
    var body = root.querySelector('#stats-body');
    if (!body) return;
    body.setAttribute('aria-busy', 'false');
    body.classList.remove('is-fetching');
    var more = shareUrl
      ? '（可先看 <a href="' + esc(shareUrl) + '" target="_blank" rel="noopener">完整分享看板 ↗</a>）'
      : '';
    body.innerHTML = '<p class="stats-error">' + esc(message) + more + '</p>';
  }

  /* ---------------- sessionStorage 缓存 ----------------
     目的：同一标签页内来回翻页、切换时间范围时不重复打接口。
     一律带 TTL；取不到、过期、隐私模式抛错都当"没有缓存"降级处理。 */
  var CACHE_PREFIX = 'hn-stats:';

  function cacheGet(key) {
    try {
      var raw = window.sessionStorage.getItem(CACHE_PREFIX + key);
      if (!raw) return null;
      var box = JSON.parse(raw);
      if (!box || typeof box.e !== 'number' || box.e < Date.now()) {
        window.sessionStorage.removeItem(CACHE_PREFIX + key);
        return null;
      }
      return box.v;
    } catch (err) {
      return null;
    }
  }

  function cacheSet(key, value, ttlMs) {
    try {
      window.sessionStorage.setItem(CACHE_PREFIX + key, JSON.stringify({ v: value, e: Date.now() + (ttlMs || 0) }));
    } catch (err) { /* 配额满 / 隐私模式：忽略 */ }
  }

  function cacheDrop(key) {
    try { window.sessionStorage.removeItem(CACHE_PREFIX + key); } catch (err) { /* 忽略 */ }
  }

  /* ---------------- 配置与分享令牌 ---------------- */

  var TTL = { token: 10 * 60e3, stats: 5 * 60e3, views: 10 * 60e3 };

  /* 配置只在 extend_head.html 声明一次（window.__HN_STATS），
     /stats 页与文章页浏览量共用，避免两处硬编码漂移。 */
  function statsConfig() {
    var c = window.__HN_STATS || {};
    if (!c.endpoint || !c.slug) return null;
    return {
      endpoint: String(c.endpoint).replace(/\/+$/, ''),
      slug: c.slug,
      timezone: c.timezone || 'Asia/Shanghai',
      shareUrl: c.shareUrl || '',
    };
  }

  function rangeQuery(days, timezone) {
    var end = Date.now();
    var start = end - days * 86400000;
    return 'startAt=' + start + '&endAt=' + end + '&timezone=' + encodeURIComponent(timezone);
  }

  /* 分享令牌带缓存；显式 noCache 时强制重取（令牌失效/接口报错时用） */
  var sharePending = {};
  function shareMeta(conf, noCache) {
    var key = 'share:' + conf.slug;
    if (!noCache) {
      var hit = cacheGet(key);
      if (hit) return Promise.resolve(hit);
      if (sharePending[key]) return sharePending[key];
    }
    var p = fetch(conf.endpoint + '/api/share/' + conf.slug, { credentials: 'omit' })
      .then(function (r) {
        if (!r.ok) throw new Error('分享接口 ' + r.status);
        return r.json();
      })
      .then(function (meta) {
        if (!meta || !meta.token || !meta.websiteId) throw new Error('分享信息不完整');
        cacheSet(key, meta, TTL.token);
        return meta;
      });
    if (!noCache) {
      sharePending[key] = p;
      var clearShare = function () { delete sharePending[key]; };
      p.then(clearShare, clearShare);
    }
    return p;
  }

  function shareHeaders(meta) {
    return { 'x-umami-share-token': meta.token, 'x-umami-share-context': 'share' };
  }

  /* ---------------- 文章页「本文浏览量」：纯函数部分 ---------------- */

  /* 浏览量要看该路径的历史总量，给足够长的窗口（3 年） */
  var VIEW_DAYS = 1095;

  function viewsQuery(pathname, days, timezone) {
    return rangeQuery(days || VIEW_DAYS, timezone) + '&path=eq.' + encodeURIComponent(pathname);
  }

  var viewsPending = {};

  /* 取单个路径的累计浏览量（pageviews，与 /stats 页「浏览量」同口径）。
     带 sessionStorage 缓存 + 同页并发去重：列表里多篇文章同时要数时，
     同一路径只打一次接口；分享令牌也只换一次。 */
  function fetchViews(conf, pathname) {
    var key = 'views:' + pathname;
    var hit = cacheGet(key);
    if (hit !== null) return Promise.resolve(Number(hit) || 0);
    if (viewsPending[key]) return viewsPending[key];

    var p = shareMeta(conf).then(function (m) {
      var url = conf.endpoint + '/api/websites/' + m.websiteId + '/stats?' +
        viewsQuery(pathname, VIEW_DAYS, conf.timezone);
      return fetch(url, { headers: shareHeaders(m), credentials: 'omit' });
    })
      .then(function (r) { if (!r.ok) throw new Error('stats ' + r.status); return r.json(); })
      .then(function (json) {
        var n = Number(json && json.pageviews) || 0;
        cacheSet(key, n, TTL.views);
        return n;
      });
    viewsPending[key] = p;
    var clear = function () { delete viewsPending[key]; };
    p.then(clear, clear);
    return p;
  }

  function viewsLabel(n) {
    return '浏览 ' + fmtNumber(n) + ' 次';
  }

  /* ---------------- 数据获取 ---------------- */

  function load(conf, days, noCache) {
    var qs = rangeQuery(days, conf.timezone);

    return shareMeta(conf, noCache).then(function (meta) {
      var headers = shareHeaders(meta);
      function get(path, key) {
        return fetch(conf.endpoint + path, { headers: headers, credentials: 'omit' })
          .then(function (r) { return r.ok ? r.json() : null; })
          .then(function (json) { return [key, json]; })
          .catch(function () { return [key, null]; });
      }
      var base = '/api/websites/' + meta.websiteId;
      return Promise.all([
        get(base + '/stats?' + qs, 'stats'),
        get(base + '/pageviews?' + qs + '&unit=day', 'pageviews'),
        get(base + '/metrics?' + qs + '&type=path&limit=8', 'path'),
        get(base + '/metrics?' + qs + '&type=referrer&limit=8', 'referrer'),
        get(base + '/metrics?' + qs + '&type=country&limit=8', 'country'),
        get(base + '/metrics?' + qs + '&type=browser&limit=6', 'browser'),
        get(base + '/metrics?' + qs + '&type=device&limit=4', 'device'),
        get(base + '/metrics?' + qs + '&type=event&limit=8', 'event'),
        get(base + '/active', 'active'),
      ]);
    })
      .then(function (pairs) {
        var data = {};
        pairs.forEach(function (p) { data[p[0]] = p[1]; });
        if (!data.stats) throw new Error('统计数据不可用');
        return data;
      });
  }

  /* ---------------- 文章页「本文浏览量」：DOM 部分 ---------------- */

  function appendViews(container, n, extraClass) {
    if (container.querySelector('.post-views')) return;
    var el = document.createElement('span');
    el.className = 'post-views' + (extraClass ? ' ' + extraClass : '');
    el.textContent = viewsLabel(n);
    container.appendChild(document.createTextNode('\u00a0·\u00a0'));
    container.appendChild(el);
  }

  function injectViews(metaEl, n) {
    appendViews(metaEl, n);
  }

  /* 只在文章页生效：PaperMod 的列表页/归档页也有 .post-meta（在 article.post-entry 内），
     这里把选择器限定到 article.post-single 下的那一个，杜绝误伤列表摘要。 */
  function initPostViews() {
    var conf = statsConfig();
    var metaEl = document.querySelector('article.post-single .post-header .post-meta');
    if (!conf || !metaEl) return;
    if (metaEl.querySelector('.post-views') || metaEl.dataset.viewsPending) return;
    metaEl.dataset.viewsPending = '1';

    var done = function () { metaEl.dataset.viewsPending = ''; };

    fetchViews(conf, location.pathname)
      .then(function (n) {
        /* PJAX 可能已经换页，旧元素脱落后就不要再插 */
        if (metaEl.isConnected) injectViews(metaEl, n);
        done();
      })
      .catch(function () {
        /* 静默降级：取不到就不显示，绝不干扰阅读 */
        done();
      });
  }

  /* 博客列表页（/posts/ 以及沿用 post-entry 的标签、系列列表）：每个条目
     footer 补上该路径的累计浏览量。路径从条目自己的 .entry-link 解析，
     与文章页的 location.pathname 同一口径，两处看到的是同一个数。
     取不到就什么都不加：不占位、不显示错误，绝不干扰浏览。 */
  function listEntryPath(article) {
    var link = article.querySelector('a.entry-link[href]');
    if (!link) return '';
    try {
      var u = new URL(link.getAttribute('href'), location.href);
      if (u.origin !== location.origin) return '';
      return u.pathname;
    } catch (err) {
      return '';
    }
  }

  function initListViews() {
    var conf = statsConfig();
    if (!conf) return;
    var entries = document.querySelectorAll('article.post-entry');
    for (var i = 0; i < entries.length; i++) {
      (function (article) {
        var footer = article.querySelector('.entry-footer');
        if (!footer) return;
        if (footer.querySelector('.post-views') || footer.dataset.viewsPending) return;
        var path = listEntryPath(article);
        if (!path) return;
        footer.dataset.viewsPending = '1';
        var done = function () { footer.dataset.viewsPending = ''; };
        fetchViews(conf, path)
          .then(function (n) {
            if (footer.isConnected) appendViews(footer, n, 'post-views--list');
            done();
          })
          .catch(done);
      })(entries[i]);
    }
  }

  /* ---------------- 初始化 ---------------- */

  var busy = false;

  function init() {
    var root = document.getElementById('stats-root');
    if (!root || busy) return;
    var body = root.querySelector('#stats-body');
    if (!body) return;

    var conf = statsConfig();
    if (!conf) return;

    var btns = root.querySelectorAll('.stats-range');

    /* 首次初始化时允许用 ?days=7|30|90 指定范围（可分享的深链）；
       之后用户点按钮切换时不再读 URL，否则会把刚点的按钮又改回去。 */
    if (!root.dataset.rangeInit) {
      root.dataset.rangeInit = '1';
      var want = Number(new URLSearchParams(location.search).get('days'));
      if (want && [7, 30, 90].indexOf(want) !== -1) {
        btns.forEach(function (b) {
          var on = Number(b.dataset.days) === want;
          b.classList.toggle('is-active', on);
          b.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
      }
    }

    /* 当前选中的时间范围（按钮上带 is-active） */
    var active = root.querySelector('.stats-range.is-active') || btns[0];
    var days = Number(active && active.dataset.days) || 30;
    positionRangeThumb(root, !root.dataset.thumbReady);
    root.dataset.thumbReady = '1';

    if (!root.__resizeBound) {
      root.__resizeBound = true;
      window.addEventListener('resize', function () {
        if (root.isConnected) positionRangeThumb(root, true);
      });
    }

    btns.forEach(function (btn) {
      if (btn.__statsBound) return;
      btn.__statsBound = true;
      btn.addEventListener('click', function () {
        btns.forEach(function (b) {
          var on = b === btn;
          b.classList.toggle('is-active', on);
          b.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
        positionRangeThumb(root, false);
        init();
      });
    });

    /* 缓存命中：直接原位滚动更新，零请求 */
    var cacheKey = 'stats:' + conf.slug + ':' + days;
    var cached = cacheGet(cacheKey);
    if (cached) {
      render(root, compose(cached));
      body.dataset.loaded = '1';
      return;
    }

    busy = true;
    body.setAttribute('aria-busy', 'true');
    if (body.dataset.loaded === '1' && body.querySelector('.stats-cards')) {
      /* 已有数据时不闪回骨架屏，保持原位，等数据回来直接滚数字 */
      body.classList.add('is-fetching');
    } else if (!body.querySelector('.stats-skeleton')) {
      body.innerHTML = skeletonHtml();
    }

    load(conf, days)
      .then(function (data) {
        cacheSet(cacheKey, data, TTL.stats);
        render(root, compose(data));
        body.dataset.loaded = '1';
      })
      .catch(function (err) {
        fail(root, '统计数据暂时取不到：' + (err && err.message ? err.message : '网络异常'), conf.shareUrl);
      })
      .then(function () { busy = false; });
  }

  window.__hnStatsInit = init;
  window.__hnStatsInitPostViews = initPostViews;
  window.__hnStatsInitListViews = initListViews;
  window.__hnStatsModel = {
    fmtDuration: fmtDuration, fmtNumber: fmtNumber, pct: pct, delta: delta,
    readable: readable, toRows: toRows, compose: compose,
    statsConfig: statsConfig, rangeQuery: rangeQuery, viewsQuery: viewsQuery,
    viewsLabel: viewsLabel, listEntryPath: listEntryPath,
    cacheGet: cacheGet, cacheSet: cacheSet,
  };

  function boot() {
    init();
    initPostViews();
    initListViews();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
  document.addEventListener('pjax:done', boot);
})();
