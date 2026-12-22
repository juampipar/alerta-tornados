// ⛈️ Tormenta fuerte o granizo hacia TU ubicación (no solo tornados).
// Junta tres fuentes y dice qué tan seguro es, para no dar falsas alarmas:
//  1. Avisos a corto plazo del SMN que cubren tu punto (lo más confiable: lo emite un meteorólogo mirando el radar).
//  2. Núcleos del satélite GOES-19 (nowcast.json): dónde está cada tormenta ahora, hacia dónde va, si crece,
//     si tiene topes muy fríos o que sobresalen y si los rayos dan un salto.
//  3. El ambiente pronosticado en el pueblo más cercano (energía y cizalla): sin energía no hay granizo grande.
// El satélite NO ve el granizo: da señales. Por eso nunca decimos "seguro que graniza" sin un aviso oficial.
import { km, rumbo, bearingTo, coreAt } from './risk.mjs';

export const RADIO_KM = 20; // ancho del núcleo de lluvia y granizo + error de posición
export const HORIZONTE_MIN = 120; // más allá, una tormenta cambia demasiado
const ANG = { norte: 0, noreste: 45, este: 90, sudeste: 135, sur: 180, sudoeste: 225, oeste: 270, noroeste: 315 };
const angDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);

export function inPoly([lat, lon], poly) {
  let ins = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [yi, xi] = poly[i], [yj, xj] = poly[j];
    if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) ins = !ins;
  }
  return ins;
}
const cubre = (a, p) => a.areas.some((ar) => ar.polygons.some((poly) => inPoly([p.lat, p.lon], poly)));
const esTormenta = (a) => /tormenta|granizo|convectiv|corto plazo/i.test(`${a.event} ${a.headline} ${a.description}`);
const nombraGranizo = (a) => /granizo/i.test(`${a.event} ${a.headline} ${a.description}`);

// Energía (CAPE) y cizalla 0–6 km pronosticadas en el pueblo más cercano, a la hora más cercana.
export function ambienteEn(data, p, t = Date.now()) {
  if (!data?.towns?.length || !data.times?.length) return null;
  const town = data.towns.reduce((a, b) => (km(p, b) < km(p, a) ? b : a));
  if (km(p, town) > 80) return null;
  // data.times está en hora argentina (UTC−3) sin zona.
  const i = data.times.reduce((best, s, k) => {
    const d = Math.abs(Date.parse(s + ':00-03:00') - t);
    return d < best.d ? { k, d } : best;
  }, { k: -1, d: Infinity });
  if (i.k < 0 || i.d > 3 * 3600e3) return null;
  return { pueblo: town.name, cape: town.cape?.[i.k] ?? null, shear: town.shear?.[i.k] ?? null };
}

/**
 * 🌪️ Chances de que ESTA tormenta dé un tornado: el ambiente donde está (índice del pronóstico en el pueblo y la
 * celda más cercanos, a esta hora; mide giro cerca del suelo, base de nube, energía y viento) más sus señales en el
 * satélite (aislada o punta norte, topes que sobresalen, salto de rayos, muy fuerte).
 * Sin pronóstico cerca devuelve null (no se puede decir).
 */
export function potencialTornado(c, data, t = Date.now(), extra = {}) {
  if (!data?.times?.length) return null;
  const i = data.times.reduce((best, s, k) => { const d = Math.abs(Date.parse(s + ':00-03:00') - t); return d < best.d ? { k, d } : best; }, { k: -1, d: Infinity });
  if (i.k < 0 || i.d > 3 * 3600e3) return null;
  // Lo mejor de la hora actual y la próxima (la tormenta se mueve hacia ambientes que pueden cambiar).
  const at = (arr) => Math.max(arr?.[i.k] ?? 0, arr?.[i.k + 1] ?? 0);
  let env = 0, town = null;
  for (const tw of data.towns ?? []) if (km(c, tw) <= 60 && at(tw.score) >= env) { env = at(tw.score); town = tw; }
  (data.grid?.pts ?? []).forEach(([lat, lon], k) => { if (km(c, { lat, lon }) <= 50) env = Math.max(env, at(data.grid.score[k])); });
  if (!town && !(data.grid?.pts ?? []).some(([lat, lon]) => km(c, { lat, lon }) <= 50)) return null;
  const motivos = [];
  let p = env >= 65 ? 3 : env >= 50 ? 2 : env >= 35 ? 1 : 0;
  motivos.push(`ambiente ${env}/100${env >= 65 ? ' (muy favorable)' : env >= 50 ? ' (favorable)' : env >= 35 ? ' (regular)' : ' (desfavorable)'}`);
  if (town) {
    const srh = Math.max(0, -(town.srh?.[i.k] ?? 0)), lcl = town.lcl?.[i.k];
    if (srh >= 150) motivos.push(`giro cerca del suelo alto (${srh})`); else if (srh < 75) { p -= 1; motivos.push(`poco giro cerca del suelo (${srh})`); }
    if (lcl != null && lcl > 1500) { p -= 1; motivos.push(`base de nube alta (${lcl} m)`); }
  }
  if (extra.aislada) { p += 1; motivos.push('aislada'); } else if (extra.puntaNorte) { p += 1; motivos.push('punta norte del grupo'); }
  if (c.topes_sobresalientes > 0) { p += 1; motivos.push('topes que sobresalen'); }
  if (c.salto_rayos) { p += 1; motivos.push('salto de rayos'); }
  if (c.fuerza === 'muy fuerte') p += 1;
  const nivel = env < 45 ? 'baja' : p >= 5 ? 'alta' : p >= 3 ? 'media' : 'baja';
  return { nivel, env, motivos };
}

// Cuánto se parece a una tormenta con granizo. Devuelve el nivel y las señales que lo explican.
export function granizo(c, amb, avisoGranizo) {
  const s = [];
  let p = 0;
  if (avisoGranizo) { p += 2; s.push('el aviso del SMN nombra granizo'); }
  if (c) {
    if (c.topes_sobresalientes > 0) { p += 2; s.push('topes que sobresalen (corriente ascendente muy fuerte)'); }
    if (c.salto_rayos) { p += 2; s.push(`salto de rayos (${c.rayos_10min} en 10 min, antes ${c.rayos_10min_antes})`); }
    else if (c.rayos_10min >= 40) { p += 1; s.push(`muchos rayos (${c.rayos_10min} en 10 min)`); }
    if (c.tope_min_C <= -63) { p += 2; s.push(`topes muy fríos (${c.tope_min_C} °C)`); }
    else if (c.tope_min_C <= -52) { p += 1; s.push(`topes fríos (${c.tope_min_C} °C)`); }
    if (c.tendencia === 'creciendo') { p += 1; s.push('está creciendo'); }
    if (c.tendencia === 'debilitándose') { p -= 1; s.push('se está debilitando'); }
  }
  if (amb?.cape != null) {
    if (amb.cape >= 2500) { p += 2; s.push(`energía muy alta (${Math.round(amb.cape)} J/kg)`); }
    else if (amb.cape >= 1500) { p += 1; s.push(`energía alta (${Math.round(amb.cape)} J/kg)`); }
    else if (amb.cape < 500) { p -= 1; s.push(`poca energía (${Math.round(amb.cape)} J/kg): difícil que caiga granizo grande`); }
  }
  if (amb?.shear >= 15) { p += 1; s.push(`viento en altura fuerte (${Math.round(amb.shear)} m/s): tormentas que duran`); }
  return { nivel: p >= 5 ? 'probable' : p >= 3 ? 'posible' : 'poco probable', puntos: p, señales: s };
}

const fuerte = (c) => c.fuerza !== 'moderada' || c.topes_sobresalientes > 0 || c.salto_rayos || c.rayos_10min >= 30;

// Tormentas que vienen hacia `me` en las próximas 2 h, de la más segura a la menos.
// Cada una: { fuente, llega: 'alta'|'media'|'baja', eta (min), d (km), pasa_a (km del centro), granizo, porque, dudas }
export function amenazas({ me, nc, smn, data, now = Date.now() }) {
  const out = [];
  const amb = ambienteEn(data, me, now);
  // 1. Aviso a corto plazo del SMN que cubre tu punto.
  for (const a of smn?.alerts ?? []) {
    if (!a.shortTerm || !esTormenta(a) || !cubre(a, me)) continue;
    if (a.expires && Date.parse(a.expires) < now) continue;
    out.push({
      fuente: 'smn', id: a.id, llega: 'alta', eta: null, d: null, hasta: a.expires || null, evento: a.event || a.headline,
      granizo: granizo(null, amb, nombraGranizo(a)),
      porque: ['el SMN puso un <b>aviso a corto plazo</b> que cubre tu ubicación (lo emiten mirando el radar)'], dudas: [],
    });
  }
  // 2. Núcleos del satélite.
  const fresco = nc?.hora_utc && now - Date.parse(nc.hora_utc) < 60 * 60e3;
  for (const c0 of fresco ? nc.celulas ?? [] : []) {
    if (!fuerte(c0)) continue;
    const est = coreAt(c0, nc.hora_utc, now);
    const c = { ...c0, lat: est.lat, lon: est.lon, edadMin: Math.round(est.edadMin) };
    const d = km(me, c);
    const mv = c.mov_deg ?? (c.va_hacia ? ANG[c.va_hacia] : null);
    let eta, pasa, diff = null;
    if (d <= RADIO_KM) { eta = 0; pasa = Math.round(d); }
    else {
      if (mv == null || !c.kmh) continue; // sin movimiento no se puede decir si llega
      diff = angDiff(mv, bearingTo(c, me));
      if (diff >= 75) continue; // se aleja o pasa de largo
      const along = d * Math.cos((diff * Math.PI) / 180), cross = d * Math.sin((diff * Math.PI) / 180);
      // Error de dirección típico ±20°: a más distancia, más incierto por dónde pasa.
      if (cross > RADIO_KM + 0.35 * along) continue;
      eta = Math.round((along / c.kmh) * 60);
      pasa = Math.round(cross);
      if (eta > HORIZONTE_MIN) continue;
    }
    // ¿Qué tan seguro es que llegue?
    let p = 0;
    const porque = [], dudas = [];
    if (eta === 0) { p += 5; porque.push('ya está encima o a menos de 20 km'); }
    else {
      if (pasa <= RADIO_KM) { p += 2; porque.push(`viene derecho hacia vos (pasaría a ~${pasa} km)`); }
      else { p -= 1; dudas.push(`puede pasar de costado (su centro pasaría a ~${pasa} km)`); }
      if (eta <= 45) { p += 2; porque.push(`llega pronto (~${eta} min): poco tiempo para que cambie`); }
      else if (eta <= 75) p += 1;
      else { p -= 1; dudas.push(`falta más de 1 h: puede debilitarse o desviarse`); }
      if (/sat/.test(c.mov_fuente ?? '')) { p += 1; porque.push('el satélite confirma hacia dónde va'); }
      else dudas.push(c.tendencia === 'nueva' ? 'es nueva: todavía no se sabe bien cómo se mueve' : 'la dirección sale solo del pronóstico (el satélite no la confirma)');
    }
    if (c.tendencia === 'creciendo' || c.tendencia === 'estable') p += 1;
    if (c.tendencia === 'debilitándose') { p -= 2; dudas.push('se está debilitando'); }
    if (c.edadMin > 30) dudas.push(`el dato del satélite tiene ${c.edadMin} min`);
    out.push({
      fuente: 'satelite', llega: p >= 5 ? 'alta' : p >= 3 ? 'media' : 'baja', eta, d: Math.round(d), pasa_a: pasa,
      desde: rumbo(bearingTo(me, c)), kmh: c.kmh ?? null, core: c, granizo: granizo(c, amb, false), porque, dudas,
    });
  }
  // Si hay aviso del SMN y además el satélite ve la tormenta, se suman las señales del satélite al aviso.
  const smnA = out.find((x) => x.fuente === 'smn');
  const sat = out.filter((x) => x.fuente === 'satelite').sort((a, b) => a.eta - b.eta)[0];
  const eta = (x) => x.eta ?? 999;
  if (smnA && sat) {
    const g = granizo(sat.core, amb, smnA.granizo.señales.includes('el aviso del SMN nombra granizo'));
    Object.assign(smnA, { granizo: g, core: sat.core, eta: sat.eta, d: sat.d, desde: sat.desde, kmh: sat.kmh, pasa_a: sat.pasa_a });
    smnA.porque.push(...sat.porque);
    smnA.dudas.push(...sat.dudas);
    out.splice(out.indexOf(sat), 1); // es la misma tormenta
  } else if (smnA) {
    // Aviso solo, sin tormenta fuerte en el satélite yendo hacia vos: el polígono es grande, no es seguro en tu punto.
    smnA.llega = 'media';
    smnA.dudas.push('el satélite todavía no ve una tormenta fuerte yendo hacia vos, y el aviso cubre una zona grande');
  }
  const R = { alta: 0, media: 1, baja: 2 }, G = { probable: 0, posible: 1, 'poco probable': 2 };
  return out.sort((a, b) => R[a.llega] - R[b.llega] || G[a.granizo.nivel] - G[b.granizo.nivel] || eta(a) - eta(b));
}

// ¿Vale avisar? Alta o media siempre; baja solo si el granizo es al menos posible, falta poco y es de día.
export function valeAvisar(x, { noche = false } = {}) {
  if (!x) return false;
  if (x.llega !== 'baja') return true;
  return !noche && x.granizo.nivel !== 'poco probable' && x.eta != null && x.eta <= 90;
}

// Revisión de alertas pasadas: ¿llegó de verdad? Acierto si en la ventana prevista hubo una tormenta fuerte
// a menos de 25 km o un aviso a corto plazo del SMN que te cubría.
export function revisar(log, { me, nc, smn, now = Date.now() }) {
  const fresco = nc?.hora_utc && now - Date.parse(nc.hora_utc) < 60 * 60e3;
  const encima = (p) => (fresco ? nc.celulas ?? [] : []).some((c0) => {
    if (!fuerte(c0)) return false;
    const e = coreAt(c0, nc.hora_utc, now);
    return km(p, e) <= 25;
  }) || (smn?.alerts ?? []).some((a) => a.shortTerm && esTormenta(a) && cubre(a, p));
  for (const r of log) {
    if (r.llego != null) continue;
    const ini = r.t, fin = r.t + ((r.eta ?? 120) + 60) * 60e3; // aviso del SMN sin hora: 3 h
    if (now >= ini && now <= fin && encima(r.me ?? me)) r.llego = true;
    else if (now > fin) r.llego = false;
  }
  return log;
}

// "🟠 probable: 3 de 4 llegaron" por nivel, con las alertas ya revisadas.
export function aciertos(log) {
  const out = {};
  for (const r of log) {
    if (r.llego == null) continue;
    out[r.llega] ??= { total: 0, llegaron: 0 };
    out[r.llega].total++;
    if (r.llego) out[r.llega].llegaron++;
  }
  return out;
}

export const NIVEL = {
  alta: { emoji: '🔴', txt: 'MUY PROBABLE que te llegue' },
  media: { emoji: '🟠', txt: 'PROBABLE que te llegue' },
  baja: { emoji: '🟡', txt: 'POSIBLE, pero NO es seguro' },
};

/* ---------------- 🎯 Dónde pararse para ver una tormenta (en vivo) ---------------- */
// Al costado izquierdo de su camino (en el hemisferio sur: lado norte si va al este; el granizo cae del otro lado),
// a LADO_KM de su línea y adelante, en un punto al que llegues con margen antes que ella y sin cruzarte por delante.
import { movePoint, driveHours } from './risk.mjs';
export const LADO_KM = 15;
export const LADO_GRANIZO_KM = 22; // si tiene señales de granizo grande, más lejos (las piedras grandes caen lejos del núcleo)
const MARGEN_MIN = 15;
// Señales de granizo grande en el satélite: topes muy fríos, topes que sobresalen o salto de rayos.
export const granizoGrande = (c) => c.tope_min_C <= -63 || c.topes_sobresalientes > 0 || !!c.salto_rayos;

// ¿El camino de `me` a `p` pasa a menos de 20 km de la tormenta en algún momento? (la tormenta avanza mientras manejás)
function cruzaDelante(me, p, c, mdir, kmh) {
  for (let f = 0; f <= 1.0001; f += 0.05) {
    const q = { lat: me.lat + (p.lat - me.lat) * f, lon: me.lon + (p.lon - me.lon) * f };
    const h = driveHours(km(me, q));
    if (km(q, movePoint(c, mdir, kmh * h)) < 20) return true;
  }
  return false;
}

// Distancia de `p` a la línea por donde pasa la tormenta `c` con rumbo `deg`: >0 = a su izquierda (lado sin granizo).
export function aSuCostado(c, deg, p) {
  const d = km(c, p), rel = ((bearingTo(c, p) - deg + 540) % 360) - 180;
  return { lateral: -d * Math.sin((rel * Math.PI) / 180), adelante: d * Math.cos((rel * Math.PI) / 180) };
}
/**
 * ¿Está casi quieta? En la última media hora o más se movió poco y para cualquier lado (el núcleo frío salta dentro de
 * la tormenta): pasa con superceldas lentas o que se regeneran en el mismo lugar, como la del 21/12 al sur de Bell Ville
 * (17:30–19:10, nunca se fue más de ~20 km). Con esas no hay "rumbo" que seguir: se la mira desde un lugar fijo.
 * Devuelve { lat, lon } (centro de los últimos 20 min), radio en que se movió y deriva en km/h, o null.
 */
export function casiQuieta(c) {
  const r = (c.rastro ?? []).filter((p) => p[2] <= 70);
  if (r.length < 3 || r[r.length - 1][2] < 30) return null;
  if (c.mov_confianza === 'alta' && c.kmh >= 20 && !c.doblando) return null; // va derecho: se sigue con su rumbo
  const cen = (ps) => ({ lat: ps.reduce((a, p) => a + p[0], 0) / ps.length, lon: ps.reduce((a, p) => a + p[1], 0) / ps.length });
  const todo = cen(r), radio = Math.max(...r.map((p) => km(todo, { lat: p[0], lon: p[1] })));
  const nuevos = r.filter((p) => p[2] <= 20), viejos = r.filter((p) => p[2] > 20);
  const a = cen(nuevos.length ? nuevos : r.slice(0, 1)), b = cen(viejos.length ? viejos : r.slice(-1));
  const dt = (viejos.reduce((s, p) => s + p[2], 0) / Math.max(1, viejos.length) - nuevos.reduce((s, p) => s + p[2], 0) / Math.max(1, nuevos.length)) / 60;
  const deriva = dt > 0 ? km(a, b) / dt : 0;
  if (radio > 25 || deriva > 40) return null;
  return { lat: a.lat, lon: a.lon, radio: Math.round(radio), deriva_kmh: Math.round(deriva) };
}
// Lugar para mirar una tormenta casi quieta: a 22 km (26 con granizo grande) de su centro, del lado NORTE
// (noroeste a noreste, el más cercano a vos): ahí entra el aire cálido y se ve la base; el granizo cae al sur y sudeste.
// El camino no puede pasar a menos de 15 km de ella (ni por debajo).
export function puntoQuieta(c, me, q) {
  const lado0 = granizoGrande(c) ? 26 : 22;
  const rel = ((bearingTo(q, me) + 540) % 360) - 180; // respecto del norte
  const b = (Math.max(-60, Math.min(60, rel)) + 360) % 360;
  // Lejos de TODAS las posiciones de la última media hora, no solo del centro: el 22/12 una "casi quieta" se iba
  // corriendo al norte (nacían torres nuevas de ese lado) y el punto, a 22 km del centro, quedó a 11 km de la última
  // posición, al lado de Noetinger, justo hacia donde iba. Si hace falta, el punto se aleja hasta 12 km más.
  const pos = [q, ...(c.rastro ?? []).filter((p) => p[2] <= 30).map((p) => ({ lat: p[0], lon: p[1] }))];
  const minPos = (p) => Math.min(...pos.map((o) => km(p, o)));
  let lado = lado0, base = movePoint(q, b, lado);
  while (minPos(base) < lado0 - 2 && lado < lado0 + 12) { lado += 2; base = movePoint(q, b, lado); }
  if (minPos(base) < lado0 - 2) return null;
  // Si la última posición se fue hacia el lado del punto, la tormenta se está corriendo hacia ahí: no.
  const ult = pos[1] ?? q;
  if (km(ult, base) < km(q, base) - 6) return null;
  const llegas = Math.round(driveHours(km(me, base)) * 60);
  if (llegas > 50) return null; // una tormenta lenta cambia mucho en una hora: solo si llegás rápido
  for (let f = 0; f <= 1.0001; f += 0.05) {
    const p = { lat: me.lat + (base.lat - me.lat) * f, lon: me.lon + (base.lon - me.lon) * f };
    if (minPos(p) < Math.min(15, lado0 - 4)) return null;
  }
  return { base, mdir: null, away: b, lado: Math.round(km(ult, base)), granizo_grande: lado0 > 22, adelante_km: 0, llegas_min: llegas, pasa_min: llegas + 30,
    quedate: km(me, base) < 8, quieta: true, centro: { lat: q.lat, lon: q.lon }, deriva_kmh: q.deriva_kmh, radio_km: q.radio, pasa_entre: null, confianza: null };
}

// Hasta cuántos minutos adelante se puede confiar en el rumbo (más allá, la tormenta dobla, crece o se deshace).
const HORIZONTE = { alta: 80, media: 55 };

/**
 * Punto para ver una tormenta `c` (posición ya estimada ahora) desde `me`, o null si no llegás o no se mueve.
 * Con el error del rumbo (`mov_error_deg`): el punto tiene que quedar del lado sin granizo y a una distancia segura
 * aunque la tormenta se desvíe para cualquiera de los dos lados. Devuelve también entre cuántos km va a pasar.
 */
export function puntoIntercepcion(c, me) {
  const mdir = c.mov_deg ?? (c.va_hacia ? ANG[c.va_hacia] : null);
  if (mdir == null || !c.kmh || c.kmh < 10) return null;
  const away = (mdir - 90 + 360) % 360; // hacia dónde escapar: alejándose de su camino, del lado bueno
  const lado = granizoGrande(c) ? LADO_GRANIZO_KM : LADO_KM;
  const err = Math.min(40, c.mov_error_deg ?? 0);
  const horizonte = HORIZONTE[c.mov_confianza] ?? 90;
  for (let A = 15; A <= 80; A += 5) {
    const base = movePoint(movePoint(c, mdir, A), away, lado);
    const llegas = Math.round(driveHours(km(me, base)) * 60);
    const pasa = Math.round((A / c.kmh) * 60); // cuándo queda a tu costado
    if (pasa > horizonte) break; // tan lejos en el tiempo no se puede asegurar adónde va
    if (llegas + MARGEN_MIN > pasa) continue;
    if (cruzaDelante(me, base, c, mdir, c.kmh)) continue;
    // Si se desvía `err` grados para un lado o el otro: ¿sigue pasando del lado bueno y a 10 km o más?
    const lats = [-err, 0, err].map((e) => aSuCostado(c, mdir + e, base).lateral);
    if (Math.min(...lats) < 10) continue;
    if (err && [-err, err].some((e) => cruzaDelante(me, base, c, mdir + e, c.kmh))) continue;
    return { base, mdir, away, lado, granizo_grande: lado > LADO_KM, adelante_km: A, llegas_min: llegas, pasa_min: pasa, quedate: km(me, base) < 8,
      pasa_entre: [Math.round(Math.min(...lats)), Math.round(Math.max(...lats))], confianza: c.mov_confianza ?? null };
  }
  return null;
}

const fuerteVivo = (c) => fuerte(c) && c.tendencia !== 'debilitándose';

/**
 * La mejor tormenta para ir a ver desde `me` y dónde pararse. Prefiere las aisladas (nada a menos de 40 km),
 * con topes que sobresalen o salto de rayos, y las más frías. Devuelve null si no hay ninguna a la que llegues.
 */
// Moderada pero aislada y creciendo (o con rayos en aumento): no es de tornado, pero vale ir a mirarla de costado.
// El satélite subestima algunas tormentas que en el radar se ven fuertes (topes no tan fríos).
export const paraMirar = (c, todas) => c.fuerza === 'moderada' && c.tendencia !== 'debilitándose'
  && (c.tendencia === 'creciendo' || c.tendencia === 'nueva' || (c.cambio_tope_C ?? 0) <= -2 || (c.rayos_10min ?? 0) >= 8)
  && !todas.some((o) => o !== c && km(o, c) < 40);
export function mejorIntercepcion({ me, nc, now = Date.now(), maxKm = 150, moderadas = false, data = null }) {
  const fresco = nc?.hora_utc && now - Date.parse(nc.hora_utc) < 60 * 60e3;
  if (!fresco) return null;
  const todas = (nc.celulas ?? []).map((c0) => { const e = coreAt(c0, nc.hora_utc, now); return { ...c0, lat: e.lat, lon: e.lon, edadMin: Math.round(e.edadMin) }; });
  // Solo tormentas con rumbo confiable (seguida en el satélite al menos 30 min sin saltos): con rumbo dudoso el punto
  // sale mal y después hay que mandarte a otro lado (en la prueba del 17/12: error de ~35 km en 30 min contra ~12 km).
  const rumboOk = (c) => !('mov_confianza' in c) || c.mov_confianza === 'alta' || c.mov_confianza === 'media';
  const cands = todas.filter((c) => (rumboOk(c) || casiQuieta(c)) && (fuerteVivo(c) || (moderadas && paraMirar(c, todas))) && km(me, c) <= (fuerteVivo(c) ? maxKm : 100)).map((c) => ({
    c, moderada: !fuerteVivo(c), aislada: !todas.some((o) => o !== c && km(o, c) < 40), d: Math.round(km(me, c)),
    // En una línea o grupo, la del extremo norte: en Argentina el aire cálido y húmedo entra del norte y a esa no se
    // lo corta ninguna otra (lo que en EE.UU. llaman "tail-end Charlie", allá la del extremo sur).
    puntaNorte: !todas.some((o) => o !== c && km(o, c) < 80 && o.lat > c.lat + 0.1),
    señal: (c.topes_sobresalientes > 0 ? 2 : 0) + (c.salto_rayos ? 2 : 0) + (c.tendencia === 'creciendo' || c.tendencia === 'nueva' ? 1 : 0),
  })).map((x) => ({ ...x, tornado: data ? potencialTornado(x.c, data, now, x) : null }))
    // Con pronóstico: solo tormentas que pueden dar un tornado (ambiente de 45 o más). Es una app de tornados.
    .filter((x) => !data || (x.tornado && (x.tornado.nivel === 'alta' || (x.tornado.nivel === 'media' && x.tornado.env >= 60))))
    .sort((a, b) => ({ alta: 0, media: 1, baja: 2 })[a.tornado?.nivel ?? 'baja'] - ({ alta: 0, media: 1, baja: 2 })[b.tornado?.nivel ?? 'baja'] || a.moderada - b.moderada || b.aislada - a.aislada || (b.señal >= 2) - (a.señal >= 2) || b.puntaNorte - a.puntaNorte || b.señal - a.señal || a.c.tope_min_C - b.c.tope_min_C || a.d - b.d);
  for (const x0 of cands) {
    // Casi quieta: se la mira desde un lugar fijo, con su centro de los últimos 20 min (sin estirar un rumbo que no tiene).
    const q = casiQuieta(x0.c);
    const x = q ? { ...x0, c: { ...x0.c, lat: q.lat, lon: q.lon } } : x0;
    const p = q ? puntoQuieta(x.c, me, q) : puntoIntercepcion(x.c, me);
    // El camino al punto no puede pasar por OTRA tormenta (con la propia ya se chequea no cruzarla por delante).
    if (!p) continue;
    // Camino limpio: lejos de la NUBE de cualquier otra tormenta (no solo de su centro), mientras manejás.
    // Las casi quietas, en su centro y sin estirar el rumbo; las que están a menos de 15 km son la misma tormenta.
    const otras = todas.filter((o) => o !== x0.c && km(o, x.c) >= 15).map((o) => { const qo = casiQuieta(o); return qo ? { ...o, lat: qo.lat, lon: qo.lon, mov_deg: null, va_hacia: null, kmh: null } : o; });
    if (rutaLibre(me, p.base, otras, { margen: 10, nube: true })) continue;
    // Punto limpio cuando llegás: ninguna otra nube encima, y la tormenta buscada a más de su núcleo de lluvia.
    // Y que ninguna otra le llegue encima MIENTRAS estás ahí mirando: desde que salís hasta que pasa (o 45 min con una
    // casi quieta). El 22/12 salió "quedate en Leones" por una casi quieta al sur mientras otra se venía del norte.
    const enPunto = (o, h) => { const md = o.mov_deg ?? (o.va_hacia ? ANG[o.va_hacia] : null); return md != null && o.kmh ? movePoint(o, md, o.kmh * h) : o; };
    const hasta = q ? p.llegas_min + 45 : Math.max(p.llegas_min, p.pasa_min ?? p.llegas_min) + 15;
    let ocupado = false;
    for (let m = p.quedate ? 0 : p.llegas_min; m <= hasta && !ocupado; m += 10) ocupado = otras.some((o) => (fuerte(o) || km(p.base, o) < 40) && km(p.base, enPunto(o, m / 60)) < 10 + radioLluvia(o));
    if (ocupado) continue;
    const h = p.llegas_min / 60;
    if (!q && km(p.base, enPunto(x.c, h)) < 12) continue;
    return { ...x, ...p, ...(q ? { d: Math.round(km(me, x.c)) } : {}), desde: rumbo(bearingTo(me, x.c)), limpio: true };
  }
  return null;
}

/* ---------------- 🧊 Se te viene el granizo (modo caza) ---------------- */
/**
 * ¿Alguna tormenta fuerte va a pasar a menos de `umbralKm` de `me` en los próximos `horizonteMin` minutos?
 * Se suma un margen por el error de dirección (las superceldas de acá doblan hacia la izquierda, o sea hacia el lado
 * "bueno"). Devuelve la más urgente con hacia dónde escapar (perpendicular a su camino, sin cruzarlo), o null.
 */
export function peligroGranizo({ me, nc, now = Date.now(), umbralKm = 12, horizonteMin = 35 }) {
  const fresco = nc?.hora_utc && now - Date.parse(nc.hora_utc) < 60 * 60e3;
  if (!fresco) return null;
  let peor = null;
  for (const c0 of nc.celulas ?? []) {
    if (!fuerte(c0)) continue;
    const e = coreAt(c0, nc.hora_utc, now), c = { ...c0, lat: e.lat, lon: e.lon };
    const mdir = c.mov_deg ?? (c.va_hacia ? ANG[c.va_hacia] : null);
    const d = km(me, c);
    let pasa, en;
    if (d <= umbralKm) { pasa = d; en = 0; }
    else {
      if (mdir == null || !c.kmh) continue;
      const diff = angDiff(mdir, bearingTo(c, me));
      if (diff >= 90) continue; // ya pasó o se aleja
      const along = d * Math.cos((diff * Math.PI) / 180), cross = d * Math.sin((diff * Math.PI) / 180);
      en = (along / c.kmh) * 60;
      if (en > horizonteMin || cross > umbralKm + 0.2 * along) continue;
      pasa = cross;
    }
    // ¿De qué lado de su camino estás? A la derecha de su movimiento cae el granizo (hemisferio sur).
    const rel = mdir == null ? 0 : ((bearingTo(c, me) - mdir + 540) % 360) - 180; // >0: a la derecha
    const derecha = rel > 0 && pasa >= 3;
    const escape = mdir == null ? (bearingTo(c, me) + 360) % 360 : (mdir + (derecha ? 90 : -90) + 360) % 360;
    const x = { c, d: Math.round(d), pasa_a: Math.round(pasa), en_min: Math.round(en), escape, rumbo_escape: rumbo(escape), lado_granizo: derecha, grande: granizoGrande(c) };
    if (!peor || x.en_min < peor.en_min || (x.en_min === peor.en_min && x.pasa_a < peor.pasa_a)) peor = x;
  }
  return peor;
}

/**
 * Cómo alejarse de una tormenta `c` (posición ya estimada) estando en `me`: perpendicular a su camino, del lado en que
 * estás (sin cruzarla por delante). Si estás casi sobre su camino, hacia el lado bueno (izquierda: sin granizo).
 * Devuelve { seVa } si ya se aleja, o { escape, rumbo_escape, km, pasa_a, en_min, lado_granizo, fuerte }.
 */
export function comoAlejarse(c, me) {
  const mdir = c.mov_deg ?? (c.va_hacia ? ANG[c.va_hacia] : null);
  const d = km(me, c), haciaMi = bearingTo(c, me);
  const fuerteC = c.fuerza !== 'moderada' || c.topes_sobresalientes > 0 || !!c.salto_rayos;
  const dist = fuerteC ? 12 : 10;
  if (mdir == null || !c.kmh) {
    const escape = (haciaMi + 360) % 360; // sin movimiento: alejarse en línea recta
    return { escape, rumbo_escape: rumbo(escape), km: dist, pasa_a: Math.round(d), en_min: null, lado_granizo: false, fuerte: fuerteC, sinMovimiento: true };
  }
  const diff = angDiff(mdir, haciaMi);
  if (diff >= 100 && d > 8) return { seVa: true, fuerte: fuerteC };
  const along = d * Math.cos((diff * Math.PI) / 180), cross = Math.abs(d * Math.sin((diff * Math.PI) / 180));
  const rel = ((haciaMi - mdir + 540) % 360) - 180; // >0: estás a la derecha de su camino (lado del granizo)
  const derecha = rel > 0 && cross >= 3;
  const escape = (mdir + (derecha ? 90 : -90) + 360) % 360;
  return { escape, rumbo_escape: rumbo(escape), km: dist, pasa_a: Math.round(cross), en_min: along > 0 ? Math.round((along / c.kmh) * 60) : 0, lado_granizo: derecha, fuerte: fuerteC };
}

/**
 * ¿El camino de `a` a `b` pasa cerca de alguna tormenta (con lluvia, granizo o rayos)? Simula el viaje: en cada
 * punto del camino mira dónde va a estar cada tormenta cuando pases (se mueven mientras manejás).
 * Devuelve null si está libre, o { c, km, en_min } de la primera que se cruza (a menos de `margen` km).
 */
// Radio de la nube de tormenta (km): con área de nube fría (< −38 °C) en 30 km, el radio equivalente. Ahí ya llueve
// o puede llover; el núcleo de lluvia fuerte y granizo es más chico, pero la lluvia alrededor llega lejos.
export const radioNube = (c) => Math.min(35, Math.sqrt(Math.max(0, c.area_km2 ?? 0) / Math.PI));
// Radio de la LLUVIA (km), para caminos y puntos: la nube fría incluye el yunque, que no llueve y llega a 30 km o más.
// Se toma la mitad del radio de la parte más fría (< −63 °C), entre 6 y 15 km. Antes se usaba toda la nube y, con varias
// tormentas juntas, todo camino quedaba "bloqueado" (21/12: no salió ningún punto en toda la tarde).
export const radioLluvia = (c) => Math.max(6, Math.min(15, Math.sqrt(Math.max(0, c['km2_bajo_-63C'] ?? c.area_km2 ?? 0) / Math.PI) / 2));
export function rutaLibre(a, b, celulas, { now = Date.now(), imgUtc = null, margen = 15, nube = false } = {}) {
  for (let f = 0; f <= 1.0001; f += 0.05) {
    const q = { lat: a.lat + (b.lat - a.lat) * f, lon: a.lon + (b.lon - a.lon) * f };
    const h = driveHours(km(a, q));
    for (const c0 of celulas ?? []) {
      const e = imgUtc ? coreAt(c0, imgUtc, now) : c0;
      const mdir = c0.mov_deg ?? (c0.va_hacia ? ANG[c0.va_hacia] : null);
      const p = mdir != null && c0.kmh ? movePoint(e, mdir, c0.kmh * h) : e;
      const d = km(q, p);
      if (d < margen + (nube ? radioLluvia(c0) : 0)) return { c: { ...c0, lat: e.lat, lon: e.lon }, km: Math.round(d), en_min: Math.round(h * 60), donde: q };
    }
  }
  return null;
}
