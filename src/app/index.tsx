import { useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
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

type Place = {
  id: string;
  name: string;
  address: string;
  latitude: number;
  longitude: number;
};
type Mode = "gps" | "network" | "auto";
const MODES: { value: Mode; label: string }[] = [
  { value: "gps", label: "GPS" },
  { value: "network", label: "Network" },
  { value: "auto", label: "Auto" },
];
// Copy the exact working User-Agent from your old journey.tsx here.
const PHOTON_USER_AGENT =
  "GeoAlarm/1.0 (https://github.com/Kaushik28525/GeoAlarm.git)";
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
  const requestId = useRef(0);
  const lastRequest = useRef(0);
  const cache = useRef(new Map<string, Place[]>());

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
  function startJourney() {
    if (!selected) return;
    const displayName =
      [selected.name, selected.address].filter(Boolean).join(", ") +
      (adjusted ? " (adjusted pin)" : "");
    router.push({
      pathname: "/active-journey",
      params: {
        destination: selected.name,
        displayName,
        latitude: String(selected.latitude),
        longitude: String(selected.longitude),
        minutes: String(minutes),
        trackingMode: mode,
      },
    });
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
            </>
          )}
          <TouchableOpacity
            style={[styles.button, !selected && styles.disabled]}
            disabled={!selected}
            onPress={startJourney}
          >
            <Text style={styles.buttonText}>Start Journey</Text>
          </TouchableOpacity>
        </View>
        {!selected && (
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
