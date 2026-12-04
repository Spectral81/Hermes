import 'dart:math';

import '../../../domain/helpers.dart';
import '../../../domain/models.dart';

/// Radio (m) dentro del cual las alertas se agrupan en un solo icono.
const double clusterRadiusM = 100;

int _priority(IncidentType t) {
  switch (t) {
    case IncidentType.panico:
      return 4;
    case IncidentType.robo:
      return 3;
    case IncidentType.accidente:
      return 2;
    case IncidentType.infraestructura:
      return 1;
  }
}

class IncidentCluster {
  const IncidentCluster({
    required this.lat,
    required this.lng,
    required this.radiusM,
    required this.topType,
    required this.items,
  });

  final double lat;
  final double lng;

  /// Radio del círculo en metros (0 si es una alerta suelta).
  final double radiusM;

  /// Tipo más grave del grupo (define color e icono).
  final IncidentType topType;
  final List<Incident> items;

  bool get isGroup => items.length > 1;
}

/// Agrupa alertas cercanas: las más graves son semilla y atraen a las que
/// estén a menos de [clusterRadiusM].
List<IncidentCluster> clusterIncidents(
  List<Incident> input, {
  double radiusM = clusterRadiusM,
}) {
  final sorted = [...input]..sort((a, b) {
      final p = _priority(b.type).compareTo(_priority(a.type));
      if (p != 0) return p;
      return b.createdAt.compareTo(a.createdAt);
    });

  final used = <String>{};
  final clusters = <IncidentCluster>[];

  for (final seed in sorted) {
    if (used.contains(seed.id)) continue;
    final members = sorted
        .where((o) =>
            !used.contains(o.id) &&
            distanceMeters(seed.lat, seed.lng, o.lat, o.lng) <= radiusM)
        .toList();
    for (final m in members) {
      used.add(m.id);
    }

    final lat = members.fold<double>(0, (s, m) => s + m.lat) / members.length;
    final lng = members.fold<double>(0, (s, m) => s + m.lng) / members.length;
    final farthest = members.fold<double>(
      0,
      (mx, m) => max(mx, distanceMeters(lat, lng, m.lat, m.lng)),
    );

    members.sort((a, b) => b.createdAt.compareTo(a.createdAt));
    clusters.add(
      IncidentCluster(
        lat: lat,
        lng: lng,
        radiusM: members.length > 1 ? max(50, farthest + 25) : 0,
        topType: seed.type,
        items: members,
      ),
    );
  }
  return clusters;
}
