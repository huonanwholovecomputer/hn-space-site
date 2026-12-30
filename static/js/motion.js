/* ============================================================================
 * motion.js —— 动效层脚本（第一批）
 * ----------------------------------------------------------------------------
 * 两件事：
 *   1) 把「纯文本标题」按视觉行拆开，交给 CSS 做逐行遮罩上推；
 *   2) 文章页目录的滚动高亮（scrollspy）。
 * 样式与参数在 assets/css/extended/motion.css。
 *
 * 为什么不用 SplitText/SplitType：本批只需要「按行」，
 * 用 Range.getClientRects() 自己量一下即可，约 1KB，不引入依赖。
 *
 * 与 site.js 的分工和时序：
 *   · 本脚本在 site.js 之前加载（extend_head.html 里排在前面），
 *     所以拆分发生在 site.js 绑定滚动入场之前；
 *   · pjax:done 也是本脚本先注册、site.js 后注册，新页面同样是"先拆行、再入场"。
 *
 * 安全降级：
 *   · prefers-reduced-motion: reduce → 不拆行、不加任何隐藏态
 *     （目录高亮属功能性指示，保留）；
 *   · 无 IntersectionObserver → 同样不拆行；
 *   · 标题里含元素子节点（如草稿标记 <span class="entry-hint">）→ 跳过该元素，
 *     保持原样，只是没有逐行动效。
 * ========================================================================== */
(function () {
  'use strict';

  /* --------------------------------------------------------------------------
   * 精确三次贝塞尔缓动求值器（同 gre/bezier-easing 原理，牛顿迭代 + 二分兜底）
   * 作用：让 JS 驱动的动画（锚点滚动、数字过渡等）与 CSS 的 --home-ease-out /
   * --home-ease-in-out 使用完全同一条曲线，消除"CSS 一种手感、JS 另一种手感"。
   * ------------------------------------------------------------------------ */
  function createBezier(x1, y1, x2, y2) {
    if (x1 === y1 && x2 === y2) return function (t) { return t; };
    function calc(a, a1, a2) { return (((1 - 3 * a2 + 3 * a1) * a + (3 * a2 - 6 * a1)) * a + 3 * a1) * a; }
    function slope(a, a1, a2) { return 3 * (1 - 3 * a2 + 3 * a1) * a * a + 2 * (3 * a2 - 6 * a1) * a + 3 * a1; }
    function solveT(x) {
      var guess = x;
      for (var i = 0; i < 4; i++) {
        var s = slope(guess, x1, x2);
        if (Math.abs(s) < 1e-6) break;
        guess -= (calc(guess, x1, x2) - x) / s;
      }
      if (guess >= 0 && guess <= 1 && Math.abs(calc(guess, x1, x2) - x) < 1e-4) return guess;
      var lo = 0, hi = 1, mid = x;
      for (var j = 0; j < 10; j++) {
        var cur = calc(mid, x1, x2);
        if (Math.abs(cur - x) < 1e-5) break;
        if (cur < x) lo = mid; else hi = mid;
        mid = (lo + hi) * 0.5;
      }
      return mid;
    }
    return function (x) {
      if (x <= 0) return 0;
      if (x >= 1) return 1;
      return calc(solveT(x), y1, y2);
    };
  }

  var easeOutSite = createBezier(0.23, 1, 0.32, 1);       /* 同 CSS --home-ease-out */
  var easeInOutSite = createBezier(0.77, 0, 0.175, 1);    /* 同 CSS --home-ease-in-out */
  window.__hnBezier = {
    create: createBezier,
    easeOut: easeOutSite,
    easeInOut: easeInOutSite
  };

  /* 目前只对首页章节标题与文章页 H1 启用。要扩大范围时加选择器即可，
     但必须是「纯文本」或只含可忽略子元素（见 directTextNode 的判定）。 */
  var HOSTS = '[data-reveal].section-title, .post-title';

  /* 目录高亮的判定线：距视口顶部 100px（页头 44px + 顶部 10px，锚点偏移 84px） */
  var TOC_LINE = 100;

  var LINE_STAGGER = 60; /* 行间错峰（ms），与 motion.css 的 --line-i 计算一致 */

  /* site.js 的 revealEl() 用「同级第几个 × 70ms」做错峰，这里沿用同一节奏，
     好让标题的行遮罩与小标题/按钮的入场顺序自然接上。
     若 site.js 改了那个 70，这里也要跟着改。 */
  var SIBLING_STAGGER = 70;
  var SIBLING_MAX = 5;

  var io = null;
  var resizeTimer = null;

  function reduceMotion() {
    return (
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  }

  /* 该元素是否值得拆：必须是元素子节点为空的纯文本（允许空白文本节点） */
  function directTextNode(el) {
    var text = null;
    var kids = el.childNodes;
    for (var i = 0; i < kids.length; i++) {
      var n = kids[i];
      if (n.nodeType === 3) {
        if (n.nodeValue && n.nodeValue.trim() !== '') {
          if (text) return null; /* 多个非空文本节点：情况复杂，放弃 */
          text = n;
        }
      } else if (n.nodeType === 1) {
        return null; /* 含元素子节点（图标等）→ 跳过，宁可不动它 */
      }
    }
    return text;
  }

  /* 量出这个文本节点被浏览器排版成了几行，返回每行起止下标 */
  function measureLines(tn) {
    var text = tn.nodeValue;
    var len = text.length;
    if (!len) return [];

    var range = document.createRange();
    var bounds = [];
    var prevRects = 1; /* 从 1 开始：范围覆盖第一行时只有 1 个矩形 */

    for (var i = 1; i <= len; i++) {
      range.setStart(tn, 0);
      range.setEnd(tn, i);
      var rects = range.getClientRects().length;
      if (rects > prevRects) {
        bounds.push(i - 1); /* 第 i-1 个字符起是新的一行 */
        prevRects = rects;
      }
    }

    var lines = [];
    var start = 0;
    for (var b = 0; b < bounds.length; b++) {
      lines.push([start, bounds[b]]);
      start = bounds[b];
    }
    lines.push([start, len]);
    return lines;
  }

  /* 拆行：成功返回 true。
     注意最后是包进一个 .mask-lines 块级容器再替换——宿主可能是 flex 容器
     （文章 H1 的 .entry-hint-parent），直接放多个块级行会被当成并排 flex item。 */
  function split(el) {
    if (el.classList.contains('mask-split')) return true;

    var tn = directTextNode(el);
    if (!tn) return false;

    var lines = measureLines(tn);
    if (!lines.length) return false;

    var text = tn.nodeValue;
    var wrap = document.createElement('span');
    wrap.className = 'mask-lines';
    var box;

    for (var i = 0; i < lines.length; i++) {
      var seg = text.slice(lines[i][0], lines[i][1]);
      if (seg === '') continue;
      box = document.createElement('span');
      box.className = 'mask-line';
      var inner = document.createElement('span');
      inner.className = 'mask-line-inner';
      inner.style.setProperty('--line-i', String(i));
      inner.textContent = seg;
      box.appendChild(inner);
      wrap.appendChild(box);
    }

    if (!wrap.childNodes.length) return false;

    /* 同级错峰：与 site.js 同一公式，写成内联变量交给 CSS 的 calc() 用 */
    var parent = el.parentElement;
    var index = parent
      ? Array.prototype.indexOf.call(parent.children, el)
      : 0;
    var delay = Math.min(Math.max(index, 0), SIBLING_MAX) * SIBLING_STAGGER;
    el.style.setProperty('--mask-delay', delay + 'ms');

    el.replaceChild(wrap, tn);
    el.classList.add('mask-split');
    return true;
  }

  /* 还原成纯文本（仅在尚未入场时需要，用于窗口尺寸变化后重新量行） */
  function unsplit(el) {
    var parts = el.querySelectorAll('.mask-line-inner');
    var text = '';
    for (var i = 0; i < parts.length; i++) text += parts[i].textContent;
    el.textContent = text;
    el.classList.remove('mask-split');
    el.style.removeProperty('--mask-delay');
  }

  /* --------------------------------------------------------------------------
   * 目录滚动高亮（scrollspy）
   * 判定口径：当前小节 = 「最后一个已越过 100px 判定线」的标题。
   * 触发方式：scroll 监听 + 100ms 节流，触发时全局重新判定。
   *   （一开始用的是 IntersectionObserver 窄带，但大跨度跳转——比如滚轮猛滑、
   *    点击目录锚点——会在同一帧内"进入又离开"窄带，浏览器只结算最终状态、
   *    不产生交集变化，回调就不触发，高亮会停在上一个小节。改成节流 scroll
   *    后不管怎么跳都按真实位置重算。）
   * ------------------------------------------------------------------------ */
  var tocCleanup = null;

  function initTocSpy() {
    if (tocCleanup) {
      tocCleanup();
      tocCleanup = null;
    }

    var nav = document.getElementById('TableOfContents');
    if (!nav) return;

    var links = nav.querySelectorAll('a[href^="#"]');
    if (!links.length) return;

    var byId = {};
    var i;
    for (i = 0; i < links.length; i++) {
      var href = links[i].getAttribute('href') || '';
      var id = href.charAt(0) === '#' ? decodeURIComponent(href.slice(1)) : '';
      if (id) byId[id] = links[i];
    }

    var heads = document.querySelectorAll(
      '.post-content h2[id], .post-content h3[id], .post-content h4[id],' +
        '.post-content h5[id], .post-content h6[id]'
    );
    if (!heads.length) return;

    var current = null;
    function setActive(link) {
      if (link === current) return;
      if (current) current.classList.remove('is-active');
      current = link;
      if (current) current.classList.add('is-active');
    }

    function pick() {
      var best = null;
      for (var k = 0; k < heads.length; k++) {
        if (heads[k].getBoundingClientRect().top <= TOC_LINE) best = heads[k];
      }
      setActive(best ? byId[best.id] || null : null);
    }

    /* 点击目录链接：立即高亮，不等下一次滚动判定 */
    function onClick() {
      setActive(this);
    }
    for (i = 0; i < links.length; i++) {
      links[i].addEventListener('click', onClick);
    }

    /* 节流 100ms 直接判定：刻意不挂 rAF——rAF 在后台标签页/省电模式/某些无头环境下
       可能不被调度，那样 ticking 会一直停在 true，高亮就卡在上一个小节不动了。
       判定本身只是读 ~20 个标题的 rect、不写 DOM，10 次/秒的开销可以接受。 */
    var lastRun = 0;
    function onScroll() {
      var now = Date.now();
      if (now - lastRun < 100) return;
      lastRun = now;
      pick();
    }
    window.addEventListener('scroll', onScroll, { passive: true });

    pick();

    tocCleanup = function () {
      window.removeEventListener('scroll', onScroll);
      for (var k = 0; k < links.length; k++) {
        links[k].removeEventListener('click', onClick);
      }
      if (current) current.classList.remove('is-active');
      current = null;
    };
  }

  /* --------------------------------------------------------------------------
   * 首页章节轴（右侧位置指示）——《动效升级方案》对应审计 B4 的"把位置感分给整页"
   * 判定口径与 initTocSpy 完全一致：阈值线 + 100ms 节流 + 刻意不挂 rAF
   * （rAF 在后台标签页/省电模式/某些无头环境下可能不被调度，那样高亮会卡住不动）。
   * 只存在于首页；其它页面 querySelector 返回 null，直接不介入 —— 所以
   * init()/onResize() 里可以无条件调用它。
   * ------------------------------------------------------------------------ */
  /* 判定线：视口高度的 40%，**每次判定时实时算**（不要写死成固定像素）。
     原来写死 120px，缺陷是"段标题要几乎顶到视口最上面才切换"：段的 padding-top 是
     84px，段顶比标题还高 84px ⇒ 读者明明已经在看某一段的标题（实测它在视口约 1/3 处），
     轴还停在上一段、整整滞后一个段落（2026-10-12 用户的截图就是如此：画面主体已是
     「我在做什么」，轴高亮的却还是「事实」）。
     取"视口比例"而不是"顶部固定值"，是为了在高矮不同的窗口里保持同一套感知口径。 */
  var AXIS_LINE_RATIO = 0.4;
  var AXIS_OFFSET = 84;  /* 跳转落点让开导航，与文章页粘性目录的 top:84px 同口径 */
  var axisCleanup = null;

  function initAxis() {
    if (axisCleanup) {
      axisCleanup();
      axisCleanup = null;
    }

    var nav = document.querySelector('.home-axis');
    if (!nav) return;

    var links = nav.querySelectorAll('a[href^="#"]');
    if (!links.length) return;

    var targets = [];
    var i;
    for (i = 0; i < links.length; i++) {
      var href = links[i].getAttribute('href') || '';
      var id = href.charAt(0) === '#' ? decodeURIComponent(href.slice(1)) : '';
      var el = id ? document.getElementById(id) : null;
      if (el) targets.push({ link: links[i], el: el });
    }
    if (!targets.length) return;

    var current = null;
    function setActive(link) {
      if (link === current) return;
      if (current) {
        current.classList.remove('is-active');
        current.removeAttribute('aria-current');
      }
      current = link;
      if (current) {
        current.classList.add('is-active');
        current.setAttribute('aria-current', 'true');
      }
    }

    /* 当前段 = 最后一个"顶边已越过判定线"的段；首屏（还没到 #about）时没有当前段 */
    function pick() {
      var best = null;
      var line = (window.innerHeight || 0) * AXIS_LINE_RATIO;
      for (var k = 0; k < targets.length; k++) {
        if (targets[k].el.getBoundingClientRect().top <= line) best = targets[k].link;
      }
      /* 末尾兜底：滚到文档底部时强制激活最后一段。
         末段的顶边可能越不过判定线（视口越高越容易发生：视口 1200 时页底 #contact 的
         顶边在 606px、而线在 480px），不兜的话页面最底部会显示成上一段 —— 指示器就撒谎。
         所以这条按"是否已滚到文档末尾"判断，而不是依赖判定线（判定线会随视口高度变）。 */
      var doc = document.documentElement;
      if (doc && window.innerHeight + (window.pageYOffset || window.scrollY || 0) >= doc.scrollHeight - 2) {
        best = targets[targets.length - 1].link;
      }
      setActive(best);
    }

    function onClick(e) {
      var link = this;
      var el = null;
      for (var k = 0; k < targets.length; k++) {
        if (targets[k].link === link) el = targets[k].el;
      }
      if (!el) return;
      /* 交给站内统一入口（内部按 Lenis 是否存在分别处理，并带 force） */
      e.preventDefault();
      var y =
        el.getBoundingClientRect().top +
        (window.pageYOffset || window.scrollY || 0) -
        AXIS_OFFSET;
      setActive(link); /* 立即高亮，不等下一次滚动判定（与目录链接同一做法） */
      /* 与目录/回到顶部共用同一套平滑跳转（每帧重算落点，防高度漂移停偏） */
      if (typeof window.__hnAnchorScrollTo === 'function') window.__hnAnchorScrollTo(el, AXIS_OFFSET);
      else window.scrollTo(0, y);
    }
    for (i = 0; i < links.length; i++) {
      links[i].addEventListener('click', onClick);
    }

    var lastRun = 0;
    function onScroll() {
      var now = Date.now();
      if (now - lastRun < 100) return;
      lastRun = now;
      pick();
    }
    window.addEventListener('scroll', onScroll, { passive: true });

    pick();

    axisCleanup = function () {
      window.removeEventListener('scroll', onScroll);
      for (var k = 0; k < links.length; k++) {
        links[k].removeEventListener('click', onClick);
      }
      if (current) {
        current.classList.remove('is-active');
        current.removeAttribute('aria-current');
      }
      current = null;
    };
  }

  /* --------------------------------------------------------------------------
   * 数字滚动（count-up）——《动效升级方案》§4-8
   * 目标：首页 Highlights 的数值、/stats 的统计卡片数值。
   * 只处理「纯数字（可带前后缀与千分位）」的文本，其余原样跳过；
   * 进入视口触发一次即停（打 data-counted 标记），不来回重播；
   * 减少动态下不介入（文本本来就是终值）。
   * ------------------------------------------------------------------------ */
  var COUNT_MS = 700;
  var countIO = null;

  /* 把 "2" / "1,234" / "35 次" 拆成 前缀 + 数字 + 后缀；拆不动返回 null */
  function parseCount(text) {
    var m = /^(\D*)(\d[\d,]*)(\D*)$/.exec(text);
    if (!m) return null;
    var raw = m[2];
    var num = parseInt(raw.replace(/,/g, ''), 10);
    if (!isFinite(num)) return null;
    return { pre: m[1], num: num, post: m[3], grouped: raw.indexOf(',') >= 0 };
  }

  function runCount(el) {
    var info = parseCount(el.textContent.trim());
    if (!info || info.num <= 0) return;

    var target = info.num;
    var fmt = function (v) {
      return info.grouped ? v.toLocaleString('en-US') : String(v);
    };
    var finalText = info.pre + fmt(target) + info.post;
    var t0 = 0;
    var settled = false;
    var guard;

    var settle = function () {
      if (settled) return;
      settled = true;
      el.textContent = finalText; /* 收尾写精确值，不用插值结果 */
      window.clearTimeout(guard);
    };

    var frame = function (t) {
      if (settled) return;
      if (!t0) {
        t0 = t;
        /* 起跳的 0 放在「第一帧真跑起来」时才写：万一 rAF 没被调度
           （后台标签页、省电模式等），卡片上留下的仍是真实数值，
           而不是一个会骗人的 0 —— 这是数据正确性问题，不只是观感问题。 */
        el.textContent = info.pre + fmt(0) + info.post;
      }
      var k = Math.min(1, (t - t0) / COUNT_MS);
      if (k < 1) {
        var e = easeOutSite(k); /* 与 CSS --home-ease-out 同源的贝塞尔曲线 */
        el.textContent = info.pre + fmt(Math.round(target * e)) + info.post;
        window.requestAnimationFrame(frame);
      } else {
        settle();
      }
    };

    /* 兜底：即使 rAF 中途不再被调度，也保证最终落到精确值 */
    guard = window.setTimeout(settle, COUNT_MS + 400);
    window.requestAnimationFrame(frame);
  }

  function initCountUp() {
    if (!('IntersectionObserver' in window)) return;
    var els = document.querySelectorAll('.highlight-value, .stats-card-value');
    if (!els.length) return;

    if (countIO) countIO.disconnect();
    countIO = new IntersectionObserver(
      function (entries) {
        for (var i = 0; i < entries.length; i++) {
          if (!entries[i].isIntersecting) continue;
          var el = entries[i].target;
          countIO.unobserve(el);
          runCount(el);
        }
      },
      { threshold: 0.2 }
    );

    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (el.getAttribute('data-counted') === '1') continue;
      if (!parseCount(el.textContent.trim())) continue; /* 非数字：保持原样 */
      el.setAttribute('data-counted', '1');
      countIO.observe(el);
    }
  }

  /* 供 stats.js 在异步渲染完卡片后调用（与 __siteInitReveal/__siteInitTilt 同一套约定） */
  window.__motionCountUp = function () {
    if (reduceMotion()) return;
    initCountUp();
  };

  /* --------------------------------------------------------------------------
   * 平滑滚动（Lenis）——《动效升级方案》§6.4
   * Lenis 驱动的是**真实滚动位置**（不是 transform 假滚动），所以
   * position: sticky、animation-timeline: scroll()/view()、IntersectionObserver
   * 全部照常工作；触屏不接管（本版已移除 smoothTouch，syncTouch 默认关）。
   * 减少动态 / 没加载到 lenis.min.js / 初始化失败 → 一律退回浏览器原生滚动。
   * ------------------------------------------------------------------------ */
  function initSmoothScroll() {
    if (reduceMotion()) return;
    /* 动态效果面板里的「平滑滚动」开关（2026-10-27 用户要求纳入特效管理）：
       关着就**根本不建** Lenis —— 滚轮直接归浏览器，连一次实例创建都不做。
       运行时切换走文件末尾的 applySmoothPref()。 */
    if (window.__hnFx && !window.__hnFx.enabled('smooth')) return;
    if (typeof window.Lenis !== 'function') return;
    if (window.__hnLenis) return;
    /* 搜索页不持有 Lenis（见文件末尾 syncSmoothScroll 的说明）：
       实测"访问过搜索页之后"平滑滚动会失效，根因已查明并修在源头——
       搜索包里的 Fuse UMD 在 classic script 顶层声明 `var e,t; e=this`，
       会把 window.e 覆盖成 window 对象、window.t 覆盖成 Fuse 工厂函数；而 Lenis 的
       顶层 `var e`/`function t` 正是它运行时才去全局作用域取的名字（`animate = new e`），
       于是 `new Lenis()` 抛 "e is not a constructor"（原代码静默吞掉）。
       现在 lenis.min.js 与 Fuse 包都各自关进了函数作用域（见两个文件里的说明），
       这个「搜索页拆掉 Lenis」的处置仍然保留：一是它让搜索页固定走原生滚动
       （输入框聚焦时不会有缓动抢焦点），二是万一以后又有别的脚本写坏全局名字，
       这里也不会被波及。 */
    if (isSearchPage()) return;

    try {
      window.__hnLenis = new window.Lenis({
        /* lerp 越小越跟手、越大越滑；0.1 是接近原生手感的保守值
           （参考站多在 0.06~0.1） */
        lerp: 0.1,
        wheelMultiplier: 1,
        smoothWheel: true,
        autoRaf: true,
        /* anchors 保持关闭：目录锚点由 math-image.js 统一负责
           （那里要减掉 92px 导航偏移，而且刻意用"即时跳转"来躲开
             懒加载图片导致的高度漂移），两套都开会互相抢。 */
        anchors: false
      });
    } catch (err) {
      window.__hnLenis = null;
      /* 这里**绝不能静默**（曾经是空的 catch，代价见下）：
         Lenis 的实例字段初始化是在**运行时**从全局作用域取名的（`animate = new e`），
         所以页面上任何脚本往 window 上写了同名的 `e`/`t`，`new Lenis()` 就会抛
         "e is not a constructor"；而滚动会悄悄退回浏览器原生滚动 ——
         用户看到的就是「访问过搜索页之后平滑滚动失效、控制台却没有任何输出」。
         实测元凶：搜索包（Fuse 的 UMD）顶层 `var e,t; e=this`，PJAX 进 /search/ 时
         把 window.e 覆盖成了 window 对象。两头都已在源头加了作用域隔离
         （static/js/lenis.min.js 的 IIFE、assets/js/fuse.basic.min.js 的包装），
         这里再把它喊出来，保证同类问题以后不会再无声无息地过去。 */
      window.__hnLenisInitError = (err && err.message) || String(err);
      if ((window.__hnLenisInitLogged || 0) < 3) {
        window.__hnLenisInitLogged = (window.__hnLenisInitLogged || 0) + 1;
        try {
          console.error('[hn] Lenis 初始化失败，本页改用浏览器原生滚动（能滚，但没有缓动）：',
            err,
            '\n常见原因：某段脚本往 window 上写了与 Lenis 内部同名的全局变量（历史元凶：'
              + '搜索包 Fuse UMD 的顶层 `var e,t`）。',
            '\n调用栈：', (err && err.stack) || '');
        } catch (eLog) { /* 警告本身失败不影响滚动 */ }
      }
    }

    /* ------------------------------------------------------------------------
       防御一：把非法的滚动目标挡在 Lenis 之外。
       Lenis 的 scrollTo 对 target **不做类型校验**：`{immediate:true}` 分支里直接
       `this.targetScroll = target`。一旦被传进非数字（实测过一次：一个全局函数被
       塞了进来，因为早期版本 __hnScrollTo 是原样透传 y 的），它就固定在那里，
       此后每个滚轮事件都会走 `this.targetScroll + delta` —— 字符串拼接后再送进
       document.querySelector 抛 SyntaxError，**滚动彻底失效、页面卡在顶部且不自愈**。
       这里统一归一化，并留一条带调用栈的警告：下次真有人传错，控制台直接指出是谁。

       为什么字符串要放行：字符串是 Lenis 的合法用法（选择器），而且它走的是
       querySelector 分支——非法选择器会在**赋值之前**就抛错，不会污染内部状态。 */
    var rawScrollTo = window.__hnLenis && window.__hnLenis.scrollTo;
    if (typeof rawScrollTo === 'function') {
      var boundScrollTo = rawScrollTo.bind(window.__hnLenis);
      var badTargetLogged = 0;
      window.__hnLenis.scrollTo = function (target, opts) {
        var why = '';
        if (typeof target !== 'number') {
          if (typeof target === 'string') {
            /* 字符串是 Lenis 的合法用法，但**必须是能解析的选择器**：
               一旦内部值被写坏，滚轮路径会算出 `targetScroll + delta` 这种
               垃圾字符串，Lenis 拿去 document.querySelector 会抛 SyntaxError
               ——每个滚轮事件都抛，肉眼就是"卡住不动"。所以这里先试解析。 */
            try {
              document.querySelector(target);
            } catch (errSel) {
              why = '字符串不是合法选择器';
            }
          } else if (!(target instanceof Element)) {
            why = '既不是数字也不是元素';
          }
        }
        if (why) {
          if (badTargetLogged < 3) {
            badTargetLogged++;
            try {
              console.warn('[hn] Lenis.scrollTo 收到非法滚动目标（' + why + '），本次滚动已丢弃：',
                target, '\n调用栈：', new Error().stack);
            } catch (errWarn) { /* 警告本身失败不影响滚动 */ }
          }
          /* 关键：**不能**把它当成 0 —— 那会让每次滚轮都"跳回顶部"，
             正是用户看到的"卡在顶部"。
             也不能只是"丢弃这一次"：丢弃意味着这一下滚轮滚不动，注入者若持续
             写入，用户看到的就是"滚轮没反应"（另一种卡住）。
             所以在滚轮路径上发现坏目标，直接判定 Lenis 已被污染、立即退回浏览器
             原生滚动：之后滚轮完全由浏览器接管，滚动一定正常，只是少了缓动。
             这是"保证可用"优先于"保住平滑"的取舍。 */
          window.__hnLenisAnomalies = (window.__hnLenisAnomalies || 0) + 1;
          if (window.__hnLenis) {
            degradeToNativeScroll(window.__hnLenis, window.__hnLenisAnomalies);
          }
          return undefined;
        }
        return boundScrollTo(target, opts);
      };
    }

    /* ------------------------------------------------------------------------
       防御二：自愈 + 溯源 + 兜底。

       背景（线上实测）：某些环境里的外部脚本会**直接往 Lenis 内部字段里写非数字**
       ——不是调用 scrollTo，所以防御一拦不到。而 Lenis 每次 resize/raf 都会
       `targetScroll = actualScroll`，坏值因此不断回来；每个滚轮事件又在
       `targetScroll + delta` 上做字符串拼接、送进 querySelector 抛错
       → 滚动失效、页面卡在顶部。用户侧实测同一页面连报 69 次。

       三层处理：
         ① 捕获阶段拦 wheel，发现异常先按真实位置复位（"下一次滚轮就恢复"）；
         ② 首次异常时打印现场（各字段类型 + 原生滚动属性是否被外部覆写），并给
            targetScroll/animatedScroll 装访问器，**把写入者的调用栈打出来**
            —— 这是唯一能把"谁写坏的"钉死的办法；
         ③ 异常反复出现（≥3 次）说明有东西在持续破坏它：destroy Lenis 退回原生
            滚动，并摘掉它加在 <html> 上的类（否则 .lenis-stopped 的
            overflow:hidden 会把页面锁死）。宁可少一层平滑，也不能让页面卡住。 */
    function describeLenisState(lenis) {
      var info = {};
      ['targetScroll', 'animatedScroll', 'actualScroll', 'scroll', 'velocity'].forEach(function (k) {
        var v = lenis[k];
        info[k] = (typeof v === 'number') ? v : (typeof v + ' → ' + String(v).slice(0, 80).replace(/\s+/g, ' '));
      });
      /* 原生滚动属性被外部脚本覆写的迹象：正常时 scrollY/scrollTo 都不在 window 自身上 */
      try {
        info['window 自有 scrollY'] = Object.prototype.hasOwnProperty.call(window, 'scrollY');
        info['window 自有 scrollTo'] = Object.prototype.hasOwnProperty.call(window, 'scrollTo');
        info['typeof documentElement.scrollTop'] = typeof document.documentElement.scrollTop;
        info['typeof window.scrollY'] = typeof window.scrollY;
      } catch (eDesc) { /* 忽略 */ }
      return info;
    }

    /* 把写入者钉死：装在字段上的访问器会把"写非数字"的调用栈打出来。
       只打前 3 次——目的是点名，不是刷屏（外部脚本可能每帧都写）。 */
    function trapLenisWrites(lenis) {
      if (window.__hnLenisTrapped) return;
      window.__hnLenisTrapped = true;
      var logged = 0;
      ['targetScroll', 'animatedScroll'].forEach(function (key) {
        var desc = Object.getOwnPropertyDescriptor(lenis, key);
        if (!desc || !desc.configurable) return;
        var value = lenis[key];
        Object.defineProperty(lenis, key, {
          configurable: true,
          get: function () { return value; },
          set: function (v) {
            if (typeof v !== 'number' && logged < 3) {
              logged++;
              try {
                /* 把"这是不是那个全局函数"和"同一刻其它字段长什么样"一起打出来——
                   下一次复现就能直接定案，不用再猜。 */
                var isGlobalFuse = (typeof window.Fuse === 'function' && v === window.Fuse);
                var peer = {};
                ['targetScroll', 'animatedScroll', 'actualScroll', 'scroll'].forEach(function (k) {
                  try {
                    var pv = lenis[k];
                    peer[k] = (typeof pv === 'number') ? pv : (typeof pv);
                  } catch (ePeer) { peer[k] = '（读取失败）'; }
                });
                /* peer 用 JSON 序列化：对象在控制台里是折叠的，用户复制日志时只剩一个
                   "Object"，等于没打。 */
                console.warn('[hn] 有人往 Lenis.' + key + ' 写入非数字：', v,
                  '\n是否就是 window.Fuse：', isGlobalFuse,
                  '\n同一刻各字段类型：', JSON.stringify(peer),
                  '\n写入栈：', new Error().stack,
                  logged === 3 ? '\n（同类写入后续不再打印）' : '');
              } catch (eTrap) { /* 忽略 */ }
            }
            /* 写入层兜底：Lenis 的全部内部运算都建立在"这些字段是数字"之上。
               既然坏值必然经过这里，那就在这里把它换成一个合法数字（当前真实滚动
               位置），而不是让它落进去——这样无论上游是谁、从哪条路写进来，
               `targetScroll + delta` 都不可能再变成字符串，
               滚轮也就不会抛 SyntaxError、不会跳回顶部。 */
            if (typeof v !== 'number') {
              var fallbackY = (typeof lenis.actualScroll === 'number') ? lenis.actualScroll
                : (window.scrollY || document.documentElement.scrollTop || 0);
              v = fallbackY;
            }
            value = v;
          }
        });
      });
    }

    /* 兜底：退回浏览器原生滚动（先摘掉 Lenis 加在 <html> 上的类，避免锁死页面） */
    function degradeToNativeScroll(lenis, count) {
      if (window.__hnLenisDegraded) return;
      window.__hnLenisDegraded = true;

      /* ★ 必须掐断这个实例的滚轮入口，否则"降级"是假的：
         Lenis 的滚轮处理器在内部先做 e.preventDefault()，再交给 emitter 派发。
         只要它还在监听 wheel，浏览器就永远拿不到原生滚动 ——
         表现正是用户实测的"触控能滑（触控不归 Lenis 管）、滚轮彻底卡死"。
         destroy() 不保证摘掉这个监听（实测其残骸仍在派发，字段已被清成 null），
         所以这里把 emitter 的 emit 直接改成空函数：onWheel 派发不到 onVirtualScroll，
         preventDefault 也就不会发生，原生滚动立刻恢复。
         （不必也无法替换已注册的监听函数本身，掐掉派发即可。） */
      try { if (lenis.emitter) lenis.emitter.emit = function () {}; } catch (eEmit) { /* 忽略 */ }
      try { lenis.onVirtualScroll = function () {}; } catch (eOn) { /* 忽略 */ }
      try { if (typeof lenis.destroy === 'function') lenis.destroy(); } catch (eDestroy) { /* 忽略 */ }
      window.__hnLenis = null;
      var cl = document.documentElement.classList;
      ['lenis', 'lenis-smooth', 'lenis-stopped', 'lenis-scrolling'].forEach(function (c) { cl.remove(c); });
      try {
        console.warn('[hn] Lenis 内部状态被写坏（已 ' + count +
          ' 次），已退回浏览器原生滚动并掐断其滚轮接管——功能不受影响，只是少了平滑缓动。');
      } catch (eWarn) { /* 忽略 */ }
    }


    if (!window.__hnLenisSelfHeal) {
      window.__hnLenisSelfHeal = true;
      var anomalies = 0;
      window.addEventListener('wheel', function () {
        var lenis = window.__hnLenis;
        if (!lenis) return;
        if (typeof lenis.targetScroll === 'number' && typeof lenis.animatedScroll === 'number') return;
        anomalies++;
        /* 先取证（此时字段还是坏的），再复位——顺序反了就只能看到修好的值 */
        var snapshot = anomalies === 1 ? describeLenisState(lenis) : null;
        var y = typeof lenis.actualScroll === 'number'
          ? lenis.actualScroll
          : (window.scrollY || document.documentElement.scrollTop || 0);
        lenis.targetScroll = lenis.animatedScroll = y;
        if (anomalies === 1) {
          try {
            console.warn('[hn] Lenis 内部滚动值被写坏，已复位到', y, '——现场（复位前）：', snapshot);
          } catch (eLog) { /* 忽略 */ }
          trapLenisWrites(lenis);
        }
        /* 第一次异常就降级，不再等第 3 次：
           实测坏值是在**滚轮路径内部**写入的，而这里的捕获检查每轮最多只能记 1 次，
           于是"满 3 次才降级"意味着要连滚 3 次才可能触发 —— 用户在那之前就一直卡着。
           只要能出现这种写入，就说明这台机器上 Lenis 已经不可信：立刻退回原生滚动，
           把滚动交回浏览器。 */
        degradeToNativeScroll(lenis, anomalies);
      }, { capture: true, passive: true });
    }
  }

    /* ------------------------------------------------------------------------
       搜索页隔离（对应实测故障：访问过搜索页之后平滑滚动消失）

       根因（2026-09-30 定位并已修在源头）：搜索包 = 主题 vendored 的 Fuse UMD，
       它是 classic script，顶层 `var e,t; e=this` 会把 window.e 覆盖成 window 对象、
       window.t 覆盖成 Fuse 工厂函数。而 Lenis 的顶层 `var e`（Animate 类）与
       `function t`（clamp 工具）是**运行时**才从全局作用域取名的，于是：
         · window.e 被换 → `new Lenis()` 抛 "e is not a constructor"（静默退回原生滚动）；
         · window.t 被换 → clamp 调用返回 Fuse 类，targetScroll 变成非数字 → 滚轮卡死。
       两个包现在各自关进了函数作用域（static/js/lenis.min.js、assets/js/fuse.basic.min.js），
       所以搜索页其实已经不会污染任何东西了；这里保留"搜索页不持有 Lenis、离开时重建"，
       作为第二道防线（也固定让搜索页走原生滚动）。

       与 degradeToNativeScroll 的区别：那个是**永久**降级（一次性闸门，防再次被写坏）；
       这里是**可逆**拆除，仅用于搜索页的进出。
       ------------------------------------------------------------------------ */
    function isSearchPage() {
      return /\/search\/?$/.test(location.pathname);
    }

    function teardownLenis() {
      var lenis = window.__hnLenis;
      if (!lenis) return;
      try { if (lenis.emitter) lenis.emitter.emit = function () {}; } catch (eEmit) { /* 忽略 */ }
      try { lenis.onVirtualScroll = function () {}; } catch (eOn) { /* 忽略 */ }
      try { if (typeof lenis.destroy === 'function') lenis.destroy(); } catch (eDestroy) { /* 忽略 */ }
      window.__hnLenis = null;
      var cl = document.documentElement.classList;
      ['lenis', 'lenis-smooth', 'lenis-stopped', 'lenis-scrolling'].forEach(function (c) { cl.remove(c); });
    }

    /* 换页后把"当前页该不该有 Lenis"对齐；也供 pjax.js 在**进入搜索页之前**调用
       （必须早于搜索包的注入，否则注入那一刻它就有实例可写了）。 */
    function syncSmoothScroll() {
      if (window.__hnLenisDegraded) return;      /* 已永久降级：不再重建 */
      if (reduceMotion() || typeof window.Lenis !== 'function') return;
      if (isSearchPage()) {
        teardownLenis();
        return;
      }
      if (!window.__hnLenis) {
        initSmoothScroll();
        if (window.__hnLenis && typeof window.__hnLenisResize === 'function') {
          window.__hnLenisResize();              /* 新实例立即按当前文档量一次尺寸 */
        }
      }
    }

    window.__hnLenisTeardown = teardownLenis;
    window.__hnSyncSmoothScroll = syncSmoothScroll;
    document.addEventListener('pjax:done', syncSmoothScroll);

    /* ------------------------------------------------------------------------
     * 动态效果面板：平滑滚动引擎本身也是一个开关（2026-10-27 用户要求）
     * 为什么它值得单列：其它特效全关之后，页面上**唯一还在每帧跑的**就是它
     * （2026-10-25 实测 181 帧/秒，全是这条常驻 rAF），低配机想彻底安静下来，
     * 只关液态/拖尾是不够的。
     * 关 = teardownLenis()：掐断滚轮派发 + destroy + 摘掉 html 上的 lenis-* 类，
     *     滚动立刻交回浏览器（位置不变，因为 Lenis 驱动的本来就是真实滚动）。
     * 开 = 按当前页重建：搜索页与「减少动态」下依然不建（syncSmoothScroll 的职责），
     *     被外部脚本写坏过的实例也不再强开（__hnLenisDegraded 是永久闸门）。
     * 「全部关闭 / 全部开启」会以 key=null 通知一次，这里按全量状态重算即可。
     * ------------------------------------------------------------------------ */
    function applySmoothPref() {
      var on = !(window.__hnFx && !window.__hnFx.enabled('smooth'));
      if (!on) { teardownLenis(); return; }
      /* 重新开启时不需要复位位置：新实例的 targetScroll 取的就是当前实际滚动位置。 */
      syncSmoothScroll();
    }

    if (window.__hnFx && typeof window.__hnFx.onChange === 'function') {
      window.__hnFx.onChange(function (key) {
        if (key && key !== 'smooth') return;   /* 别的特效与滚动引擎无关 */
        applySmoothPref();
      });
    }


  /* 注意：搜索页隔离必须放在**模块级**，不能放进 initSmoothScroll() 内部——
     那个函数在搜索页会第一行就 return（这正是它的职责），放里面等于
     "只在非搜索页才有这套代码"，离开搜索页时就没人负责重建 Lenis 了
     （症状：访问过搜索页后平滑滚动永久消失，且控制台无任何输出）。
     同类的还有 __hnScrollTo / __hnLenisResize：都必须是模块级。 */  /* 统一的"跳到某个滚动位置"入口：有 Lenis 时交给它（同时同步它内部的目标值，
     否则它的下一帧会把位置拉回去），没有则退回原生 scrollTo。
     immediate=true 表示不做平滑动画（换页回页首、锚点跳转都用它）。
     force=true：即使 Lenis 处于 stopped/locked（极端情况下可能残留），也照跳不误。 */
  window.__hnScrollTo = function (y, immediate) {
    var lenis = window.__hnLenis;
    var target = Math.max(0, Math.round(y) || 0);
    if (lenis && typeof lenis.scrollTo === 'function') {
      lenis.scrollTo(target, { immediate: !!immediate, force: true });
      return;
    }
    window.scrollTo(0, target);
  };

  /* 内容高度变化后刷新 Lenis 的尺寸缓存。
     为什么必须有这个：Lenis 把文档高度缓存在 dimensions 里（limit = scrollHeight
     - innerHeight），只在 window resize 与它自己的 ResizeObserver 回调里更新，
     而且那个观察器带 250ms 防抖。PJAX 换页后这段窗口里 limit 仍是**旧页面**的值：
       · 从长页切到短页：跳转会被夹到旧的大 limit（落点不准）；
       · 从短页切到长页（/posts/ 1347px、搜索页等）：旧 limit 只有几百甚至 0，
         于是滚轮被夹在 0~旧limit 内 —— 表现为"页面上不去下不来、每次滑动都被
         弹回顶部、伴随闪烁"（Lenis 的 rAF 仍在逐帧写位置，浏览器又把它夹回真实范围）。
     实测：换页后 400ms 时 limit 仍是 4297，而新页面 html.scrollHeight 只有 1347。
     所以换页后必须主动 resize()（这也是 Lenis 官方对 SPA/PJAX 的明确要求）。 */
  window.__hnLenisResize = function () {
    var lenis = window.__hnLenis;
    if (lenis && typeof lenis.resize === 'function') lenis.resize();
  };

  /* --------------------------------------------------------------------------
   * 原生滚动接管：惯性还在跑的时候，键盘（翻页/首尾/方向键）与右侧滚动条
   * 必须**立刻**把滚动拿过去（用户 2026-10-16 报的问题原文：惯性过程中用键盘
   * 翻页键 / Home / End / 上下键 / 拖滚动条，界面在"惯性位置"和"新位置"之间
   * 来回闪现，最后还是被惯性滑动接管）。

   * 根因（static/js/lenis.min.js = Lenis 1.3.11 源码）：Lenis **只接管滚轮**
   *   （onVirtualScroll），键盘与滚动条完全不归它管；而它的 onNativeScroll 只在
   *       if (isScrolling === false || isScrolling === 'native') { 同步真实位置 }
   *   时才认"浏览器动了位置"。惯性期间 isScrolling === 'smooth'，于是浏览器把页面
   *   滚到哪，它下一帧 setScroll() 就写回自己的 animatedScroll —— 一个帧一步地
   *   互相盖（滚动事件里看得到 y 先是 0，紧接着又回到惯性值）。上游同款：
   *   lenis#107（动画期间原生滚动被阻止）、#168（拖滚动条位置来回跳）。

   * 处置：**不"接管键盘"**（那会跟输入框、焦点滚动、Home/End 的原生语义打架，
   *   还得自己算一屏多高），而是"谁动手就把惯性放下"：reset() 会 animate.stop()
   *   并把 animated/target 对齐到真实位置，之后这一帧起由浏览器说了算；用户再滚
   *   滚轮时 Lenis 从新位置接着跑（onNativeScroll 已经把位置同步过）。
   *   两条路互补：
   *     ① keydown —— 按下的那一刻就停，最干脆，也能覆盖"按了键但位置没变"的情况；
   *     ② scroll 位移检测 —— 覆盖没有键盘事件的一切外来滚动：拖滚动条、Tab 聚焦到
   *        屏幕外、find-in-page、别的脚本 scrollTo/scrollIntoView……
   *        拖 Chrome 右侧滚动条**不会**给页面派发任何鼠标事件（pointerdown 都收不到），
   *        所以只能这样检测。
   * ------------------------------------------------------------------------ */
  /* 有"滚动意图"的键。带 Ctrl/Cmd/Alt 的一律放行（那是快捷键，不是滚动）。 */
  var SCROLL_KEYS = ['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' '];

  /* 只把"超过这么多像素"的差当成外来滚动：Lenis 写进浏览器的值是小数（Windows
     125% 缩放下会有不到 1px 的取整），而方向键一步就约 40px，4px 足够分开两者。 */
  var FOREIGN_SCROLL_TOL = 4;

  function isEditableTarget(el) {
    if (!el || !el.tagName) return false;
    var tag = el.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    return !!el.isContentEditable;
  }

  /* 惯性/平滑动画期间把主动权交回浏览器；返回 true 表示确实放下了。
     三个 guard 缺一不可：
       · 只在 isScrolling === 'smooth' 时动手（空闲时 Lenis 自己就同步真实位置）；
       · isStopped / isLocked 时绝不动 —— reset() 内部会把 isLocked 置回 false，
         真动了就会把"故意锁住滚动"的浮层（图片灯箱就是 lenis.stop()）解锁。 */
  function yieldScrollToNative(why) {
    window.__hnAnchorAnim = 0;   /* 键盘意图优先：正在追锚点的那条循环也就此停下 */
    var lenis = window.__hnLenis;
    if (!lenis || typeof lenis.reset !== 'function') return false;
    if (lenis.isStopped || lenis.isLocked) return false;
    if (lenis.isScrolling !== 'smooth') return false;
    try { lenis.reset(); } catch (errReset) { return false; }
    /* 留个可观测的痕迹：控制台/无头验证里能一眼看出"是谁把滚动接过去的" */
    var st = window.__hnScrollTakeover || (window.__hnScrollTakeover = { count: 0, lastWhy: '', lastAt: 0 });
    st.count++;
    st.lastWhy = why;
    st.lastAt = Date.now();
    return true;
  }

  function installNativeScrollTakeover() {
    if (window.__hnScrollTakeoverInstalled) return;
    window.__hnScrollTakeoverInstalled = true;

    document.addEventListener('keydown', function (e) {
      if (e.defaultPrevented) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (SCROLL_KEYS.indexOf(e.key === 'Spacebar' ? ' ' : e.key) === -1) return;
      if (isEditableTarget(e.target)) return;   /* 输入框里的空格/方向键不是滚动 */
      yieldScrollToNative('key:' + e.key);
    });

    window.addEventListener('scroll', function () {
      var lenis = window.__hnLenis;
      if (!lenis || lenis.isStopped || lenis.isLocked) return;
      if (lenis.isScrolling !== 'smooth') return;   /* 空闲：Lenis 自己的 onNativeScroll 会同步 */
      var actual = lenis.actualScroll;
      var animated = lenis.animatedScroll;
      if (typeof actual !== 'number' || typeof animated !== 'number') return;
      if (Math.abs(actual - animated) <= FOREIGN_SCROLL_TOL) return;
      /* 位置对不上了，但有两种解释，必须分开：
         ① Lenis 缓存的 limit 是旧页面的（PJAX 之后靠 __hnLenisResize 校正）：
            浏览器把它的写入夹住了 —— 这不是外来输入，别误杀，交给 resize 那套；
         ② 真有人在滚（滚动条 / 焦点 / 别的脚本）。
         用**实时文档高度**当基准再判一次；顺带把引擎橡皮筋也排除掉
         （Safari 回弹时 scrollY 会越界，那不是输入）。 */
      var max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      if (actual < -1 || actual > max + 1) return;
      if (Math.abs(actual - Math.min(animated, max)) <= FOREIGN_SCROLL_TOL) return;
      yieldScrollToNative('scroll-drift');
    }, { passive: true });

    /* 用户一动手就放弃"追赶锚点目标"：滚轮/触摸/指针按下。
       用**捕获阶段**（先于 Lenis 自己的 wheel 处理）：这样 Lenis 随后拿到的
       targetScroll 已是"停下来的当前位置"，这一个滚轮刻度不会被丢掉——
       也就是"抓住就能停、停下就能接着滚"，而不是"滚轮被吃掉一下"。
       拖右侧滚动条不派发鼠标事件，那一路靠上面的漂移检测兜住。 */
    ['wheel', 'touchstart', 'pointerdown'].forEach(function (evt) {
      window.addEventListener(evt, function () {
        if (!window.__hnAnchorAnim) return;
        window.__hnAnchorAnim = 0;
        var l = window.__hnLenis;
        if (l && !l.isStopped && !l.isLocked && l.isScrolling === 'smooth' && typeof l.reset === 'function') {
          try { l.reset(); } catch (eCancel) { /* 忽略 */ }
        }
      }, { capture: true, passive: true });
    });
  }

  /* --------------------------------------------------------------------------
   * 锚点平滑跳转：目录 / 章节轴 / 回到顶部共用（2026-10-17 由"瞬移"改为平滑）

   * 为什么改：瞬移的观感是"位置突然换了"，长文里尤其丢方向感。而实测还发现
   *   同一次点击其实发生了**两件事**（这就是"瞬移之后又微微移动一下"的真相）：
   *     ① math-image.js 在捕获阶段 preventDefault + 即时跳转（偏移 92px）；
   *     ② 主题 themes/PaperMod/layouts/_partials/footer.html 又给每个 a[href^="#"]
   *        挂了 scrollIntoView({behavior:"smooth"})（scroll-margin-top: 84px），
   *        并顺手 pushState 一条历史记录。
   *   两者差 8px ⇒ 瞬移之后平滑补 8px；而且每点一次目录就多一条历史，
   *   浏览器后退要按很多次。现在统一由这里接管，② 由 stopPropagation 挡掉。

   * 历史上不敢用平滑的真实担心是"动画期间页面高度变化 ⇒ 停偏"（旧注释写的就是这个）。
   *   实测（19045px 长文，从顶部点中间章节，滚动途中 21 张懒加载图陆续加载）：
   *   标题的绝对 y 全程 0px 漂移 —— 因为正文图都有 width/height + --hn-wh，
   *   浏览器在加载前就把空间占住了。所以真正要防的不是"高度会变"，而是**别把目标算死**：
   *   这里每帧重算目标，高度真变了也跟着走（且 Lenis 从当前值重瞄，不跳）。
   * 另一半是老底子问题：Lenis 把文档高度缓存在 limit 里，PJAX 刚换页时可能还是旧值，
   *   于是落点被夹短（"移动距离错误"的老根源之一）⇒ 开始前先 resize() 刷一次。
   * ------------------------------------------------------------------------ */
  var ANCHOR_LERP = 0.14;    /* 追漂移时用的缓动（与滚轮同族，快一点） */
  var ANCHOR_MAX_MS = 1800;  /* 追赶模式的上限 */
  var anchorSeq = 0;

  var easeInOutCubic = easeInOutSite; /* 与 CSS --home-ease-in-out 同源的贝塞尔曲线 */

  /* el：目标元素；offset：落点距视口顶部的距离（用来让开悬浮导航） */
  window.__hnAnchorScrollTo = function (el, offset) {
    if (!el || typeof el.getBoundingClientRect !== 'function') return;
    var off = offset || 0;
    var at = function () { return Math.round(window.pageYOffset || window.scrollY || 0); };
    var targetY = function () {
      return Math.max(0, Math.round(el.getBoundingClientRect().top + at() - off));
    };

    var lenis = window.__hnLenis;
    /* 没有 Lenis（搜索页 / 减少动态 / 初始化失败）：这一跳交回浏览器（瞬时） */
    if (!lenis || reduceMotion() || typeof lenis.scrollTo !== 'function') {
      window.scrollTo(0, targetY());
      return;
    }
    if (lenis.isStopped || lenis.isLocked) return;   /* 浮层锁着滚动：别动 */

    /* 刷新尺寸缓存：PJAX 刚换页时 Lenis 手里的 limit 还是上一页的，不刷会把落点夹短
       （历史"移动距离错误"的老根源之一）。 */
    if (typeof lenis.resize === 'function') lenis.resize();

    var from = at();
    var y0 = targetY();
    /* 时长随距离走：短跳 400ms 别拖，长跳最多 900ms（再长就"翻页翻很久"了） */
    var durMs = Math.min(900, Math.max(400, 400 + Math.round(Math.abs(y0 - from) / 12)));
    var token = ++anchorSeq;
    window.__hnAnchorAnim = token;   /* 非 0 = 程序化锚点滚动在跑（让位判断用） */
    var t0 = performance.now();

    /* 默认走"固定时长 + 缓入缓出"的曲线：位移—时间关系是可控的，
       不像指数 lerp 那样第一帧就冲掉十几%（长距离跳转那样看着像瞬移）。
       后面若发现页面高度真的变了，再切成"每帧重瞄"（见下）。 */
    lenis.scrollTo(y0, { force: true, duration: durMs / 1000, easing: easeInOutCubic });

    var mode = 'ease';
    var lastY = y0;
    var stable = 0;

    (function loop() {
      if (window.__hnAnchorAnim !== token) return;   /* 被用户/别的代码接管了 */
      var elapsed = performance.now() - t0;
      var y = targetY();

      if (mode === 'ease') {
        /* 高度真漂了（比如上方懒加载图改变高度）才切"追"；4px 以内的漂移肉眼看不见，
           不值得为它打断曲线。切过去也是从**当前值**接着走，不会跳。 */
        if (Math.abs(y - y0) > 4) mode = 'chase';
        else if (elapsed > durMs + 250) { window.__hnAnchorAnim = 0; return; }
      }

      if (mode === 'chase') {
        lenis.scrollTo(y, { force: true, lerp: ANCHOR_LERP });
        if (Math.abs(y - lastY) <= 1) stable++; else stable = 0;
        lastY = y;
        var realMax = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
        var want = Math.min(y, realMax);   /* 目标在文档末尾之外时，以真正能到的位置为准 */
        if ((stable >= 6 && Math.abs(at() - want) <= 2) || elapsed > ANCHOR_MAX_MS) {
          window.__hnAnchorAnim = 0;
          return;
        }
      }
      window.requestAnimationFrame(loop);
    })();
  };

  /* --------------------------------------------------------------------------
   * 首页轻量开场——《动效升级方案》§4-13
   * 只在首页、每次会话一次、约 520ms、纯遮罩揭幕。
   * 遮罩本体**不在这里创建**（曾经是，那正是首帧闪烁的根因）：
   * 它是 extend_head.html 里由 head 同步脚本挂上的 html.hn-opener + body::before，
   * 首帧就已覆盖；这里只负责"什么时候揭幕"。
   * 本页脚本只执行一次；PJAX 换页不会再播（脚本不会重新执行）。
   * ------------------------------------------------------------------------ */
  function initOpener() {
    if (reduceMotion()) return;
    var open = window.__hnOpenerOpen;
    /* 非首页 / 本次会话已播过 / 减少动态 / 隐私模式：head 脚本没挂遮罩，
       这里也就无从揭幕（顺带说明：遮罩存在与否完全由 head 决定，本文件不参与创建） */
    if (typeof open !== 'function') return;

    /* 两帧后再揭幕：保证"遮罩已覆盖"的那一帧真的画过，揭幕动画才有起点。
       （标签页在后台时 rAF 不跑，由 head 里的 1.8s 兜底计时器负责揭开。） */
    window.requestAnimationFrame(function () {
      window.requestAnimationFrame(function () {
        open();
      });
    });
  }

  function init() {
    /* 目录高亮是功能性指示：减少动态下也保留（CSS 只去掉那条竖条的过渡） */
    initTocSpy();

    /* 章节轴同属功能性指示（"我在哪一段"），也放在 reduce 提前返回之前 */
    initAxis();

    /* 下面都是装饰性入场：减少动态 / 无 IntersectionObserver 时完全不介入 */
    if (reduceMotion() || !('IntersectionObserver' in window)) return;

    initCountUp();

    if (io) io.disconnect();
    io = new IntersectionObserver(
      function (entries) {
        for (var i = 0; i < entries.length; i++) {
          if (!entries[i].isIntersecting) continue;
          var el = entries[i].target;
          el.classList.add('mask-in');
          io.unobserve(el);
        }
      },
      /* 触发口径与 site.js 一致：进入视口即播（阈值 0） */
      { threshold: 0, rootMargin: '0px 0px -5% 0px' }
    );

    var hosts = document.querySelectorAll(HOSTS);
    for (var i = 0; i < hosts.length; i++) {
      var el = hosts[i];
      if (el.classList.contains('mask-in')) continue; /* 已入场：不再动 DOM */
      if (!el.classList.contains('mask-split') && !split(el)) continue;
      io.observe(el);
    }
  }

  /* 窗口尺寸变化：节奏重算（TOC 判定依赖当前视口）；
     标题只处理「还没入场」的——已入场的行已是终态，重新拆行反而会把它打回隐藏态。 */
  function onResize() {
    if (resizeTimer) window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(function () {
      initTocSpy();
      initAxis();
      if (reduceMotion() || !('IntersectionObserver' in window)) return;
      var hosts = document.querySelectorAll(HOSTS + '.mask-split:not(.mask-in)');
      for (var i = 0; i < hosts.length; i++) {
        unsplit(hosts[i]);
      }
      init();
    }, 200);
  }

  window.__motionInit = init;

  /* --------------------------------------------------------------------------
   * Liquid Glass 边缘折射滤镜（同 rdev/liquid-glass-react 透镜法线贴图原理）
   * 仅作用于滚动收缩后的悬浮灵动岛导航（.header.is-scrolled .header-nav）：
   *   · 用离屏 canvas 一次性生成胶囊边缘法线位移图（中心 100% 平坦中性，保证
   *     导航文字绝对清晰；仅胶囊外缘 ~22% 产生平滑凸透镜边缘微折射）；
   *   · 只在 Chromium 系浏览器启用 SVG backdrop-filter（Safari/Firefox 遇到
   *     backdrop-filter: url(#...) 会丢弃整条声明，必须隔离，让它们走多层高光毛玻璃）；
   *   · 完整接入 fx-prefs.js 的「液态玻璃」开关与系统 prefers-reduced-motion。
   * ------------------------------------------------------------------------ */
  var glassSvgBuilt = false;

  function supportsLiquidGlassBackdrop() {
    if (typeof window === 'undefined' || !window.CSS || typeof window.CSS.supports !== 'function') return false;
    if (!window.CSS.supports('backdrop-filter', 'blur(1px)')) return false;
    var ua = navigator.userAgent || '';
    /* 仅 Chromium 内核支持 backdrop-filter: url(#svg-filter) */
    return /Chrome|Chromium|Edg\//.test(ua) && !/Firefox/.test(ua);
  }

  function buildLiquidGlassFilter() {
    if (glassSvgBuilt || document.getElementById('hn-liquid-glass')) {
      glassSvgBuilt = true;
      return;
    }
    var w = 256;
    var h = 64;
    var canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    var ctx = canvas.getContext && canvas.getContext('2d');
    if (!ctx) return;

    var img = ctx.createImageData(w, h);
    var data = img.data;
    var rx = h * 0.5;          /* 胶囊两端半圆半径 */
    var bezel = h * 0.28;      /* 边缘折射带宽度（中心保持完全平坦） */

    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        /* 计算像素到胶囊内骨架线段的最短向量，得到距外轮廓的精确距离 */
        var cx = Math.max(rx, Math.min(w - rx, x + 0.5));
        var cy = h * 0.5;
        var dx = (x + 0.5) - cx;
        var dy = (y + 0.5) - cy;
        var distCenter = Math.sqrt(dx * dx + dy * dy);
        var distEdge = rx - distCenter;

        var r = 128;
        var g = 128;
        if (distEdge >= 0 && distEdge < bezel && distCenter > 0.001) {
          /* 边缘凸透镜折射梯度：越贴近外边缘折角越强，向内平滑归零 */
          var t = 1 - distEdge / bezel;
          var mag = t * t * (3 - 2 * t);
          var nx = (dx / distCenter) * mag;
          var ny = (dy / distCenter) * mag;
          r = Math.max(0, Math.min(255, Math.round(128 + nx * 120)));
          g = Math.max(0, Math.min(255, Math.round(128 + ny * 120)));
        }

        var idx = (y * w + x) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = 128;
        data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);

    var url = '';
    try { url = canvas.toDataURL('image/png'); } catch (err) { return; }

    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('aria-hidden', 'true');
    svg.style.cssText = 'position:fixed;width:0;height:0;pointer-events:none;overflow:hidden;';
    svg.innerHTML =
      '<defs>' +
        '<filter id="hn-liquid-glass" color-interpolation-filters="sRGB" x="0%" y="0%" width="100%" height="100%">' +
          '<feImage href="' + url + '" x="0" y="0" width="100%" height="100%" preserveAspectRatio="none" result="map"/>' +
          '<feDisplacementMap in="SourceGraphic" in2="map" scale="14" xChannelSelector="R" yChannelSelector="G"/>' +
        '</filter>' +
      '</defs>';
    if (document.body) {
      document.body.appendChild(svg);
      glassSvgBuilt = true;
    }
  }

  function syncLiquidGlass() {
    var fxOn = !window.__hnFx || window.__hnFx.enabled('glass');
    var enable = fxOn && !reduceMotion() && supportsLiquidGlassBackdrop();
    if (enable) {
      buildLiquidGlassFilter();
      document.documentElement.classList.add('has-liquid-glass');
    } else {
      document.documentElement.classList.remove('has-liquid-glass');
    }
  }

  if (window.__hnFx && typeof window.__hnFx.onChange === 'function') {
    window.__hnFx.onChange(function (key) {
      if (!key || key === 'glass') syncLiquidGlass();
    });
  }
  if (window.matchMedia) {
    var rmGlass = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (typeof rmGlass.addEventListener === 'function') {
      rmGlass.addEventListener('change', syncLiquidGlass);
    }
  }

  /* 首屏：DOM 已解析（defer 脚本在解析完成后按序执行） */
  initSmoothScroll(); /* 先起滚动引擎，再进场动画，避免首屏滚动手感不一致 */
  installNativeScrollTakeover(); /* 键盘/滚动条随时能从惯性手里把滚动接过去 */
  syncLiquidGlass();
  init();
  initOpener(); /* 必须在 init() 之后：遮罩要盖住已经就位的布局 */

  window.addEventListener('resize', onResize);
  window.addEventListener('orientationchange', onResize);

  /* PJAX 换页：本监听先于 site.js 的同名监听注册（脚本顺序），
     所以新页面永远是"先拆行 → 再入场" */
  document.addEventListener('pjax:done', function () {
    init();
  });
})();
