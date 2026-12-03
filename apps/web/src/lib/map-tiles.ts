const CARTO_VOYAGER_URL = 'https://basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png';
const ESRI_LIGHT_GRAY_URL =
  'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}';

/**
 * Mapa base claro y limpio. Con llave gratuita de CARTO (NEXT_PUBLIC_CARTO_BASEMAPS_KEY)
 * usa Voyager; sin llave usa el gris claro de Esri (imagen nativa hasta zoom 16).
 */
export function addBaseTileLayer(L: any, map: any) {
  const key = process.env.NEXT_PUBLIC_CARTO_BASEMAPS_KEY?.trim();

  if (key) {
    return L.tileLayer(`${CARTO_VOYAGER_URL}?key=${encodeURIComponent(key)}`, {
      maxNativeZoom: 18,
      maxZoom: 18,
      attribution: '© OpenStreetMap contributors © CARTO',
    }).addTo(map);
  }

  return L.tileLayer(ESRI_LIGHT_GRAY_URL, {
    maxNativeZoom: 16,
    maxZoom: 19,
    attribution: 'Esri, HERE, Garmin, © OpenStreetMap contributors',
  }).addTo(map);
}
