import { setAudioModeAsync, useAudioPlayer } from "expo-audio";
import * as Location from "expo-location";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Linking,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  useColorScheme,
  Vibration,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import TravelMap from "../components/travel-map.native";
import {
  clearActiveJourney,
  loadActiveJourney,
  updateActiveJourney,
  type ActiveJourney,
} from "../lib/active-journey-storage";

type TrackingMode = "gps" | "network" | "auto";
const TRACKING_MODES: {
  value: TrackingMode;
  label: string;
  description: string;
}[] = [
  {
    value: "gps",
    label: "GPS preferred",
    description: "Prioritize precise location",
  },
  {
    value: "network",
    label: "Network preferred",
    description: "Approximate, lower-accuracy location",
  },
  {
    value: "auto",
    label: "Hybrid (Auto)",
    description: "Balanced location accuracy",
  },
];
const MAX_FIX_AGE_MS = 60_000;
const MAX_ACCURACY_BUFFER_KM = 1;

function requestedAccuracy(mode: TrackingMode): Location.Accuracy {
  if (mode === "gps") return Location.Accuracy.High;
  if (mode === "network") return Location.Accuracy.Low;
  return Location.Accuracy.Balanced;
}

function parseMode(value: string): TrackingMode {
  return value === "gps" || value === "network" ? value : "auto";
}

type GPSPoint = {
  latitude: number;
  longitude: number;
};

function getParam(v: string | string[] | undefined): string {
  return Array.isArray(v) ? (v[0] ?? "") : (v ?? "");
}

function calculateDistanceKm(from: GPSPoint, to: GPSPoint): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const r = 6371;

  const dLat = rad(to.latitude - from.latitude);
  const dLon = rad(to.longitude - from.longitude);

  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(from.latitude)) *
      Math.cos(rad(to.latitude)) *
      Math.sin(dLon / 2) ** 2;

  const safeA = Math.min(1, Math.max(0, a));

  return r * 2 * Math.atan2(Math.sqrt(safeA), Math.sqrt(1 - safeA));
}

export default function ActiveJourneyScreen() {
  const router = useRouter();
  const dark = useColorScheme() === "dark";

  const c = dark
    ? {
        bg: "#101318",
        surface: "#191e27",
        raised: "#222936",
        text: "#f8fafc",
        muted: "#a0a9b8",
        border: "#303948",
        primary: "#A994FF",
        selected: "#3C2B75",
        danger: "#ffb4ab",
        dangerBg: "#402523",
      }
    : {
        bg: "#f5f7fb",
        surface: "#ffffff",
        raised: "#f0f4fa",
        text: "#172033",
        muted: "#687386",
        border: "#e1e7f0",
        primary: "#6544D9",
        selected: "#EDE7FF",
        danger: "#b42318",
        dangerBg: "#fff0ee",
      };

  const s = makeStyles(c);

  const p = useLocalSearchParams<{
    destination?: string | string[];
    minutes?: string | string[];
    latitude?: string | string[];
    longitude?: string | string[];
    displayName?: string | string[];
    trackingMode?: string | string[];
    journeyId?: string | string[];
    alarmState?: string | string[];
  }>();

  const journeyId = getParam(p.journeyId);
  const alreadyAcknowledged = getParam(p.alarmState) === "acknowledged";
  const destination = getParam(p.destination) || "Your destination";
  const displayName = getParam(p.displayName) || destination;
  const alarmMinutes = Math.max(0, Number(getParam(p.minutes)) || 10);

  const lat = Number(getParam(p.latitude));
  const lon = Number(getParam(p.longitude));

  const hasCoords =
    getParam(p.latitude) !== "" &&
    getParam(p.longitude) !== "" &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lon) <= 180;

  const [trackingMode, setTrackingMode] = useState<TrackingMode>(() =>
    parseMode(getParam(p.trackingMode)),
  );
  const [refreshKey, setRefreshKey] = useState(0);
  const [road, setRoad] = useState<{
    km: number;
    minutes: number;
    origin: GPSPoint;
    timestamp: number;
  } | null>(null);
  const [roadLoading, setRoadLoading] = useState(false);
  const [roadError, setRoadError] = useState("");
  const roadRequest = useRef<AbortController | null>(null);
  const lastRoadRequest = useRef(0);
  useEffect(() => () => roadRequest.current?.abort(), []);
  const [fix, setFix] = useState<Location.LocationObject | null>(null);
  const [now, setNow] = useState(Date.now);
  const [message, setMessage] = useState("Getting your current location...");
  const [tracking, setTracking] = useState(false);
  const [alarmActive, setAlarmActive] = useState(false);
  const alarmPlayer = useAudioPlayer(require("../../assets/geoalarm-tone.wav"));
  // Re-evaluate unacknowledged alarms using a NEW location after recovery.
  // If the user stopped the alarm earlier, do not re-arm it on resume.
  const [arrivalAlertShown, setArrivalAlertShown] =
    useState(alreadyAcknowledged);
  const [alertMessage, setAlertMessage] = useState(
    alreadyAcknowledged
      ? "Arrival alarm was stopped earlier in this journey."
      : "",
  );
  const [ending, setEnding] = useState(false);
  const [recoveryReady, setRecoveryReady] = useState(!journeyId);
  const endingRef = useRef(false);
  const [recoveryError, setRecoveryError] = useState("");
  const pendingRecoveryPatch = useRef<
    Partial<Pick<ActiveJourney, "mode" | "alarmState">>
  >({});
  const patchGeneration = useRef(0);

  // Keep the background audio fix that was tested successfully in Expo Go.
  useEffect(() => {
    setAudioModeAsync({
      playsInSilentMode: true,
      shouldPlayInBackground: true,
      interruptionMode: "doNotMix",
    }).catch((error) => console.warn("Audio configuration error:", error));
  }, []);

  function saveRecoveryPatch(
    patch: Partial<Pick<ActiveJourney, "mode" | "alarmState">>,
  ) {
    if (!journeyId || endingRef.current) return;
    pendingRecoveryPatch.current = {
      ...pendingRecoveryPatch.current,
      ...patch,
    };
    const generation = ++patchGeneration.current;
    void updateActiveJourney(journeyId, pendingRecoveryPatch.current)
      .then(() => {
        if (generation === patchGeneration.current) {
          pendingRecoveryPatch.current = {};
          setRecoveryError("");
        }
      })
      .catch((error) => {
        console.warn("Could not update saved journey:", error);
        if (generation === patchGeneration.current)
          setRecoveryError(
            "Could not save your latest journey settings. Tap Retry saving before closing the app.",
          );
      });
  }

  // Even if Android restores this route directly, read the persisted mode and
  // acknowledgement before starting the GPS watcher. Never restore a stale fix.
  useEffect(() => {
    if (!journeyId) return;
    let active = true;
    setRecoveryReady(false);
    loadActiveJourney()
      .then((saved) => {
        if (!active) return;
        if (!saved || saved.id !== journeyId) {
          setMessage("This saved journey is no longer active. Return home.");
          return;
        }
        setTrackingMode(saved.mode);
        const acknowledged = saved.alarmState === "acknowledged";
        setArrivalAlertShown(acknowledged);
        setAlertMessage(
          acknowledged
            ? "Arrival alarm was stopped earlier in this journey."
            : "",
        );
        setRecoveryReady(true);
      })
      .catch((error) => {
        console.warn("Could not restore journey:", error);
        if (active)
          setMessage("Could not restore journey. Return home and retry.");
      });
    return () => {
      active = false;
    };
  }, [journeyId]);

  // A timer marks old fixes as stale even if the watcher stops receiving updates.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, []);

  // Restart only the location subscription when a tracking preference changes.
  // Keep the destination, alarm state and selected alert time untouched.
  useEffect(() => {
    if (!recoveryReady) return;
    let mounted = true;
    let sub: Location.LocationSubscription | null = null;
    setFix(null);
    setTracking(false);
    setMessage("Waiting for a fresh location update...");

    async function track() {
      try {
        if (!hasCoords) {
          if (mounted)
            setMessage(
              "Destination coordinates are missing. Select your destination again.",
            );
          return;
        }
        const permission = await Location.requestForegroundPermissionsAsync();
        if (!mounted) return;
        if (!permission.granted) {
          setMessage("Allow location access to track your journey.");
          return;
        }
        const options: Location.LocationOptions = {
          accuracy: requestedAccuracy(trackingMode),
          timeInterval: 5000,
          distanceInterval: 0,
          mayShowUserSettingsDialog: true,
        };
        const subscription = await Location.watchPositionAsync(
          options,
          (position) => {
            if (!mounted) return;
            const { latitude, longitude } = position.coords;
            const receivedAt = Date.now();
            if (
              !Number.isFinite(latitude) ||
              !Number.isFinite(longitude) ||
              Math.abs(latitude) > 90 ||
              Math.abs(longitude) > 180 ||
              !Number.isFinite(position.timestamp) ||
              receivedAt - position.timestamp > MAX_FIX_AGE_MS
            )
              return;
            setFix((previous) =>
              !previous || position.timestamp >= previous.timestamp
                ? position
                : previous,
            );
            setNow(receivedAt);
            setTracking(true);
            setMessage("Your location is updating");
          },
          (reason) => {
            if (!mounted) return;
            setTracking(false);
            setMessage(
              `Location updates unavailable: ${reason}. Tap Refresh location to retry.`,
            );
          },
        );
        // Handle a mode change/unmount while the native subscription is starting.
        if (!mounted) subscription.remove();
        else sub = subscription;
      } catch (error) {
        console.error("Location tracking error:", error);
        if (mounted) {
          setTracking(false);
          setMessage(
            "Couldn't get your location. Check location settings and tap Refresh location.",
          );
        }
      }
    }

    void track();
    return () => {
      mounted = false;
      sub?.remove();
    };
  }, [hasCoords, trackingMode, refreshKey, recoveryReady]);

  const current = fix?.coords ?? null;
  const freshFix = fix !== null && now - fix.timestamp <= MAX_FIX_AGE_MS;
  const distance =
    current && hasCoords && freshFix && tracking
      ? calculateDistanceKm(current, { latitude: lat, longitude: lon })
      : null;
  const speed = current?.speed;
  const speedKmh =
    typeof speed === "number" && Number.isFinite(speed) && speed >= 0
      ? speed * 3.6
      : null;
  const rawAccuracy = current?.accuracy;
  const accuracyMeters =
    typeof rawAccuracy === "number" &&
    Number.isFinite(rawAccuracy) &&
    rawAccuracy >= 0
      ? rawAccuracy
      : null;
  const estimatedSpeedKmh = speedKmh !== null && speedKmh > 0 ? speedKmh : 25;
  const eta =
    distance === null || speedKmh === null || speedKmh < 1
      ? null
      : Math.round((distance / speedKmh) * 60);
  const roadFresh =
    !!road &&
    !!current &&
    freshFix &&
    tracking &&
    now - road.timestamp < 120000 &&
    calculateDistanceKm(current, road.origin) < 0.5;

  async function estimateRoad() {
    if (
      !current ||
      !freshFix ||
      !tracking ||
      !hasCoords ||
      roadRequest.current ||
      Date.now() - lastRoadRequest.current < 1100
    )
      return;
    const origin = { latitude: current.latitude, longitude: current.longitude };
    const controller = new AbortController();
    roadRequest.current = controller;
    lastRoadRequest.current = Date.now();
    setRoadLoading(true);
    setRoadError("");
    setRoad(null);
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const coordinates = `${origin.longitude.toFixed(5)},${origin.latitude.toFixed(5)};${lon.toFixed(5)},${lat.toFixed(5)}`;
      const response = await fetch(
        `https://routing.openstreetmap.de/routed-car/route/v1/driving/${coordinates}?overview=false&steps=false`,
        {
          headers: {
            Accept: "application/json",
            "User-Agent": "GeoAlarm/1.0 (mobile travel alarm)",
          },
          signal: controller.signal,
        },
      );
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      const route = data.routes?.[0];
      if (
        data.code !== "Ok" ||
        !route ||
        !Number.isFinite(route.distance) ||
        !Number.isFinite(route.duration) ||
        route.distance < 0 ||
        route.duration < 0
      )
        throw new Error("No road route found");
      if (!controller.signal.aborted)
        setRoad({
          km: route.distance / 1000,
          minutes: Math.round(route.duration / 60),
          origin,
          timestamp: Date.now(),
        });
    } catch (e) {
      setRoadError(
        controller.signal.aborted
          ? "Road request timed out."
          : `Road estimate unavailable: ${e instanceof Error ? e.message : "network error"}.`,
      );
    } finally {
      clearTimeout(timeout);
      if (roadRequest.current === controller) {
        roadRequest.current = null;
        setRoadLoading(false);
      }
    }
  }
  const baseRadiusKm = (estimatedSpeedKmh * alarmMinutes) / 60;
  // An early-warning cushion, capped at 1 km to limit extremely premature alarms.
  const accuracyBufferKm = Math.min(
    MAX_ACCURACY_BUFFER_KM,
    (accuracyMeters ?? 0) / 1000,
  );
  const alertRadiusKm = baseRadiusKm + accuracyBufferKm;

  // Trigger the arrival warning once when entering the radius.
  useEffect(() => {
    if (
      endingRef.current ||
      !tracking ||
      arrivalAlertShown ||
      distance === null ||
      !fix ||
      Date.now() - fix.timestamp > MAX_FIX_AGE_MS
    ) {
      return;
    }

    if (distance <= alertRadiusKm) {
      const warning = `Your stop is approaching! You are approximately ${distance.toFixed(
        2,
      )} km from ${displayName}.`;

      setArrivalAlertShown(true);
      setAlertMessage(warning);
      setAlarmActive(true);
      saveRecoveryPatch({ alarmState: "ringing" });

      Alert.alert("GeoAlarm", warning);
    }
  }, [tracking, arrivalAlertShown, distance, alertRadiusKm, displayName, fix]);
  useEffect(() => {
    if (!alarmActive) {
      Vibration.cancel();
      return;
    }

    Vibration.vibrate([0, 1000, 500, 1000], true);
    alarmPlayer.loop = true;
    alarmPlayer.play();

    return () => {
      Vibration.cancel();
      alarmPlayer.pause();
    };
  }, [alarmActive, alarmPlayer]);
  function changeTrackingMode(mode: TrackingMode) {
    if (mode === trackingMode || !recoveryReady || endingRef.current) return;
    setTracking(false);
    setFix(null);
    setMessage("Switching tracking preference...");
    setTrackingMode(mode);
    saveRecoveryPatch({ mode });
  }

  function refresh() {
    setTracking(false);
    setFix(null);
    setMessage("Refreshing your location...");
    setRefreshKey((value) => value + 1);
  }

  function stopAlarm() {
    setAlarmActive(false);
    setArrivalAlertShown(true);
    setAlertMessage("Arrival alarm stopped.");
    Vibration.cancel();
    alarmPlayer.pause();
    saveRecoveryPatch({ alarmState: "acknowledged" });
  }

  async function finishJourney() {
    if (endingRef.current) return;
    endingRef.current = true;
    setEnding(true);
    try {
      if (journeyId) await clearActiveJourney(journeyId);
      setAlarmActive(false);
      Vibration.cancel();
      alarmPlayer.pause();
      router.replace("/");
    } catch (error) {
      endingRef.current = false;
      setEnding(false);
      console.warn("Could not end saved journey:", error);
      Alert.alert(
        "Could not end journey",
        "Please try again. Your journey is still saved.",
      );
    }
  }

  function endJourney() {
    if (endingRef.current) return;
    Alert.alert("End journey?", "Do you want to end this journey?", [
      { text: "Keep journey", style: "cancel" },
      {
        text: "End journey",
        style: "destructive",
        onPress: () => {
          void finishJourney();
        },
      },
    ]);
  }

  return (
    <SafeAreaView style={s.safe} edges={["top"]}>
      <ScrollView
        style={s.page}
        contentContainerStyle={s.content}
        showsVerticalScrollIndicator={false}
      >
        <View style={s.header}>
          <TouchableOpacity
            style={s.back}
            disabled={ending}
            onPress={() =>
              router.canGoBack() ? router.back() : router.replace("/")
            }
          >
            <Text style={s.backText}>‹ Back</Text>
          </TouchableOpacity>

          <Text style={s.headerTitle}>Your journey</Text>
          <View style={{ width: 54 }} />
        </View>

        <View style={s.statusPill}>
          <View style={[s.dot, (!tracking || !freshFix) && s.pausedDot]} />
          <Text style={s.statusText}>
            {tracking && freshFix
              ? "Journey in progress"
              : "Waiting for location"}
          </Text>
        </View>

        <Text style={s.eyebrow}>DESTINATION</Text>
        <Text style={s.destination}>{displayName}</Text>
        <Text style={s.helper}>
          Keep this screen open for live location updates.
        </Text>

        {hasCoords ? (
          <View style={s.mapCard}>
            <TravelMap latitude={lat} longitude={lon} title={displayName} />
            <Text style={s.mapCaption}>
              Map data © OpenStreetMap contributors
            </Text>
          </View>
        ) : (
          <Text style={s.warning}>
            Destination coordinates are unavailable. Go back and select your
            destination again.
          </Text>
        )}

        <View style={s.card}>
          <Text style={s.cardTitle}>Tracking mode</Text>
          <View style={{ flexDirection: "row", gap: 6 }}>
            {TRACKING_MODES.map((mode) => (
              <TouchableOpacity
                key={mode.value}
                accessibilityRole="radio"
                accessibilityState={{ checked: trackingMode === mode.value }}
                style={[
                  s.modeButton,
                  { flex: 1, padding: 8, alignItems: "center" },
                  trackingMode === mode.value && s.modeSelected,
                ]}
                onPress={() => changeTrackingMode(mode.value)}
              >
                <Text style={s.modeTitle}>
                  {mode.value === "gps"
                    ? "GPS"
                    : mode.value === "network"
                      ? "Network"
                      : "Auto"}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
          <Text style={[s.bodyText, { marginTop: 8 }]}>
            Preferred accuracy only. Android selects the location source.
          </Text>
        </View>

        <View style={[s.stats, { marginTop: 12 }]}>
          <View style={s.statCard}>
            <Text style={s.statLabel}>DIRECT DISTANCE</Text>
            <Text style={s.statValue}>
              {distance === null
                ? "—"
                : distance < 1
                  ? `${Math.round(distance * 1000)} m`
                  : `${distance.toFixed(2)} km`}
            </Text>
            <Text style={s.statHint}>Straight-line distance</Text>
          </View>

          <View style={s.statCard}>
            <Text style={s.statLabel}>DIRECT ETA</Text>
            <Text style={s.statValue}>
              {eta === null ? "—" : eta < 1 ? "< 1 min" : `${eta} min`}
            </Text>
            <Text style={s.statHint}>
              {eta === null ? "Waiting for movement" : "At reported speed"}
            </Text>
          </View>
        </View>

        <View style={s.card}>
          <Text style={s.cardTitle}>Road route estimate</Text>
          <Text style={s.bodyText}>
            Optional car-route distance and ETA; not a train route. Fetching
            sends current and destination coordinates to the public OSRM server,
            which logs requests.
          </Text>
          {roadFresh && road && (
            <>
              <View style={s.detailRow}>
                <Text style={s.detailLabel}>Road distance</Text>
                <Text style={s.detailValue}>{road.km.toFixed(1)} km</Text>
              </View>
              <View style={s.detailRow}>
                <Text style={s.detailLabel}>Driving ETA (no live traffic)</Text>
                <Text style={s.detailValue}>{road.minutes} min</Text>
              </View>
            </>
          )}
          {road && !roadFresh && (
            <Text style={s.bodyText}>
              Previous road estimate is outdated. Refresh for a new estimate.
            </Text>
          )}
          {!!roadError && (
            <Text style={[s.bodyText, { color: c.danger }]}>{roadError}</Text>
          )}
          <TouchableOpacity
            style={s.secondaryButton}
            disabled={roadLoading || distance === null}
            onPress={estimateRoad}
          >
            <Text style={s.secondaryText}>
              {roadLoading
                ? "Calculating…"
                : road
                  ? "Refresh road estimate"
                  : "Get road estimate"}
            </Text>
          </TouchableOpacity>
          <Text style={[s.bodyText, { marginTop: 8 }]}>
            OSRM · © OpenStreetMap contributors. Alarm still uses direct
            proximity.
          </Text>
          <TouchableOpacity
            onPress={() => {
              void Linking.openURL(
                "https://www.openstreetmap.org/fixthemap",
              ).catch(() => {});
            }}
          >
            <Text style={s.secondaryText}>Fix the map</Text>
          </TouchableOpacity>
        </View>

        <View style={s.card}>
          <View style={s.cardHeader}>
            {distance === null ? (
              <ActivityIndicator size="small" color={c.primary} />
            ) : (
              <View style={s.gpsIcon}>
                <Text style={s.gpsGlyph}>⌖</Text>
              </View>
            )}

            <View style={{ flex: 1 }}>
              <Text style={s.cardTitle}>Live location</Text>
              <Text style={s.bodyText}>
                {fix && !freshFix
                  ? "Location is stale. Waiting for a fresh update."
                  : message}
              </Text>
            </View>
          </View>

          {current && freshFix && tracking && (
            <Text style={s.coordinates}>
              Coordinates: {current.latitude.toFixed(5)},{" "}
              {current.longitude.toFixed(5)}
            </Text>
          )}

          <View style={s.detailRow}>
            <Text style={s.detailLabel}>Reported speed</Text>
            <Text style={s.detailValue}>
              {!freshFix || !tracking || speedKmh === null
                ? "Unavailable"
                : `${speedKmh.toFixed(1)} km/h`}
            </Text>
          </View>

          <View style={s.detailRow}>
            <Text style={s.detailLabel}>Location accuracy</Text>
            <Text style={s.detailValue}>
              {!freshFix || !tracking || accuracyMeters === null
                ? "Unavailable"
                : `±${Math.round(accuracyMeters)} m`}
            </Text>
          </View>

          {freshFix &&
            tracking &&
            (accuracyMeters === null || accuracyMeters > 1000) && (
              <Text style={[s.bodyText, { marginTop: 10, color: c.danger }]}>
                Location accuracy is poor or unknown. The alarm may trigger too
                early or too late. Try GPS preferred if available.
              </Text>
            )}
          <TouchableOpacity style={s.secondaryButton} onPress={refresh}>
            <Text style={s.secondaryText}>Refresh location</Text>
          </TouchableOpacity>
        </View>

        <View style={s.card}>
          <View style={s.cardHeader}>
            <View style={s.gpsIcon}>
              <Text style={s.bell}>♧</Text>
            </View>

            <View style={{ flex: 1 }}>
              <Text style={s.cardTitle}>Arrival alert</Text>
              <Text style={s.bodyText}>
                Selected: {alarmMinutes} minutes before arrival
              </Text>
            </View>
          </View>

          <View style={s.detailRow}>
            <Text style={s.detailLabel}>Calculated radius</Text>
            <Text style={s.detailValue}>
              {!freshFix || !tracking
                ? "Waiting for location"
                : alertRadiusKm < 1
                  ? `${Math.round(alertRadiusKm * 1000)} m`
                  : `${alertRadiusKm.toFixed(2)} km`}
            </Text>
          </View>

          <View style={s.detailRow}>
            <Text style={s.detailLabel}>Accuracy cushion (max 1 km)</Text>
            <Text style={s.detailValue}>
              {freshFix && tracking
                ? `${Math.round(accuracyBufferKm * 1000)} m`
                : "—"}
            </Text>
          </View>
          {alertMessage !== "" && (
            <View style={s.notice}>
              <Text style={s.noticeText}>{alertMessage}</Text>
            </View>
          )}
          {alarmActive && (
            <TouchableOpacity
              style={s.endButton}
              disabled={ending}
              onPress={stopAlarm}
              activeOpacity={0.85}
            >
              <Text style={s.endText}>Stop Alarm</Text>
            </TouchableOpacity>
          )}
          <View style={s.notice}>
            <Text style={s.noticeText}>
              Radius uses reported speed (25 km/h fallback), alert time and a
              capped accuracy cushion. Straight-line distance is not route
              distance. Keep this screen open for foreground tracking.
            </Text>
          </View>
        </View>

        {!!recoveryError && (
          <View style={s.card}>
            <Text style={s.warning}>{recoveryError}</Text>
            <TouchableOpacity
              style={s.secondaryButton}
              onPress={() => saveRecoveryPatch({})}
              disabled={ending}
            >
              <Text style={s.secondaryText}>Retry saving</Text>
            </TouchableOpacity>
          </View>
        )}
        <TouchableOpacity
          style={s.endButton}
          onPress={endJourney}
          disabled={ending}
          activeOpacity={0.85}
        >
          <Text style={s.endText}>
            {ending ? "Ending journey…" : "End journey"}
          </Text>
        </TouchableOpacity>

        <Text style={s.footer}>GeoAlarm · Travel with peace of mind</Text>
      </ScrollView>
    </SafeAreaView>
  );
}

function makeStyles(c: Record<string, string>) {
  return StyleSheet.create({
    safe: { flex: 1, backgroundColor: c.bg },
    page: { flex: 1, backgroundColor: c.bg },
    content: {
      paddingHorizontal: 20,
      paddingTop: 6,
      paddingBottom: 40,
    },
    header: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      marginBottom: 22,
    },
    back: { width: 64, paddingVertical: 8 },
    backText: { color: c.primary, fontSize: 14, fontWeight: "700" },
    headerTitle: { color: c.text, fontSize: 18, fontWeight: "800" },
    statusPill: {
      alignSelf: "flex-start",
      flexDirection: "row",
      alignItems: "center",
      gap: 7,
      borderRadius: 20,
      backgroundColor: c.selected,
      paddingHorizontal: 11,
      paddingVertical: 8,
      marginBottom: 20,
    },
    dot: {
      width: 7,
      height: 7,
      borderRadius: 4,
      backgroundColor: "#22c55e",
    },
    pausedDot: { backgroundColor: "#f59e0b" },
    statusText: { color: c.primary, fontSize: 11, fontWeight: "800" },
    eyebrow: {
      color: c.muted,
      fontSize: 10,
      fontWeight: "800",
      letterSpacing: 1.2,
    },
    destination: {
      color: c.text,
      fontSize: 24,
      lineHeight: 31,
      fontWeight: "800",
      marginTop: 5,
    },
    helper: {
      color: c.muted,
      fontSize: 12,
      lineHeight: 18,
      marginTop: 6,
      marginBottom: 16,
    },
    mapCard: {
      borderRadius: 22,
      overflow: "hidden",
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.border,
      padding: 6,
      marginBottom: 14,
    },
    mapCaption: {
      color: c.muted,
      fontSize: 10,
      paddingHorizontal: 8,
      paddingTop: 8,
      paddingBottom: 4,
    },
    warning: {
      color: c.danger,
      backgroundColor: c.dangerBg,
      borderRadius: 14,
      padding: 14,
      marginBottom: 16,
      lineHeight: 20,
    },
    stats: { flexDirection: "row", gap: 10 },
    statCard: {
      flex: 1,
      backgroundColor: c.surface,
      padding: 15,
      borderRadius: 18,
      borderWidth: 1,
      borderColor: c.border,
    },
    statLabel: {
      color: c.muted,
      fontSize: 9,
      fontWeight: "800",
      letterSpacing: 0.6,
    },
    statValue: {
      color: c.text,
      fontSize: 23,
      fontWeight: "800",
      marginTop: 9,
    },
    statHint: { color: c.muted, fontSize: 10, marginTop: 5 },
    card: {
      backgroundColor: c.surface,
      borderRadius: 18,
      padding: 16,
      marginTop: 12,
      borderWidth: 1,
      borderColor: c.border,
    },
    cardHeader: { flexDirection: "row", alignItems: "center", gap: 11 },
    gpsIcon: {
      width: 35,
      height: 35,
      borderRadius: 12,
      backgroundColor: c.selected,
      alignItems: "center",
      justifyContent: "center",
    },
    gpsGlyph: { color: c.primary, fontSize: 23 },
    bell: { color: c.primary, fontSize: 23 },
    cardTitle: {
      color: c.text,
      fontSize: 13,
      fontWeight: "800",
      marginBottom: 3,
    },
    bodyText: { color: c.muted, fontSize: 12, lineHeight: 18 },
    coordinates: {
      color: c.muted,
      fontSize: 10,
      marginTop: 13,
      fontVariant: ["tabular-nums"],
    },
    detailRow: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
      gap: 12,
      marginTop: 14,
    },
    detailLabel: { color: c.muted, fontSize: 12, flex: 1 },
    detailValue: {
      color: c.text,
      fontSize: 12,
      fontWeight: "700",
      textAlign: "right",
      flexShrink: 1,
    },
    secondaryButton: {
      borderRadius: 12,
      backgroundColor: c.raised,
      alignItems: "center",
      paddingVertical: 12,
      marginTop: 13,
    },
    secondaryText: { color: c.primary, fontSize: 13, fontWeight: "800" },
    notice: {
      backgroundColor: c.raised,
      borderRadius: 10,
      padding: 10,
      marginTop: 12,
    },
    noticeText: { color: c.muted, fontSize: 10, lineHeight: 16 },
    endButton: {
      backgroundColor: c.dangerBg,
      borderRadius: 15,
      paddingVertical: 15,
      alignItems: "center",
      marginTop: 20,
    },
    endText: { color: c.danger, fontSize: 14, fontWeight: "800" },
    modeButton: {
      borderRadius: 12,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.raised,
      padding: 10,
      marginTop: 8,
    },
    modeSelected: { borderColor: c.primary, backgroundColor: c.selected },
    modeTitle: {
      color: c.text,
      fontSize: 13,
      fontWeight: "700",
      marginBottom: 3,
    },
    footer: {
      color: c.muted,
      fontSize: 10,
      textAlign: "center",
      marginTop: 22,
    },
  });
}
