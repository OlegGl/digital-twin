/**
 * Real-world data about a site, read from public sources that need no
 * permission from the building's owners. Everything here is REAL; nothing is
 * simulated. Each source succeeds or fails on its own.
 */

export interface SourceInfo {
  /** Who publishes it. */
  name: string;
  /** A page a person can open to see the same data. */
  url: string;
  /** How fresh the publisher keeps it, in words. */
  cadence: string;
}

export type SourceResult<T> =
  | { status: 'ok'; source: SourceInfo; fetchedAt: string; data: T }
  | { status: 'unavailable'; source: SourceInfo; error: string };

export interface WeatherPoint {
  time: string;
  tempF: number;
}

export interface WeatherData {
  station: string;
  observedAt: string;
  description: string;
  tempF: number | null;
  humidityPct: number | null;
  windMph: number | null;
  /** Observed outdoor temperature, oldest first (about the last 40 hours). */
  history: WeatherPoint[];
  /** Forecast for the next 24 hours, hourly. */
  forecast: Array<WeatherPoint & { precipPct: number | null }>;
  /** Active National Weather Service alerts for the site. */
  alerts: Array<{ event: string; headline: string; severity: string; ends: string | null }>;
}

export type IncidentCategory = 'fire-alarm' | 'elevator-rescue' | 'gas' | 'fire' | 'other';

export interface Incident {
  id: string;
  time: string;
  address: string;
  /** Structure of the twin the address belongs to, when known. */
  structureId: string | null;
  structureName: string | null;
  /** The dispatch type exactly as published. */
  type: string;
  category: IncidentCategory;
}

export interface IncidentData {
  /** Most recent first, last 12 months. Medical responses are never included. */
  items: Incident[];
  /** Count per category over the last 12 months. */
  counts: Record<IncidentCategory, number>;
  since: string;
}

export interface OutageData {
  /** Outages across the whole utility right now. */
  total: number;
  customersAffected: number;
  /** Those within `radiusMiles` of the site, nearest first. */
  nearby: Array<{
    id: string;
    distanceMiles: number;
    customers: number;
    cause: string;
    status: string;
    startedAt: string | null;
    estimatedRestoration: string | null;
  }>;
  radiusMiles: number;
}

export interface EarthquakeData {
  /** Magnitude 2+ within 150 km in the last 30 days, most recent first. */
  items: Array<{ id: string; time: string; magnitude: number; place: string; distanceMiles: number; url: string }>;
}

export interface EnergyYear {
  year: number;
  electricityKwh: number | null;
  gasTherms: number | null;
  siteEui: number | null;
  energyStarScore: number | null;
  ghgTons: number | null;
}

export interface EnergyRecord {
  oseBuildingId: string;
  /** What the record covers, in the twin's words. */
  label: string;
  /** The name the city files it under. */
  name: string;
  floorAreaSqFt: number | null;
  /** Oldest first. */
  years: EnergyYear[];
}

export interface EnergyData {
  recordName: string;
  /**
   * Oldest first, for the whole site: where the site has several records, the
   * sum of those that reported that year. Intensity is total energy over the
   * floor area that reported; a score exists only for a single record.
   */
  years: EnergyYear[];
  floorAreaSqFt: number | null;
  /** The city's records behind the totals — one for most sites. */
  records: EnergyRecord[];
}

export interface Permit {
  id: string;
  date: string;
  address: string;
  kind: string;
  description: string;
  contractor: string | null;
  status: string;
  url: string | null;
}

export interface PermitData {
  /** Most recent first. */
  items: Permit[];
}

export interface RealWorldResponse {
  buildingId: string;
  siteName: string;
  /** What a reader should know before reading this site's reported energy. */
  energyNote: string;
  generatedAt: string;
  weather: SourceResult<WeatherData>;
  incidents: SourceResult<IncidentData>;
  outages: SourceResult<OutageData>;
  earthquakes: SourceResult<EarthquakeData>;
  energy: SourceResult<EnergyData>;
  permits: SourceResult<PermitData>;
}
