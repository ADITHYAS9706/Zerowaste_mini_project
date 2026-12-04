import { useEffect, useMemo } from "react";
import L from "leaflet";
import { MapContainer, Marker, Polyline, Popup, TileLayer, useMap, useMapEvents } from "react-leaflet";
import "./StoreMap.css";

function FitMarkers({ points }) {
  const map = useMap();
  useEffect(() => {
    if (!points.length) return;
    if (points.length === 1) map.setView(points[0], 13);
    else map.fitBounds(points, { padding: [35, 35], maxZoom: 14 });
  }, [map, points]);
  return null;
}

function markerIcon(type, selected = false) {
  const color = type === "source" ? "#176b45" : selected ? "#f59e0b" : "#2f8f67";
  return L.divIcon({
    className: "store-map-marker",
    html: `<div style="background:${color}" class="store-map-marker-dot">${type === "source" ? "S" : "D"}</div>`,
    iconSize: [34, 34],
    iconAnchor: [17, 34],
    popupAnchor: [0, -32],
  });
}

function LocationSelector({ onSelect }) {
  useMapEvents({
    click(event) {
      onSelect?.([event.latlng.lat, event.latlng.lng]);
    },
  });
  return null;
}

export default function StoreMap({
  source,
  stores = [],
  selectedStore = null,
  routeGeometry = null,
  onSelectStore,
  onSelectLocation,
  draggableLocation = false,
  loading = false,
  height = 420,
}) {
  const validStores = useMemo(() => stores.filter((store) =>
    Number.isFinite(Number(store.latitude)) && Number.isFinite(Number(store.longitude))
  ), [stores]);
  const points = useMemo(() => {
    const result = [];
    if (source?.latitude != null && source?.longitude != null) {
      result.push([Number(source.latitude), Number(source.longitude)]);
    }
    validStores.forEach((store) => result.push([Number(store.latitude), Number(store.longitude)]));
    return result;
  }, [source, validStores]);

  const routePositions = routeGeometry?.coordinates
    ? routeGeometry.coordinates.map(([lng, lat]) => [lat, lng])
    : null;

  return (
    <div className="store-map-shell" style={{ height }}>
      {loading && <div className="store-map-loading" role="status"><span className="loading-spinner" /> Loading map…</div>}
      <MapContainer center={points[0] || [20.5937, 78.9629]} zoom={points.length ? 12 : 5} scrollWheelZoom>
        <TileLayer
          attribution={'&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>'}
          url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
        />
        <FitMarkers points={points} />
        {onSelectLocation && <LocationSelector onSelect={onSelectLocation} />}
        {source?.latitude != null && source?.longitude != null && (
          <Marker
            position={[Number(source.latitude), Number(source.longitude)]}
            icon={markerIcon("source")}
            draggable={draggableLocation}
            eventHandlers={draggableLocation ? {
              dragend(event) {
                const position = event.target.getLatLng();
                onSelectLocation?.([position.lat, position.lng]);
              },
            } : undefined}
          >
            <Popup><strong>{source.store_name || "Source store"}</strong><br />{source.address || "Address unavailable"}</Popup>
          </Marker>
        )}
        {validStores.map((store) => {
          const selected = String(selectedStore?.store_id) === String(store.store_id);
          return (
            <Marker
              key={store.store_id}
              position={[Number(store.latitude), Number(store.longitude)]}
              icon={markerIcon("destination", selected)}
              eventHandlers={{ click: () => onSelectStore?.(store) }}
            >
              <Popup>
                <strong>{store.store_name}</strong><br />
                {store.address || "Address unavailable"}<br />
                <span>{store.store_id}</span>
              </Popup>
            </Marker>
          );
        })}
        {routePositions && <Polyline positions={routePositions} pathOptions={{ color: "#176b45", weight: 5, opacity: 0.85 }} />}
      </MapContainer>
    </div>
  );
}
