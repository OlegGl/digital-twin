/**
 * Fetchers for the public sources behind /api/realworld. Server only.
 *
 * Every source is free, needs no key and no permission from the building's
 * owners. Requests carry nothing but the site's public address and
 * coordinates. Each fetcher is cached in memory for a short while and fails on
 * its own — one slow publisher never takes the others down.
 */
import { noteFeedResult } from '@/lib/integrations/feedStatus';
import { distanceMiles, type RealWorldSite } from './site';
import type {
  EarthquakeData, EnergyData, EnergyRecord, EnergyYear, Incident, IncidentCategory, IncidentData, OutageData,
  Permit, PermitData, SourceInfo, SourceResult, WeatherData,
} from './types';

const USER_AGENT = 'digital-twin-demo/1.0 (building monitoring demo)';
const TIMEOUT_MS = 8000;
const SEATTLE_DATA = 'https://data.seattle.gov/resource';

export const SOURCES = {
  weather: {
    name: 'National Weather Service',
    url: 'https://forecast.weather.gov/MapClick.php?lat=47.6178&lon=-122.3383',
    cadence: 'observations every 5 minutes at Boeing Field (KBFI), about 5 miles south',
  },
  incidents: {
    name: 'Seattle Fire Department — real-time 911 dispatch',
    url: 'https://data.seattle.gov/Public-Safety/Seattle-Real-Time-Fire-911-Calls/kzjm-xkqj',
    cadence: 'updated every few minutes',
  },
  outages: {
    name: 'Seattle City Light outage map',
    url: 'https://www.seattle.gov/city-light/outages',
    cadence: 'live',
  },
  earthquakes: {
    name: 'U.S. Geological Survey',
    url: 'https://earthquake.usgs.gov/earthquakes/map/',
    cadence: 'within minutes of an event',
  },
  energy: {
    name: 'Seattle Building Energy Benchmarking',
    url: 'https://data.seattle.gov/Built-Environment/Building-Energy-Benchmarking-Data-2015-Present/teqw-tu6e',
    cadence: 'one report per year, whole block',
  },
  permits: {
    name: 'Seattle Department of Construction & Inspections permits',
    url: 'https://data.seattle.gov/Built-Environment/Trade-Permits/c87v-5hwh',
    cadence: 'updated daily',
  },
} satisfies Record<string, SourceInfo>;

// ─── plumbing ────────────────────────────────────────────────────────────────

async function getJson(url: string, headers: Record<string, string> = {}): Promise<unknown> {
  const res = await fetch(url, {
    headers: { Accept: 'application/json', 'User-Agent': USER_AGENT, ...headers },
    cache: 'no-store',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function soda(dataset: string, params: Record<string, string>): string {
  const query = new URLSearchParams(Object.entries(params).map(([k, v]) => [`$${k}`, v]));
  return `${SEATTLE_DATA}/${dataset}.json?${query}`;
}

const cache = new Map<string, { at: number; value: Promise<SourceResult<unknown>> }>();

/** Runs `load` at most once per `ttlMs` per key; a failure is kept only briefly. */
function cached<T>(key: string, ttlMs: number, source: SourceInfo, load: () => Promise<T>): Promise<SourceResult<T>> {
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && now - hit.at < ttlMs) return hit.value as Promise<SourceResult<T>>;
  const value: Promise<SourceResult<T>> = load().then(
    (data) => ({ status: 'ok' as const, source, fetchedAt: new Date().toISOString(), data }),
    (err: unknown) => {
      const entry = cache.get(key);
      // Retry a failed source after 30 s instead of the full interval.
      if (entry && entry.value === value) entry.at = Date.now() - ttlMs + 30_000;
      const message = err instanceof Error ? err.message : String(err);
      return { status: 'unavailable' as const, source, error: message.slice(0, 200) };
    },
  ).then(async (result) => {
    // Once per load (so at most once per cache period): the feed's integration gets its status. Never throws.
    await noteFeedResult(key, result);
    return result;
  });
  cache.set(key, { at: now, value });
  if (cache.size > 100) cache.delete(cache.keys().next().value as string);
  return value;
}

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
type Row = Record<string, unknown>;
const rows = (v: unknown): Row[] => (Array.isArray(v) ? (v as Row[]) : []);
const cToF = (c: number) => Math.round((c * 9 / 5 + 32) * 10) / 10;

/** "2125 Terry Ave" → every spelling the city has used for it. */
function addressVariants(street: string): string[] {
  const base = street.trim();
  const av = base.replace(/\bAve\b/i, 'Av');
  return Array.from(new Set([base, av, base.toUpperCase(), av.toUpperCase()]));
}
const quoted = (values: string[]) => values.map((v) => `'${v.replace(/'/g, "''")}'`).join(',');
const normalise = (address: string) => address.toUpperCase().replace(/\bAVE\b/, 'AV').replace(/\s+/g, ' ').trim();

function matchAddress(site: RealWorldSite, address: string) {
  const key = normalise(address);
  return site.addresses.find((a) => normalise(a.street) === key) ?? null;
}

// ─── weather ─────────────────────────────────────────────────────────────────

export function fetchWeather(site: RealWorldSite): Promise<SourceResult<WeatherData>> {
  const source = { ...SOURCES.weather, url: `https://forecast.weather.gov/MapClick.php?lat=${site.latitude}&lon=${site.longitude}` };
  return cached(`weather|${site.buildingId}`, 5 * 60_000, source, async () => {
    const base = 'https://api.weather.gov';
    const [obs, forecast, alerts] = await Promise.all([
      getJson(`${base}/stations/${site.nwsStation}/observations?limit=500`),
      getJson(`${base}/gridpoints/${site.nwsGrid}/forecast/hourly`).catch(() => null),
      getJson(`${base}/alerts/active?point=${site.latitude},${site.longitude}`).catch(() => null),
    ]);
    const features = rows((obs as Row)?.features).map((f) => (f.properties ?? {}) as Row);
    const value = (p: Row, key: string) => num((p[key] as Row | undefined)?.value);
    const latest = features.find((p) => value(p, 'temperature') !== null) ?? features[0];
    if (!latest) throw new Error('no observations');

    // One point per hour is plenty for a trend line.
    const byHour = new Map<string, { time: string; tempF: number }>();
    for (const p of features) {
      const c = value(p, 'temperature');
      const time = str(p.timestamp);
      if (c === null || !time) continue;
      const hour = time.slice(0, 13);
      if (!byHour.has(hour)) byHour.set(hour, { time, tempF: cToF(c) });
    }
    const history = [...byHour.values()].sort((a, b) => a.time.localeCompare(b.time)).slice(-48);

    const periods = rows(((forecast as Row | null)?.properties as Row | undefined)?.periods).slice(0, 24);
    const temp = value(latest, 'temperature');
    const wind = value(latest, 'windSpeed');
    const humidity = value(latest, 'relativeHumidity');
    return {
      station: site.nwsStation,
      observedAt: str(latest.timestamp),
      description: str(latest.textDescription),
      tempF: temp === null ? null : cToF(temp),
      humidityPct: humidity === null ? null : Math.round(humidity),
      windMph: wind === null ? null : Math.round(wind * 0.621371),
      history,
      forecast: periods.flatMap((p) => {
        const t = num(p.temperature);
        if (t === null) return [];
        const f = str(p.temperatureUnit) === 'C' ? cToF(t) : t;
        return [{ time: str(p.startTime), tempF: f, precipPct: num((p.probabilityOfPrecipitation as Row | undefined)?.value) }];
      }),
      alerts: rows((alerts as Row | null)?.features).map((f) => {
        const p = (f.properties ?? {}) as Row;
        return { event: str(p.event), headline: str(p.headline), severity: str(p.severity), ends: str(p.ends) || str(p.expires) || null };
      }),
    };
  });
}

// ─── Seattle Fire 911 dispatch ───────────────────────────────────────────────

/**
 * Dispatch types worth showing on a building twin. Medical responses ("Aid",
 * "Medic" …) are about people, not the building, and are never requested.
 */
export function incidentCategory(type: string): IncidentCategory | null {
  const t = type.toLowerCase();
  if (/\b(aid|medic|overdose|cardiac|assault|suicide|drowning|scenes of violence|crisis)\b/.test(t)) return null;
  if (t.includes('elevator')) return 'elevator-rescue';
  if (t.includes('gas')) return 'gas';
  if (t.includes('alarm')) return 'fire-alarm';
  if (/\bfire\b/.test(t)) return 'fire';
  if (/hazmat|water|electrical|wires|odor|smoke|investigate|rescue/.test(t)) return 'other';
  return null;
}

export function fetchIncidents(site: RealWorldSite, now = Date.now()): Promise<SourceResult<IncidentData>> {
  return cached(`incidents|${site.buildingId}`, 2 * 60_000, SOURCES.incidents, async () => {
    const since = new Date(now - 365 * 24 * 3_600_000).toISOString().slice(0, 19);
    const addresses = site.addresses.flatMap((a) => addressVariants(a.street));
    const data = rows(await getJson(soda('kzjm-xkqj', {
      select: 'incident_number,type,datetime,address',
      where: `address in (${quoted(addresses)}) AND datetime > '${since}' AND NOT (type like '%Aid%' OR type like '%Medic%')`,
      order: 'datetime DESC',
      limit: '500',
    })));
    const counts: Record<IncidentCategory, number> = { 'fire-alarm': 0, 'elevator-rescue': 0, gas: 0, fire: 0, other: 0 };
    const items: Incident[] = [];
    for (const r of data) {
      const type = str(r.type);
      const category = incidentCategory(type);
      if (!category) continue;
      const match = matchAddress(site, str(r.address));
      counts[category]++;
      items.push({
        id: str(r.incident_number) || `${str(r.datetime)}|${str(r.address)}`,
        // Published as Seattle wall-clock time without an offset.
        time: str(r.datetime),
        address: str(r.address),
        structureId: match?.structureId ?? null,
        structureName: match?.structureName ?? null,
        type,
        category,
      });
    }
    return { items: items.slice(0, 60), counts, since };
  });
}

// ─── Seattle City Light outages ──────────────────────────────────────────────

const OUTAGE_RADIUS_MILES = 1;

export function fetchOutages(site: RealWorldSite): Promise<SourceResult<OutageData>> {
  return cached(`outages|${site.buildingId}`, 5 * 60_000, SOURCES.outages, async () => {
    // The feed behind the utility's public outage map. It is not a documented API and may change.
    const data = rows(await getJson('https://utilisocial.io/datacapable/v2/p/scl/map/events'));
    const iso = (ms: unknown) => {
      const n = num(ms);
      return n ? new Date(n).toISOString() : null;
    };
    const all = data.flatMap((r) => {
      const lat = num(r.latitude);
      const lon = num(r.longitude);
      if (lat === null || lon === null) return [];
      return [{
        id: String(r.id ?? r.identifier ?? `${lat},${lon}`),
        distanceMiles: Math.round(distanceMiles(site.latitude, site.longitude, lat, lon) * 10) / 10,
        customers: num(r.numPeople) ?? 0,
        cause: str(r.cause) || 'Unknown',
        status: str(r.status) || 'Reported',
        startedAt: iso(r.startTime),
        estimatedRestoration: iso(r.etrTime),
      }];
    });
    return {
      total: all.length,
      customersAffected: all.reduce((sum, o) => sum + o.customers, 0),
      nearby: all.filter((o) => o.distanceMiles <= OUTAGE_RADIUS_MILES).sort((a, b) => a.distanceMiles - b.distanceMiles),
      radiusMiles: OUTAGE_RADIUS_MILES,
    };
  });
}

// ─── earthquakes ─────────────────────────────────────────────────────────────

export function fetchEarthquakes(site: RealWorldSite, now = Date.now()): Promise<SourceResult<EarthquakeData>> {
  return cached(`quakes|${site.buildingId}`, 10 * 60_000, SOURCES.earthquakes, async () => {
    const start = new Date(now - 30 * 24 * 3_600_000).toISOString().slice(0, 10);
    const query = new URLSearchParams({
      format: 'geojson', latitude: String(site.latitude), longitude: String(site.longitude),
      maxradiuskm: '150', minmagnitude: '2', orderby: 'time', limit: '20', starttime: start,
    });
    const data = (await getJson(`https://earthquake.usgs.gov/fdsnws/event/1/query?${query}`)) as Row;
    return {
      items: rows(data.features).flatMap((f) => {
        const p = (f.properties ?? {}) as Row;
        const coords = ((f.geometry as Row | undefined)?.coordinates ?? []) as unknown[];
        const mag = num(p.mag);
        const time = num(p.time);
        const lon = num(coords[0]);
        const lat = num(coords[1]);
        if (mag === null || time === null || lat === null || lon === null) return [];
        return [{
          id: str(f.id) || String(time),
          time: new Date(time).toISOString(),
          magnitude: mag,
          place: str(p.place),
          distanceMiles: Math.round(distanceMiles(site.latitude, site.longitude, lat, lon)),
          url: str(p.url),
        }];
      }),
    };
  });
}

// ─── annual energy benchmarking ──────────────────────────────────────────────

const sumOrNull = (values: Array<number | null>): number | null => {
  const known = values.filter((v): v is number => v !== null);
  return known.length === 0 ? null : known.reduce((sum, v) => sum + v, 0);
};

/**
 * One site, one set of yearly totals. A single record is passed through as it
 * is. Several records (a tower and the store under it reporting separately)
 * are added up year by year; energy per square foot is weighted by the floor
 * area that reported, and the score is dropped — two scores cannot be combined.
 */
export function combineEnergyRecords(records: EnergyRecord[]): EnergyData {
  if (records.length === 1) {
    const only = records[0];
    return { recordName: only.name, years: only.years, floorAreaSqFt: only.floorAreaSqFt, records };
  }
  const allYears = Array.from(new Set(records.flatMap((r) => r.years.map((y) => y.year)))).sort((a, b) => a - b);
  const years: EnergyYear[] = allYears.map((year) => {
    const parts = records.flatMap((r) => {
      const y = r.years.find((x) => x.year === year);
      return y ? [{ y, area: r.floorAreaSqFt }] : [];
    });
    const weighted = parts.filter((p) => p.y.siteEui !== null && p.area !== null && p.area > 0);
    const area = weighted.reduce((sum, p) => sum + (p.area as number), 0);
    return {
      year,
      electricityKwh: sumOrNull(parts.map((p) => p.y.electricityKwh)),
      gasTherms: sumOrNull(parts.map((p) => p.y.gasTherms)),
      siteEui: area > 0 ? Math.round((weighted.reduce((sum, p) => sum + (p.y.siteEui as number) * (p.area as number), 0) / area) * 10) / 10 : null,
      energyStarScore: null,
      ghgTons: sumOrNull(parts.map((p) => p.y.ghgTons)),
    };
  });
  return {
    recordName: records.map((r) => r.name).join(' + '),
    years,
    floorAreaSqFt: sumOrNull(records.map((r) => r.floorAreaSqFt)),
    records,
  };
}

export function fetchEnergy(site: RealWorldSite): Promise<SourceResult<EnergyData>> {
  const cadence = site.energyRecords.length > 1 ? `one report per year from each of ${site.energyRecords.length} records, added together` : SOURCES.energy.cadence;
  return cached(`energy|${site.buildingId}`, 12 * 3_600_000, { ...SOURCES.energy, cadence }, async () => {
    const ids = site.energyRecords.map((r) => r.oseBuildingId);
    const data = rows(await getJson(soda('teqw-tu6e', {
      where: `osebuildingid in (${quoted(ids)})`,
      order: 'datayear ASC',
      limit: String(50 * ids.length),
    })));
    const records: EnergyRecord[] = site.energyRecords.flatMap((record) => {
      // One record: the query has already selected it.
      const mine = site.energyRecords.length === 1 ? data : data.filter((r) => str(r.osebuildingid) === record.oseBuildingId);
      if (mine.length === 0) return [];
      const years: EnergyYear[] = mine.flatMap((r) => {
        const year = num(r.datayear);
        if (year === null) return [];
        return [{
          year,
          electricityKwh: num(r.electricity_kwh),
          gasTherms: num(r.naturalgas_therms),
          siteEui: num(r.siteeui_kbtu_sf),
          energyStarScore: num(r.energystarscore),
          ghgTons: num(r.totalghgemissions),
        }];
      });
      const last = mine[mine.length - 1];
      return [{ oseBuildingId: record.oseBuildingId, label: record.label, name: str(last.buildingname), floorAreaSqFt: num(last.propertygfabuildings), years }];
    });
    if (records.length === 0) throw new Error('no benchmarking record');
    return combineEnergyRecords(records);
  });
}

// ─── permits ─────────────────────────────────────────────────────────────────

export function fetchPermits(site: RealWorldSite): Promise<SourceResult<PermitData>> {
  return cached(`permits|${site.buildingId}`, 6 * 3_600_000, SOURCES.permits, async () => {
    const addresses = quoted(site.addresses.map((a) => a.street.toUpperCase()));
    const common = 'permitnum,permittypemapped,description,issueddate,statuscurrent,originaladdress1,contractorcompanyname,link';
    // Issued permits only, newest first: rows without a date would otherwise crowd out recent work.
    const query = (dataset: string, select: string) => getJson(soda(dataset, {
      select,
      where: `originaladdress1 in (${addresses}) AND issueddate IS NOT NULL`,
      order: 'issueddate DESC',
      limit: '25',
    })).then(rows);
    // Trade permits cover elevators, boilers, refrigeration, mechanical and sprinklers; electrical is
    // its own set without a permit-type column. Either may fail without hiding the other.
    const [trade, electrical] = await Promise.allSettled([query('c87v-5hwh', `${common},permittype`), query('c4tj-daue', common)]);
    if (trade.status === 'rejected' && electrical.status === 'rejected') throw trade.reason;
    const found = [trade, electrical].flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
    const items: Permit[] = found.flatMap((r) => {
      const date = str(r.issueddate);
      if (!date) return [];
      const link = r.link as Row | string | undefined;
      const url = typeof link === 'string' ? link : str(link?.url);
      return [{
        id: str(r.permitnum),
        date: date.slice(0, 10),
        address: str(r.originaladdress1),
        kind: str(r.permittype) || str(r.permittypemapped) || 'Permit',
        description: str(r.description),
        contractor: str(r.contractorcompanyname) || null,
        status: str(r.statuscurrent),
        url: url || null,
      }];
    });
    items.sort((a, b) => b.date.localeCompare(a.date));
    return { items: items.slice(0, 30) };
  });
}
