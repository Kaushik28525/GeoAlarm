import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Keyboard,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import TravelMap from "../components/travel-map.native";

import {
  clearActiveJourney,
  createActiveJourney,
  discardUnreadableJourney,
  journeyParams,
  loadActiveJourney,
  type ActiveJourney,
} from "../lib/active-journey-storage";
import {
  destinationKey,
  FAVORITES_LIMIT,
  HISTORY_LIMIT,
  loadJourneyData,
  saveJourneyData,
  type JourneyData,
  type JourneyPreset,
  type JourneyRecord,
  type Mode,
  type Place,
} from "../lib/journey-storage";
const MODES: { value: Mode; label: string }[] = [
  { value: "gps", label: "GPS" },
  { value: "network", label: "Network" },
  { value: "auto", label: "Auto" },
];
// Keep the exact working User-Agent from your current index.tsx.
const PHOTON_USER_AGENT = "GeoAlarm/1.0 (mobile travel alarm)"; // IMPORTANT: retain your working value from your original index.tsx
const SEARCH_DELAY_MS = 1100;
const valid = (lat: number, lon: number) =>
  Number.isFinite(lat) &&
  Number.isFinite(lon) &&
  Math.abs(lat) <= 90 &&
  Math.abs(lon) <= 180;

export default function HomeScreen() {
  const router = useRouter();
  const [destination, setDestination] = useState("");
  const [results, setResults] = useState<Place[]>([]);
  const [selected, setSelected] = useState<Place | null>(null);
  const [adjusted, setAdjusted] = useState(false);
  const [minutes, setMinutes] = useState(10);
  const [mode, setMode] = useState<Mode>("auto");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [localData, setLocalData] = useState<JourneyData | null>(null);
  const [storageLoading, setStorageLoading] = useState(true);
  const [storageError, setStorageError] = useState("");
  const [storageRetry, setStorageRetry] = useState(0);
  const [saving, setSaving] = useState(false);
  const [unfinished, setUnfinished] = useState<ActiveJourney | null>(null);
  const [recoveryLoading, setRecoveryLoading] = useState(true);
  const [recoveryError, setRecoveryError] = useState("");
  const [recoveryRetry, setRecoveryRetry] = useState(0);
  const [showAllHistory, setShowAllHistory] = useState(false);
  const busy = useRef(false);
  const isSaved =
    !!selected &&
    !!localData?.favorites.some((item) => item.id === destinationKey(selected));
  const requestId = useRef(0);
  const lastRequest = useRef(0);
  const cache = useRef(new Map<string, Place[]>());

  // Refresh both lists and unfinished journey when returning to the home screen.
  useFocusEffect(
    useCallback(() => {
      let active = true;
      setStorageLoading(true);
      setStorageError("");
      loadJourneyData()
        .then((data) => {
          if (active) setLocalData(data);
        })
        .catch((error) => {
          console.warn("Could not load saved journeys:", error);
          if (active) {
            setLocalData(null);
            setStorageError("Saved places and history could not be loaded.");
          }
        })
        .finally(() => {
          if (active) setStorageLoading(false);
        });
      return () => {
        active = false;
      };
    }, [storageRetry]),
  );

  useFocusEffect(
    useCallback(() => {
      let active = true;
      setRecoveryLoading(true);
      setRecoveryError("");
      loadActiveJourney()
        .then((journey) => {
          if (active) setUnfinished(journey);
        })
        .catch((error) => {
          console.warn("Could not read unfinished journey:", error);
          if (active) {
            setUnfinished(null);
            setRecoveryError("Could not read the unfinished journey.");
          }
        })
        .finally(() => {
          if (active) setRecoveryLoading(false);
        });
      return () => {
        active = false;
      };
    }, [recoveryRetry]),
  );

  useEffect(() => {
    const query = destination.trim();
    if (selected || query.length < 3) return;
    const id = ++requestId.current;
    const controller = new AbortController();
    const key = query.toLowerCase();
    const cached = cache.current.get(key);
    if (cached) {
      setResults(cached);
      setLoading(false);
      setError(
        cached.length
          ? ""
          : "No matching places in India. Try a more specific name.",
      );
      return;
    }
    setLoading(true);
    const timer = setTimeout(
      async () => {
        if (id !== requestId.current) return;
        lastRequest.current = Date.now();
        const timeout = setTimeout(() => controller.abort(), 12000);
        try {
          const response = await fetch(
            `https://photon.komoot.io/api/?q=${encodeURIComponent(query)}&limit=6&lang=en&countrycode=IN`,
            {
              headers: {
                Accept: "application/json",
                "User-Agent": PHOTON_USER_AGENT,
              },
              signal: controller.signal,
            },
          );
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const data = await response.json();
          const found: Place[] = [];
          const seen = new Set<string>();
          for (const item of Array.isArray(data.features)
            ? data.features
            : []) {
            const p = item.properties ?? {};
            const coords = item.geometry?.coordinates;
            if (
              String(p.countrycode).toUpperCase() !== "IN" ||
              item.geometry?.type !== "Point" ||
              !Array.isArray(coords)
            )
              continue;
            const [longitude, latitude] = coords;
            if (
              typeof latitude !== "number" ||
              typeof longitude !== "number" ||
              !valid(latitude, longitude)
            )
              continue;
            const name = String(
              p.name || p.street || p.city || p.locality || "Unnamed place",
            );
            const address = [
              ...new Set(
                [
                  p.street,
                  p.district,
                  p.city,
                  p.county,
                  p.state,
                  p.postcode,
                  p.country || "India",
                ]
                  .filter(Boolean)
                  .map(String),
              ),
            ]
              .filter((v) => v !== name)
              .join(", ");
            const placeId = `${p.osm_type || ""}:${p.osm_id || ""}:${latitude}:${longitude}`;
            if (seen.has(placeId)) continue;
            seen.add(placeId);
            found.push({ id: placeId, name, address, latitude, longitude });
          }
          if (id !== requestId.current || controller.signal.aborted) return;
          if (cache.current.size >= 50) cache.current.clear();
          cache.current.set(key, found);
          setResults(found);
          setError(
            found.length
              ? ""
              : "No matching places in India. Try a more specific name.",
          );
        } catch (e) {
          if (id !== requestId.current) return;
          setError(
            controller.signal.aborted
              ? "Search timed out. Try again."
              : `Search unavailable (${e instanceof Error ? e.message : "network error"}). Try again.`,
          );
        } finally {
          clearTimeout(timeout);
          if (id === requestId.current) setLoading(false);
        }
      },
      Math.max(SEARCH_DELAY_MS, 1100 - (Date.now() - lastRequest.current)),
    );
    return () => {
      ++requestId.current;
      clearTimeout(timer);
      controller.abort();
    };
  }, [destination, selected, retry]);

  function changeDestination(value: string) {
    ++requestId.current;
    setDestination(value);
    setSelected(null);
    setAdjusted(false);
    setResults([]);
    setError("");
    setLoading(false);
  }
  function choosePlace(place: Place) {
    ++requestId.current;
    setSelected(place);
    setDestination(place.name);
    setResults([]);
    setLoading(false);
    setError("");
    setAdjusted(false);
    Keyboard.dismiss();
  }
  function chooseMapPoint(latitude: number, longitude: number) {
    if (!valid(latitude, longitude)) return;
    setSelected((old) => (old ? { ...old, latitude, longitude } : old));
    setAdjusted(true);
  }
  function choosePreset(preset: JourneyPreset) {
    choosePlace(preset.place);
    setAdjusted(preset.adjusted);
    setMinutes(preset.minutes);
    setMode(preset.mode);
  }

  // Serialize edits: don't let multiple taps overwrite another storage operation.
  async function updateStoredData(update: (data: JourneyData) => JourneyData) {
    if (!localData || busy.current || storageLoading) return;
    busy.current = true;
    setSaving(true);
    try {
      const next = update(localData);
      await saveJourneyData(next);
      setLocalData(next);
    } catch (error) {
      console.warn("Could not save journey data:", error);
      Alert.alert(
        "Could not save",
        "The change could not be saved. Please try again.",
      );
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  function toggleFavorite() {
    if (!selected || !localData) return;
    const id = destinationKey(selected);
    if (!isSaved && localData.favorites.length >= FAVORITES_LIMIT) {
      Alert.alert(
        "Saved places full",
        "Remove a saved destination before adding another.",
      );
      return;
    }
    const preset: JourneyPreset = {
      place: { ...selected },
      adjusted,
      minutes,
      mode,
    };
    void updateStoredData((data) => ({
      ...data,
      favorites: data.favorites.some((item) => item.id === id)
        ? data.favorites.filter((item) => item.id !== id)
        : [{ ...preset, id, savedAt: Date.now() }, ...data.favorites],
    }));
  }

  function removeFavorite(id: string) {
    void updateStoredData((data) => ({
      ...data,
      favorites: data.favorites.filter((item) => item.id !== id),
    }));
  }

  function removeHistory(id: string) {
    void updateStoredData((data) => ({
      ...data,
      history: data.history.filter((item) => item.id !== id),
    }));
  }

  function clearHistory() {
    Alert.alert(
      "Clear journey history?",
      "Your saved destinations will not be removed.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Clear",
          style: "destructive",
          onPress: () => {
            void updateStoredData((data) => ({ ...data, history: [] }));
          },
        },
      ],
    );
  }

  function resumeJourney() {
    if (!unfinished || busy.current || recoveryLoading || recoveryError) return;
    router.push({
      pathname: "/active-journey",
      params: journeyParams(unfinished),
    });
  }

  function discardJourney() {
    if (!unfinished) return;
    const id = unfinished.id;
    Alert.alert(
      "Discard unfinished journey?",
      "The alarm will no longer be active. Journey history is kept.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Discard",
          style: "destructive",
          onPress: () => {
            void (async () => {
              if (busy.current) return;
              busy.current = true;
              setSaving(true);
              try {
                await clearActiveJourney(id);
                setUnfinished(null);
              } catch (error) {
                Alert.alert("Could not discard journey", "Please try again.");
                setRecoveryRetry((n) => n + 1);
              } finally {
                busy.current = false;
                setSaving(false);
              }
            })();
          },
        },
      ],
    );
  }

  function resetRecovery() {
    Alert.alert(
      "Reset recovery data?",
      "This removes any unfinished journey, but keeps history and saved destinations.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Reset",
          style: "destructive",
          onPress: () => {
            void (async () => {
              if (busy.current) return;
              busy.current = true;
              setSaving(true);
              try {
                await discardUnreadableJourney();
                setUnfinished(null);
                setRecoveryError("");
                setRecoveryRetry((n) => n + 1);
              } catch (error) {
                Alert.alert(
                  "Could not reset recovery data",
                  "Please try again.",
                );
              } finally {
                busy.current = false;
                setSaving(false);
              }
            })();
          },
        },
      ],
    );
  }

  async function startJourney() {
    if (
      !selected ||
      busy.current ||
      storageLoading ||
      recoveryLoading ||
      unfinished ||
      recoveryError
    )
      return;
    busy.current = true;
    setSaving(true);
    const place = { ...selected };
    const displayName =
      [place.name, place.address].filter(Boolean).join(", ") +
      (adjusted ? " (adjusted pin)" : "");
    const startedAt = Date.now();
    const record: JourneyRecord = {
      id: String(startedAt) + "-" + Math.random().toString(36).slice(2, 10),
      place,
      adjusted,
      minutes,
      mode,
      startedAt,
    };
    const journey: ActiveJourney = {
      id: record.id,
      destination: place.name,
      displayName,
      latitude: place.latitude,
      longitude: place.longitude,
      minutes,
      mode,
      startedAt,
      alarmState: "armed",
    };
    try {
      // Save recovery data before navigating. Never overwrite an unfinished journey.
      await createActiveJourney(journey);
      setUnfinished(journey);
      try {
        if (localData) {
          const next = {
            ...localData,
            history: [record, ...localData.history].slice(0, HISTORY_LIMIT),
          };
          await saveJourneyData(next);
          setLocalData(next);
        }
      } catch (error) {
        console.warn("Journey history was not saved:", error);
        Alert.alert("History not saved", "Your journey will still start.");
      }
      router.push({
        pathname: "/active-journey",
        params: journeyParams(journey),
      });
    } catch (error) {
      console.warn("Could not prepare journey:", error);
      Alert.alert(
        "Could not start journey",
        "Your journey could not be saved. Please retry or resume an unfinished journey.",
      );
      setRecoveryRetry((n) => n + 1);
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.header}>
          <Text style={styles.logo}>GeoAlarm</Text>
          <Text style={styles.subtitle}>Never miss your stop again.</Text>
        </View>
        {recoveryLoading && (
          <View style={styles.loading}>
            <ActivityIndicator color="#A994FF" size="small" />
            <Text style={styles.hint}>Checking for unfinished journeys…</Text>
          </View>
        )}
        {!!recoveryError && (
          <View style={styles.error}>
            <Text style={styles.errorText}>{recoveryError}</Text>
            <TouchableOpacity
              disabled={saving || recoveryLoading}
              onPress={() => setRecoveryRetry((n) => n + 1)}
            >
              <Text style={styles.link}>Retry loading</Text>
            </TouchableOpacity>
            <TouchableOpacity
              disabled={saving || recoveryLoading}
              onPress={resetRecovery}
            >
              <Text style={styles.link}>Reset recovery data</Text>
            </TouchableOpacity>
          </View>
        )}
        {!recoveryLoading && !recoveryError && unfinished && (
          <View style={styles.recoveryCard}>
            <Text style={styles.sectionTitle}>Unfinished journey</Text>
            <Text style={styles.recoveryDestination}>
              {unfinished.destination}
            </Text>
            <Text style={styles.hint} numberOfLines={3}>
              {unfinished.displayName}
            </Text>
            <Text style={styles.hint}>
              {unfinished.minutes} minutes before arrival ·{" "}
              {unfinished.mode.toUpperCase()} preferred
            </Text>
            <Text style={styles.hint}>
              Started {new Date(unfinished.startedAt).toLocaleString()}
            </Text>
            {unfinished.alarmState === "acknowledged" && (
              <Text style={styles.hint}>Arrival alarm previously stopped</Text>
            )}
            <TouchableOpacity
              style={[styles.button, saving && styles.disabled]}
              onPress={resumeJourney}
              disabled={saving}
            >
              <Text style={styles.buttonText}>Resume journey</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.saveButton}
              onPress={discardJourney}
              disabled={saving}
            >
              <Text style={styles.link}>Discard journey</Text>
            </TouchableOpacity>
          </View>
        )}
        <View style={styles.card}>
          <Text style={styles.question}>Where are you going?</Text>
          <Text style={styles.label}>Destination</Text>
          <View style={styles.inputRow}>
            <TextInput
              style={styles.input}
              placeholder="e.g. Puri Beach"
              placeholderTextColor="#8B8B93"
              value={destination}
              onChangeText={changeDestination}
              autoCorrect={false}
              returnKeyType="done"
              onSubmitEditing={Keyboard.dismiss}
            />
            {destination.length > 0 && (
              <TouchableOpacity
                accessibilityLabel="Clear destination"
                onPress={() => changeDestination("")}
                style={styles.clear}
              >
                <Text style={styles.clearText}>×</Text>
              </TouchableOpacity>
            )}
          </View>
          {!selected && destination.trim().length < 3 && (
            <Text style={styles.hint}>
              Type at least 3 letters to find a destination.
            </Text>
          )}
          {loading && (
            <View style={styles.loading}>
              <ActivityIndicator color="#A994FF" size="small" />
              <Text style={styles.hint}>Finding places…</Text>
            </View>
          )}
          {!!error && (
            <View style={styles.error}>
              <Text style={styles.errorText}>{error}</Text>
              <TouchableOpacity
                onPress={() => {
                  setError("");
                  cache.current.delete(destination.trim().toLowerCase());
                  setRetry((v) => v + 1);
                }}
              >
                <Text style={styles.link}>Try again</Text>
              </TouchableOpacity>
            </View>
          )}
          {results.map((place) => (
            <TouchableOpacity
              key={place.id}
              style={styles.result}
              onPress={() => choosePlace(place)}
            >
              <Text style={styles.pin}>📍</Text>
              <View style={{ flex: 1 }}>
                <Text style={styles.placeName}>{place.name}</Text>
                <Text style={styles.hint}>{place.address}</Text>
              </View>
              <Text style={styles.clearText}>›</Text>
            </TouchableOpacity>
          ))}
          {selected && (
            <>
              <Text style={styles.confirmed}>✓ Destination selected</Text>
              <Text style={styles.hint}>{selected.address}</Text>
              <Text style={styles.sectionTitle}>Confirm location</Text>
              <Text style={styles.hint}>
                Tap the map or drag the pin to your exact stop.
              </Text>
              <View style={styles.map}>
                <TravelMap
                  key={selected.id}
                  latitude={selected.latitude}
                  longitude={selected.longitude}
                  title={selected.name}
                  onLocationSelect={chooseMapPoint}
                />
              </View>
              <Text style={styles.hint}>
                {adjusted ? "Adjusted pin" : "Selected pin"}:{" "}
                {selected.latitude.toFixed(5)}, {selected.longitude.toFixed(5)}
              </Text>
              <Text style={styles.sectionTitle}>Alert before arrival</Text>
              <View style={styles.row}>
                {[5, 10, 20, 30].map((m) => (
                  <TouchableOpacity
                    key={m}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: minutes === m }}
                    style={[
                      styles.option,
                      minutes === m && styles.optionSelected,
                    ]}
                    onPress={() => setMinutes(m)}
                  >
                    <Text style={styles.optionText}>{m} min</Text>
                  </TouchableOpacity>
                ))}
              </View>
              <Text style={styles.sectionTitle}>Tracking mode</Text>
              <View style={styles.row}>
                {MODES.map((m) => (
                  <TouchableOpacity
                    key={m.value}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: mode === m.value }}
                    style={[
                      styles.option,
                      mode === m.value && styles.optionSelected,
                    ]}
                    onPress={() => setMode(m.value)}
                  >
                    <Text style={styles.optionText}>{m.label}</Text>
                  </TouchableOpacity>
                ))}
              </View>
              <Text style={styles.hint}>
                {mode === "gps"
                  ? "GPS preferred · higher accuracy"
                  : mode === "network"
                    ? "Network preferred · approximate location"
                    : "Hybrid · balanced accuracy"}
                . Android chooses the actual location source.
              </Text>
              {localData && (
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel={
                    isSaved ? "Remove saved destination" : "Save destination"
                  }
                  style={[styles.saveButton, saving && styles.disabled]}
                  disabled={saving}
                  onPress={toggleFavorite}
                >
                  <Text style={styles.link}>
                    {isSaved ? "★ Saved · Tap to remove" : "☆ Save destination"}
                  </Text>
                </TouchableOpacity>
              )}
            </>
          )}
          {!!unfinished && (
            <Text style={styles.hint}>
              Resume or discard the unfinished journey before starting a new
              one.
            </Text>
          )}
          <TouchableOpacity
            style={[
              styles.button,
              (!selected ||
                saving ||
                storageLoading ||
                recoveryLoading ||
                !!unfinished ||
                !!recoveryError) &&
                styles.disabled,
            ]}
            disabled={
              !selected ||
              saving ||
              storageLoading ||
              recoveryLoading ||
              !!unfinished ||
              !!recoveryError
            }
            onPress={startJourney}
          >
            <Text style={styles.buttonText}>
              {saving ? "Saving…" : "Start Journey"}
            </Text>
          </TouchableOpacity>
        </View>
        {!!storageError && (
          <View style={styles.error}>
            <Text style={styles.errorText}>{storageError}</Text>
            <TouchableOpacity
              disabled={storageLoading || saving}
              onPress={() => setStorageRetry((value) => value + 1)}
            >
              <Text style={styles.link}>Retry loading</Text>
            </TouchableOpacity>
          </View>
        )}
        {!selected && !destination.trim() && (
          <>
            <View style={styles.recentSection}>
              <Text style={styles.sectionTitle}>Saved destinations</Text>
              {storageLoading && <ActivityIndicator color="#A994FF" />}
              {localData && localData.favorites.length === 0 && (
                <Text style={styles.hint}>
                  Select a destination and tap Save destination.
                </Text>
              )}
              {localData?.favorites.map((item) => (
                <View key={item.id} style={styles.record}>
                  <TouchableOpacity
                    style={styles.recordMain}
                    onPress={() => choosePreset(item)}
                    disabled={saving}
                  >
                    <Text style={styles.savedStar}>★</Text>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.placeName} numberOfLines={2}>
                        {item.place.name}
                      </Text>
                      <Text style={styles.hint} numberOfLines={2}>
                        {item.place.address || "Saved map pin"}
                      </Text>
                      <Text style={styles.hint}>
                        {item.minutes} min alert
                        {item.adjusted ? " · Adjusted pin" : ""}
                      </Text>
                    </View>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.recordRemove}
                    accessibilityLabel={`Remove ${item.place.name} from saved destinations`}
                    onPress={() => removeFavorite(item.id)}
                    disabled={saving}
                  >
                    <Text style={styles.clearText}>×</Text>
                  </TouchableOpacity>
                </View>
              ))}
            </View>
            <View style={styles.recentSection}>
              <View style={styles.sectionHeader}>
                <Text style={[styles.sectionTitle, { flex: 1 }]}>
                  Journey history
                </Text>
                {!!localData?.history.length && (
                  <TouchableOpacity onPress={clearHistory} disabled={saving}>
                    <Text style={styles.link}>Clear all</Text>
                  </TouchableOpacity>
                )}
              </View>
              {localData && localData.history.length === 0 && (
                <Text style={styles.hint}>
                  Your started journeys will appear here.
                </Text>
              )}
              {localData?.history
                .slice(0, showAllHistory ? HISTORY_LIMIT : 4)
                .map((item) => (
                  <View key={item.id} style={styles.record}>
                    <TouchableOpacity
                      style={styles.recordMain}
                      onPress={() => choosePreset(item)}
                      disabled={saving}
                    >
                      <Text style={styles.pin}>📍</Text>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.placeName} numberOfLines={2}>
                          {item.place.name}
                        </Text>
                        <Text style={styles.hint} numberOfLines={1}>
                          {item.place.address}
                        </Text>
                        <Text style={styles.hint}>
                          {new Date(item.startedAt).toLocaleString()} ·{" "}
                          {item.minutes} min alert
                        </Text>
                      </View>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.recordRemove}
                      accessibilityLabel={`Remove journey to ${item.place.name}`}
                      onPress={() => removeHistory(item.id)}
                      disabled={saving}
                    >
                      <Text style={styles.clearText}>×</Text>
                    </TouchableOpacity>
                  </View>
                ))}
              {(localData?.history.length ?? 0) > 4 && (
                <TouchableOpacity
                  onPress={() => setShowAllHistory((old) => !old)}
                >
                  <Text style={styles.link}>
                    {showAllHistory ? "Show less" : "Show all journeys"}
                  </Text>
                </TouchableOpacity>
              )}
            </View>
            {!storageLoading && !localData?.history.length && (
              <View style={styles.recentSection}>
                <Text style={styles.sectionTitle}>Quick destinations</Text>
                <View style={styles.row}>
                  {["Puri Beach", "Cuttack"].map((place) => (
                    <TouchableOpacity
                      key={place}
                      style={styles.placeCard}
                      onPress={() => changeDestination(place)}
                    >
                      <Text style={styles.placeIcon}>📍</Text>
                      <Text style={styles.placeName}>{place}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
            )}
          </>
        )}
        <View style={styles.infoBox}>
          <Text style={styles.infoIcon}>😴</Text>
          <View style={{ flex: 1 }}>
            <Text style={styles.infoTitle}>Sleep while you travel</Text>
            <Text style={styles.hint}>
              We'll alert you before you reach your destination.
            </Text>
          </View>
        </View>
        <Text style={styles.footer}>
          Place search by Photon · Map data © OpenStreetMap contributors
        </Text>
      </ScrollView>
    </SafeAreaView>
  );
}
const styles = StyleSheet.create({
  recoveryCard: {
    backgroundColor: "#191C25",
    borderRadius: 20,
    borderColor: "#6653B0",
    borderWidth: 1,
    padding: 20,
    marginBottom: 20,
  },
  recoveryDestination: { color: "#FFFFFF", fontSize: 25, fontWeight: "800" },
  saveButton: {
    borderColor: "#4A3B70",
    borderWidth: 1,
    borderRadius: 14,
    padding: 12,
    marginTop: 16,
    alignItems: "center",
  },
  sectionHeader: { flexDirection: "row", alignItems: "center", gap: 10 },
  record: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#191C25",
    borderRadius: 14,
    marginTop: 8,
  },
  recordMain: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    padding: 14,
    gap: 12,
  },
  recordRemove: { paddingHorizontal: 16, paddingVertical: 16 },
  savedStar: { color: "#C3B5FF", fontSize: 20 },
  container: { flex: 1, backgroundColor: "#0F1117" },
  content: { paddingHorizontal: 20, paddingTop: 30, paddingBottom: 35 },
  header: { marginBottom: 30 },
  logo: { fontSize: 32, fontWeight: "800", color: "#FFFFFF" },
  subtitle: { marginTop: 6, fontSize: 16, color: "#9CA3AF" },
  card: {
    backgroundColor: "#191C25",
    borderRadius: 20,
    padding: 20,
    marginBottom: 28,
  },
  question: {
    fontSize: 22,
    fontWeight: "700",
    color: "#FFFFFF",
    marginBottom: 20,
  },
  label: { fontSize: 14, color: "#9CA3AF", marginBottom: 8 },
  inputRow: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#252936",
    borderRadius: 14,
  },
  input: {
    flex: 1,
    height: 54,
    paddingHorizontal: 16,
    fontSize: 16,
    color: "#FFFFFF",
  },
  clear: { paddingHorizontal: 12, paddingVertical: 12 },
  clearText: { fontSize: 24, color: "#9CA3AF" },
  button: {
    minHeight: 54,
    borderRadius: 14,
    backgroundColor: "#7C5CFC",
    justifyContent: "center",
    alignItems: "center",
    marginTop: 16,
    paddingHorizontal: 10,
  },
  disabled: { opacity: 0.55 },
  buttonText: { color: "#FFFFFF", fontSize: 16, fontWeight: "700" },
  recentSection: { marginBottom: 24 },
  sectionTitle: {
    fontSize: 18,
    fontWeight: "700",
    color: "#FFFFFF",
    marginTop: 14,
    marginBottom: 12,
  },
  row: { flexDirection: "row", gap: 8 },
  placeCard: {
    flex: 1,
    backgroundColor: "#191C25",
    borderRadius: 16,
    padding: 16,
  },
  placeIcon: { fontSize: 22, marginBottom: 8 },
  placeName: { color: "#FFFFFF", fontSize: 15, fontWeight: "600" },
  infoBox: {
    flexDirection: "row",
    backgroundColor: "#171A22",
    borderRadius: 16,
    padding: 16,
    alignItems: "center",
  },
  infoIcon: { fontSize: 28, marginRight: 14 },
  infoTitle: {
    color: "#FFFFFF",
    fontSize: 15,
    fontWeight: "700",
    marginBottom: 4,
  },
  hint: { color: "#9CA3AF", fontSize: 12, lineHeight: 18, marginTop: 5 },
  loading: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 10,
  },
  error: {
    backgroundColor: "#402523",
    padding: 12,
    borderRadius: 12,
    marginTop: 10,
  },
  errorText: { color: "#ffb4ab", fontSize: 13 },
  link: { color: "#C3B5FF", fontWeight: "700", marginTop: 8 },
  result: {
    flexDirection: "row",
    gap: 8,
    alignItems: "center",
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: "#303441",
  },
  pin: { fontSize: 18 },
  confirmed: {
    fontSize: 14,
    fontWeight: "700",
    color: "#86EFAC",
    marginTop: 12,
  },
  map: { borderRadius: 14, overflow: "hidden", marginTop: 12, marginBottom: 5 },
  option: {
    flex: 1,
    backgroundColor: "#252936",
    paddingVertical: 13,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#303441",
    alignItems: "center",
  },
  optionSelected: { backgroundColor: "#3C2B75", borderColor: "#A994FF" },
  optionText: { fontSize: 13, fontWeight: "700", color: "#FFFFFF" },
  footer: {
    color: "#9CA3AF",
    fontSize: 10,
    textAlign: "center",
    marginTop: 22,
  },
});
