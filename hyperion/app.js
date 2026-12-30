import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { parseHBJSON, transmittance } from './hbjson.js';
import { t, tm, setLang, lang } from './i18n.js';
import { generateGrid } from './grid.js';
import { createGraph } from './graph.js';
import { components } from './components.js';
let current, log = ['noSim'];

const $ = (id) => document.getElementById(id);
const canvas = $('scene'), host = canvas.parentElement;
let source; // the uploaded file, byte for byte
// Messages go to the canvas status line
const note = (key, ...args) => status(key, ...args);
const fail = (message) => { const [code, ...rest] = String(message).split('|'); note(code, rest.join('|')); };

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
const scene = new THREE.Scene();
scene.background = new THREE.Color('#0e0f10');
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
const sun = new THREE.DirectionalLight(0xffffff, 1.5);
sun.position.set(3, -5, 8);
scene.add(sun);
const camera = new THREE.PerspectiveCamera(45, 1, 0.05, 5000);
camera.up.set(0, 0, 1); // Z up
camera.position.set(9, -8, 7);
const controls = new OrbitControls(camera, canvas);
const model = new THREE.Group(), highlight = new THREE.Group();
const sensors = new THREE.Group();
scene.add(model, highlight, sensors);
const marks = new THREE.Group();
scene.add(marks);
let graph, picking = null, active = null, modelId = 0; // picking/active: a Sensor Grid node
let pickable = [], home, floorGrid, pinned, hovered, cutaway = false, flat = false;

const SRGB = THREE.SRGBColorSpace, LINEAR = THREE.LinearSRGBColorSpace;
const rgbOf = (m, key) => ['r', 'g', 'b'].map(c => m[`${c}_${key}`] ?? 0);
const LIGHT = new THREE.Vector3(0.4, -0.6, 0.7).normalize();

function makeMaterial(s) {
  const m = s.radiance, type = m.type;
  const shade = flat ? 1 : 0.82 + 0.18 * Math.abs(LIGHT.dot(new THREE.Vector3(...s.normal)));
  const color = (rgb) => new THREE.Color().setRGB(...rgb, SRGB);
  if (type === 'Glass') {
    // Multiplicative filter: background x transmittance, per channel, independent of draw order
    const t = rgbOf(m, 'transmissivity').map(x => transmittance(x, m.refraction_index ?? 1.52));
    return new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(...t, LINEAR), transparent: true, depthWrite: false,
      blending: THREE.CustomBlending, blendSrc: THREE.ZeroFactor, blendDst: THREE.SrcColorFactor, toneMapped: false });
  }
  if (type === 'Metal' || type === 'Mirror') {
    const mirror = type === 'Mirror';
    return new THREE.MeshStandardMaterial({ color: color(rgbOf(m, 'reflectance')),
      metalness: mirror ? 1 : m.specularity ?? 0, roughness: mirror ? 0 : Math.sqrt(m.roughness ?? 0) });
  }
  if (type === 'Glow' || type === 'Light') {
    const e = rgbOf(m, type === 'Glow' ? 'emittance' : 'emittance');
    const peak = Math.max(...e, 1);
    return new THREE.MeshBasicMaterial({ color: color(e.map(x => x / peak)) });
  }
  if (type === 'Plastic' || type === 'Trans') {
    const out = new THREE.MeshBasicMaterial({ color: color(rgbOf(m, 'reflectance')).multiplyScalar(1) });
    if (shade < 1) out.color.setRGB(...rgbOf(m, 'reflectance').map(x => x * shade), SRGB);
    if (type === 'Trans' && m.transmitted_diff > 0) Object.assign(out, { transparent: true, depthWrite: false, opacity: 1 - m.transmitted_diff });
    return out;
  }
  // Void, BSDF, undefined: no RGB in the file, shown as a faint neutral surface
  return new THREE.MeshBasicMaterial({ color: 0xcc66cc, transparent: true, opacity: 0.2, depthWrite: false });
}

function geometryOf(s) {
  const origin = new THREE.Vector3(...s.boundary[0]), u = new THREE.Vector3(...s.u), v = new THREE.Vector3(...s.v);
  const to2d = (p) => { const d = new THREE.Vector3(...p).sub(origin); return new THREE.Vector2(d.dot(u), d.dot(v)); };
  const contour = s.boundary.map(to2d);
  // Openings are cut out of the parent, shrunk 1 mm so a door touching the floor edge still triangulates
  const cuts = s.cuts.map(loop => {
    const pts = loop.map(to2d), c = pts.reduce((a, p) => a.add(p), new THREE.Vector2()).divideScalar(pts.length);
    return pts.map(p => p.clone().addScaledVector(c.clone().sub(p).normalize(), 0.001));
  });
  const holes = [...s.holes.map(h => h.map(to2d)), ...cuts];
  const faces = THREE.ShapeUtils.triangulateShape(contour, holes); // may drop a duplicated end point from the arrays
  const all = [contour, ...holes].flat();
  const points = [];
  for (const [a, b, c] of faces) {
    const ccw = (all[b].x - all[a].x) * (all[c].y - all[a].y) - (all[b].y - all[a].y) * (all[c].x - all[a].x) > 0;
    for (const i of ccw ? [a, b, c] : [a, c, b]) points.push(...origin.clone().addScaledVector(u, all[i].x).addScaledVector(v, all[i].y));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
  g.computeVertexNormals();
  return g;
}

const outline = (loop, color) => new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(loop.map(p => new THREE.Vector3(...p))), new THREE.LineBasicMaterial({ color }));
const empty = (group) => { group.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); }); group.clear(); };

function paint() {
  for (const mesh of pickable) {
    mesh.material.dispose();
    mesh.material = makeMaterial(mesh.userData);
    // Honeybee normals point outward: BackSide removes the walls nearest the camera
    mesh.material.side = cutaway && mesh.userData.kind !== 'Shade' ? THREE.BackSide : THREE.DoubleSide;
    mesh.material.polygonOffset = true;
    mesh.material.polygonOffsetFactor = mesh.userData.kind === 'Face' ? 1 : -1;
  }
}

function resetView() {
  if (!home) return;
  camera.position.copy(home.position);
  controls.target.copy(home.target);
  controls.update();
}

function show(data, fileName) {
  empty(model); empty(highlight);
  modelId++;
  current = { data, fileName };
  pick3d(null);
  for (const n of graph.nodes('grid')) { n.data.selection.clear(); n.data.live = false; }
  pinned = hovered = null;
  pickable = data.surfaces.map(s => {
    const mesh = new THREE.Mesh(geometryOf(s));
    mesh.userData = s;
    model.add(mesh, outline(s.boundary, s.isGlass ? 0x4beeee : 0x5b6068));
    return mesh;
  });
  paint();
  const box = new THREE.Box3().setFromPoints(data.surfaces.flatMap(s => s.boundary.map(p => new THREE.Vector3(...p))));
  const centre = box.getCenter(new THREE.Vector3()), size = Math.max(box.getSize(new THREE.Vector3()).length(), 2);
  home = { target: centre, position: centre.clone().add(new THREE.Vector3(0.8, -1.1, 0.7).multiplyScalar(size)) };
  camera.far = size * 20;
  camera.updateProjectionMatrix();
  if (floorGrid) { scene.remove(floorGrid); floorGrid.geometry.dispose(); }
  const cells = Math.ceil(size) + 4;
  floorGrid = new THREE.GridHelper(cells, cells, 0x3a3d42, 0x26282c);
  floorGrid.rotation.x = Math.PI / 2;
  floorGrid.position.set(Math.round(centre.x), Math.round(centre.y), box.min.z - 0.01);
  floorGrid.visible = groundOn;
  scene.add(floorGrid);
  resetView();

  $('empty').hidden = true;
  info();
  graph.nodes('grid').forEach(graph.update);
  drawMarks();
}
function info() {
  $('projectName').textContent = current?.fileName ?? t('noModel');
  $('props').replaceChildren();
  if (!current) return;
  const { data } = current;
  row('props', t('model'), data.name);
  row('props', t('rooms'), data.rooms);
  row('props', t('surfaces'), data.surfaces.length);
  row('props', t('units'), t('shownM', data.units));
  data.warnings.forEach(w => row('props', '⚠', tm(w)));
  inspect(pinned);
}

const el = (tag, props) => Object.assign(document.createElement(tag), props);
let section; // surface rows go into the latest section
const row = (parent, a, b) => {
  const div = el('div', { className: 'stat' });
  div.append(el('span', { textContent: a }), el('span', { textContent: b, dir: 'auto' }));
  (parent === 'surface' ? section : $(parent)).append(div);
  return div;
};
const heading = (text) => {
  section = el('section');
  section.append(el('h3', { textContent: text }));
  $('surface').append(section);
};
const label = (k) => (k[0].toUpperCase() + k.slice(1)).replaceAll('_', ' ');
const fmt = (x) => typeof x === 'number' ? +x.toFixed(4) : typeof x === 'object' ? JSON.stringify(x) : String(x);
const fields = (obj) => Object.entries(obj ?? {}).forEach(([k, val]) => {
  if (val != null && !['type', 'identifier', 'display_name', 'materials', 'dependencies', 'isDefault', 'user_data'].includes(k) && !/_data$/.test(k)) row('surface', label(k), fmt(val));
});

function inspect(s) {
  $('surface').replaceChildren();
  if (!s) return $('surface').append(el('section', { textContent: t(pickable.length ? 'hoverHint' : 'noLoaded') }));
  $('surface').append(el('h2', { textContent: `${s.name}${s === pinned ? ` · ${t('pinned')}` : ''}`, dir: 'auto' }));
  heading(t('geometry'));
  row('surface', t('object'), s.kind === 'Face' ? s.type : s.kind);
  row('surface', t('room'), s.room);
  row('surface', t('boundary'), s.bc);
  row('surface', t('size'), `${s.width.toFixed(2)} × ${s.height.toFixed(2)} m`);
  row('surface', t('perimeter'), `${s.perimeter.toFixed(2)} m`);
  if (s.holePerimeter) row('surface', t('holePer'), `${s.holePerimeter.toFixed(2)} m`);
  row('surface', t('gross'), `${s.gross.toFixed(2)} m²`);
  if (s.cuts.length) row('surface', t('net'), `${s.net.toFixed(2)} m²`);

  const m = s.radiance;
  heading(t('radiance'));
  row('surface', t('name'), m.identifier);
  row('surface', t('type'), m.type);
  row('surface', t('source'), tm(s.radianceSource));
  const key = m.type === 'Glass' ? 'transmissivity' : 'reflectance';
  if (`r_${key}` in m) {
    const rgb = rgbOf(m, key);
    const line = row('surface', 'RGB (0–255)', rgb.map(x => Math.round(x * 255)).join(', '));
    const chip = el('i', { className: 'chip' });
    chip.style.background = `rgb(${rgb.map(x => x * 255).join(',')})`;
    line.lastChild.prepend(chip);
  }
  fields(m);
  if (m.type === 'Glass') {
    const t = rgbOf(m, 'transmissivity').map(x => transmittance(x, m.refraction_index ?? 1.52));
    row('surface', t('trans'), t.map(x => x.toFixed(3)).join(', '));
    row('surface', t('vlt'), `${((0.265 * t[0] + 0.67 * t[1] + 0.065 * t[2]) * 100).toFixed(1)} %`);
  }

  heading(t('energy'));
  if (!s.energy) return row('surface', t('construction'), t('srcDefault'));
  row('surface', t('name'), s.energy.identifier);
  row('surface', t('type'), s.energy.type.replace('Abridged', ''));
  row('surface', t('source'), tm(s.energySource));
  fields(s.energy);
  s.layers.forEach((layer, i) => {
    heading(t('layer', i + 1, layer.identifier));
    row('surface', t('type'), layer.type);
    fields(layer);
  });
}

const ray = new THREE.Raycaster();
function pick(e) {
  const b = canvas.getBoundingClientRect();
  ray.setFromCamera(new THREE.Vector2(((e.clientX - b.left) / b.width) * 2 - 1, -((e.clientY - b.top) / b.height) * 2 + 1), camera);
  return ray.intersectObjects(pickable)[0];
}
function hover(e) {
  const hit = e && pick(e), s = hit?.object.userData ?? null, tip = $('tip');
  tip.hidden = !s;
  if (s) {
    const b = canvas.getBoundingClientRect();
    tip.replaceChildren(el('small', { textContent: s.name, dir: 'auto' }), el('b', { textContent: `${s.gross.toFixed(2)} m²`, dir: 'ltr' }), el('small', { textContent: s.radiance.identifier, dir: 'auto' }));
    tip.style.left = `${e.clientX - b.left + 14}px`;
    tip.style.top = `${e.clientY - b.top + 14}px`;
  }
  $('coords').textContent = hit ? `X ${hit.point.x.toFixed(2)}  Y ${hit.point.y.toFixed(2)}  Z ${hit.point.z.toFixed(2)}` : 'X —  Y —  Z —';
  if (s === hovered) return;
  hovered = s;
  empty(highlight);
  if (s) highlight.add(outline(s.boundary, 0xffffff));
  if (!pinned) inspect(s);
}
canvas.addEventListener('pointermove', hover);
canvas.addEventListener('pointerleave', () => hover(null));
let down;
canvas.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
canvas.addEventListener('click', (e) => {
  if (Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4) return; // it was an orbit drag
  const s = pick(e)?.object.userData ?? null;
  if (picking) {
    if (!s) return;
    const chosen = picking.data.selection;
    if (!chosen.delete(s.id)) chosen.set(s.id, false);
    return graph.update(picking);
  }
  pinned = s;
  inspect(pinned);
});

async function upload(file) {
  if (!file) return;
  try {
    if (!file.name.toLowerCase().endsWith('.hbjson')) throw new Error('onlyHbjson');
    const bytes = new Uint8Array(await file.arrayBuffer());
    show(parseHBJSON(JSON.parse(new TextDecoder().decode(bytes))), file.name); // parsing finishes before the old model is cleared
    source = { bytes, name: file.name };
  } catch (e) {
    note('openFail', tm(e.message));
  }
}
$('uploadBtn').onclick = () => $('file').click();
$('file').onchange = (e) => { upload(e.target.files[0]); e.target.value = ''; };
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => { e.preventDefault(); upload(e.dataTransfer.files[0]); });

$('resetBtn').onclick = resetView;
let groundOn = true;
function toggles() {
  for (const [id, key, on] of [['gridBtn', 'ground', groundOn], ['cutBtn', 'cutaway', cutaway], ['flatBtn', 'exact', flat]]) {
    $(id).textContent = `${t(key)}: ${t(on ? 'on' : 'off')}`;
    $(id).setAttribute('aria-pressed', on);
  }
}
$('gridBtn').onclick = () => { groundOn = !groundOn; if (floorGrid) floorGrid.visible = groundOn; toggles(); };
$('cutBtn').onclick = () => { cutaway = !cutaway; toggles(); paint(); };
$('flatBtn').onclick = () => { flat = !flat; toggles(); paint(); };

let autoCut = false;
// Round sensor marker with a dark rim, readable on light and dark surfaces
const dot = (() => {
  const c = Object.assign(document.createElement('canvas'), { width: 32, height: 32 }), g = c.getContext('2d');
  g.beginPath(); g.arc(16, 16, 12, 0, 7); g.fillStyle = '#fff'; g.fill();
  g.lineWidth = 5; g.strokeStyle = '#111'; g.stroke();
  return new THREE.CanvasTexture(c);
})();
// Preview of the most recently edited grid component's targets and sensor side
function drawMarks() {
  empty(marks);
  if (!active) return;
  const d = active.data, length = Math.max(d.params.height || 0, 0.3);
  for (const mesh of pickable) {
    const s = mesh.userData;
    if (d.mode === 'auto' ? !(s.kind === 'Face' && s.type === 'Floor') : !d.selection.has(s.id)) continue;
    const reversed = d.flip !== (d.mode === 'custom' && d.selection.get(s.id));
    const dir = new THREE.Vector3(...s.normal).multiplyScalar((s.kind === 'Shade') !== reversed ? 1 : -1);
    const centre = s.boundary.reduce((sum, p) => sum.add(new THREE.Vector3(...p)), new THREE.Vector3()).divideScalar(s.boundary.length);
    marks.add(new THREE.ArrowHelper(dir, centre, length, 0xffffff, 0.18, 0.1));
    if (d.mode === 'custom') marks.add(outline(s.boundary, 0xffffff), new THREE.Mesh(mesh.geometry.clone(), new THREE.MeshBasicMaterial({ color: 0xf0601e,
      transparent: true, opacity: 0.35, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -3 })));
  }
}
function pick3d(node) {
  const before = picking;
  picking = node;
  if (node) active = node;
  if (!!picking !== cutaway && (picking || autoCut)) { autoCut = !!picking; $('cutBtn').click(); } // open the room so inner faces are clickable
  for (const n of [before, node]) if (n) drawPicks(n);
  drawMarks();
}
function drawPicks(n) {
  const { pickBtn, count, list } = n.ui, chosen = n.data.selection;
  pickBtn.textContent = t(picking === n ? 'done' : 'select');
  pickBtn.setAttribute('aria-pressed', picking === n);
  count.textContent = picking === n && !chosen.size ? t('pickHint') : t('picked', chosen.size);
  list.replaceChildren(...[...chosen].map(([id, own]) => {
    const line = el('div', { className: 'pickrow' });
    const turn = el('button', { className: 'btn', textContent: '⇅', title: t('flipOne') });
    turn.setAttribute('aria-pressed', own);
    turn.onclick = () => { chosen.set(id, !own); graph.update(n); };
    const drop = el('button', { className: 'btn', textContent: '×', title: t('remove') });
    drop.onclick = () => { chosen.delete(id); graph.update(n); };
    line.append(el('span', { textContent: pickable.find(m => m.userData.id === id)?.userData.name ?? id, dir: 'auto' }), turn, drop);
    return line;
  }));
}
window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && picking) pick3d(null); });

const status = (...next) => { log = next; $('simlog').textContent = t(log[0], ...log.slice(1)); };
const request = (d) => ({ spacing: d.params.spacing, height: d.params.height, wallOffset: d.params.wall, mode: d.mode, flip: d.flip,
  surfaces: [...d.selection].map(([id, flip]) => ({ id, flip })) });
function discard(n) {
  if (n.data.group) { empty(n.data.group); sensors.remove(n.data.group); n.data.group = null; }
}
// Any change to a grid's inputs removes its stale result; once generated, it recomputes by itself
function changed(n) {
  const d = n.data, key = JSON.stringify([modelId, request(d)]);
  if (key === d.key) return;
  const fresh = d.key === undefined;
  d.key = key; d.rev++; d.result = null;
  discard(n);
  clearTimeout(d.timer);
  if (d.live) d.timer = setTimeout(() => generate(n), 500);
  if (!fresh) { active = n; drawMarks(); status('noSim'); }
}
async function generate(n) {
  const d = n.data, model = source;
  if (d.busy) return;
  if (!model) return status('needModel');
  const { spacing, height, wallOffset } = request(d);
  if (!(spacing >= 0.05 && height >= 0 && wallOffset >= 0)) return status('badInput');
  if (d.mode === 'custom' && !d.selection.size) return status('needPick');
  const at = d.rev;
  d.busy = true; d.live = true; active = n; drawMarks();
  graph.update(n);
  status('generating');
  let r;
  await new Promise(done => setTimeout(done, 30)); // lets the status line repaint
  try { r = generateGrid(current.data.surfaces, request(d)); }
  catch (e) { r = { error: e.message === 'tooMany' ? e.message : `gridFail|${e.message}` }; }
  d.busy = false;
  if (!graph.nodes('grid').includes(n)) return;
  if (at !== d.rev) { graph.update(n); return d.live ? generate(n) : status('noSim'); }
  if (r.error) { d.live = false; graph.update(n); const [code, detail] = r.error.split('|'); fail(r.error); return status(code, detail); }
  discard(n);
  d.group = new THREE.Group();
  sensors.add(d.group);
  let count = 0;
  for (const g of r.grids) {
    count += g.points.length;
    const points = new THREE.BufferGeometry().setFromPoints(g.points.map(p => new THREE.Vector3(...p)));
    d.group.add(new THREE.Points(points, new THREE.PointsMaterial({ color: 0xff7a1f, size: 10, map: dot, alphaTest: 0.5, sizeAttenuation: false, depthTest: false })));
    const edges = g.faces.flatMap(f => f.flatMap((v, i) => [v, f[(i + 1) % f.length]])).map(i => new THREE.Vector3(...g.vertices[i]));
    d.group.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(edges), new THREE.LineBasicMaterial({ color: 0xff7a1f, transparent: true, opacity: 0.95 })));
  }
  d.result = { grids: r.grids };
  graph.update(n);
  status('gridDone', count, r.grids.length, r.empty);
}
function drop(n) {
  clearTimeout(n.data.timer);
  discard(n);
  if (picking === n) pick3d(null);
  if (active === n) { active = null; drawMarks(); }
}

const types = components({ t, el, generate, changed, drop, drawPicks, pick: pick3d, picking: () => picking, get graph() { return graph; } });
graph = createGraph($('graph'), types, t);
function toolbar() {
  $('addBar').replaceChildren(...Object.entries(types).map(([type, def]) => el('button', { className: 'btn accent', textContent: `+ ${t(def.title)}`, onclick: () => graph.add(type) })));
  $('delBtn').textContent = t('del');
}
$('delBtn').onclick = () => graph.removeSelected();
$('fitBtn').onclick = () => graph.fit();

function applyLang(next) {
  setLang(next);
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'fa' ? 'rtl' : 'ltr';
  for (const [attr, set] of [['i18n', (n, v) => { n.textContent = v; }], ['i18n-ph', (n, v) => { n.placeholder = v; }], ['i18n-title', (n, v) => { n.title = v; }], ['i18n-aria', (n, v) => n.setAttribute('aria-label', v)]])
    for (const n of document.querySelectorAll(`[data-${attr}]`)) set(n, t(n.getAttribute(`data-${attr}`)));
  toggles(); info(); inspect(pinned); graph.rerender(); toolbar(); status(...log);
  $('lang').value = lang;
  try { localStorage.setItem('lang', lang); } catch { /* not remembered */ }
}
$('lang').onchange = (e) => applyLang(e.target.value);


// ---- Download the uploaded model, unchanged ----
$('saveBtn').onclick = () => {
  if (!source) return note('nothing');
  const url = URL.createObjectURL(new Blob([source.bytes], { type: 'application/json' }));
  el('a', { href: url, download: source.name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

// ---- Resizable panels ----
const main = document.querySelector('.main');
const panes = {
  right: { bar: $('splitRight'), pane: document.querySelector('.side'), other: null, min: 220, sign: -1 }
};
function setWidth(key, width) {
  const p = panes[key];
  const max = main.clientWidth - 390; // keeps 360 px for the viewport
  const w = Math.round(Math.max(p.min, Math.min(width, max)));
  main.style.setProperty(`--${key}`, `${w}px`);
  try { localStorage.setItem(`pane-${key}`, w); } catch { /* not remembered */ }
}
for (const [key, p] of Object.entries(panes)) {
  let from;
  p.bar.onpointerdown = (e) => {
    e.preventDefault();
    from = { x: e.clientX, w: p.pane.offsetWidth };
    p.bar.setPointerCapture(e.pointerId);
    p.bar.classList.add('drag'); document.body.classList.add('resizing');
  };
  p.bar.onpointermove = (e) => { if (from) setWidth(key, from.w + p.sign * (document.dir === 'rtl' ? -1 : 1) * (e.clientX - from.x)); };
  p.bar.onlostpointercapture = () => { from = null; p.bar.classList.remove('drag'); document.body.classList.remove('resizing'); };
  p.bar.onkeydown = (e) => {
    const step = { ArrowLeft: -20, ArrowRight: 20 }[e.key] * (document.dir === 'rtl' ? -1 : 1);
    if (step) { e.preventDefault(); setWidth(key, p.pane.offsetWidth + p.sign * step); }
  };
  p.bar.ondblclick = () => setWidth(key, 290);
  try { const saved = +localStorage.getItem(`pane-${key}`); if (saved) setWidth(key, saved); } catch { /* default width */ }
}
window.addEventListener('resize', () => { for (const [key, p] of Object.entries(panes)) setWidth(key, p.pane.offsetWidth); });

// ---- Canvas height ----
const bar = $('splitCanvas'), workspace = bar.parentElement, simbar = workspace.querySelector('.simbar');
function setCanvas(height) {
  const h = Math.round(Math.max(140, Math.min(height, workspace.clientHeight - bar.offsetHeight - 220))); // viewport keeps 220 px
  workspace.style.setProperty('--canvas', `${h}px`);
  try { localStorage.setItem('pane-canvas', h); } catch { /* not remembered */ }
}
let grab;
bar.onpointerdown = (e) => {
  e.preventDefault();
  grab = { y: e.clientY, h: simbar.offsetHeight };
  bar.setPointerCapture(e.pointerId);
  bar.classList.add('drag'); document.body.classList.add('resizing');
};
bar.onpointermove = (e) => { if (grab) setCanvas(grab.h + grab.y - e.clientY); };
bar.onlostpointercapture = () => { grab = null; bar.classList.remove('drag'); document.body.classList.remove('resizing'); };
bar.onkeydown = (e) => {
  const step = { ArrowUp: 20, ArrowDown: -20 }[e.key];
  if (step) { e.preventDefault(); setCanvas(simbar.offsetHeight + step); }
};
bar.ondblclick = () => { workspace.style.removeProperty('--canvas'); try { localStorage.removeItem('pane-canvas'); } catch { /* nothing stored */ } };
try { const stored = +localStorage.getItem('pane-canvas'); if (stored) setCanvas(stored); } catch { /* default height */ }

new ResizeObserver(() => {
  renderer.setSize(host.clientWidth, host.clientHeight, false);
  camera.aspect = host.clientWidth / host.clientHeight;
  camera.updateProjectionMatrix();
}).observe(host);
const AXES = [['X', '#FF619A', new THREE.Vector3(1, 0, 0)], ['Y', '#BBE570', new THREE.Vector3(0, 1, 0)], ['Z', '#4BEEEE', new THREE.Vector3(0, 0, 1)]];
let lastView = '';
function drawAxes() {
  const key = camera.quaternion.toArray().join();
  if (key === lastView) return;
  lastView = key;
  const inverse = camera.quaternion.clone().invert();
  $('axes').innerHTML = AXES.map(([name, color, axis]) => {
    const v = axis.clone().applyQuaternion(inverse), x = v.x * 24, y = -v.y * 24;
    return `<path d="M0 0L${x} ${y}" stroke="${color}" stroke-width="2"/><text x="${x * 1.35}" y="${y * 1.35 + 3}" fill="${color}" text-anchor="middle">${name}</text>`;
  }).join('');
}
renderer.setAnimationLoop(() => { drawAxes(); renderer.render(scene, camera); });
let saved = 'en';
try { saved = localStorage.getItem('lang') || 'en'; } catch { /* default */ }
applyLang(saved);
const first = [graph.add('slider', 0, 20), graph.add('grid', 370, 0)];
graph.connect(first[0], 'out', first[1], 'spacing');
requestAnimationFrame(graph.fit);
