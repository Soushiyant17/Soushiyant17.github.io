// Generic node graph. A type: {title, inputs:[{id,type,label}], outputs:[...], data(), render(node,body), sync(node,input), output(node,input), remove(node)}
export function createGraph(root, types, t) {
  const make = (tag, cls, parent, text) => { const e = document.createElement(tag); e.className = cls; if (text) e.textContent = text; parent?.append(e); return e; };
  const world = make('div', 'world', root), marquee = make('div', 'marquee', root);
  const svg = world.appendChild(document.createElementNS('http://www.w3.org/2000/svg', 'svg'));
  const nodes = new Map(), picked = new Set(), view = { x: 0, y: 0, z: 1 };
  let wires = [], wire = null, drag = null, next = 1, ghost = null, last = null;
  marquee.hidden = true;
  const input = (n) => (port) => { const w = wires.find(w => w.to === n && w.in === port); return w && w.from.out; };
  function update(n) {
    const def = types[n.type];
    def.sync?.(n, input(n));
    const out = def.output?.(n, input(n)) ?? null;
    if (out !== n.out) { n.out = out; wires.filter(w => w.from === n).forEach(w => update(w.to)); }
    draw();
  }
  const reaches = (a, b) => a === b || wires.some(w => w.from === a && reaches(w.to, b));
  const portType = (n, side, id) => types[n.type][side].find(p => p.id === id).type;
  function connect(from, out, to, inp) {
    if (portType(from, 'outputs', out) !== portType(to, 'inputs', inp) || reaches(to, from)) return false;
    wires = wires.filter(w => !(w.to === to && w.in === inp));
    wires.push({ from, out, to, in: inp });
    update(to);
    return true;
  }
  function disconnect(w) { wires = wires.filter(x => x !== w); wire = null; update(w.to); }
  function render(n) {
    const def = types[n.type];
    n.el.replaceChildren();
    n.el.dir = document.documentElement.dir;
    n.el.classList.toggle('compact', !!def.compact);
    if (def.compact) { // one row: ports on the edges, no header
      n.el.dir = 'ltr'; n.el.title = t(def.title);
      for (const [side, cls] of [['inputs', 'in'], ['outputs', 'out']]) for (const p of def[side]) Object.assign(make('i', `port ${p.type} ${cls}`, n.el), { node: n, side, port: p.id });
      const body = make('div', 'body', n.el);
      make('span', 'grip', body, '⠿');
      def.render(n, body);
      make('button', 'x', body, '×').onclick = () => remove([n]);
      return update(n);
    }
    const head = make('header', '', n.el);
    make('b', '', head, t(def.title));
    const close = make('button', 'x', head, '×');
    close.title = t('remove'); close.onclick = () => remove([n]);
    const ports = make('div', 'ports', n.el); ports.dir = 'ltr';
    for (const side of ['inputs', 'outputs']) {
      const col = make('div', side, ports);
      for (const p of def[side]) {
        const line = make('div', 'portline', col, t(p.label));
        Object.assign(make('i', `port ${p.type}`, line), { node: n, side, port: p.id });
      }
    }
    def.render(n, make('div', 'body', n.el));
    update(n);
  }
  function add(type, x, y) {
    if (x === undefined) { x = (root.clientWidth / 2 - view.x) / view.z - 110 + (next % 5) * 16; y = (20 - view.y) / view.z + (next % 5) * 16; }
    const n = { id: next++, type, x, y, data: types[type].data(), el: make('div', 'node', world), out: null };
    n.el.node = n;
    nodes.set(n.id, n);
    place(n); render(n); sizes.observe(n.el); select([n]);
    return n;
  }
  function remove(list) {
    for (const n of list) {
      const targets = wires.filter(w => w.from === n).map(w => w.to);
      wires = wires.filter(w => w.from !== n && w.to !== n);
      nodes.delete(n.id); picked.delete(n); sizes.unobserve(n.el); n.el.remove();
      types[n.type].remove?.(n);
      targets.forEach(update);
    }
    draw();
  }
  const removeSelected = () => { if (wire) disconnect(wire); remove([...picked]); };
  function select(list, keep) {
    if (!keep) picked.clear();
    list.forEach(n => picked.add(n));
    wire = null;
    for (const n of nodes.values()) n.el.classList.toggle('selected', picked.has(n));
    draw();
  }
  const place = (n) => { n.el.style.left = `${n.x}px`; n.el.style.top = `${n.y}px`; };
  function pan() {
    world.style.transform = `translate(${view.x}px,${view.y}px) scale(${view.z})`;
    root.style.backgroundPosition = `${view.x}px ${view.y}px`;
    root.style.backgroundSize = `${22 * view.z}px ${22 * view.z}px`;
  }
  const toWorld = (x, y) => { const r = root.getBoundingClientRect(); return [(x - r.left - view.x) / view.z, (y - r.top - view.y) / view.z]; };
  const at = (n, side, id) => {
    const port = [...n.el.querySelectorAll('.port')].find(p => p.side === side && p.port === id).getBoundingClientRect();
    return toWorld(port.x + port.width / 2, port.y + port.height / 2);
  };
  const curve = ([x1, y1], [x2, y2]) => { const d = Math.max(40, Math.abs(x2 - x1) / 2); return `M${x1} ${y1}C${x1 + d} ${y1} ${x2 - d} ${y2} ${x2} ${y2}`; };
  function path(d, cls) { const p = svg.appendChild(document.createElementNS(svg.namespaceURI, 'path')); p.setAttribute('d', d); p.setAttribute('class', cls); return p; }
  function draw() {
    svg.replaceChildren();
    for (const w of wires) {
      const d = curve(at(w.from, 'outputs', w.out), at(w.to, 'inputs', w.in)), link = svg.appendChild(document.createElementNS(svg.namespaceURI, 'g'));
      link.setAttribute('class', 'link');
      link.append(path(d, w === wire ? 'wire selected' : 'wire'), Object.assign(path(d, 'hit'), { wire: w }));
    }
    if (ghost) path(curve(...ghost), 'wire ghost');
  }
  function fit() {
    const all = [...nodes.values()];
    if (!all.length || !root.clientWidth) return;
    const x = Math.min(...all.map(n => n.x)), y = Math.min(...all.map(n => n.y));
    const w = Math.max(...all.map(n => n.x + n.el.offsetWidth)) - x, h = Math.max(...all.map(n => n.y + n.el.offsetHeight)) - y;
    view.z = Math.max(0.35, Math.min(1, (root.clientWidth - 24) / w, (root.clientHeight - 24) / h));
    view.x = (root.clientWidth - w * view.z) / 2 - x * view.z; view.y = 12 - y * view.z;
    pan(); draw();
  }
  root.onpointerdown = (e) => {
    const el = e.target, node = el.closest('.node')?.node, extra = e.shiftKey || e.ctrlKey || e.metaKey;
    if (el.closest('input,button,label')) { if (node && !picked.has(node)) select([node], extra); return; }
    e.preventDefault(); root.focus({ preventScroll: true }); root.setPointerCapture(e.pointerId);
    const start = [e.clientX, e.clientY];
    if (el.classList.contains('port') && e.button === 0) {
      let { node: n, side, port } = el;
      const old = side === 'inputs' && wires.find(w => w.to === n && w.in === port);
      if (old) { n = old.from; side = 'outputs'; port = old.out; disconnect(old); } // drag a connected input to unplug it
      drag = { kind: 'wire', node: n, side, port };
    } else if (el.wire) { // two presses on one wire delete it (the redraw in between stops the native dblclick)
      const twice = last?.wire === el.wire && e.timeStamp - last.time < 500;
      last = { wire: el.wire, time: e.timeStamp };
      if (twice) disconnect(el.wire); else { select([]); wire = el.wire; draw(); }
    }
    else if (e.button === 1 || e.button === 2 || e.altKey || e.pointerType === 'touch' && !node) drag = { kind: 'pan', start, from: [view.x, view.y] };
    else if (node) {
      if (extra && picked.has(node)) { picked.delete(node); node.el.classList.remove('selected'); return; }
      if (!picked.has(node)) select([node], extra);
      drag = { kind: 'move', start, from: [...picked].map(n => [n, n.x, n.y]) };
    } else { select([], extra); drag = { kind: 'box', start, keep: [...picked] }; }
  };
  root.onpointermove = (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.start?.[0], dy = e.clientY - drag.start?.[1];
    if (drag.kind === 'pan') { view.x = drag.from[0] + dx; view.y = drag.from[1] + dy; pan(); }
    else if (drag.kind === 'move') { for (const [n, x, y] of drag.from) { n.x = x + dx / view.z; n.y = y + dy / view.z; place(n); } draw(); }
    else if (drag.kind === 'wire') {
      const a = at(drag.node, drag.side, drag.port), b = toWorld(e.clientX, e.clientY);
      ghost = drag.side === 'outputs' ? [a, b] : [b, a]; draw();
    } else {
      const r = root.getBoundingClientRect(), x1 = Math.min(e.clientX, drag.start[0]), x2 = Math.max(e.clientX, drag.start[0]), y1 = Math.min(e.clientY, drag.start[1]), y2 = Math.max(e.clientY, drag.start[1]);
      marquee.hidden = false;
      Object.assign(marquee.style, { left: `${x1 - r.left}px`, top: `${y1 - r.top}px`, width: `${x2 - x1}px`, height: `${y2 - y1}px` });
      select([...drag.keep, ...[...nodes.values()].filter(n => { const b = n.el.getBoundingClientRect(); return b.left < x2 && b.right > x1 && b.top < y2 && b.bottom > y1; })]);
    }
  };
  root.onpointerup = root.onpointercancel = (e) => {
    if (drag?.kind === 'wire') {
      const p = document.elementFromPoint(e.clientX, e.clientY);
      if (p?.classList.contains('port') && p.side !== drag.side) {
        if (drag.side === 'outputs') connect(drag.node, drag.port, p.node, p.port);
        else connect(p.node, p.port, drag.node, drag.port);
      }
    }
    drag = ghost = null; marquee.hidden = true; draw();
  };
  root.oncontextmenu = (e) => e.preventDefault();
  root.addEventListener('wheel', (e) => {
    if (e.target.closest('.picks')) return;
    e.preventDefault();
    const r = root.getBoundingClientRect(), z = Math.max(0.35, Math.min(1.6, view.z * Math.exp(-e.deltaY * 0.0015))), k = z / view.z;
    view.x = e.clientX - r.left - (e.clientX - r.left - view.x) * k; view.y = e.clientY - r.top - (e.clientY - r.top - view.y) * k; view.z = z;
    pan(); draw();
  }, { passive: false });
  root.onkeydown = (e) => {
    if (e.target.matches('input[type=number]')) return;
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); removeSelected(); }
    if (e.key === 'a' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); select([...nodes.values()]); }
  };
  const sizes = new ResizeObserver(draw);
  pan();
  return { add, connect, update, fit, removeSelected, nodes: (type) => [...nodes.values()].filter(n => !type || n.type === type), rerender: () => nodes.forEach(render) };
}
