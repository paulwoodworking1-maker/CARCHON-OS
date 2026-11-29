'use strict';
// Le meuble en 3D pour une fiche de l'atelier : les pièces de l'étape en bois, le reste en transparence.
//   1. Modèle 3D joint au projet (STEP, Rhino) : pièces reconnues par leur nom (repères ou désignation).
//   2. Caissons calculés par la chaîne de production : meuble reconstruit, repères C, D, E, PL, F numérotés.
//   3. Sinon : les pièces de l'étape posées à plat, à leurs vraies cotes (vue « établi »).
// Format rendu : celui de la visionneuse (public/viewer3d.js), Z vers le haut, en mm.
const fs = require('node:fs');
const { q } = require('./db');

const plain = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();

// « A1, A2, C1–4, H1 / H2 » -> {A1, A2, C1, C2, C3, C4, H1, H2} ; lettres seules -> préfixes.
function repsOf(text) {
  const out = new Set(), pre = new Set();
  for (const m of plain(text).matchAll(/\b([A-Z]{1,4})(\d+)(?:\s*[–-]\s*(\d+))?\b/g)) {
    const a = Number(m[2]), b = m[3] ? Number(m[3]) : a;
    for (let i = a; i <= Math.min(b, a + 200); i++) out.add(`${m[1]}${i}`);
  }
  if (!out.size) for (const m of plain(text).matchAll(/\b([A-Z]{1,3})\b/g)) pre.add(m[1]);
  return { set: out, pre };
}

// Boîte L × P × H posée en (x, y, z) : 8 sommets, 12 triangles.
function box(n, g, x, y, z, dx, dy, dz) {
  const v = [[0, 0, 0], [dx, 0, 0], [dx, dy, 0], [0, dy, 0], [0, 0, dz], [dx, 0, dz], [dx, dy, dz], [0, dy, dz]].flatMap(([a, b, c]) => [x + a, y + b, z + c]);
  const i = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7];
  const d = [dx, dy, dz].sort((p, r) => r - p);
  return { n, g, d, p: v.map((t) => Math.round(t * 10) / 10), i };
}

// Caissons de la chaîne (mêmes règles que la nomenclature) : le meuble assemblé.
function caissons(p, ref) {
  const r = ref(p.ref_id) || { thickness: 19 }, back = ref(p.back_id) || { thickness: 5 };
  const e = r.thickness, b = back.thickness, n = p.caissons, W = p.width, H = p.height, D = p.depth, PL = 80;
  const parts = []; const k = { C: 0, D: 0, E: 0, PL: 0, F: 0 }; const id = (rep) => `${rep}${++k[rep]}`;
  for (let c = 0; c < n; c++) {
    const x = c * W, g = `Caisson ${c + 1}`;
    parts.push(box(id('C'), g, x, 0, 0, e, D, H), box(id('C'), g, x + W - e, 0, 0, e, D, H));
    parts.push(box(id('D'), g, x + e, 0, PL, W - 2 * e, D, e), box(id('D'), g, x + e, 0, H - e, W - 2 * e, D, e));
    const zone = H - PL - 2 * e, pas = zone / (p.shelves + 1);
    for (let s = 1; s <= p.shelves; s++) parts.push(box(id('E'), g, x + e + 1, 25, PL + e + pas * s - e / 2, W - 2 * e - 2, D - 25, e));
    parts.push(box(id('PL'), g, x + e, 20, 0, W - 2 * e, e, PL));
    parts.push(box(id('F'), g, x + e - 2, D - b - 8, PL + e - 2, W - 2 * e + 4, b, H - PL - 2 * e + 4));
  }
  return parts;
}

// Pièces posées à plat, en rangées, à leurs vraies cotes.
function layout(lines) {
  const parts = []; let x = 0, y = 0, row = 0; const GAP = 60, MAXW = 3200;
  for (const l of lines) for (let i = 1; i <= l.qty && parts.length < 120; i++) {
    const L = l.len, P = l.wid;
    if (x + L > MAXW && x > 0) { x = 0; y += row + GAP; row = 0; }
    parts.push({ ...box(`${l.rep}${i}`, l.name, x, y, 0, L, P, l.ep || 19), hl: true });
    x += L + GAP; row = Math.max(row, P);
  }
  return parts;
}

function cadModel(projectId) {
  const doc = q.get("SELECT file FROM documents WHERE project_id = ? AND kind = 'modele3d' ORDER BY id DESC LIMIT 1", projectId)
    || q.get("SELECT f.file FROM quote_files f JOIN quotes x ON x.number = f.number WHERE x.project_id = ? AND f.kind = 'modele3d' ORDER BY f.id DESC LIMIT 1", projectId);
  if (!doc) return null;
  const fp = require('./uploads').filePath(doc.file) + '.view.json';
  if (!fs.existsSync(fp)) return null;
  try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch { return null; }
}

// Modèle de la fiche, avec hl = true sur les pièces de l'étape.
function forStep(step) {
  const { set, pre } = repsOf(`${step.piece} ${step.title}`);
  const words = plain(step.piece).split(/[^A-Z0-9]+/).filter((w) => w.length > 3);
  const match = (name, group) => {
    const N = plain(name);
    if (set.size) return set.has(N) || [...set].some((r) => new RegExp(`(^|[^A-Z0-9])${r}([^0-9]|$)`).test(N));
    if (pre.size) return [...pre].some((r) => new RegExp(`^${r}\\d`).test(N));
    return words.some((w) => N.includes(w) || plain(group).includes(w));
  };
  const cad = cadModel(step.project_id);
  if (cad?.parts?.length) {
    const parts = cad.parts.map((x) => ({ ...x, hl: match(x.n, x.g) }));
    if (!parts.some((x) => x.hl)) parts.forEach((x) => { x.hl = true; });
    return { mode: 'modele', parts, hl: parts.filter((x) => x.hl).length };
  }
  const C = require('./chaine'); const c = C.get(step.project_id);
  if (c && !c.study && c.params?.caissons) {
    const parts = caissons(c.params, C.ref).map((x) => ({ ...x, hl: match(x.n, x.g) }));
    if (!parts.some((x) => x.hl)) parts.forEach((x) => { x.hl = true; });
    return { mode: 'assemble', parts, hl: parts.filter((x) => x.hl).length };
  }
  if (c?.study) {
    const lines = C.studyLines(c.study);
    const mine = lines.filter((l) => (set.size ? [...set].some((r) => r.startsWith(l.rep) && /^\d+$/.test(r.slice(l.rep.length))) : pre.size ? pre.has(l.rep) : words.some((w) => plain(l.name).includes(w))));
    const parts = layout(mine.length ? mine : lines);
    return { mode: 'pieces', parts, hl: parts.length };
  }
  return null;
}

module.exports = { forStep, repsOf, caissons, layout, box };
