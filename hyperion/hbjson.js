// HBJSON (Honeybee Model) -> flat list of surfaces with resolved Radiance + Energy materials
const SCALE = { Meters: 1, Millimeters: 0.001, Centimeters: 0.01, Feet: 0.3048, Inches: 0.0254 };
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => { const l = Math.hypot(...a); return l > 1e-12 ? a.map(v => v / l) : null; };

function newell(loop) {
  const n = [0, 0, 0];
  loop.forEach((a, i) => {
    const d = cross(sub(a, loop[0]), sub(loop[(i + 1) % loop.length], loop[0]));
    d.forEach((v, k) => n[k] += v);
  });
  return unit(n);
}
const perimeter = (l) => l.reduce((s, p, i) => s + Math.hypot(...sub(l[(i + 1) % l.length], p)), 0);
const area2 = (l) => Math.abs(l.reduce((s, p, i) => { const q = l[(i + 1) % l.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;

// Honeybee generic defaults, used only when the file assigns nothing (approximate, flagged in the UI)
const plastic = (id, v) => ({ type: 'Plastic', identifier: id, r_reflectance: v, g_reflectance: v, b_reflectance: v, specularity: 0, roughness: 0, isDefault: true });
const glass = (id, t) => ({ type: 'Glass', identifier: id, r_transmissivity: t, g_transmissivity: t, b_transmissivity: t, refraction_index: 1.52, isDefault: true });
function fallback(kind, type, exterior) {
  if (kind === 'Aperture') return glass('generic window (default)', exterior ? 0.6975 : 0.9584);
  if (kind === 'Shade') return plastic('generic shade (default)', exterior ? 0.35 : 0.5);
  if (type === 'Floor') return plastic('generic floor (default)', 0.2);
  if (type === 'RoofCeiling') return plastic('generic ceiling (default)', 0.8);
  if (type === 'AirBoundary') return { type: 'Void', identifier: 'air boundary', isDefault: true };
  return plastic(`generic ${kind.toLowerCase()} (default)`, 0.5);
}

export function parseHBJSON(model) {
  if (model?.type !== 'Model') throw new Error('notModel');
  const scale = SCALE[model.units ?? 'Meters'];
  if (!scale) throw new Error(`badUnits|${model.units}`);
  const rad = model.properties?.radiance ?? {}, en = model.properties?.energy ?? {};
  const index = (list) => new Map((list ?? []).map(o => [o.identifier, o]));
  const modifiers = index(rad.modifiers), modSets = index(rad.modifier_sets);
  const materials = index(en.materials), constructions = index(en.constructions), conSets = index(en.construction_sets);
  const warnings = new Set(), surfaces = [], seen = new Set();

  // References are identifiers (abridged); inline objects are accepted too
  const find = (map, ref) => {
    if (!ref || typeof ref === 'object') return ref || null;
    const found = map.get(ref);
    if (!found) warnings.add(`undef|${ref}`);
    return found ?? { identifier: ref, type: 'Undefined' };
  };

  function add(obj, kind, ctx) {
    const g = obj.geometry;
    const boundary = g?.boundary?.map(p => p.map(v => v * scale));
    if (!boundary || boundary.length < 3 || !boundary.every(p => p.length === 3 && p.every(Number.isFinite)))
      throw new Error(`badGeom|${obj.identifier}`);
    const holes = (g.holes ?? []).map(h => h.map(p => p.map(v => v * scale)));
    const normal = newell(boundary);
    if (!normal) { warnings.add(`degenerate|${obj.identifier}`); return; }

    const children = [...(obj.apertures ?? []).map(c => [c, 'Aperture']), ...(obj.doors ?? []).map(c => [c, 'Door'])];
    const childLoops = children.map(([c]) => c.geometry.boundary.map(p => p.map(v => v * scale)));

    // Local 2D frame: u is horizontal (longest edge for horizontal faces)
    let u = unit(cross([0, 0, 1], normal));
    if (!u || Math.abs(normal[2]) > 0.999) {
      const edges = boundary.map((p, i) => sub(boundary[(i + 1) % boundary.length], p));
      u = unit(edges.reduce((a, b) => Math.hypot(...b) > Math.hypot(...a) ? b : a));
    }
    const v = cross(normal, u);
    const to2d = (p) => [dot(sub(p, boundary[0]), u), dot(sub(p, boundary[0]), v)];
    const flat = boundary.map(to2d);
    const span = (k) => Math.max(...flat.map(p => p[k])) - Math.min(...flat.map(p => p[k]));
    const gross = area2(flat) - holes.reduce((s, h) => s + area2(h.map(to2d)), 0);

    const type = kind === 'Face' ? obj.face_type : kind;
    const bc = obj.boundary_condition?.type ?? ctx.parentBC;
    const isGlass = kind === 'Aperture' || (kind === 'Door' && obj.is_glass);
    const exterior = kind === 'Shade' ? ctx.outdoor : bc === 'Outdoors';

    const resolve = (domain, sets, map) => {
      const own = obj.properties?.[domain]?.[domain === 'radiance' ? 'modifier' : 'construction'];
      if (own) return { item: find(map, own), source: 'srcObject' };
      const set = find(sets, ctx.room?.properties?.[domain]?.[domain === 'radiance' ? 'modifier_set' : 'construction_set']);
      const s = domain === 'radiance' ? 'modifier' : 'construction';
      const side = exterior ? 'exterior' : 'interior';
      let group, key;
      if (kind === 'Face') {
        if (type === 'AirBoundary') key = `air_boundary_${s}`;
        else {
          group = { Wall: 'wall_set', Floor: 'floor_set', RoofCeiling: 'roof_ceiling_set' }[type];
          key = domain === 'energy' && bc === 'Ground' ? `ground_${s}` : `${side}_${s}`;
        }
      } else if (kind === 'Aperture') {
        group = 'aperture_set';
        const which = bc === 'Surface' ? 'interior' : ctx.parentType === 'RoofCeiling' ? 'skylight' : obj.is_operable ? 'operable' : 'window';
        key = `${which}_${s}`;
      } else if (kind === 'Door') {
        group = 'door_set';
        key = ctx.parentType === 'RoofCeiling' && exterior ? `overhead_${s}` : `${side}${obj.is_glass ? '_glass' : ''}_${s}`;
      } else if (domain === 'radiance') { group = 'shade_set'; key = `${side}_${s}`; }
      else key = 'shade_construction';
      const ref = (group ? set?.[group] : set)?.[key];
      return ref ? { item: find(map, ref), source: `srcSet|${set.identifier}` } : { item: null, source: 'srcDefault' };
    };

    const r = resolve('radiance', modSets, modifiers);
    let modifier = r.item ?? fallback(isGlass ? 'Aperture' : kind, type, exterior);
    const e = resolve('energy', conSets, constructions);
    const layers = (e.item?.materials ?? []).map(id => find(materials, id));

    // An interior opening is stored once per room; draw it once so transmission is not applied twice
    const partner = obj.boundary_condition?.boundary_condition_objects?.[0];
    const duplicate = kind !== 'Face' && partner && seen.has(partner);
    seen.add(obj.identifier);
    if (!duplicate) surfaces.push({
      id: obj.identifier, name: obj.display_name || obj.identifier, kind, type, bc: bc ?? '—',
      room: ctx.room?.display_name || ctx.room?.identifier || '—', roomId: ctx.room?.identifier, isGlass,
      normal, u, v, boundary, holes, cuts: childLoops,
      width: span(0), height: span(1), perimeter: perimeter(boundary), holePerimeter: holes.reduce((s, h) => s + perimeter(h), 0),
      gross, net: gross - childLoops.reduce((s, l) => s + area2(l.map(to2d)), 0),
      radiance: modifier, radianceSource: r.item ? r.source : 'srcDefault',
      energy: e.item, energySource: e.source, layers
    });

    children.forEach(([c, k]) => add(c, k, { ...ctx, parentType: type, parentBC: bc }));
    shades(obj, ctx);
  }
  function shades(obj, ctx) {
    (obj.outdoor_shades ?? []).forEach(s => add(s, 'Shade', { room: ctx.room, outdoor: true }));
    (obj.indoor_shades ?? []).forEach(s => add(s, 'Shade', { room: ctx.room, outdoor: false }));
  }

  for (const room of model.rooms ?? []) {
    room.faces.forEach(f => add(f, 'Face', { room }));
    shades(room, { room });
  }
  (model.orphaned_faces ?? []).forEach(f => add(f, 'Face', {}));
  (model.orphaned_apertures ?? []).forEach(a => add(a, 'Aperture', {}));
  (model.orphaned_doors ?? []).forEach(d => add(d, 'Door', {}));
  (model.orphaned_shades ?? []).forEach(s => add(s, 'Shade', { outdoor: true }));
  for (const mesh of model.shade_meshes ?? [])
    mesh.geometry.faces.forEach((f, i) => add({ ...mesh, identifier: `${mesh.identifier}_${i}`, geometry: { boundary: f.map(k => mesh.geometry.vertices[k]) } }, 'Shade', { outdoor: true }));

  if (!surfaces.length) throw new Error('noGeom');
  return { name: model.display_name || model.identifier, units: model.units ?? 'Meters', rooms: model.rooms?.length ?? 0, surfaces, warnings: [...warnings] };
}

// Radiance stores transmissivity (tn); convert to normal-incidence transmittance per channel
export function transmittance(tn, n = 1.52) {
  const r = ((n - 1) / (n + 1)) ** 2;
  return (1 - r) ** 2 * tn / (1 - r * r * tn * tn);
}
