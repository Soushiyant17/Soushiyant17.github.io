// Component definitions. To add a type, add an entry here; the toolbar and engine pick it up.
export function components(app) {
  const { t, el } = app;
  const field = (body, text, props, onchange) => {
    const line = body.appendChild(el('label', { className: 'field' }));
    const name = line.appendChild(el('span', { textContent: text }));
    const box = line.appendChild(el('input', { dir: 'ltr', ...props }));
    box.onchange = () => onchange(box);
    return { line, name, box };
  };
  const check = (body, type, text, checked, onchange, name = '') => {
    const line = body.appendChild(el('label', { className: 'check' }));
    const box = line.appendChild(el('input', { type, name, checked }));
    line.append(el('span', { textContent: text }));
    box.onchange = () => onchange(box.checked);
  };
  const button = (body, cls, text, onclick) => body.appendChild(el('button', { className: `btn ${cls}`, textContent: text, onclick }));

  return {
    slider: {
      title: 'slider', compact: true, inputs: [{ id: 'in', type: 'number', label: 'value' }], outputs: [{ id: 'out', type: 'number', label: 'value' }],
      data: () => ({ value: 0.5, min: 0, max: 2 }),
      render(n, body) {
        const d = n.data, set = (v) => { if (Number.isFinite(v)) { d.value = v; d.min = Math.min(d.min, v); d.max = Math.max(d.max, v); } app.graph.update(n); };
        const box = (key, onchange) => body.appendChild(el('input', { type: 'number', step: 'any', title: t(key), ariaLabel: t(key), onchange: (e) => onchange(e.target.valueAsNumber) }));
        const bound = (key) => box(key, v => {
          if (Number.isFinite(v)) d[key] = v;
          if (d.max < d.min) d[key === 'min' ? 'max' : 'min'] = d[key];
          set(Math.min(d.max, Math.max(d.min, d.value)));
        });
        const min = bound('min');
        const range = body.appendChild(el('input', { type: 'range', step: 0.01, ariaLabel: t('value'), oninput: () => set(+range.value) }));
        const max = bound('max'), value = box('value', set);
        value.className = 'val';
        n.ui = { range, value, min, max };
      },
      sync(n, input) {
        const d = n.data, wired = input('in'), v = wired ?? d.value;
        Object.assign(n.ui.range, { min: Math.min(d.min, v), max: Math.max(d.max, v) });
        n.ui.range.value = n.ui.value.value = v;
        n.ui.min.value = d.min; n.ui.max.value = d.max;
        n.ui.range.disabled = n.ui.value.disabled = wired != null;
      },
      output: (n, input) => input('in') ?? n.data.value
    },
    grid: {
      title: 'grid', outputs: [{ id: 'grid', type: 'grid', label: 'gridPort' }],
      inputs: [{ id: 'spacing', type: 'number', label: 'spacingPort' }, { id: 'height', type: 'number', label: 'heightPort' }],
      data: () => ({ mode: 'auto', flip: false, spacing: 0.5, height: 0.76, wall: 0.5, selection: new Map(), result: null, live: false, rev: 0 }),
      render(n, body) {
        const d = n.data, set = (key, v) => { d[key] = v; app.graph.update(n); };
        for (const [mode, key] of [['auto', 'mode1'], ['custom', 'mode2']]) check(body, 'radio', t(key), d.mode === mode, () => { app.pick(mode === 'custom' ? n : null); set('mode', mode); }, `mode${n.id}`);
        const custom = body.appendChild(el('div', {})), tools = custom.appendChild(el('div', { className: 'tools' }));
        const pickBtn = button(tools, 'accent', '', () => app.pick(app.picking() === n ? null : n));
        button(tools, '', t('clear'), () => { d.selection.clear(); app.graph.update(n); });
        const count = custom.appendChild(el('div', { className: 'note' })), list = custom.appendChild(el('div', { className: 'picks' }));
        check(body, 'checkbox', t('flip'), d.flip, v => set('flip', v));
        const boxes = {};
        for (const key of ['spacing', 'height', 'wall']) boxes[key] = field(body, t(key), { type: 'number', step: 0.01, min: 0 }, b => set(key, b.valueAsNumber));
        const foot = body.appendChild(el('div', { className: 'sfoot' }));
        foot.append(el('span', { className: 'note' }));
        const run = button(foot, 'primary', t('generate'), () => app.generate(n));
        n.ui = { custom, pickBtn, count, list, boxes, run, info: foot.firstChild };
      },
      sync(n, input) {
        const d = n.data, { ui } = n, custom = d.mode === 'custom';
        d.params = {};
        for (const [key, f] of Object.entries(ui.boxes)) {
          const wired = input(key);
          d.params[key] = wired ?? d[key];
          f.box.value = d.params[key];
          f.box.disabled = wired != null || key === 'wall' && custom;
        }
        ui.boxes.height.name.textContent = t(custom ? 'offset' : 'height');
        ui.custom.hidden = !custom;
        app.changed(n); // drops a stale grid
        app.drawPicks(n);
        ui.run.disabled = !!d.busy;
        ui.info.textContent = d.result ? t('sensorCount', d.result.grids.reduce((a, g) => a + g.points.length, 0)) : '';
      },
      output: (n) => n.data.result,
      remove: (n) => app.drop(n)
    }
  };
}
