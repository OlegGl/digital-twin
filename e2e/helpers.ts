/**
 * Page-object helpers for the monitoring acceptance tests.
 *
 * Everything here drives the app only through the `data-testid` contract of
 * docs/MONITORING_SCENARIOS.md §6 — no implementation selectors, no API calls.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, type Locator, type Page } from '@playwright/test';

export const WESTLAKE = '2200-westlake';
export const CASCADE = 'cascade-commons';
export const BUILDING_STORAGE_KEY = 'digital-twin-selected-building';

/** §7: "within 15 s". */
export const LIVE = { timeout: 15_000 };

// ─── Building data (public/buildings/<id>.json) ──────────────────────────────

interface RawSensor { id: string; name: string; type: string }
interface RawFloor { id: string; name: string; structureId?: string; sensors: RawSensor[] }
interface RawBuilding {
  id: string;
  name: string;
  floors: RawFloor[];
  structures?: { id: string; name: string }[];
}

export interface SensorPlace {
  sensorId: string;
  sensorName: string;
  floorName: string;
  structureId?: string;
  structureName?: string;
}

const buildingCache = new Map<string, RawBuilding>();

export function loadBuilding(buildingId: string): RawBuilding {
  let b = buildingCache.get(buildingId);
  if (!b) {
    const file = path.join(process.cwd(), 'public', 'buildings', `${buildingId}.json`);
    b = JSON.parse(readFileSync(file, 'utf8')) as RawBuilding;
    buildingCache.set(buildingId, b);
  }
  return b;
}

export function sensorTotal(buildingId: string): number {
  return loadBuilding(buildingId).floors.reduce((n, f) => n + f.sensors.length, 0);
}

export function structureIds(buildingId: string): string[] {
  return (loadBuilding(buildingId).structures ?? []).map((s) => s.id);
}

/** floors[].sensors[].id → floor, structure. Throws when the sensor is not in the building. */
export function locateSensor(buildingId: string, sensorId: string): SensorPlace {
  const b = loadBuilding(buildingId);
  for (const floor of b.floors) {
    const sensor = floor.sensors.find((s) => s.id === sensorId);
    if (!sensor) continue;
    const structure = (b.structures ?? []).find((s) => s.id === floor.structureId);
    return {
      sensorId,
      sensorName: sensor.name,
      floorName: floor.name,
      structureId: floor.structureId,
      structureName: structure?.name,
    };
  }
  throw new Error(`Sensor ${sensorId} is not part of ${buildingId}`);
}

/** First sensor of the building that none of the given (scenario) sensors uses. */
export function healthySensorId(buildingId: string, exclude: string[]): string {
  for (const floor of loadBuilding(buildingId).floors) {
    const s = floor.sensors.find((x) => !exclude.includes(x.id));
    if (s) return s.id;
  }
  throw new Error(`No healthy sensor in ${buildingId}`);
}

// ─── Session set-up ──────────────────────────────────────────────────────────

/** Must run before the first navigation: pins the selected building for every page load. */
export async function selectBuilding(page: Page, buildingId: string): Promise<void> {
  await page.addInitScript(
    ([key, id]) => {
      try {
        window.localStorage.setItem(key, id);
      } catch {
        /* storage not available on this document */
      }
    },
    [BUILDING_STORAGE_KEY, buildingId] as const,
  );
}

let operatorSeq = 0;
/** Unique per test so a timeline entry can be attributed unambiguously. */
export function uniqueOperator(prefix = 'E2E Operator'): string {
  operatorSeq += 1;
  const rnd = Math.random().toString(36).slice(2, 8);
  return `${prefix} ${process.pid}-${operatorSeq}-${rnd}`;
}

export function uniqueText(prefix: string): string {
  return `${prefix} ${Math.random().toString(36).slice(2, 10)}`;
}

// ─── Navigation ──────────────────────────────────────────────────────────────

export function navCount(page: Page): Locator {
  return page.getByTestId('nav-alert-count').filter({ visible: true });
}

/** `nav-alert-count` shows `n`; for 0 it is either not rendered or shows `0` (§6). */
export async function expectNavCount(page: Page, n: number, options = LIVE): Promise<void> {
  if (n > 0) {
    await expect(navCount(page).first()).toHaveText(String(n), options);
    return;
  }
  await expect
    .poll(
      async () => {
        const badge = navCount(page);
        if ((await badge.count()) === 0) return 'gone';
        return ((await badge.first().textContent()) ?? '').trim();
      },
      { ...options, message: 'nav-alert-count should be gone or 0' },
    )
    .toMatch(/^(gone|0)$/);
}

// ─── Alerts page ─────────────────────────────────────────────────────────────

export type AlertTab = 'open' | 'acknowledged' | 'resolved' | 'all';

export class AlertsPage {
  constructor(readonly page: Page) {}

  get root(): Locator {
    return this.page.getByTestId('alerts-page');
  }
  get rows(): Locator {
    return this.root.getByTestId('alert-row');
  }
  get empty(): Locator {
    return this.page.getByTestId('alerts-empty');
  }

  async goto(alertId?: string): Promise<void> {
    await this.page.goto(alertId ? `/alerts?alert=${encodeURIComponent(alertId)}` : '/alerts');
    await expect(this.root).toBeVisible();
  }

  async filter(tab: AlertTab): Promise<void> {
    await this.page.getByTestId(`alerts-filter-${tab}`).click();
  }

  rowBySensor(sensorId: string): Locator {
    return this.root.locator(`[data-testid="alert-row"][data-sensor-id="${sensorId}"]`);
  }
  rowById(alertId: string): Locator {
    return this.root.locator(`[data-testid="alert-row"][data-alert-id="${alertId}"]`);
  }

  detail(alertId?: string): Locator {
    return alertId
      ? this.page.locator(`[data-testid="alert-detail"][data-alert-id="${alertId}"]`)
      : this.page.getByTestId('alert-detail');
  }

  /** Select the row unless its detail is already showing. */
  async openDetail(alertId: string): Promise<AlertDetail> {
    const detail = this.detail(alertId);
    if (!(await detail.isVisible())) await this.rowById(alertId).click();
    await expect(detail).toBeVisible();
    return new AlertDetail(this.page, detail);
  }
}

export class AlertDetail {
  constructor(readonly page: Page, readonly root: Locator) {}

  part(testId: string): Locator {
    return this.root.getByTestId(testId);
  }
  get timelineEntries(): Locator {
    return this.part('alert-timeline').getByTestId('timeline-entry');
  }
  get runbookSteps(): Locator {
    return this.part('alert-runbook').getByTestId('runbook-step');
  }

  async setActor(name: string): Promise<void> {
    const input = this.part('alert-actor-input');
    await input.fill(name);
    await expect(input).toHaveValue(name);
  }

  async acknowledge(): Promise<void> {
    await this.part('alert-ack-button').click();
  }

  async addNote(text: string): Promise<void> {
    await this.part('alert-note-input').fill(text);
    await this.part('alert-note-submit').click();
  }

  async resolve(note: string): Promise<void> {
    await this.part('alert-resolve-note').fill(note);
    await expect(this.part('alert-resolve-confirm')).toBeEnabled();
    await this.part('alert-resolve-confirm').click();
  }

  /**
   * The control that ticks a runbook step: the step itself when it is a
   * checkbox, otherwise the checkbox inside it.
   */
  stepCheckbox(step: Locator): Locator {
    return step
      .locator('xpath=self::*[@type="checkbox" or @role="checkbox"]')
      .or(step.getByRole('checkbox'))
      .first();
  }
}

// ─── Simulator ───────────────────────────────────────────────────────────────

export class Simulator {
  constructor(readonly page: Page) {}

  get panel(): Locator {
    return this.page.getByTestId('simulator-panel');
  }
  scenario(id: string): Locator {
    return this.page.getByTestId(`sim-scenario-${id}`);
  }

  /** `simulator-toggle` opens `simulator-panel`. Retries cover a click that lands before hydration. */
  async open(): Promise<void> {
    await expect(async () => {
      if (!(await this.panel.isVisible())) {
        await this.page.getByTestId('simulator-toggle').click({ timeout: 5_000 });
      }
      await expect(this.panel).toBeVisible({ timeout: 3_000 });
    }).toPass({ timeout: 30_000 });
  }

  /**
   * Best effort: get the panel out of the way like an operator would. The
   * contract does not define how it closes, so nothing is asserted here.
   */
  async close(): Promise<void> {
    if (!(await this.panel.isVisible())) return;
    await this.page.getByTestId('simulator-toggle').click({ timeout: 3_000 }).catch(() => undefined);
    if (await this.panel.isVisible()) await this.page.keyboard.press('Escape');
  }

  async start(id: string): Promise<void> {
    await this.open();
    await this.page.getByTestId(`sim-start-${id}`).click();
    await expect(this.scenario(id)).toHaveAttribute('data-running', 'true');
    await this.close();
  }

  /** Stop = the fault has been repaired. */
  async stop(id: string): Promise<void> {
    await this.open();
    await expect(this.scenario(id)).toHaveAttribute('data-running', 'true');
    await this.page.getByTestId(`sim-stop-${id}`).click();
    await expect(this.scenario(id)).toHaveAttribute('data-running', 'false');
    await this.close();
  }

  async reset(): Promise<void> {
    await this.open();
    await this.page.getByTestId('sim-reset').click();
    await this.close();
  }
}

// ─── Common starting point ───────────────────────────────────────────────────

export interface Session {
  alerts: AlertsPage;
  sim: Simulator;
  operator: string;
}

/**
 * Fresh context → 2200 Westlake selected → /alerts → simulation reset →
 * zero open alerts (§7: "starting from a reset simulation with zero open alerts").
 */
export async function startSession(page: Page, buildingId = WESTLAKE): Promise<Session> {
  await selectBuilding(page, buildingId);
  const alerts = new AlertsPage(page);
  const sim = new Simulator(page);
  await alerts.goto();
  await sim.reset();
  await alerts.filter('open');
  await expect(alerts.empty).toBeVisible();
  await expect(alerts.rows).toHaveCount(0);
  await expectNavCount(page, 0);
  return { alerts, sim, operator: uniqueOperator() };
}

/** Start a scenario and return the id of the alert it raises in *Open*. */
export async function startAndGetAlertId(s: Session, scenarioId: string, sensorId: string): Promise<string> {
  await s.sim.start(scenarioId);
  const row = s.alerts.rowBySensor(sensorId);
  await expect(row).toBeVisible(LIVE);
  const id = await row.getAttribute('data-alert-id');
  expect(id, 'alert-row must carry data-alert-id').toBeTruthy();
  return id as string;
}

export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
