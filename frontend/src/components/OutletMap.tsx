"use client";

import { MapContainer, TileLayer, CircleMarker, Tooltip, Popup } from "react-leaflet";

export type OutletPoint = {
  id: number;
  outlet_code: string;
  name: string | null;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  format: string | null;
  district: string | null;
  has_nova_2gis: boolean;
  in_pilot: boolean;
  route_id: string | null;
  route_order: number | null;
  priority: number | null;
  visits_count: number;
};

type Props = {
  points: OutletPoint[];
  /** Подсвеченная точка — крупнее и белая обводка. */
  selectedId?: number | null;
  onSelect?: (id: number) => void;
  height?: number;
};

// Цвет по маршруту: точки одного выезда должны читаться как группа.
const ROUTE_COLORS = [
  "#e6194b", "#3cb44b", "#4363d8", "#f58231", "#911eb4",
  "#008080", "#9a6324", "#800000", "#808000", "#000075",
];

function colorFor(p: OutletPoint): string {
  if (!p.in_pilot) return "#7b828c";
  if (!p.route_id) return "#4363d8";
  // R01 → 0, R02 → 1 …
  const n = parseInt(p.route_id.replace(/\D/g, ""), 10) || 0;
  return ROUTE_COLORS[(n - 1 + ROUTE_COLORS.length) % ROUTE_COLORS.length];
}

const ALMATY: [number, number] = [43.245, 76.92];

export function OutletMap({ points, selectedId, onSelect, height = 520 }: Props) {
  const withCoords = points.filter(
    (p) => p.latitude != null && p.longitude != null,
  );
  const center: [number, number] = withCoords.length
    ? [
        withCoords.reduce((s, p) => s + Number(p.latitude), 0) / withCoords.length,
        withCoords.reduce((s, p) => s + Number(p.longitude), 0) / withCoords.length,
      ]
    : ALMATY;

  return (
    <div
      className="rounded-xl overflow-hidden border border-[var(--border)]"
      style={{ height }}
    >
      <MapContainer
        center={center}
        zoom={12}
        scrollWheelZoom
        style={{ width: "100%", height: "100%", background: "#1a1e25" }}
      >
        {/* Esri Dark Gray: тёмная подложка без ключа. CARTO basemaps с 2026
            отдаёт вместо тайлов заглушку «API KEY REQUIRED». Порядок Esri —
            {z}/{y}/{x}, не {z}/{x}/{y}. */}
        <TileLayer
          attribution='Tiles © <a href="https://www.esri.com/">Esri</a>'
          url="https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}"
          maxNativeZoom={16}
          maxZoom={19}
        />
        {/* Подписи улиц и районов — отдельным слоем поверх подложки. */}
        <TileLayer
          url="https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}"
          maxNativeZoom={16}
          maxZoom={19}
        />
        {withCoords.map((p) => {
          const selected = p.id === selectedId;
          const color = colorFor(p);
          return (
            <CircleMarker
              key={p.id}
              center={[Number(p.latitude), Number(p.longitude)]}
              radius={selected ? 11 : p.in_pilot ? 7 : 4}
              pathOptions={{
                color: selected ? "#ffffff" : color,
                fillColor: color,
                fillOpacity: p.in_pilot ? 0.95 : 0.5,
                weight: selected ? 3 : p.in_pilot ? 2 : 1,
              }}
              eventHandlers={{ click: () => onSelect?.(p.id) }}
            >
              {p.in_pilot && p.route_order ? (
                <Tooltip permanent direction="center" className="city-map-value-label">
                  {p.route_order}
                </Tooltip>
              ) : null}
              <Popup>
                <div className="text-sm">
                  <div className="font-semibold">{p.name || "(без названия)"}</div>
                  <div className="opacity-70">{p.address}</div>
                  <div className="mt-1 opacity-70">
                    {p.format} · {p.district || "—"}
                  </div>
                  <div className="mt-1">
                    NOVA в 2GIS: {p.has_nova_2gis ? "да" : "нет"}
                    {p.route_id ? ` · ${p.route_id}/${p.route_order}` : ""}
                  </div>
                  {p.visits_count > 0 ? (
                    <div className="mt-1">Визитов: {p.visits_count}</div>
                  ) : null}
                </div>
              </Popup>
            </CircleMarker>
          );
        })}
      </MapContainer>
    </div>
  );
}
