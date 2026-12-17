import AsyncStorage from "@react-native-async-storage/async-storage";
import type { Mode } from "./journey-storage";

export type AlarmState = "armed" | "ringing" | "acknowledged";

export type ActiveJourney = {
  id: string;
  destination: string;
  displayName: string;
  latitude: number;
  longitude: number;
  minutes: number;
  mode: Mode;
  startedAt: number;
  alarmState: AlarmState;
};

const KEY = "geoalarm:active-journey:v1";

// Serialize all operations so a late mode/alarm update cannot recreate an ended journey.
let queue: Promise<unknown> = Promise.resolve();
function run<T>(work: () => Promise<T>): Promise<T> {
  const result = queue.then(work);
  queue = result.catch(() => undefined);
  return result;
}

function validJourney(value: unknown): value is ActiveJourney {
  if (!value || typeof value !== "object") return false;
  const item = value as ActiveJourney;
  return (
    typeof item.id === "string" &&
    item.id.length > 0 &&
    typeof item.destination === "string" &&
    !!item.destination &&
    typeof item.displayName === "string" &&
    Number.isFinite(item.latitude) &&
    Math.abs(item.latitude) <= 90 &&
    Number.isFinite(item.longitude) &&
    Math.abs(item.longitude) <= 180 &&
    [5, 10, 20, 30].includes(item.minutes) &&
    ["gps", "network", "auto"].includes(item.mode) &&
    Number.isFinite(item.startedAt) &&
    ["armed", "ringing", "acknowledged"].includes(item.alarmState)
  );
}

async function readStored(): Promise<ActiveJourney | null> {
  const raw = await AsyncStorage.getItem(KEY);
  if (raw === null) return null;
  const value = JSON.parse(raw);
  if (!validJourney(value)) throw new Error("Invalid unfinished journey data.");
  return value;
}

export function loadActiveJourney(): Promise<ActiveJourney | null> {
  return run(readStored);
}

export function createActiveJourney(journey: ActiveJourney): Promise<void> {
  return run(async () => {
    if (!validJourney(journey)) throw new Error("Invalid journey settings.");
    if (await readStored())
      throw new Error("Resume or discard the previous journey first.");
    await AsyncStorage.setItem(KEY, JSON.stringify(journey));
  });
}

export function updateActiveJourney(
  id: string,
  patch: Partial<Pick<ActiveJourney, "mode" | "alarmState">>,
): Promise<void> {
  return run(async () => {
    const journey = await readStored();
    if (!journey || journey.id !== id) return;
    const next = { ...journey, ...patch };
    if (!validJourney(next)) throw new Error("Invalid update.");
    await AsyncStorage.setItem(KEY, JSON.stringify(next));
  });
}

export function clearActiveJourney(id: string): Promise<void> {
  return run(async () => {
    const journey = await readStored();
    if (!journey || journey.id !== id) return;
    await AsyncStorage.removeItem(KEY);
  });
}

// Explicitly invoked only after the user confirms discarding corrupt data.
export function discardUnreadableJourney(): Promise<void> {
  return run(async () => {
    await AsyncStorage.removeItem(KEY);
  });
}

export function journeyParams(journey: ActiveJourney) {
  return {
    journeyId: journey.id,
    destination: journey.destination,
    displayName: journey.displayName,
    latitude: String(journey.latitude),
    longitude: String(journey.longitude),
    minutes: String(journey.minutes),
    trackingMode: journey.mode,
    alarmState: journey.alarmState,
  };
}
