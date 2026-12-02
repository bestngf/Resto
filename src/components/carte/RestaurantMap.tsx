"use client";
import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import "leaflet/dist/leaflet.css";
import type { Restaurant } from "@/lib/types";
import { DEFAULT_MAP_CENTER } from "@/config/app";

const RouteMap = dynamic(() => import("./RouteMap"), { ssr: false });

/** Regroupe les restaurants proches (~80 m) pour alléger la carte. */
function clusters(list: Restaurant[]) {
  const groups: { lat: number; lng: number; items: Restaurant[] }[] = [];
  for (const r of list) {
    if (r.latitude == null || r.longitude == null) continue;
    const lat = Number(r.latitude);
    const lng = Number(r.longitude);
    let found = false;
    for (const g of groups) {
      if (Math.abs(g.lat - lat) < 0.0007 && Math.abs(g.lng - lng) < 0.0007) {
        g.items.push(r);
        found = true;
        break;
      }
    }
    if (!found) groups.push({ lat, lng, items: [r] });
  }
  return groups;
}

export default function RestaurantMap({ restaurants }: { restaurants: Restaurant[] }) {
  const el = useRef<HTMLDivElement>(null);
  const [routeTo, setRouteTo] = useState<{ lat: number; lng: number; name: string } | null>(null);

  useEffect(() => {
    let map: import("leaflet").Map | undefined;
    let cancelled = false;
    (async () => {
      const L = (await import("leaflet")).default;
      if (cancelled || !el.current) return;
      map = L.map(el.current).setView(DEFAULT_MAP_CENTER, 12);
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: "© les contributeurs d'OpenStreetMap",
      }).addTo(map);

      const groups = clusters(restaurants);
      const points: [number, number][] = [];
      for (const g of groups) {
        const pos: [number, number] = [g.lat, g.lng];
        points.push(pos);
        const main = g.items[0];
        const color = /^#[0-9a-fA-F]{6}$/.test(main.primary_color ?? "") ? main.primary_color! : "#0e6b4a";
        const count = g.items.length;
        const icon = L.divIcon({
          className: "",
          html: `<div style="min-width:22px;height:22px;padding:0 5px;border-radius:11px;background:${color};border:3px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.4);color:#fff;font:700 11px/16px system-ui;text-align:center">${count > 1 ? count : ""}</div>`,
          iconSize: [22, 22],
          iconAnchor: [11, 11],
        });
        const box = document.createElement("div");
        box.style.maxWidth = "220px";
        for (const r of g.items) {
          const block = document.createElement("div");
          block.style.marginBottom = "8px";
          const title = document.createElement("strong");
          title.textContent = r.name;
          const sub = document.createElement("div");
          sub.textContent = r.cuisine ?? "";
          sub.style.fontSize = "12px";
          const fiche = document.createElement("a");
          fiche.href = `/restaurant/${r.slug}`;
          fiche.textContent = "Voir la fiche";
          fiche.style.cssText = "display:inline-block;margin:4px 8px 0 0;font-size:13px";
          const go = document.createElement("button");
          go.type = "button";
          go.textContent = "Itinéraire";
          go.style.cssText =
            "display:inline-block;margin-top:4px;min-height:40px;padding:0 12px;border-radius:10px;border:0;background:#E8590C;color:#fff;font-weight:600;font-size:13px;cursor:pointer";
          go.onclick = () => {
            setRouteTo({ lat: Number(r.latitude), lng: Number(r.longitude), name: r.name });
            map?.closePopup();
          };
          block.append(title, sub, document.createElement("br"), fiche, go);
          box.append(block);
        }
        L.marker(pos, { icon, title: main.name }).addTo(map!).bindPopup(box);
      }
      if (points.length > 1) map.fitBounds(points, { padding: [32, 32], maxZoom: 15 });
      else if (points.length === 1) map.setView(points[0], 15);
    })();
    return () => {
      cancelled = true;
      map?.remove();
    };
  }, [restaurants]);

  return (
    <div className="space-y-3">
      <div ref={el} className="h-[55dvh] w-full rounded-2xl overflow-hidden border border-[var(--r-line)]" />
      {routeTo && (
        <div>
          <div className="mb-2 flex items-center justify-between gap-2">
            <p className="font-semibold text-sm">Itinéraire vers {routeTo.name}</p>
            <button type="button" className="text-sm underline min-h-11 px-2" onClick={() => setRouteTo(null)}>
              Fermer
            </button>
          </div>
          <RouteMap destination={{ lat: routeTo.lat, lng: routeTo.lng }} destLabel={routeTo.name} height="40dvh" />
        </div>
      )}
    </div>
  );
}
