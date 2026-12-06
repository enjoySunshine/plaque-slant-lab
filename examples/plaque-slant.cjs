const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const files = require(path.join(root, 'package.json')).sources.files;

function el() {
  return {
    style: {},
    appendChild() {},
    removeChild() {},
    getContext() { return {}; },
    getBoundingClientRect() {
      return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 };
    }
  };
}

const sandbox = {
  console, Math, Object, Array, Function, Number, String, Boolean, Date, Error,
  RegExp, JSON, parseInt, parseFloat, isNaN, setTimeout, clearTimeout
};
sandbox.global = sandbox;
sandbox.window = sandbox;
sandbox.self = sandbox;
sandbox.navigator = { userAgent: 'node' };
sandbox.screen = {};
sandbox.localStorage = {
  setItem() { throw new Error('no storage'); },
  removeItem() {}
};
const head = el();
const rootEl = el();
sandbox.document = {
  documentElement: rootEl,
  head,
  createElement: el,
  getElementById() { return null; }
};
vm.createContext(sandbox);
files.forEach(function (file) {
  const code = fs.readFileSync(path.join(root, 'src', file), 'utf8');
  vm.runInContext(code, sandbox, { filename: file });
});

function mul(A, B) {
  const a = A[0], b = A[1], c = A[2], d = A[3], tx = A[4], ty = A[5];
  const ma = B[0], mb = B[1], mc = B[2], md = B[3], mx = B[4], my = B[5];
  return [
    a * ma + c * mb,
    b * ma + d * mb,
    a * mc + c * md,
    b * mc + d * md,
    a * mx + c * my + tx,
    b * mx + d * my + ty
  ];
}

function replay(view) {
  const ops = [];
  const ctx = {
    globalAlpha: 1,
    save() {},
    restore() {},
    clip() {},
    translate(x, y) { ops.push(['t', x, y]); },
    rotate(r) { ops.push(['r', r]); },
    scale(x, y) { ops.push(['s', x, y]); },
    transform(a, b, c, d, e, f) { ops.push(['m', a, b, c, d, e, f]); },
    setTransform(a, b, c, d, e, f) { ops.push(['set', a, b, c, d, e, f]); }
  };
  const canvas = { getContext() { return ctx; }, style: {} };
  const renderer = new sandbox.CanvasRenderer({ canvas: canvas, stage: null });
  renderer.transform(view);
  let M = [1, 0, 0, 1, 0, 0];
  ops.forEach(function (op) {
    if (op[0] === 't') M = mul(M, [1, 0, 0, 1, op[1], op[2]]);
    else if (op[0] === 'r') {
      const c = Math.cos(op[1]);
      const s = Math.sin(op[1]);
      M = mul(M, [c, s, -s, c, 0, 0]);
    } else if (op[0] === 's') M = mul(M, [op[1], 0, 0, op[2], 0, 0]);
    else if (op[0] === 'm') M = mul(M, [op[1], op[2], op[3], op[4], op[5], op[6]]);
    else if (op[0] === 'set') M = [op[1], op[2], op[3], op[4], op[5], op[6]];
  });
  return M;
}

function nums(text) {
  const found = [];
  const re = /[-+]?(?:\d+\.\d+|\d+)(?:e[-+]?\d+)?/g;
  let m;
  while ((m = re.exec(text))) found.push(parseFloat(m[0]));
  return found;
}

function applyFn(kind, args, x, y) {
  if (kind === 'translate' || kind === 'translate3d') {
    return [x + args[0], y + args[1]];
  }
  if (kind === 'scale' || kind === 'scale3d') {
    return [x * args[0], y * (args.length > 1 ? args[1] : args[0])];
  }
  if (kind === 'rotate' || kind === 'rotate3d') {
    const deg = kind === 'rotate3d' ? args[args.length - 1] : args[0];
    const rad = deg * Math.PI / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    return [c * x - s * y, s * x + c * y];
  }
  if (kind === 'skewX') {
    const t = Math.tan(args[0] * Math.PI / 180);
    return [x + t * y, y];
  }
  if (kind === 'skewY') {
    const t = Math.tan(args[0] * Math.PI / 180);
    return [x, y + t * x];
  }
  if (kind === 'matrix') {
    return [args[0] * x + args[2] * y + args[4], args[1] * x + args[3] * y + args[5]];
  }
  if (kind === 'matrix3d') {
    return [args[0] * x + args[4] * y + args[12], args[1] * x + args[5] * y + args[13]];
  }
  return [x, y];
}

function styleMap(view) {
  view._stateCache = null;
  view.drawable = { domElement: el() };
  sandbox.Hilo.setElementStyleByView(view);
  const style = view.drawable.domElement.style;
  const css = style.Transform || style.transform || '';
  const originText = style.TransformOrigin || style.transformOrigin || '0 0';
  const origin = nums(originText);
  const ox = origin.length ? origin[0] : 0;
  const oy = origin.length > 1 ? origin[1] : 0;
  const fns = [];
  const re = /(translate3d|translate|rotate3d|rotate|scale3d|scale|skewX|skewY|matrix3d|matrix)\(([^)]*)\)/g;
  let m;
  while ((m = re.exec(css))) fns.push([m[1], nums(m[2])]);
  return function (x, y) {
    let px = x - ox;
    let py = y - oy;
    for (let i = fns.length - 1; i >= 0; i--) {
      const hit = applyFn(fns[i][0], fns[i][1], px, py);
      px = hit[0];
      py = hit[1];
    }
    return [px + ox, py + oy];
  };
}

function worldPoint(view, x, y) {
  const mtx = view.getConcatenatedMatrix();
  const p = mtx.transformPoint({ x: x, y: y }, false, true);
  return [p.x, p.y];
}

function canvasPoint(parts, x, y) {
  let M = [1, 0, 0, 1, 0, 0];
  parts.forEach(function (view) { M = mul(M, replay(view)); });
  return [M[0] * x + M[2] * y + M[4], M[1] * x + M[3] * y + M[5]];
}

function show(label, pairs) {
  pairs.forEach(function (pair, i) {
    console.log(label + '-' + i + ' ' + pair[0].toFixed(4) + ' ' + pair[1].toFixed(4));
  });
}

function corners(w, h, fn) {
  return [[0, 0], [w, 0], [w, h], [0, h]].map(function (p) { return fn(p[0], p[1]); });
}

const yard = new sandbox.Container({ width: 400, height: 300 });
const ctrl = new sandbox.View({
  x: 30, y: 16, width: 40, height: 20,
  rotation: 90, scaleX: 2, scaleY: 1, pivotX: 4, pivotY: 6
});
yard.addChild(ctrl);

const rack = new sandbox.Container({ width: 80, height: 80 });
const shear = new sandbox.View({ x: 8, y: 9, width: 10, height: 10 });
shear.skewX = 15;
shear.skewY = 0;
rack.addChild(shear);

const wall = new sandbox.Container({ width: 400, height: 300 });
const frame = new sandbox.Container({ x: 10, y: 5, width: 200, height: 150 });
frame.skewX = 20;
frame.skewY = 0;
const plaque = new sandbox.View({
  x: 30, y: 16, width: 40, height: 20,
  rotation: 90, scaleX: 2, scaleY: 1, pivotX: 4, pivotY: 6
});
plaque.skewX = 12;
plaque.skewY = -8;
wall.addChild(frame);
frame.addChild(plaque);

show('ctrl', corners(40, 20, function (x, y) { return worldPoint(ctrl, x, y); }));
show('shear', corners(10, 10, function (x, y) { return worldPoint(shear, x, y); }));
show('frame', corners(200, 150, function (x, y) { return worldPoint(frame, x, y); }));
show('local', corners(40, 20, function (x, y) { return canvasPoint([plaque], x, y); }));
show('style', corners(40, 20, styleMap(plaque)));
show('world', corners(40, 20, function (x, y) { return worldPoint(plaque, x, y); }));
show('frame-style', corners(200, 150, styleMap(frame)));
show('shear-style', corners(10, 10, styleMap(shear)));
