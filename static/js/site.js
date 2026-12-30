/* 共享的可见性判定（首页 data-reveal 与 about 行级入场共用）：
   - 'wait' ：元素进入视口的像素不足 → 保持隐藏，等滚动到触发线再播
   - 'show' ：元素进入视口 ≥ REVEAL_PX 像素（固定像素，与元素高度无关）→ 播放入场动画
   - 'force'：元素已滚过视口上方 → 直接显示，不再播动画，只保证不残留隐藏态 */
var REVEAL_PX = 20; /* 触发阈值：元素进入视口的像素数，可调 */

var revealClassify = function (rect, vh) {
  if (rect.top >= vh) {
    return 'wait';
  }
  if (rect.bottom <= 0 || rect.top < 0) {
    return 'force';
  }
  return (vh - rect.top) >= REVEAL_PX ? 'show' : 'wait';
};

/* 全站滚动入场动画：渐进增强，无 JS 或减少动态时直接显示 */
(function () {
  'use strict';
  document.documentElement.classList.add('js');

  /* 与 home.css 里 `html.js:not(.reveal-ready)` 的首帧预隐藏规则**必须一致**：
     改这里就要同步改那边，否则又会出现"先可见 → 被隐藏 → 再入场"的闪动。 */
  var selector = '[data-reveal], .post-entry, .searchResults li, .archive-entry, .page-header, .post-header';

  var guardTimer = null;

  /* 播放入场动画（带同级错峰延迟），动画结束后清理隐藏态 */
  var revealEl = function (el) {
    var siblings = el.parentElement.children;
    var index = Array.prototype.indexOf.call(siblings, el);
    var delay = Math.min(index, 5) * 70;
    el.style.animationDelay = delay + 'ms';
    el.classList.add('is-in');
    // 入场完成后移除 reveal 类与内联延迟：
    // 否则 .reveal-item 会覆盖卡片自身的 hover 过渡，transform 也被钉住，上浮效果永远不生效。
    // data-reveal 属性同时移除，让 html.js [data-reveal] 的隐藏不再匹配。
    window.setTimeout(function () {
      el.classList.remove('reveal-item', 'is-in');
      el.style.animationDelay = '';
      el.removeAttribute('data-reveal');
    }, delay + 750);
  };

  /* 直接显示（已滚过视口、无法再播动画）：清掉隐藏态 */
  var forceReveal = function (el) {
    el.classList.remove('reveal-item', 'is-in');
    el.style.animationDelay = '';
    el.removeAttribute('data-reveal');
  };

  function initReveal() {
    var els = Array.prototype.slice.call(document.querySelectorAll(selector));

    /* 打开首帧预隐藏的闸门（见 home.css 的 `html.js:not(.reveal-ready)` 规则）：
       从这里起隐藏态由 .reveal-item 接管。放在最前面是为了覆盖所有分支
       ——无匹配元素、减少动态、正常 IO。整个 initReveal 是同步执行的，
       闸门打开与 .reveal-item 打标之间不会插入一帧，所以不会出现"露一下"。
       放在 <html> 上，PJAX 换页后持续有效（换页是同任务内替换+打标，本来也无空窗）。 */
    document.documentElement.classList.add('reveal-ready');

    if (!els.length) {
      return;
    }

    var reduce =
      window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (reduce || !('IntersectionObserver' in window)) {
      els.forEach(revealEl);
      return;
    }

    var io = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          var el = entry.target;
          var rect = entry.boundingClientRect;
          var vh = window.innerHeight || document.documentElement.clientHeight;
          var action = revealClassify(rect, vh);
          if (entry.isIntersecting && action === 'show') {
            /* 足够可见：播放入场动画 */
            revealEl(el);
            io.unobserve(el);
          } else if (action === 'force') {
            /* 已滚过视口：直接显示，不留隐藏态 */
            forceReveal(el);
            io.unobserve(el);
          }
        });
      },
      /* 与 about 页一致的触发口径：进入视口 ≥ REVEAL_PX 像素才播放，
         与元素高度无关，避免在显示范围外提前播 */
      { threshold: [0, 0.01, 0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1] }
    );

    els.forEach(function (el) {
      el.classList.add('reveal-item');
      io.observe(el);
    });

    /* 兜底轮询：IO 只在交集状态变化时回调——若瞬间滚动跳过某些元素
       （从未进入视口就到了视口上方），IO 不会触发，这里兜底强制显示 */
    if (guardTimer) {
      window.clearInterval(guardTimer);
    }
    guardTimer = window.setInterval(function () {
      var anyPending = false;
      Array.prototype.forEach.call(document.querySelectorAll(selector), function (el) {
        var rect = el.getBoundingClientRect();
        var vh = window.innerHeight || document.documentElement.clientHeight;
        var action = revealClassify(rect, vh);
        if (action === 'show') {
          revealEl(el);
          io.unobserve(el);
        } else if (action === 'force') {
          forceReveal(el);
          io.unobserve(el);
        } else {
          anyPending = true;
        }
      });
      if (!anyPending) {
        window.clearInterval(guardTimer);
        guardTimer = null;
      }
    }, 1200);
  }

  initReveal();
  window.__siteInitReveal = initReveal;
})();

/* 卡片 3D 倾斜 + 手电筒光晕：带速率限制的平滑跟随，光斑为聚焦的圆形光束。
   实现要点：不依赖 pointerenter/pointerleave（旋转会改变视觉边界，
   边缘移动时反复触发命中判定导致震荡），改为全局指针位置 + 磁吸扩展区：
   - 鼠标位于「卡片 + 四周 MAGNET 像素」内 → 持续跟随倾斜（坐标钳制到卡片内）
   - 移出扩展区 → 平滑复位
   这样鼠标在卡片边缘来回滑动时角度稳定，无临界震荡。 */
(function () {
  'use strict';

  var CARD_SELECTOR =
    '.project-card, .project-featured, .post-entry, .searchResults li, ' +
    '.friend-card, .cert-paper__stack';

  /* 磁吸扩展区（像素）：卡片四周留出该范围，边缘滑动仍视为"在卡片上" */
  var MAGNET = 28;

  var cards = [];          // 已绑定状态对象的卡片
  var mouseX = -9999;
  var mouseY = -9999;
  var mouseReady = false;
  var globalBound = false;

  /* 特效开关（fx-prefs.js 的「卡片 3D 倾斜」/「卡片光效」）。
     两者要能**分开**关：只想要光斑不要旋转、或只想要旋转不要光斑，都是合理诉求。
     环境不允许（触屏 / 减少动态）时两个都为 false，走的是原来那条提前 return 的老路。 */
  var fxTilt = true;
  var fxGlow = true;

  function makeState(el) {
    /* --tilt-max 的语义：
       · 未声明（拿到空字符串）→ 默认 4deg
       · 显式声明 0（或负值）→ 不倾斜，只保留光晕/边框光效（统计页卡片用这个）
       · 其它数值 → 按该角度倾斜 */
    var tiltRaw = window.getComputedStyle(el).getPropertyValue('--tilt-max').trim();
    var maxTilt = tiltRaw === '' ? 4 : parseFloat(tiltRaw);
    if (!isFinite(maxTilt)) {
      maxTilt = 4;
    }

    var target = { rx: 0, ry: 0, gx: 50, gy: 50 };
    var current = { rx: 0, ry: 0, gx: 50, gy: 50 };
    /* 中间缓冲：倾斜用「两级级联指数平滑」做低通滤波（见 step）。
       相当于把运动曲线重新采样成更少的点再平滑描出，抹掉快速拂过时的突变。 */
    var smooth = { rx: 0, ry: 0 };
    var raf = null;
    var lastT = 0;

    /* 每 60fps 帧的平滑系数（越小越"慢"、越顺） */
    var SMOOTH_ALPHA = 0.16;

    /* 把"每帧系数"换算为按实际帧间隔 dt 的等效系数，保证不同刷新率手感一致 */
    function filt(a, dt) {
      return 1 - Math.pow(1 - a, dt / (1000 / 60));
    }

    function apply() {
      el.style.setProperty('--rx', current.rx.toFixed(2) + 'deg');
      el.style.setProperty('--ry', current.ry.toFixed(2) + 'deg');
      el.style.setProperty('--gx', current.gx.toFixed(1) + '%');
      el.style.setProperty('--gy', current.gy.toFixed(1) + '%');
    }

    /* 复位到中性：清掉内联样式，避免 PJAX 后光效停在旧位置（如十字中心） */
    function resetInline() {
      el.style.removeProperty('--rx');
      el.style.removeProperty('--ry');
      el.style.removeProperty('--gx');
      el.style.removeProperty('--gy');
      el.style.removeProperty('--gs');
      current.rx = current.ry = 0;
      smooth.rx = smooth.ry = 0;
    }

    /* 只复位**旋转**那一半（--gx/--gy/--gs 留着）：
       关掉「卡片 3D 倾斜」时仍然要保留光斑位置，否则光斑会掉回 CSS 默认的
       `at 50% 50%`（卡片正中）—— 2026-10-26 的 bug。 */
    function resetTilt() {
      el.style.removeProperty('--rx');
      el.style.removeProperty('--ry');
      current.rx = current.ry = 0;
      smooth.rx = smooth.ry = 0;
    }

    /* 光斑即时定位（不做插值）：快速划过/首次进入卡片时，
       光斑直接落在指针处，而不是从卡片中心（默认 50%）追过去。 */
    function setGlow(gx, gy) {
      current.gx = gx;
      current.gy = gy;
      el.style.setProperty('--gx', gx.toFixed(1) + '%');
      el.style.setProperty('--gy', gy.toFixed(1) + '%');
    }

    function step(now) {
      var dt = lastT ? Math.min(now - lastT, 64) : 1000 / 60;
      lastT = now;
      var k = filt(SMOOTH_ALPHA, dt);
      /* 两级级联低通：先平滑指针目标，再让输出跟随，运动曲线更顺、突变被抹去。
         光斑位置仍由 setGlow 直接写入，保持 1:1 跟随。 */
      smooth.rx += (target.rx - smooth.rx) * k;
      smooth.ry += (target.ry - smooth.ry) * k;
      current.rx += (smooth.rx - current.rx) * k;
      current.ry += (smooth.ry - current.ry) * k;
      apply();
      var settled =
        Math.abs(smooth.rx - target.rx) < 0.02 &&
        Math.abs(smooth.ry - target.ry) < 0.02 &&
        Math.abs(current.rx - smooth.rx) < 0.02 &&
        Math.abs(current.ry - smooth.ry) < 0.02;
      if (settled) {
        lastT = 0;
        raf = null;
      } else {
        raf = window.requestAnimationFrame(step);
      }
    }

    return {
      el: el,
      maxTilt: maxTilt,
      /* 声明里的原始角度：开关切换时靠它恢复，不用重算计算样式
         （此时 --tilt-max 读到的仍是原值，但重跑一次 getComputedStyle 没必要） */
      baseTilt: maxTilt,
      target: target,
      current: current,
      active: false,
      raf: null,
      apply: apply,
      resetInline: resetInline,
      resetTilt: resetTilt,
      setGlow: setGlow,
      /* 立即停掉平滑 rAF。必须给开关用：只清内联样式的话，正在跑的那一帧
         会在复位之后把 --rx 再写回 "0.00deg"（本次实测踩到过）。 */
      stop: function () {
        if (raf) {
          window.cancelAnimationFrame(raf);
          raf = null;
        }
        lastT = 0;
      },
      start: function () {
        if (!raf) {
          raf = window.requestAnimationFrame(step);
        }
      }
    };
  }

  /* 更新单个卡片：鼠标是否落在磁吸区内 */
  function updateCard(st) {
    var el = st.el;
    if (!el.isConnected) return;

    var rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    var insideCard =
      mouseX >= rect.left && mouseX <= rect.right &&
      mouseY >= rect.top && mouseY <= rect.bottom;
    var insideMagnet =
      mouseX >= rect.left - MAGNET &&
      mouseX <= rect.right + MAGNET &&
      mouseY >= rect.top - MAGNET &&
      mouseY <= rect.bottom + MAGNET;

    /* 指针是否真正落在卡片内（不含磁吸扩展区）：控制光晕/边框高亮的显隐。
       由 pointermove + scroll 重算，滚动时也即时刷新——不像 CSS :hover
       在滚轮滚动时可能不更新，导致光效卡在旧的卡片上。
       光效关掉时这里连类都不碰（也就不会触发任何光斑重绘）。 */
    if (fxGlow) {
      el.classList.toggle('is-pointed', insideCard);
    } else if (el.classList.contains('is-pointed')) {
      el.classList.remove('is-pointed');
    }

    /* 光斑位置：**和 3D 倾斜无关**，必须独立更新。
       2026-10-26 的 bug：这段原来被包在倾斜分支里，于是关掉「卡片 3D 倾斜」后
       --gx/--gy 再也不写，光斑掉回 CSS 默认的 `at 50% 50%` = 卡在卡片正中。 */
    if (fxGlow && insideMagnet) {
      /* 坐标钳制到卡片内，边缘处不再无限外推 */
      var gx = Math.min(Math.max(mouseX, rect.left), rect.right);
      var gy = Math.min(Math.max(mouseY, rect.top), rect.bottom);
      var nx = (gx - rect.left) / rect.width;
      var ny = (gy - rect.top) / rect.height;
      var size = Math.max(90, Math.min(rect.width, rect.height) * 0.72);
      el.style.setProperty('--gs', size.toFixed(0) + 'px');
      /* 光斑即时跟手（不做从中心出发的追踪） */
      st.setGlow(nx * 100, ny * 100);
    }

    /* 倾斜关掉时：光斑上面已经写完了，这里只把旋转复位、停掉那条 rAF。
       注意只清 --rx/--ry，不能 resetInline()——那会把刚写好的 --gx/--gy 一起清掉。 */
    if (!fxTilt) {
      if (st.active) {
        st.active = false;
        el.classList.remove('is-tilting');
        st.target.rx = 0;
        st.target.ry = 0;
        st.stop();
        st.resetTilt();
      }
      return;
    }

    if (insideMagnet) {
      /* 坐标钳制到卡片内，边缘处达到最大倾斜而非无限放大 */
      var cx = Math.min(Math.max(mouseX, rect.left), rect.right);
      var cy = Math.min(Math.max(mouseY, rect.top), rect.bottom);
      var x = (cx - rect.left) / rect.width;
      var y = (cy - rect.top) / rect.height;
      if (!st.active) {
        st.active = true;
        el.classList.add('is-tilting');
      }
      st.target.rx = (0.5 - y) * 2 * st.maxTilt;
      st.target.ry = (x - 0.5) * 2 * st.maxTilt;
      st.start();
    } else if (st.active) {
      st.active = false;
      el.classList.remove('is-tilting');
      st.target.rx = 0;
      st.target.ry = 0;
      st.start();
    }
  }

  /* 遍历所有卡片并更新光效（鼠标/滚动共用） */
  function updateAll() {
    for (var i = 0; i < cards.length; i++) {
      updateCard(cards[i]);
    }
  }

  function onGlobalMove(e) {
    mouseX = e.clientX;
    mouseY = e.clientY;
    mouseReady = true;
    /* 两项都关掉时不做任何遍历：这里的每次 updateAll 都是 N 次 getBoundingClientRect，
       在低配机上就是"页面已经卡了、指针还在不停触发它"。 */
    if (!fxTilt && !fxGlow) return;
    /* 滚动期间只记坐标、不写光效：radial-gradient 重绘 + 平滑滚动叠在一起最掉帧。
       停止滚动后由 restoreAfterScroll() 按这个最新坐标重新点亮一次。 */
    if (scrolling) return;
    updateAll();
  }

  /* --------------------------------------------------------------------------
     滚动期间关闭手电筒光效（性能优化）

     为什么：光斑是 radial-gradient，每次更新都要按 --gx/--gy 重算并重绘整层；
     平滑滚动本身每帧都在动，两者叠加就是滚动卡顿的主要来源。
     做法：
       · 滚动一开始就给 <html> 加 is-scrolling —— CSS 让光斑按
         transform-origin: var(--gx) var(--gy) 做 scale 缩小 + 淡出，走合成层，
         视觉上是"光斑从鼠标位置迅速缩小消失"；
       · 同时**完全停掉每帧的 updateAll()**（它会为每张卡片调
         getBoundingClientRect 并写内联样式，这才是滚动期间的主要开销）；
       · 滚动停止（140ms 无滚动）后移除类，并按最后的指针位置重新渲染一次，
         光斑就"重新从鼠标处点亮"，而不是停在滚动前的旧坐标。
     -------------------------------------------------------------------------- */
  var scrolling = false;
  var scrollIdleTimer = null;
  var SCROLL_IDLE_MS = 140;

  function markScrolling() {
    if (!scrolling) {
      scrolling = true;
      document.documentElement.classList.add('is-scrolling');
    }
    if (scrollIdleTimer) window.clearTimeout(scrollIdleTimer);
    scrollIdleTimer = window.setTimeout(function () {
      scrollIdleTimer = null;
      scrolling = false;
      document.documentElement.classList.remove('is-scrolling');
      /* 用最新指针位置重新点亮（mouseReady 为假时说明指针不在窗口内，不点亮） */
      if (mouseReady) updateAll();
    }, SCROLL_IDLE_MS);
  }

  /* 滚动时（滚轮/惯性/滚动条/跳转）只标记状态，停稳后再重算一次。
     注意：函数名必须与页头导航那个 onScroll 区分开——同一 IIFE 作用域里
     已有一个 `var onScroll`（页头收缩用），重名会让这里的声明被它覆盖，
     绑上去的就成了页头那个，is-scrolling 永远不会被加上。 */
  function onCardsScroll() {
    markScrolling();
  }

  function initTilt() {
    /* 环境不允许（触屏 / 系统减少动态）时两项都关掉——与改动前的提前 return 等价，
       区别只是"关"变成了状态，这样面板上的开关与真实行为始终一致。 */
    var envOK =
      !!window.matchMedia &&
      window.matchMedia('(hover: hover) and (pointer: fine)').matches &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var FX = window.__hnFx;
    fxTilt = envOK && (!FX || FX.enabled('tilt'));
    fxGlow = envOK && (!FX || FX.enabled('glow'));

    /* 复位：PJAX 换页后、以及面板上拨动开关后都走这里。
       顺手把每张卡的 maxTilt 按当前开关重设：倾斜关掉时角度为 0，
       仍留在 cards 里的卡片只做光效，不会再写 --rx/--ry。 */
    cards = cards.filter(function (st) { return st.el.isConnected; });
    cards.forEach(function (st) {
      st.active = false;
      st.stop();
      st.el.classList.remove('is-tilting');
      st.el.classList.remove('is-pointed');
      st.resetInline();
      st.maxTilt = fxTilt ? st.baseTilt : 0;
      st.target.rx = 0;
      st.target.ry = 0;
    });
    mouseX = -9999;
    mouseY = -9999;
    mouseReady = false;

    /* 两项都关：不必绑全局监听、也不必给页面插 .ds-glow-border（少 N 个 DOM 节点）。
       已经绑过的监听保留（globalBound 之后不再重绑），但 onGlobalMove 会立刻返回。 */
    if (!fxTilt && !fxGlow) return;

    /* 全局 pointermove + scroll 只绑定一次（PJAX 后复用） */
    if (!globalBound) {
      globalBound = true;
      window.addEventListener('pointermove', onGlobalMove, { passive: true });
      /* capture：捕获任意滚动容器（window / 内部滚动区）的滚动 */
      window.addEventListener('scroll', onCardsScroll, { passive: true, capture: true });
      /* 指针移出窗口：清掉光效态（is-pointed 由 JS 控制，不会像 :hover 自动消失） */
      document.documentElement.addEventListener('mouseleave', function () {
        mouseReady = false;
        for (var i = 0; i < cards.length; i++) {
          cards[i].el.classList.remove('is-pointed');
        }
      });
    }

    /* 扫描新卡片（已绑定的跳过） */
    Array.prototype.forEach.call(
      document.querySelectorAll(CARD_SELECTOR),
      function (el) {
        if (el.__tiltBound) return;
        el.__tiltBound = true;
        /* 逃生口：已经不是"卡片"的元素可以声明 data-no-tilt 跳过 3D 倾斜与光效。
           首页「开源项目」那条全宽 featured 出血带（③）就用它——卡片语言里 2.5° 的
           透视旋转放在 1425px 宽的元素上会让整幅画面形变（实测观感就是"横条变卡片"），
           而且它已经不是一个可以整体悬浮的卡片了。
           这里 return 掉就不会插 .ds-glow-border，也不会进入 cards 列表，
           因此手电筒光晕与倾斜都不会作用到它。 */
        if (el.hasAttribute('data-no-tilt')) return;
        /* 边框渐变高亮层：光斑照到边缘时点亮卡片边框（见 home.css .ds-glow-border）。
           只在光效开启时才插入——光效关着的那台机器上，这 N 个绝对定位节点纯属白占。 */
        if (fxGlow && !el.querySelector(':scope > .ds-glow-border')) {
          var glowBorder = document.createElement('span');
          glowBorder.className = 'ds-glow-border';
          glowBorder.setAttribute('aria-hidden', 'true');
          el.appendChild(glowBorder);
        }
        var st = makeState(el);
        /* PJAX 换页后新卡片可能带旧的内联光效样式，先复位，
           避免光效卡在十字中心或残留旧位置 */
        st.resetInline();
        st.maxTilt = fxTilt ? st.baseTilt : 0;
        cards.push(st);
      }
    );
  }

  initTilt();
  window.__siteInitTilt = initTilt;

  /* 面板拨动「卡片 3D 倾斜」/「卡片光效」时立刻生效（key 为 null = 全部关闭/开启）。 */
  if (window.__hnFx) {
    window.__hnFx.onChange(function (key) {
      if (key === 'tilt' || key === 'glow' || key === null) initTilt();
    });
  }
})();

/* 关于页行级入场：整行进入视口后，子卡片从左到右逐个「磁吸」入位。
   隐藏态只挂在 [data-about-row] 上（about.css 的 html.js [data-about-row] > *），
   动画结束后移除该属性，隐藏规则不再匹配 → 卡片回到默认样式，hover 上浮正常。 */
(function () {
  'use strict';

  var rows = [];
  var io = null;
  var guard = null;

  var reduce =
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  var show = function (row) {
    var kids = row.children;
    var total = kids.length;
    Array.prototype.forEach.call(kids, function (el, i) {
      el.style.setProperty('--snap-delay', i * 90 + 'ms');
      el.classList.add('is-in');
    });
    /* 等最后一个卡片入场动画结束后再清理，避免隐藏规则把卡片重新隐藏 */
    var lastDelay = (total - 1) * 90 + 620;
    window.setTimeout(function () {
      Array.prototype.forEach.call(kids, function (el) {
        el.classList.remove('is-in');
        el.style.removeProperty('--snap-delay');
        /* 保险：清除可能残留的内联 transform/opacity，
           确保离屏未播放动画的卡片也回到默认样式 */
        el.style.opacity = '';
        el.style.transform = '';
      });
      row.removeAttribute('data-about-row');
    }, lastDelay + 40);
  };

  /* 强制展示：不清除动画类，直接移除隐藏态。
     用于行已滚过视口上方（无法再播放入场动画）时的兜底。 */
  var forceShow = function (row) {
    var kids = row.children;
    Array.prototype.forEach.call(kids, function (el) {
      el.classList.remove('is-in');
      el.style.removeProperty('--snap-delay');
      el.style.opacity = '';
      el.style.transform = '';
    });
    row.removeAttribute('data-about-row');
  };

  /* 行当前的处理方式由文件顶部的 revealClassify 统一判定
     （与首页 data-reveal 共用同一套固定像素 ≥REVEAL_PX 触发口径） */

  function startGuard() {
    if (guard) {
      window.clearInterval(guard);
      guard = null;
    }
    guard = window.setInterval(function () {
      var anyPending = false;
      rows.forEach(function (row) {
        if (!row.hasAttribute('data-about-row')) {
          return;
        }
        anyPending = true;
        var rect = row.getBoundingClientRect();
        var vh = window.innerHeight || document.documentElement.clientHeight;
        var action = revealClassify(rect, vh);
        if (action === 'show') {
          show(row);
          if (io) io.unobserve(row);
        } else if (action === 'force') {
          forceShow(row);
          if (io) io.unobserve(row);
        }
        /* 'wait'：保持隐藏，等用户滚动到后再触发 */
      });
      if (!anyPending) {
        window.clearInterval(guard);
        guard = null;
      }
    }, 1200);
  }

  function initAboutRow() {
    /* 重扫：PJAX 后 rows 包含新旧所有（旧行已移除 data-about-row 属性，
       重扫仅保留仍带属性的行） */
    rows = Array.prototype.slice.call(document.querySelectorAll('[data-about-row]'));
    if (!rows.length) {
      return;
    }

    if (reduce || !('IntersectionObserver' in window)) {
      rows.forEach(show);
      return;
    }

    if (!io) {
      io = new IntersectionObserver(
        function (entries) {
          entries.forEach(function (entry) {
            if (!entry.isIntersecting) {
              return;
            }
            var rect = entry.boundingClientRect;
            var vh = window.innerHeight || document.documentElement.clientHeight;
            var action = revealClassify(rect, vh);
            if (action === 'show') {
              show(entry.target);
              io.unobserve(entry.target);
            } else if (action === 'force') {
              /* 快速滚过：行横跨视口顶部时才走到这里 */
              forceShow(entry.target);
              io.unobserve(entry.target);
            }
          });
        },
        /* 只按进入像素触发：行进入视口 ≥ REVEAL_PX 像素
           才播放入场动画，避免在显示范围外提前播放 */
        { threshold: [0, 0.01, 0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1] }
      );
    }

    rows.forEach(function (row) {
      io.observe(row);
    });

    /* 兜底 A：页面加载后，已完全/基本进入视口的行立即展示，
       已滚过的行直接显示 */
    window.setTimeout(function () {
      rows.forEach(function (row) {
        if (!row.hasAttribute('data-about-row')) {
          return;
        }
        var rect = row.getBoundingClientRect();
        var vh = window.innerHeight || document.documentElement.clientHeight;
        var action = revealClassify(rect, vh);
        if (action === 'show') {
          show(row);
          if (io) io.unobserve(row);
        } else if (action === 'force') {
          forceShow(row);
          if (io) io.unobserve(row);
        }
      });
    }, 300);

    startGuard();
  }

  initAboutRow();
  window.__siteInitAboutRow = initAboutRow;
})();

/* 悬浮导航：滚动超过 80px 收缩成"灵动岛"胶囊（DeepSeek 同款阈值与交互）。
   header 是 body 级元素，PJAX 不替换 → 只需初始化一次。 */
(function () {
  'use strict';
  var header = document.querySelector('.header');
  if (!header) return;
  var onScroll = function () {
    header.classList.toggle('is-scrolled', window.scrollY > 80);
  };
  onScroll();
  window.addEventListener('scroll', onScroll, { passive: true });
})();

/* 名字"窥视镜"：反色圆环内显示别名（h_n）、圆环外保持原名（Nan）。
   用两层文本 + 跟随鼠标的圆形遮罩实现：基础层在圆内隐藏、窥视层只在圆内显示，
   圆环的 mix-blend-mode: difference 反色正好落在窥视窗口上。 */
(function () {
  'use strict';

  function initPeek() {
    var name = document.querySelector('.hero-name');
    if (!name) return;
    if (window.matchMedia && window.matchMedia('(hover: none), (pointer: coarse)').matches) return;
    /* PJAX 后重复调用时避免重复绑定 */
    if (name.__peekBound) return;
    name.__peekBound = true;

    var last = { x: -9999, y: -9999 };
    function update() {
      var rect = name.getBoundingClientRect();
      name.style.setProperty('--peek-x', (last.x - rect.left).toFixed(1) + 'px');
      name.style.setProperty('--peek-y', (last.y - rect.top).toFixed(1) + 'px');
    }
    window.addEventListener('mousemove', function (e) {
      last.x = e.clientX;
      last.y = e.clientY;
      update();
    }, { passive: true });
    /* 滚动时名字相对坐标变化，同步刷新，避免窥视镜错位 */
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update, { passive: true });
  }

  initPeek();
  window.__siteInitPeek = initPeek;
})();

/* 移动端导航：汉堡按钮开合下拉菜单。
   仅在手机宽度（.nav-toggle 可见）下生效，桌面端无感。 */
(function () {
  'use strict';
  var header = document.querySelector('.header');
  var toggle = document.getElementById('nav-toggle');
  if (!header || !toggle) return;

  var setOpen = function (open) {
    if (open) {
      window.dispatchEvent(new CustomEvent('hn:close-popovers', { detail: { except: 'nav' } }));
    }
    header.classList.toggle('is-open', open);
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    toggle.setAttribute('aria-label', open ? '关闭导航菜单' : '打开导航菜单');
  };

  window.addEventListener('hn:close-popovers', function (e) {
    if (e && e.detail && e.detail.except === 'nav') return;
    if (header.classList.contains('is-open')) setOpen(false);
  });

  toggle.addEventListener('click', function () {
    setOpen(!header.classList.contains('is-open'));
  });

  /* 点击下拉面板以外的区域关闭 */
  document.addEventListener('click', function (e) {
    if (header.classList.contains('is-open') && !header.contains(e.target)) {
      setOpen(false);
    }
  });

  /* 按 Esc 关闭并聚焦回按钮 */
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && header.classList.contains('is-open')) {
      setOpen(false);
      toggle.focus();
    }
  });

  /* 点击菜单链接后自动收起 */
  var menu = document.getElementById('menu');
  if (menu) {
    menu.addEventListener('click', function (e) {
      if (e.target.closest('a')) {
        setOpen(false);
      }
    });
  }

  /* 横屏/窗口放大回桌面宽度时复位 */
  var mq = window.matchMedia('(min-width: 769px)');
  var onMq = function (e) {
    if (e.matches) setOpen(false);
  };
  if (mq.addEventListener) {
    mq.addEventListener('change', onMq);
  } else if (mq.addListener) {
    mq.addListener(onMq);
  }
})();

/* =========================================================
   PJAX 联动：新页面内容替换完成后，重新初始化页面级效果。
   在 pjax.js 之后加载（extend_head 中 pjax.js 排在 site.js 后），
   但 pjax:done 事件由 pjax.js 触发，这里只需监听。
   ========================================================= */
(function () {
  'use strict';
  document.addEventListener('pjax:done', function () {
    if (window.__siteInitReveal) window.__siteInitReveal();
    if (window.__siteInitTilt) window.__siteInitTilt();
    if (window.__siteInitAboutRow) window.__siteInitAboutRow();
    if (window.__siteInitPeek) window.__siteInitPeek();
    if (window.__dsInitAll) window.__dsInitAll();
  });
})();

/* 复制按钮：/rss/ 的订阅地址按钮（.rss-copy）与 /friends/ 的通用按钮（.copy-btn）共用这一处实现。
   为什么放在这里而不是页面模板里的内联 <script>：
   pjax.js 换页时用的是 `mainEl.innerHTML = newMain.innerHTML`，
   innerHTML 里的 <script> **不会执行**——脚本只在直接打开 /rss/ 时跑一次，
   从首页点进 /rss/ 就没有任何反应。事件委托绑在 document 上只绑一次，
   换页后按钮照样生效，也不用像内联脚本那样重复绑定。
   按钮由 .rss-copy[data-copy] 或 .copy-btn[data-copy] 标记；页面里没有该元素时就完全 no-op。

   按钮结构约定：<button class="copy-btn" data-copy="原文">
                   <span class="copy-btn-txt">复制</span>   ← 由脚本改写成反馈文字
                 </button>
   成功加 .is-done（绿底对勾），失败加 .is-fail（红字），样式见 site.css / rss.css。 */
(function () {
  'use strict';
  if (window.__hnCopyBound) return;
  window.__hnCopyBound = true;

  var COPY_BTN_SEL = '.rss-copy, .copy-btn, .code-copy';
  var COPY_TXT_SEL = '.rss-copy-txt, .copy-btn-txt, .code-copy-txt';

  /* execCommand 已废弃，但作为剪贴板 API 不可用时的兜底仍然有效
     （非 HTTPS 预览、旧浏览器、无权限时都会走到这里）。 */
  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-1000px';
    document.body.appendChild(ta);
    ta.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
    document.body.removeChild(ta);
    return ok;
  }

  /* 反馈：成功 → 绿底对勾 +「已复制」；失败 → 红字「复制失败」。
     两者必须分开 —— 以前无论成败都加 .is-done，会出现"按钮变绿、文字写着复制失败"。 */
  function flash(btn, ok) {
    var span = btn.querySelector(COPY_TXT_SEL);
    if (!span) return;
    if (!span.__original) span.__original = span.textContent;
    span.textContent = ok ? '已复制' : '复制失败';
    btn.classList.toggle('is-done', ok);
    btn.classList.toggle('is-fail', !ok);
    window.clearTimeout(span.__timer);
    span.__timer = window.setTimeout(function () {
      span.textContent = span.__original;
      btn.classList.remove('is-done', 'is-fail');
    }, 1800);
  }

  document.addEventListener('click', function (e) {
    var btn = e.target && e.target.closest ? e.target.closest(COPY_BTN_SEL) : null;
    /* 整行可点击复制：友链信息行与 RSS 分栏行标记了 data-copy-row，
       点击行内非交互区（且未拖选文字）即触发该行复制按钮 */
    if (!btn && e.target && e.target.closest) {
      var row = e.target.closest('[data-copy-row]');
      if (row && !e.target.closest('a, button, input, select, textarea')) {
        var sel = window.getSelection ? String(window.getSelection()) : '';
        if (!sel) btn = row.querySelector(COPY_BTN_SEL);
      }
    }
    if (!btn) return;
    /* 代码块的复制按钮不写 data-copy（整段源码塞进属性既长又难转义），
       点击时才从 DOM 里读；末尾那个换行是 Chroma 每行一个 <span> 带出来的，去掉。 */
    var text = btn.getAttribute('data-copy') || '';
    if (!text && btn.classList.contains('code-copy')) {
      var card = btn.closest('.code-card');
      var codeEl = card ? card.querySelector('pre code') : null;
      text = codeEl ? codeEl.textContent.replace(/\n$/, '') : '';
    }
    if (!text) return;

    /* 复制反馈必须可见：失败也要说"复制失败"，不能静默什么都不发生 */
    function done(ok) {
      flash(btn, ok);
      /* 代码复制单独由 track.js 上报（事件名 copy-code，带语言标签），
         这里跳过 —— 否则整段源码会被当成 url 属性写进统计。 */
      if (window.__hnTrack && !btn.classList.contains('code-copy')) {
        window.__hnTrack(btn.classList.contains('rss-copy') ? 'rss-copy' : 'copy', {
          ok: ok ? '1' : '0',
          url: text
        });
      }
    }

    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(function () {
        done(true);
      }, function () {
        done(fallbackCopy(text));
      });
    } else {
      done(fallbackCopy(text));
    }

    e.preventDefault();
    btn.blur();
  });

  /* ---------- 代码块增强：标题栏（语言标签 + 常驻复制按钮） ----------
     为什么必须自己做：主题的 .copy-code 由 footer 里的脚本在整页加载时挂到
     pre 上，样式是 display:none + :hover 才显形；而 pjax.js 换页是
     mainEl.innerHTML = newMain.innerHTML，内联脚本不执行 —— 从首页点进文章
     的读者根本看不到复制按钮。这里对正文里每个代码块做两件事：
       1) 补一张卡片外壳（无语言标注的围栏块没有 .highlight，Hugo 只给裸 pre）；
       2) 在卡片顶部插标题栏：左边语言标签，右边常驻复制按钮。
     幂等：pre 上打 data-hn-code 标记，DOMContentLoaded 与 pjax:done 都会跑，
     重复执行不会插出第二个标题栏。 */
  var LANG_LABEL = {
    json: 'JSON', jsonc: 'JSONC', js: 'JavaScript', javascript: 'JavaScript',
    ts: 'TypeScript', typescript: 'TypeScript', py: 'Python', python: 'Python',
    c: 'C', cpp: 'C++', 'c++': 'C++', cs: 'C#', csharp: 'C#',
    html: 'HTML', xml: 'XML', css: 'CSS', scss: 'SCSS', less: 'LESS',
    sh: 'Shell', bash: 'Shell', shell: 'Shell', zsh: 'Shell', ps: 'PowerShell',
    powershell: 'PowerShell', bat: 'Batch', cmd: 'Batch',
    toml: 'TOML', yaml: 'YAML', yml: 'YAML', ini: 'INI', conf: 'Conf',
    md: 'Markdown', markdown: 'Markdown', go: 'Go', rust: 'Rust', rs: 'Rust',
    java: 'Java', kotlin: 'Kotlin', sql: 'SQL', diff: 'Diff',
    dockerfile: 'Dockerfile', nginx: 'Nginx', makefile: 'Makefile',
    cmake: 'CMake', tex: 'LaTeX', latex: 'LaTeX', vue: 'Vue', jsx: 'JSX',
    tsx: 'TSX', php: 'PHP', ruby: 'Ruby', lua: 'Lua', plaintext: 'Text'
  };

  /* 图标直接内联（站点没有 icon 字体，SVG 才能跟着按钮颜色变色） */
  var ICO_COPY = '<svg class="code-copy-ico code-copy-ico--copy" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>';
  var ICO_DONE = '<svg class="code-copy-ico code-copy-ico--done" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';

  function enhanceCodeBlock(pre) {
    if (pre.getAttribute('data-hn-code') === '1') return;
    var code = pre.querySelector('code');
    if (!code) return;
    pre.setAttribute('data-hn-code', '1');

    var card = pre.closest('.highlight');
    if (!card) {
      /* 无语言标注的围栏块：Hugo 输出裸 <pre><code>，没有 .highlight 外壳，
         补一个，样式才能和带语言的块走同一套。 */
      card = document.createElement('div');
      card.className = 'code-card';
      pre.parentNode.insertBefore(card, pre);
      card.appendChild(pre);
    }
    card.classList.add('code-card');
    if (card.getAttribute('data-hn-code') === '1') return;
    card.setAttribute('data-hn-code', '1');

    var lang = (code.getAttribute('data-lang') || '').toLowerCase();
    var label = LANG_LABEL[lang] || (lang ? lang.toUpperCase() : '');

    var head = document.createElement('div');
    head.className = 'code-head';

    if (label) {
      var tag = document.createElement('span');
      tag.className = 'code-lang';
      tag.textContent = label;
      head.appendChild(tag);
    }

    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'code-copy';
    btn.setAttribute('aria-label', '复制代码');
    /* 语言写进属性：track.js 的 copy-code 事件从这里取，不用再翻 DOM */
    btn.setAttribute('data-lang', lang || 'text');
    btn.innerHTML = '<span class="copy-ico-stack" aria-hidden="true">' + ICO_COPY + ICO_DONE + '</span><span class="code-copy-txt">复制</span>';
    head.appendChild(btn);

    /* Chroma 每行末尾都带一个换行，最后一行那个换行在 white-space:pre 下会
       多撑出一条空行，卡片底部就多一截死白。只剪掉最末尾那一个。 */
    var tail = code;
    while (tail && tail.lastChild) tail = tail.lastChild;
    if (tail && tail.nodeType === 3) tail.nodeValue = tail.nodeValue.replace(/\n+$/, '');

    card.insertBefore(head, card.firstChild);
  }

  function enhanceCodeBlocks() {
    var pres = document.querySelectorAll('.post-content pre');
    for (var i = 0; i < pres.length; i++) {
      /* 带行号的块是表格布局（.highlighttable / .lntd），标题栏会插错位置，跳过 */
      if (pres[i].closest('.highlighttable, .lntd')) continue;
      enhanceCodeBlock(pres[i]);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', enhanceCodeBlocks);
  } else {
    enhanceCodeBlocks();
  }
  document.addEventListener('pjax:done', enhanceCodeBlocks);

  /* 标签订阅卡片上的地址显示优化。
     中文标签生成的订阅地址是百分号编码的（/tags/u%EF%BC%9A%E7%9B%98/index.xml），
     直接铺在页面上没法读。Hugo 模板里没有可用的 URL 解码函数
     （urls.QueryUnescape / PathUnescape 都不存在），所以在浏览器端还原成
     /tags/开发环境/ 这样的可读形式。
     注意：这里只改"显示"，按钮的 data-copy 仍是原始订阅地址，一个字都不动。 */
  function prettifyTagUrls() {
    var nodes = document.querySelectorAll('.rss-tagurl');
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var raw = el.getAttribute('data-raw') || el.textContent;
      el.setAttribute('data-raw', raw);
      var m = /^(\/tags\/)(.+?)(\/index\.xml)?\/?$/.exec(raw.trim());
      if (!m) continue;
      var name = m[2];
      try { name = decodeURIComponent(name); } catch (err) { /* 解不开就保留原样 */ }
      el.textContent = m[1] + name + '/';
    }
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', prettifyTagUrls);
  } else {
    prettifyTagUrls();
  }
  /* PJAX 换页后 <main> 里是新节点，重新美化一次 */
  document.addEventListener('pjax:done', prettifyTagUrls);
})();

/* 友链页（/friends/）的标签筛选。
   为什么可以只绑一次：事件委托绑在 document 上，而且**点击时才去查当前 DOM**，
   所以 PJAX 换页后不存在"拿着旧节点过滤"的问题，也不需要任何重新初始化。
   不这么做的话（比如把卡片列表缓存进闭包），从首页点进 /friends/ 会筛不动。
   标记：.friends-toolbar 里的 button.friends-chip[data-friend-filter]，
        卡片上有 data-tags="标签1,标签2"（逗号分隔，与 YAML 里的 tags 一一对应）。 */
(function () {
  'use strict';

  /* 筛选条只在标签种类 ≥2 时才渲染（模板里判断）；页面里没有筛选条就完全 no-op */
  document.addEventListener('click', function (e) {
    var chip = e.target && e.target.closest ? e.target.closest('.friends-chip') : null;
    if (!chip) return;

    var grid = document.querySelector('.friends-grid');
    if (!grid) return;
    var tag = chip.getAttribute('data-friend-filter') || 'all';

    var items = Array.prototype.slice.call(grid.children);
    var reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    var canFlip = !reduce && typeof Element !== 'undefined' && typeof Element.prototype.animate === 'function';

    /* Motion 风格原生 FLIP：记录筛选前每个可见卡片的位置，再切换显隐让相邻项平滑让位 */
    var firstRects = [];
    if (canFlip) {
      for (var m = 0; m < items.length; m++) {
        firstRects.push(items[m].hidden ? null : items[m].getBoundingClientRect());
      }
    }

    var shown = 0;
    for (var i = 0; i < items.length; i++) {
      var card = items[i].querySelector('.friend-card') || items[i];
      var tags = (card.getAttribute('data-tags') || '').split(',');
      var hit = tag === 'all' || tags.indexOf(tag) !== -1;
      items[i].hidden = !hit;
      if (hit) shown++;
    }

    if (canFlip) {
      for (var k = 0; k < items.length; k++) {
        if (items[k].hidden) continue;
        var prev = firstRects[k];
        if (prev) {
          var next = items[k].getBoundingClientRect();
          var dx = prev.left - next.left;
          var dy = prev.top - next.top;
          if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
            items[k].animate(
              [
                { transform: 'translate(' + dx.toFixed(1) + 'px,' + dy.toFixed(1) + 'px)' },
                { transform: 'translate(0,0)' }
              ],
              { duration: 360, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' }
            );
          }
        } else {
          items[k].animate(
            [
              { opacity: 0, transform: 'scale(0.96) translateY(6px)' },
              { opacity: 1, transform: 'none' }
            ],
            { duration: 280, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' }
          );
        }
      }
    }

    var empty = document.querySelector('.friends-empty');
    if (empty) empty.hidden = shown !== 0;

    var bar = document.querySelector('.friends-toolbar');
    if (!bar) return;
    var chips = bar.querySelectorAll('.friends-chip');
    for (var j = 0; j < chips.length; j++) {
      var on = chips[j].getAttribute('data-friend-filter') === tag;
      chips[j].classList.toggle('is-active', on);
      chips[j].setAttribute('aria-pressed', on ? 'true' : 'false');
    }

    /* 埋点：记一次筛选（带标签名，方便知道大家都对什么方向感兴趣） */
    if (window.__hnTrack) {
      window.__hnTrack('friends-filter', { tag: tag });
    }
  });

  /* 列表型 Markdown 表格（如简历页项目表）：整行可点击跳转 */
  document.addEventListener('click', function (e) {
    var tr = e.target && e.target.closest ? e.target.closest('.md-content table tbody tr') : null;
    if (!tr || e.target.closest('a, button, input, select, textarea')) return;
    var firstTd = tr.querySelector('td:first-child');
    if (!firstTd || firstTd.children.length !== 1 || firstTd.firstElementChild.tagName !== 'A') return;
    var sel = window.getSelection ? String(window.getSelection()) : '';
    if (sel) return;
    firstTd.firstElementChild.click();
  });
})();
