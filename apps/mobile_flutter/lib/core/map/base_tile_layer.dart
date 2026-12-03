import 'package:flutter_map/flutter_map.dart';

import '../config/env.dart';

/// Mapa base claro y limpio. Con llave gratuita de CARTO (CARTO_BASEMAPS_KEY) usa Voyager;
/// sin llave usa el gris claro de Esri (imagen nativa hasta zoom 16).
TileLayer baseTileLayer() {
  final key = AppEnv.cartoBasemapsKey;
  if (key.isNotEmpty) {
    return TileLayer(
      urlTemplate:
          'https://basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}.png?key=${Uri.encodeQueryComponent(key)}',
      maxNativeZoom: 18,
      userAgentPackageName: 'mx.edu.uteq.hermes',
    );
  }
  return TileLayer(
    urlTemplate:
        'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}',
    maxNativeZoom: 16,
    userAgentPackageName: 'mx.edu.uteq.hermes',
  );
}
