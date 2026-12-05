export type Zone = {
  id: string;
  name: string;
  label: string;
  description: string;
  lat: number;
  lon: number;
  // Coastal zone: sea surface from OSM coastlines, real terrain without procedural relief or caves.
  maritime: boolean;
};

export const ZONES: readonly Zone[] = [
  {
    id: 'aubenas', name: 'Aubenas', label: 'AUBENAS, FRANCE', lat: 44.6191, lon: 4.3903, maritime: false,
    description: 'Ardèche hills with procedural relief, caves and vegetation.'
  },
  {
    id: 'port-camargue', name: 'Port Camargue', label: 'PORT CAMARGUE, FRANCE', lat: 43.5209, lon: 4.1279, maritime: true,
    description: 'Mediterranean marina and open sea, with real terrain and a sea surface.'
  }
];

export const DEFAULT_ZONE = ZONES[0];

export function zoneById(id: string | null | undefined): Zone | undefined {
  return ZONES.find(zone => zone.id === id);
}

// The page selects its zone with `?zone=<id>`; its Web Worker receives the id as the worker name.
function requestedZone(): Zone | undefined {
  const scope = globalThis as { document?: unknown; location?: { search: string }; name?: string };
  if (typeof scope.document !== 'undefined') return zoneById(new URLSearchParams(scope.location?.search ?? '').get('zone'));
  return zoneById(scope.name);
}

export const selectedZone: Zone | undefined = requestedZone();
export const activeZone: Zone = selectedZone ?? DEFAULT_ZONE;

// Aubenas keeps the original keys so existing saved constructions are still found.
export function zoneStorageKey(base: string): string {
  return activeZone === DEFAULT_ZONE ? base : `${base}.${activeZone.id}`;
}
