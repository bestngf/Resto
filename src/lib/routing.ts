/** Routage gratuit sans clé : OSM FOSSGIS → OSRM public → ligne droite. */

export type RouteMode = "moto" | "voiture" | "velo" | "pied";
export type LatLng = { lat: number; lng: number };
export type RouteStep = { texte: string; km: number };
export type RouteResult = {
  points: [number, number][];
  km: number;
  minutes: number;
  steps: RouteStep[];
  source: "osrm" | "approx";
};

const CACHE = new Map<string, RouteResult>();
let inflight: Promise<RouteResult> | null = null;

function round4(n: number) {
  return Math.round(n * 1e4) / 1e4;
}
function cacheKey(from: LatLng, to: LatLng, mode: RouteMode) {
  return `${round4(from.lat)},${round4(from.lng)}>${round4(to.lat)},${round4(to.lng)}:${mode}`;
}

export function haversineKm(a: LatLng, b: LatLng): number {
  const R = 6371;
  const rad = (x: number) => (x * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function profilePath(mode: RouteMode): { host: string; profile: string } {
  if (mode === "velo") return { host: "https://routing.openstreetmap.de/routed-bike", profile: "driving" };
  if (mode === "pied") return { host: "https://routing.openstreetmap.de/routed-foot", profile: "driving" };
  return { host: "https://routing.openstreetmap.de/routed-car", profile: "driving" };
}

function translateStep(type: string, modifier: string | undefined, name: string, km: number): string {
  const rue = name ? ` (${name})` : "";
  const mod = (modifier || "").toLowerCase();
  const t = (type || "").toLowerCase();
  if (t === "depart" || t === "start") return `Départ${rue}`;
  if (t === "arrive" || t === "destination") return "Vous êtes arrivé";
  if (t === "roundabout" || t === "rotary") {
    const n = mod.match(/\d+/)?.[0];
    return n ? `Au rond-point, prenez la ${n}e sortie${rue}` : `Au rond-point${rue}`;
  }
  if (t === "turn" || t === "new name" || t === "fork") {
    if (mod.includes("left")) return `Tournez à gauche${rue}`;
    if (mod.includes("right")) return `Tournez à droite${rue}`;
    if (mod.includes("straight") || mod === "straight") return `Continuez tout droit${rue}`;
    if (mod.includes("uturn") || mod.includes("u-turn")) return `Faites demi-tour${rue}`;
    return `Continuez${rue}`;
  }
  if (t === "continue" || t === "new name") return `Continuez${rue}`;
  if (t === "merge") return `Rejoignez la voie${rue}`;
  if (t === "end of road") {
    if (mod.includes("left")) return `En fin de route, tournez à gauche${rue}`;
    if (mod.includes("right")) return `En fin de route, tournez à droite${rue}`;
  }
  if (km > 0.05) return `Continuez${rue}`;
  return rue ? `Puis ${name}` : "Continuez";
}

async function fetchOsrm(
  base: string,
  profile: string,
  from: LatLng,
  to: LatLng,
  signal: AbortSignal
): Promise<RouteResult> {
  const path = `${from.lng},${from.lat};${to.lng},${to.lat}`;
  const url = `${base}/route/v1/${profile}/${path}?overview=full&geometries=geojson&steps=true`;
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (data.code && data.code !== "Ok") throw new Error(data.code);
  const route = data.routes?.[0];
  if (!route) throw new Error("no route");
  const coords: [number, number][] = (route.geometry?.coordinates || []).map(
    (c: [number, number]) => [c[1], c[0]] as [number, number]
  );
  const km = (route.distance || 0) / 1000;
  let minutes = Math.max(1, Math.round((route.duration || 0) / 60));
  const steps: RouteStep[] = [];
  for (const leg of route.legs || []) {
    for (const s of leg.steps || []) {
      const skm = (s.distance || 0) / 1000;
      const man = s.maneuver || {};
      steps.push({
        texte: translateStep(man.type || "", man.modifier, s.name || "", skm),
        km: skm,
      });
    }
  }
  return { points: coords.length ? coords : [[from.lat, from.lng], [to.lat, to.lng]], km, minutes, steps, source: "osrm" };
}

function approx(from: LatLng, to: LatLng, mode: RouteMode): RouteResult {
  const km = haversineKm(from, to);
  // vitesses approximatives Lomé
  const speed = mode === "pied" ? 4.5 : mode === "velo" ? 12 : mode === "moto" ? 28 : 22;
  const minutes = Math.max(1, Math.round((km / speed) * 60));
  return {
    points: [[from.lat, from.lng], [to.lat, to.lng]],
    km,
    minutes,
    steps: [
      { texte: "Itinéraire approximatif (ligne droite)", km: 0 },
      { texte: "Vous êtes arrivé", km },
    ],
    source: "approx",
  };
}

/**
 * Calcule un itinéraire. Un seul appel réseau à la fois ; cache mémoire + sessionStorage.
 */
export async function getRoute(from: LatLng, to: LatLng, mode: RouteMode = "moto"): Promise<RouteResult> {
  const key = cacheKey(from, to, mode);
  const mem = CACHE.get(key);
  if (mem) return mem;
  try {
    const raw = sessionStorage.getItem("ngf-route:" + key);
    if (raw) {
      const parsed = JSON.parse(raw) as RouteResult;
      CACHE.set(key, parsed);
      return parsed;
    }
  } catch { /* ignore */ }

  const run = async (): Promise<RouteResult> => {
    const controllers: AbortController[] = [];
    const tryOne = async (fn: (s: AbortSignal) => Promise<RouteResult>) => {
      const c = new AbortController();
      controllers.push(c);
      const t = setTimeout(() => c.abort(), 8000);
      try {
        return await fn(c.signal);
      } finally {
        clearTimeout(t);
      }
    };

    let result: RouteResult | null = null;
    try {
      const { host, profile } = profilePath(mode);
      result = await tryOne((s) => fetchOsrm(host, profile, from, to, s));
    } catch {
      try {
        result = await tryOne((s) =>
          fetchOsrm("https://router.project-osrm.org", "driving", from, to, s)
        );
      } catch {
        result = approx(from, to, mode);
      }
    }

    // Moto : même tracé voiture, temps un peu plus court en ville
    if (mode === "moto" && result.source === "osrm") {
      result = { ...result, minutes: Math.max(1, Math.round(result.minutes * 0.8)) };
    }

    CACHE.set(key, result);
    try {
      sessionStorage.setItem("ngf-route:" + key, JSON.stringify(result));
    } catch { /* quota */ }
    return result;
  };

  if (inflight) {
    // sérialise : attendre la fin de l'appel en cours puis recalculer (ou cache)
    await inflight.catch(() => null);
    const again = CACHE.get(key);
    if (again) return again;
  }
  inflight = run();
  try {
    return await inflight;
  } finally {
    inflight = null;
  }
}

export function googleMapsUrl(from: LatLng | null, to: LatLng, mode: RouteMode) {
  const travel = mode === "pied" ? "walking" : mode === "velo" ? "bicycling" : "driving";
  const dest = `${to.lat},${to.lng}`;
  if (from) return `https://www.google.com/maps/dir/?api=1&origin=${from.lat},${from.lng}&destination=${dest}&travelmode=${travel}`;
  return `https://www.google.com/maps/dir/?api=1&destination=${dest}&travelmode=${travel}`;
}

export function wazeUrl(to: LatLng) {
  return `https://waze.com/ul?ll=${to.lat},${to.lng}&navigate=yes`;
}

export function prettyDistance(km: number) {
  if (km < 1) return `${Math.max(50, Math.round(km * 1000))} m`;
  return `${km.toFixed(1).replace(".", ",")} km`;
}

export function prettyDuration(minutes: number) {
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}
