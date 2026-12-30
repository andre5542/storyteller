import { addMinutes } from "date-fns"

/** When a timer chosen now runs out. No minutes is "Off": it never does. */
export function sleepTimerEnd(minutes: number) {
  return minutes === 0 ? null : addMinutes(new Date(), minutes)
}
