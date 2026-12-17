import AsyncStorage from "@react-native-async-storage/async-storage";

export type Place = {
  id: string;
  name: string;
  address: string;
  latitude: number;
  longitude: number;
};
export type Mode = "gps" | "network" | "auto";
export type JourneyPreset = {
  place: Place;
  adjusted: boolean;
  minutes: number;
  mode: Mode;
};
export type JourneyRecord = JourneyPreset & {
  id: string;
  startedAt: number;
};
export type SavedDestination = JourneyPreset & {
  id: string;
  savedAt: number;
};
export type JourneyData = {
  history: JourneyRecord[];
  favorites: SavedDestination[];
};

const STORAGE_KEY = "geoalarm:local-journeys:v1";
export const HISTORY_LIMIT = 100;
export const FAVORITES_LIMIT = 30;

export function destinationKey(place: Place) {
  return [
    place.name.trim().toLowerCase(),
    place.latitude.toFixed(5),
    place.longitude.toFixed(5),
  ].join("|");
}

function isPreset(value: unknown): value is JourneyPreset {
  if (!value || typeof value !== "object") return false;
  const item = value as JourneyPreset;
  const p = item.place;
  return (
    !!p &&
    typeof p.id === "string" &&
    typeof p.name === "string" &&
    typeof p.address === "string" &&
    Number.isFinite(p.latitude) &&
    Math.abs(p.latitude) <= 90 &&
    Number.isFinite(p.longitude) &&
    Math.abs(p.longitude) <= 180 &&
    typeof item.adjusted === "boolean" &&
    [5, 10, 20, 30].includes(item.minutes) &&
    ["gps", "network", "auto"].includes(item.mode)
  );
}

function isRecord(value: unknown): value is JourneyRecord {
  if (!isPreset(value)) return false;
  const record = value as JourneyRecord;
  return typeof record.id === "string" && Number.isFinite(record.startedAt);
}

function isFavorite(value: unknown): value is SavedDestination {
  if (!isPreset(value)) return false;
  const favorite = value as SavedDestination;
  return typeof favorite.id === "string" && Number.isFinite(favorite.savedAt);
}

export async function loadJourneyData(): Promise<JourneyData> {
  const raw = await AsyncStorage.getItem(STORAGE_KEY);
  if (raw === null) return { history: [], favorites: [] };
  const data = JSON.parse(raw);
  // Reject invalid data instead of silently overwriting it.
  if (
    !data ||
    !Array.isArray(data.history) ||
    !Array.isArray(data.favorites) ||
    !data.history.every(isRecord) ||
    !data.favorites.every(isFavorite)
  ) {
    throw new Error("Invalid saved journey data.");
  }
  return { history: data.history, favorites: data.favorites };
}

export async function saveJourneyData(data: JourneyData): Promise<void> {
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(data));
}
