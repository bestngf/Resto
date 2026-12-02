"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import "leaflet/dist/leaflet.css";
import {
  getRoute,
  googleMapsUrl,
  prettyDistance,
  prettyDuration,
  wazeUrl,
  type LatLng,
  type RouteMode,
  type RouteResult,
} from "@/lib/routing";

type Props = {
  destination: LatLng;
  destLabel?: string;
  /** Si fourni, pas besoin de géoloc pour le départ */
  origin?: LatLng | null;
  className?: string;
  /** Hauteur CSS de la carte */
  height?: string;
};

const MODES: { id: RouteMode; label: string }[] = [
  { id: "moto", label: "Moto" },
  { id: "voiture", label: "Voiture" },
  { id: "velo", label: "Vélo" },
  { id: "pied", label: "À pied" },
];

function distToSegment(p: LatLng, a: [number, number], b: [number, number]): number {
  // approx mètres via degrés
  const toM = (lat: number, lng: number) => {
    const x = lng * 111320 * Math.cos((lat * Math.PI) / 180);
    const y = lat * 110540;
    return { x, y };
  };
  const P = toM(p.lat, p.lng);
  const A = toM(a[0], a[1]);
  const B = toM(b[0], b[1]);
  const ABx = B.x - A.x, ABy = B.y - A.y;
  const t = Math.max(0, Math.min(1, ((P.x - A.x) * ABx + (P.y - A.y) * ABy) / (ABx * ABx + ABy * ABy || 1)));
  const cx = A.x + t * ABx, cy = A.y + t * ABy;
  return Math.hypot(P.x - cx, P.y - cy);
}

function minDistToRoute(p: LatLng, points: [number, number][]): number {
  if (points.length < 2) return Infinity;
  let min = Infinity;
  for (let i = 0; i < points.length - 1; i++) {
    min = Math.min(min, distToSegment(p, points[i], points[i + 1]));
  }
  return min;
}

export default function RouteMap({ destination, destLabel, origin = null, className = "", height = "45dvh" }: Props) {
  const mapEl = useRef<HTMLDivElement>(null);
  const mapRef = useRef<import("leaflet").Map | null>(null);
  const userMarker = useRef<import("leaflet").Marker | null>(null);
  const destMarker = useRef<import("leaflet").Marker | null>(null);
  const lineRef = useRef<import("leaflet").Polyline | null>(null);
  const watchId = useRef<number | null>(null);
  const lastReroute = useRef(0);

  const [mode, setMode] = useState<RouteMode>("moto");
  const [from, setFrom] = useState<LatLng | null>(origin);
  const [route, setRoute] = useState<RouteResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [geoDenied, setGeoDenied] = useState(false);
  const [pickStart, setPickStart] = useState(false);
  const [stepsOpen, setStepsOpen] = useState(false);
  const [offline, setOffline] = useState(false);

  // Init map
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const L = (await import("leaflet")).default;
      if (cancelled || !mapEl.current || mapRef.current) return;
      const map = L.map(mapEl.current, { zoomControl: false }).setView([destination.lat, destination.lng], 14);
      L.control.zoom({ position: "topright" }).addTo(map);
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: "© OpenStreetMap",
      }).addTo(map);
      destMarker.current = L.marker([destination.lat, destination.lng], {
        title: destLabel || "Destination",
        icon: L.divIcon({
          className: "",
          html: `<div style="width:18px;height:18px;border-radius:50% 50% 50% 0;background:#E8590C;border:2px solid #fff;transform:rotate(-45deg);box-shadow:0 1px 4px rgba(0,0,0,.4)"></div>`,
          iconSize: [18, 18],
          iconAnchor: [9, 18],
        }),
      }).addTo(map);
      mapRef.current = map;

      map.on("click", (e: { latlng: { lat: number; lng: number } }) => {
        if (!pickStart && !geoDenied) return;
        setFrom({ lat: e.latlng.lat, lng: e.latlng.lng });
        setPickStart(false);
        setGeoDenied(false);
      });
    })();
    return () => {
      cancelled = true;
      if (watchId.current != null) navigator.geolocation.clearWatch(watchId.current);
      mapRef.current?.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [destination.lat, destination.lng]);

  // Géoloc
  useEffect(() => {
    if (origin) {
      setFrom(origin);
      return;
    }
    if (!navigator.geolocation) {
      setGeoDenied(true);
      setError("La géolocalisation n'est pas disponible. Touche la carte pour choisir ton départ.");
      setPickStart(true);
      return;
    }
    watchId.current = navigator.geolocation.watchPosition(
      (p) => {
        const pos = { lat: p.coords.latitude, lng: p.coords.longitude };
        setFrom(pos);
        setGeoDenied(false);
        setOffline(false);
        (async () => {
          const L = (await import("leaflet")).default;
          const map = mapRef.current;
          if (!map) return;
          if (!userMarker.current) {
            userMarker.current = L.marker([pos.lat, pos.lng], {
              icon: L.divIcon({
                className: "",
                html: `<div style="width:16px;height:16px;border-radius:50%;background:#2563eb;border:3px solid #fff;box-shadow:0 0 0 2px #2563eb88"></div>`,
                iconSize: [16, 16],
                iconAnchor: [8, 8],
              }),
            }).addTo(map);
          } else {
            userMarker.current.setLatLng([pos.lat, pos.lng]);
          }
        })();
      },
      () => {
        setGeoDenied(true);
        setPickStart(true);
        setError("Position refusée. Touche la carte pour indiquer ton point de départ.");
      },
      { enableHighAccuracy: true, maximumAge: 8000, timeout: 12000 }
    );
    return () => {
      if (watchId.current != null) navigator.geolocation.clearWatch(watchId.current);
    };
  }, [origin]);

  const drawRoute = useCallback(async (start: LatLng, m: RouteMode) => {
    setLoading(true);
    setError(null);
    try {
      const r = await getRoute(start, destination, m);
      setRoute(r);
      const L = (await import("leaflet")).default;
      const map = mapRef.current;
      if (!map) return;
      if (lineRef.current) {
        map.removeLayer(lineRef.current);
        lineRef.current = null;
      }
      const dashed = r.source === "approx";
      lineRef.current = L.polyline(r.points, {
        color: dashed ? "#6b7280" : "#E8590C",
        weight: 5,
        opacity: 0.9,
        dashArray: dashed ? "8 10" : undefined,
      }).addTo(map);
      map.fitBounds(L.latLngBounds(r.points), { padding: [40, 40], maxZoom: 16 });
      if (r.source === "approx") setError("Itinéraire approximatif (réseau indisponible).");
    } catch {
      setError("Impossible de calculer l'itinéraire. Réessaie.");
    } finally {
      setLoading(false);
    }
  }, [destination]);

  useEffect(() => {
    if (from) drawRoute(from, mode);
  }, [from, mode, drawRoute]);

  // Recalcul si écart > 60 m, max 1× / 15 s
  useEffect(() => {
    if (!from || !route || route.points.length < 2) return;
    const d = minDistToRoute(from, route.points);
    if (d > 60) {
      const now = Date.now();
      if (now - lastReroute.current > 15000) {
        lastReroute.current = now;
        drawRoute(from, mode);
      }
    }
  }, [from, route, mode, drawRoute]);

  useEffect(() => {
    const on = () => setOffline(false);
    const off = () => setOffline(true);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    setOffline(!navigator.onLine);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);

  function recentrer() {
    const map = mapRef.current;
    if (!map || !route) return;
    import("leaflet").then(({ default: L }) => {
      map.fitBounds(L.latLngBounds(route.points), { padding: [40, 40], maxZoom: 16 });
    });
  }

  return (
    <div className={`flex flex-col rounded-2xl border border-[var(--r-line,#e5e5e5)] overflow-hidden bg-[var(--r-card,#fff)] ${className}`}>
      <div ref={mapEl} style={{ height, width: "100%" }} className="bg-neutral-200" />
      <div className="space-y-2 p-3">
        <div className="flex flex-wrap gap-2">
          {MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => setMode(m.id)}
              className={`min-h-11 min-w-[4.5rem] rounded-xl px-3 text-sm font-semibold border ${
                mode === m.id
                  ? "bg-[var(--r-brand,#E8590C)] text-[var(--r-brand-ink,#fff)] border-transparent"
                  : "border-[var(--r-line,#ddd)] bg-white"
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>

        {loading && <p className="text-sm text-[var(--r-muted,#666)]">Calcul de l&apos;itinéraire…</p>}
        {offline && route && <p className="text-sm text-amber-800">Hors ligne : dernier tracé affiché.</p>}
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        {geoDenied && (
          <p className="text-sm">Touche la carte pour placer ton point de départ{pickStart ? " (mode choix actif)" : ""}.</p>
        )}

        {route && (
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span className="font-semibold">{prettyDistance(route.km)}</span>
            <span className="font-semibold">{prettyDuration(route.minutes)}</span>
            {mode === "moto" && route.source === "osrm" && (
              <span className="text-xs text-[var(--r-muted,#666)]">temps moto estimé</span>
            )}
            {route.source === "approx" && (
              <span className="text-xs text-amber-700">approximatif</span>
            )}
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={recentrer} className="min-h-11 rounded-xl border border-[var(--r-line,#ddd)] px-4 text-sm font-semibold">
            Recentrer
          </button>
          <a
            className="inline-flex min-h-11 items-center rounded-xl border border-[var(--r-line,#ddd)] px-4 text-sm font-semibold"
            href={googleMapsUrl(from, destination, mode)}
            target="_blank"
            rel="noopener noreferrer"
          >
            Google Maps
          </a>
          <a
            className="inline-flex min-h-11 items-center rounded-xl border border-[var(--r-line,#ddd)] px-4 text-sm font-semibold"
            href={wazeUrl(destination)}
            target="_blank"
            rel="noopener noreferrer"
          >
            Waze
          </a>
          {route && route.steps.length > 0 && (
            <button type="button" onClick={() => setStepsOpen((v) => !v)} className="min-h-11 rounded-xl border border-[var(--r-line,#ddd)] px-4 text-sm font-semibold">
              {stepsOpen ? "Masquer les étapes" : "Étapes"}
            </button>
          )}
        </div>

        {stepsOpen && route && (
          <ol className="max-h-40 overflow-auto text-sm space-y-1 border-t border-[var(--r-line,#eee)] pt-2">
            {route.steps.map((s, i) => (
              <li key={i}>
                <span className="text-[var(--r-muted,#888)]">{i + 1}.</span> {s.texte}
                {s.km >= 0.1 ? ` · ${prettyDistance(s.km)}` : ""}
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}
