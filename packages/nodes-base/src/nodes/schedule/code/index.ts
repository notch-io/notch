/**
 * `schedule` trigger node — supports 5-field cron expressions (e.g. `"0 9 * * *"`)
 * and millisecond intervals (`intervalMs`), respecting `this.getMode()`.
 *
 * @module @notch/nodes-base/schedule
 */

import type { INodeType } from "@notch/workflow";

/** Parsed 5-field cron schedule. */
export interface IParsedCron {
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
}

/**
 * Parses a standard 5-field cron expression (`min hour dom month dow`).
 * Supports `*`, `* /N`, `N`, `A-B`, `A-B/N`, and comma-separated lists.
 *
 * @param expression - 5-field cron string.
 * @returns Parsed field sets.
 */
export function parseCronExpression(expression: string): IParsedCron {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) {
    throw new Error(
      `schedule: invalid cron expression "${expression}" (expected 5 fields: min hour dom month dow)`,
    );
  }

  return {
    minutes: parseCronField(parts[0]!, 0, 59, "minute"),
    hours: parseCronField(parts[1]!, 0, 23, "hour"),
    daysOfMonth: parseCronField(parts[2]!, 1, 31, "day-of-month"),
    months: parseCronField(parts[3]!, 1, 12, "month"),
    daysOfWeek: parseCronField(parts[4]!, 0, 7, "day-of-week", true),
  };
}

/**
 * Computes the next `Date` strictly after `after` matching `cron`.
 *
 * @param cron - Parsed cron schedule.
 * @param after - Reference timestamp.
 * @returns Next matching `Date` (rounded to the minute boundary).
 */
export function getNextCronDate(
  cron: IParsedCron,
  after: Date = new Date(),
): Date {
  const candidate = new Date(after.getTime());
  candidate.setSeconds(0, 0);
  candidate.setMinutes(candidate.getMinutes() + 1);

  // Search up to 366 days ahead (527,040 minutes)
  for (let i = 0; i < 527040; i++) {
    const min = candidate.getMinutes();
    const hour = candidate.getHours();
    const dom = candidate.getDate();
    const month = candidate.getMonth() + 1;
    const dow = candidate.getDay();

    if (
      cron.minutes.has(min) &&
      cron.hours.has(hour) &&
      cron.daysOfMonth.has(dom) &&
      cron.months.has(month) &&
      cron.daysOfWeek.has(dow)
    ) {
      return candidate;
    }

    candidate.setMinutes(candidate.getMinutes() + 1);
  }

  throw new Error("schedule: no matching cron fire time within 366 days");
}

function parseCronField(
  field: string,
  min: number,
  max: number,
  label: string,
  wrapSunday = false,
): Set<number> {
  const result = new Set<number>();

  for (const segment of field.split(",")) {
    const [rangePart, stepPart] = segment.split("/");
    if (!rangePart || segment.split("/").length > 2) {
      throw new Error(`schedule: invalid ${label} cron segment "${segment}"`);
    }

    const step = stepPart !== undefined ? Number(stepPart) : 1;
    if (!Number.isInteger(step) || step <= 0) {
      throw new Error(`schedule: invalid step "${stepPart}" in "${segment}"`);
    }

    let start = min;
    let end = max;

    if (rangePart !== "*") {
      if (rangePart.includes("-")) {
        const bounds = rangePart.split("-");
        if (bounds.length !== 2) {
          throw new Error(`schedule: invalid range "${rangePart}"`);
        }
        start = Number(bounds[0]);
        end = Number(bounds[1]);
      } else {
        start = Number(rangePart);
        end = stepPart !== undefined ? max : start;
      }
    }

    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < min ||
      end > max ||
      start > end
    ) {
      throw new Error(
        `schedule: ${label} value "${segment}" out of bounds (${min}-${max})`,
      );
    }

    for (let v = start; v <= end; v += step) {
      result.add(wrapSunday && v === 7 ? 0 : v);
    }
  }

  return result;
}

const scheduleNode: INodeType = {
  async trigger() {
    const cronExpr = this.getNodeParameter<string>("cron", "");
    const intervalMs = this.getNodeParameter<number>("intervalMs", 0);
    const emitOnStart = this.getNodeParameter<boolean>("emitOnStart", false);

    if (!cronExpr && intervalMs <= 0) {
      throw new Error(
        'schedule: provide either a 5-field "cron" expression or positive "intervalMs"',
      );
    }

    const parsedCron = cronExpr ? parseCronExpression(cronExpr) : undefined;
    const emitTick = () => {
      this.emit([[{ json: { timestamp: new Date().toISOString() } }]]);
    };

    if (this.getMode() === "manual") {
      return {
        manualTriggerFunction: emitTick,
      };
    }

    if (emitOnStart) {
      emitTick();
    }

    const signal = this.getAbortSignal();
    let closed = false;
    let intervalTimer: ReturnType<typeof setInterval> | undefined;
    let cronTimer: ReturnType<typeof setTimeout> | undefined;

    const scheduleNextCron = () => {
      if (closed || !parsedCron || signal.aborted) {
        return;
      }
      const next = getNextCronDate(parsedCron, new Date());
      const delay = Math.max(1, next.getTime() - Date.now());
      cronTimer = setTimeout(() => {
        if (closed || signal.aborted) {
          return;
        }
        emitTick();
        scheduleNextCron();
      }, delay);
    };

    if (parsedCron) {
      scheduleNextCron();
    } else {
      intervalTimer = setInterval(emitTick, intervalMs);
    }

    const cleanup = () => {
      closed = true;
      if (intervalTimer !== undefined) clearInterval(intervalTimer);
      if (cronTimer !== undefined) clearTimeout(cronTimer);
      signal.removeEventListener("abort", cleanup);
    };

    signal.addEventListener("abort", cleanup, { once: true });

    return {
      closeFunction: cleanup,
    };
  },
};

export default scheduleNode;
