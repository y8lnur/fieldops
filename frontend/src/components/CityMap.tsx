"use client";

import { Fragment } from "react";
import { MapContainer, TileLayer, CircleMarker, Marker, Tooltip, Popup } from "react-leaflet";
import L from "leaflet";
import { getCityCoord } from "@/lib/cityCoords";

export type MapPoint = {
  city: string;
  value: number | null;       // метрика для цвета
  label: string;              // отформатированная подпись
  details?: string[];         // дополнительные строки в тултипе
  weight?: number;            // объём (опционально, влияет на размер маркера)
};

type Props = {
  points: MapPoint[];
  /** Цвет для значения метрики, либо null если данных нет. */
  colorFor: (value: number | null) => string;
  /** "IHS %", "Productivity" — показывается в тултипе. */
  metricName: string;
  /** Bounds [southwest, northeast] для initial view. По умолчанию — KZ целиком. */
  bounds?: [[number, number], [number, number]];
  /** Высота карты (px). */
  height?: number;
};

const DEFAULT_BOUNDS: [[number, number], [number, number]] = [
  [40.5, 46.5],   // SW
  [55.5, 87.5],   // NE
];

function radiusFor(weight: number | undefined, maxWeight: number): number {
  if (!weight || maxWeight <= 0) return 9;
  const min = 7;
  const max = 22;
  const r = min + (max - min) * Math.sqrt(weight / maxWeight);
  return Math.max(min, Math.min(max, r));
}

export function CityMap({
  points,
  colorFor,
  metricName,
  bounds = DEFAULT_BOUNDS,
  height = 640,
}: Props) {
  const maxWeight = Math.max(0, ...points.map((p) => p.weight ?? 0));

  return (
    <div
      className="rounded-xl overflow-hidden border border-[var(--border)]"
      style={{ height }}
    >
      <MapContainer
        bounds={bounds}
        maxBounds={bounds}
        maxBoundsViscosity={1.0}
        minZoom={4}
        scrollWheelZoom
        style={{ width: "100%", height: "100%", background: "#1a1e25" }}
      >
        {/* Esri Dark Gray вместо CARTO: с 2026 basemaps.cartocdn.com без ключа
            отдаёт заглушку «API KEY REQUIRED». Порядок Esri — {z}/{y}/{x}. */}
        <TileLayer
          attribution='Tiles © <a href="https://www.esri.com/">Esri</a>'
          url="https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}"
          maxNativeZoom={16}
          maxZoom={19}
        />
        {points.map((p) => {
          const coord = getCityCoord(p.city);
          if (!coord) return null;
          const color = colorFor(p.value);
          const radius = radiusFor(p.weight, maxWeight);
          const cityIcon = L.divIcon({
            className: "city-map-city-label-wrapper",
            html: `<div class="city-map-city-name">${p.city}</div>`,
            iconSize: [120, 14],
            iconAnchor: [60, -(radius + 2)],
          });
          return (
            <Fragment key={p.city}>
              <CircleMarker
                center={coord}
                radius={radius}
                pathOptions={{
                  color: color,
                  fillColor: color,
                  fillOpacity: 0.78,
                  weight: 1.5,
                }}
              >
                <Tooltip
                  permanent
                  direction="center"
                  offset={[0, 0]}
                  className="city-map-value-label"
                >
                  {p.label}
                </Tooltip>
                <Popup className="city-map-popup">
                  <div className="font-semibold text-[var(--text)] mb-1">{p.city}</div>
                  <div className="text-[var(--text-muted)]">
                    {metricName}: <span className="font-semibold">{p.label}</span>
                  </div>
                  {p.details?.map((d, i) => (
                    <div key={i} className="text-[var(--text-muted)]">{d}</div>
                  ))}
                </Popup>
              </CircleMarker>
              <Marker position={coord} icon={cityIcon} interactive={false} />
            </Fragment>
          );
        })}
      </MapContainer>
    </div>
  );
}
