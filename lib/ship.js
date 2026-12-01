// Ship-today cutoff and delivery-date estimates, in Arizona time (no daylight saving: always UTC-7).
const AZ = -7 * 3600000;
const az = (d = new Date()) => new Date(d.getTime() + AZ); // read with getUTC* to get Arizona wall time
const ymd = d => d.toISOString().slice(0, 10);

export function shipPlan(settings, now = new Date()) {
  const cutoff = settings.cutoffHour ?? 14;            // 2 PM Arizona
  const holidays = new Set((settings.holidays || []).map(String));
  const workday = d => { const w = d.getUTCDay(); return w !== 0 && w !== 6 && !holidays.has(ymd(d)); };
  const local = az(now);
  let ship = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()));
  const beforeCutoff = local.getUTCHours() + local.getUTCMinutes() / 60 < cutoff;
  const today = workday(ship) && beforeCutoff;
  if (!today) { do ship = new Date(ship.getTime() + 864e5); while (!workday(ship)); }
  const cutoffAt = today ? new Date(ship.getTime() + cutoff * 3600000 - AZ) : null; // real UTC instant
  const addBiz = (d, n) => { let x = new Date(d); while (n > 0) { x = new Date(x.getTime() + 864e5); if (workday(x)) n--; } return x; };
  return { today, shipDate: ship, cutoffAt, addBiz };
}

const fmt = d => d.toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
export const fmtDay = fmt;

// "3–7 business days" → arrival window
export function arrival(plan, daysText) {
  const nums = String(daysText || '').match(/\d+/g);
  if (!nums) return null;
  const lo = +nums[0], hi = +(nums[1] || nums[0]);
  const a = plan.addBiz(plan.shipDate, lo), b = plan.addBiz(plan.shipDate, hi);
  return lo === hi ? fmt(a) : `${fmt(a)} – ${fmt(b)}`;
}
