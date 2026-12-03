// Copyright (c) Meta Platforms, Inc. and affiliates.

// Scratch evidence harness. Never merged.
// Runs inside a Storybook story page on Mobile Safari. The UI test taps; this
// script only watches and reports. It reads the software keyboard as the page
// sees it (the visual viewport, the layout viewport and the keyboard module's
// own reading) and where the planned field sits against the keyboard's top:
// at rest, with the field focused (keyboard up) and after the field loses
// focus (keyboard down). Each event goes to the server as one JSON line.
// Query: `label` (the take), `field` (the field's label), `scroll=end` (once
// the field's sheet is open, move the field to the bottom of its scroller)
// and `blurAfter` (ms after the up reading settles: if the take has not
// dismissed the keyboard by then, the page blurs the field and logs that).
/* global document, fetch, getComputedStyle, globalThis, location, matchMedia, navigator, requestAnimationFrame, setInterval, setTimeout, URLSearchParams, window */
(function () {
  var params = new URLSearchParams(location.search);
  var label = params.get('label') || 'unknown';
  var fieldLabel = params.get('field') || '';
  var scrollEnd = params.get('scroll') === 'end';
  var blurAfter = Number(params.get('blurAfter') || 0);
  var t0 = Date.now();

  function post(event, extra) {
    var body = {label: label, ms: Date.now() - t0, event: event};
    for (var key in extra || {}) body[key] = extra[key];
    var text = JSON.stringify(body);
    try {
      fetch('/log', {method: 'POST', body: text, keepalive: true});
    } catch (error) {
      navigator.sendBeacon('/log', text);
    }
  }
  function r1(n) {
    return Math.round(n * 10) / 10;
  }
  function describe(node) {
    if (!node || !node.tagName) return String(node);
    var name =
      node.getAttribute('aria-label') ||
      (node.labels && node.labels[0] ? node.labels[0].textContent : '') ||
      node.textContent ||
      '';
    name = name.trim().slice(0, 32);
    return node.tagName.toLowerCase() + (name ? ' "' + name + '"' : '');
  }
  // Outside-tap takes watch a layer, not a field: see outsideTake below.
  if (params.get('mode') === 'outside') {
    outsideTake();
    return;
  }
  function labelOf(control) {
    var aria = control.getAttribute('aria-label');
    if (aria) return aria.trim();
    var ids = (control.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean);
    if (ids.length) {
      return ids
        .map(function (id) {
          var element = document.getElementById(id);
          return element ? element.textContent.trim() : '';
        })
        .join(' ')
        .trim();
    }
    if (control.labels && control.labels.length) return control.labels[0].textContent.trim();
    return '';
  }
  function isOpen(dialog) {
    if (!dialog) return false;
    if (dialog.tagName === 'DIALOG') return dialog.open;
    return dialog.getClientRects().length > 0;
  }
  function findField() {
    var controls = document.querySelectorAll('input, textarea, [contenteditable="true"]');
    for (var i = 0; i < controls.length; i++) {
      if (labelOf(controls[i]) === fieldLabel) return controls[i];
    }
    return null;
  }
  function scrollerOf(node) {
    for (var element = node.parentElement; element; element = element.parentElement) {
      var style = getComputedStyle(element);
      if (/(auto|scroll)/.test(style.overflowY) && element.scrollHeight > element.clientHeight + 1)
        return element;
    }
    return null;
  }
  // The keyboard module's own reading, from its store in this realm. The
  // store's registered version names its shape: every version has `height`,
  // and later ones also keep the layout viewport's height.
  function keyboardModule() {
    for (var v = 1; v <= 12; v++) {
      var map = globalThis[Symbol.for('@astryxdesign/core/keyboard/keyboard-height/stores/v' + v)];
      if (map && typeof map.get === 'function') {
        var store = map.get(window);
        return store
          ? {
              storeVersion: v,
              height: store.height,
              viewportHeight: 'viewportHeight' in store ? store.viewportHeight : null,
            }
          : {storeVersion: v, height: null, viewportHeight: null};
      }
    }
    return null;
  }

  var state = {
    phase: 'waiting',
    field: null,
    dialog: null,
    scroller: null,
    phaseAt: Date.now(),
    changedAt: Date.now(),
    settled: {},
    pageBlur: false,
    finished: false,
  };
  var status = document.createElement('div');
  status.setAttribute(
    'style',
    'position:fixed;left:0;right:0;top:0;z-index:2147483647;background:#ffeb3b;color:#000;font:600 11px -apple-system,sans-serif;padding:2px 6px;pointer-events:none',
  );
  function show(text) {
    status.textContent = text;
  }

  function reading() {
    var vv = window.visualViewport;
    var field = state.field;
    var box = field ? field.getBoundingClientRect() : null;
    var top = vv ? vv.offsetTop : 0;
    var bottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
    var sheet = state.dialog ? state.dialog.getBoundingClientRect() : null;
    return {
      phase: state.phase,
      visualViewport: vv
        ? {
            width: r1(vv.width),
            height: r1(vv.height),
            offsetTop: r1(vv.offsetTop),
            offsetLeft: r1(vv.offsetLeft),
            pageTop: r1(vv.pageTop),
            scale: Math.round(vv.scale * 1000) / 1000,
          }
        : null,
      innerHeight: window.innerHeight,
      innerWidth: window.innerWidth,
      rootClientHeight: document.documentElement.clientHeight,
      scrollY: r1(window.scrollY),
      keyboardModule: keyboardModule(),
      active: describe(document.activeElement),
      fieldFocused: !!field && document.activeElement === field,
      field: box ? {top: r1(box.top), bottom: r1(box.bottom), left: r1(box.left), right: r1(box.right)} : null,
      visibleTop: r1(top),
      visibleBottom: r1(bottom),
      fieldInView: box ? box.top >= top - 0.5 && box.bottom <= bottom + 0.5 : null,
      sheet: sheet ? {top: r1(sheet.top), bottom: r1(sheet.bottom), height: r1(sheet.height)} : null,
      scroller: state.scroller
        ? {
            scrollTop: r1(state.scroller.scrollTop),
            scrollHeight: state.scroller.scrollHeight,
            clientHeight: state.scroller.clientHeight,
          }
        : null,
    };
  }

  // One change line per animation frame, naming every event in it.
  var pending = null;
  function changed(kind) {
    state.changedAt = Date.now();
    if (pending) {
      pending.push(kind);
      return;
    }
    pending = [kind];
    requestAnimationFrame(function () {
      var kinds = pending;
      pending = null;
      post('change', {kinds: kinds, reading: reading()});
    });
  }
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', function () {
      changed('visual-viewport-resize');
    });
    window.visualViewport.addEventListener('scroll', function () {
      changed('visual-viewport-scroll');
    });
  }
  window.addEventListener('resize', function () {
    changed('window-resize');
  });
  // Capture: a scroll of the sheet's own scroller counts too.
  window.addEventListener(
    'scroll',
    function () {
      changed('scroll');
    },
    true,
  );

  function enter(phase) {
    state.phase = phase;
    state.phaseAt = Date.now();
    state.changedAt = Date.now();
    post('phase', {reading: reading()});
    show('HARNESS ' + label + ' ' + phase);
  }
  document.addEventListener('focusin', function (event) {
    post('focusin', {target: describe(event.target)});
    if (state.field && event.target === state.field && (state.phase === 'rest' || state.phase === 'waiting'))
      enter('up');
  });
  document.addEventListener('focusout', function (event) {
    post('focusout', {target: describe(event.target), related: describe(event.relatedTarget)});
    if (state.field && event.target === state.field && state.phase === 'up') enter('down');
  });

  function finish() {
    if (state.finished) return;
    state.finished = true;
    var up = state.settled.up;
    var down = state.settled.down;
    post('result', {up: up, down: down, pageBlur: state.pageBlur});
    show(
      'RESULT ' +
        label +
        ' up module=' +
        (up && up.keyboardModule ? up.keyboardModule.height : 'none') +
        ' down module=' +
        (down && down.keyboardModule ? down.keyboardModule.height : 'none') +
        ' pageBlur=' +
        state.pageBlur,
    );
  }
  // A phase settles 1.2 s after its last change, and at least 1.5 s after it
  // starts; one that never goes quiet is read at 8 s and marked forced.
  setInterval(function () {
    if (state.phase !== 'up' && state.phase !== 'down') return;
    if (state.settled[state.phase]) return;
    var now = Date.now();
    var quiet = now - state.changedAt >= 1200 && now - state.phaseAt >= 1500;
    if (!quiet && now - state.phaseAt < 8000) return;
    var settled = reading();
    settled.forced = !quiet;
    state.settled[state.phase] = settled;
    post('settled', {reading: settled});
    if (state.phase === 'down') {
      finish();
      return;
    }
    show(
      'HARNESS ' +
        label +
        ' up-settled module=' +
        (settled.keyboardModule ? settled.keyboardModule.height : 'none') +
        ' inView=' +
        settled.fieldInView,
    );
    if (blurAfter > 0) {
      setTimeout(function () {
        if (state.phase === 'up' && document.activeElement === state.field) {
          state.pageBlur = true;
          post('page-blur', {afterMs: blurAfter});
          state.field.blur();
        }
      }, blurAfter);
    }
  }, 100);

  function watchForField() {
    var field = findField();
    var dialog = field ? field.closest('dialog, [role="dialog"]') : null;
    if (!field || (dialog && !isOpen(dialog))) {
      setTimeout(watchForField, 100);
      return;
    }
    state.field = field;
    state.dialog = dialog;
    // Wait for the sheet to stop moving before the scroll and the ready line.
    var last = null;
    var stableSince = Date.now();
    (function settle() {
      var box = dialog ? dialog.getBoundingClientRect() : field.getBoundingClientRect();
      var key = [box.top, box.height].map(Math.round).join(',');
      if (key !== last) {
        last = key;
        stableSince = Date.now();
      }
      if (Date.now() - stableSince < 500) {
        setTimeout(settle, 50);
        return;
      }
      // A modal sheet makes the page inert, so the status line moves into the
      // sheet to stay readable.
      if (dialog) dialog.appendChild(status);
      state.scroller = scrollerOf(field);
      if (scrollEnd && state.scroller) state.scroller.scrollTop = state.scroller.scrollHeight;
      setTimeout(function () {
        state.phase = 'rest';
        state.changedAt = Date.now();
        var rest = reading();
        post('ready', {reading: rest, scrolledToEnd: scrollEnd && !!state.scroller});
        show('HARNESS ' + label + ' ready');
      }, 400);
    })();
  }

  function start() {
    if (!document.body) {
      setTimeout(start, 50);
      return;
    }
    document.documentElement.appendChild(status);
    show('HARNESS ' + label + ' start');
    var meta = document.querySelector('meta[name="viewport"]');
    post('start', {
      story: params.get('id'),
      userAgent: navigator.userAgent,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
      viewportMeta: meta ? meta.getAttribute('content') : null,
      field: fieldLabel,
    });
    watchForField();
  }
  start();

  // Outside-tap takes (`mode=outside`). The page adds a "Beneath" button low on
  // the screen, below where the planned layer draws. The UI test opens the
  // layer with a finger and taps that button three times: while the layer
  // enters, once the page reports that it has entered, and once the page
  // reports that it has closed. This script logs the layer's state in every
  // frame, and every pointerdown and click with the state at that moment. A
  // tap reached the button when the button's own click ran.
  // Query: `layer` (`menu` or `alert`) and `lengthen` (ms: the entrance plays
  // that long, so a tap can land inside it; 0 keeps the theme's timing).
  function outsideTake() {
    var kind = params.get('layer') === 'alert' ? 'alert' : 'menu';
    var lengthen = Number(params.get('lengthen') || 0);
    var status = document.createElement('div');
    status.setAttribute(
      'style',
      'position:fixed;left:0;right:0;top:0;z-index:2147483647;background:#ffeb3b;color:#000;font:600 11px -apple-system,sans-serif;padding:2px 6px;pointer-events:none',
    );
    var beneath = document.createElement('button');
    beneath.type = 'button';
    beneath.textContent = 'Beneath';
    beneath.setAttribute(
      'style',
      'position:fixed;left:8px;bottom:8px;width:132px;height:48px;z-index:1;font:600 15px -apple-system,sans-serif;background:#e0e0e0;color:#000;border:1px solid #000;border-radius:8px',
    );
    var state = 'closed';
    var enteredAt = null;
    var sawMotion = false;
    var stillFrames = 0;
    var framesInState = 0;
    var taps = 0;
    var reached = 0;

    function layer() {
      return kind === 'alert' ? document.querySelector('dialog') : document.querySelector('[popover]:has([role="menu"])');
    }
    function layerIsOpen(element) {
      if (!element) return false;
      if (kind === 'alert') return element.open === true;
      try {
        return element.matches(':popover-open');
      } catch (error) {
        return element.getClientRects().length > 0;
      }
    }
    // Running animations that end on their own. One that never ends, such as
    // a spinner, or one at rate 0 is neither an entrance nor an exit.
    function running(scope) {
      if (!scope || !scope.getAnimations) return 0;
      var list = scope === document ? document.getAnimations() : scope.getAnimations({subtree: true});
      return list.filter(function (animation) {
        var timing = animation.effect && animation.effect.getTiming ? animation.effect.getTiming() : {};
        return animation.playState === 'running' && animation.playbackRate !== 0 && timing.iterations !== Infinity;
      }).length;
    }
    function rectOf(element) {
      var box = element.getBoundingClientRect();
      return {left: r1(box.left), top: r1(box.top), width: r1(box.width), height: r1(box.height)};
    }
    function snapshot() {
      var element = layer();
      return {
        state: state,
        open: layerIsOpen(element),
        running: running(element),
        msSinceEntered: enteredAt == null ? null : Date.now() - enteredAt,
      };
    }
    function show() {
      status.textContent = 'HARNESS ' + label + ' ' + state + ' reached=' + reached;
    }
    function enter(next) {
      state = next;
      sawMotion = false;
      stillFrames = 0;
      framesInState = 0;
      if (next === 'entered') enteredAt = Date.now();
      var element = layer();
      // An open modal alert makes the page inert, so the status line moves
      // into it to stay readable.
      if (kind === 'alert') (next !== 'closed' && element ? element : document.documentElement).appendChild(status);
      post('layer', {state: next, layer: element ? rectOf(element) : null});
      show();
    }
    // The entrance ends when no animation of its own runs on the layer for two
    // frames, after one ran; a layer that shows no motion in 30 frames has
    // entered too. The layer has closed when it is no longer open and nothing
    // on the page moves for two frames: an exit copy plays outside the layer.
    function frame() {
      var element = layer();
      var open = layerIsOpen(element);
      framesInState += 1;
      if (state === 'closed') {
        if (open) enter('entering');
      } else if (state === 'entering') {
        if (!open) {
          enter('closing');
        } else if (running(element) > 0) {
          sawMotion = true;
          stillFrames = 0;
        } else {
          stillFrames += 1;
          if ((sawMotion && stillFrames >= 2) || (!sawMotion && framesInState >= 30)) enter('entered');
        }
      } else if (state === 'entered') {
        if (!open) enter('closing');
      } else if (state === 'closing') {
        if (open) {
          enter('entering');
        } else if (running(document) > 0) {
          stillFrames = 0;
        } else {
          stillFrames += 1;
          if (stillFrames >= 2) enter('closed');
        }
      }
      requestAnimationFrame(frame);
    }
    function inside(box, x, y) {
      return x >= box.left && x <= box.left + box.width && y >= box.top && y <= box.top + box.height;
    }

    window.addEventListener(
      'pointerdown',
      function (event) {
        taps += 1;
        post('tap', {
          n: taps,
          x: r1(event.clientX),
          y: r1(event.clientY),
          pointerType: event.pointerType,
          target: describe(event.target),
          onBeneath: inside(rectOf(beneath), event.clientX, event.clientY),
          layer: snapshot(),
        });
      },
      true,
    );
    window.addEventListener(
      'click',
      function (event) {
        post('click', {target: describe(event.target), isBeneath: event.target === beneath, layer: snapshot()});
      },
      true,
    );
    beneath.addEventListener('click', function () {
      reached += 1;
      post('beneath-click', {count: reached, layer: snapshot()});
      show();
    });

    (function begin() {
      if (!document.body) {
        setTimeout(begin, 50);
        return;
      }
      if (lengthen > 0) {
        var style = document.createElement('style');
        // The same lengthening as the components' entrance specs: the menu's
        // CSS animations and a finger's grow, and the alert's entrance token.
        style.textContent =
          kind === 'alert'
            ? '* { --duration-medium-max: ' + lengthen + 'ms !important; }'
            : '[popover], [popover] > * { animation-duration: ' +
              lengthen +
              'ms !important; } [popover] > * { --duration-medium-min: ' +
              lengthen +
              'ms !important; }';
        document.head.appendChild(style);
      }
      document.body.appendChild(beneath);
      document.documentElement.appendChild(status);
      post('start', {
        story: params.get('id'),
        mode: 'outside',
        layerKind: kind,
        lengthen: lengthen,
        userAgent: navigator.userAgent,
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
        beneath: rectOf(beneath),
      });
      show();
      requestAnimationFrame(frame);
    })();
  }
})();
