import type { ExpoConfig } from "expo/config";

const local = process.env.SEED_MOBILE_LOCAL_BUILD === "1";
const projectId = process.env.EXPO_PUBLIC_EXPO_PROJECT_ID?.trim();
const googleServicesFile = process.env.SEED_ANDROID_GOOGLE_SERVICES_FILE?.trim();

const config: ExpoConfig = {
  name: "SEED Warehouse Staff",
  slug: "seed-warehouse-staff",
  version: "1.0.0",
  scheme: "seedwarehousestaff",
  orientation: "portrait",
  platforms: ["android", "ios"],
  icon: "./assets/icon.png",
  ios: {
    bundleIdentifier: "com.seed.retail.staff",
    supportsTablet: true,
    ...(local ? { infoPlist: {
      NSAppTransportSecurity: {
        NSAllowsLocalNetworking: true,
        NSExceptionDomains: { "127.0.0.1": { NSExceptionAllowsInsecureHTTPLoads: true } },
      },
      NSLocalNetworkUsageDescription: "Connect to the local warehouse sandbox during development.",
    } } : {}),
  },
  android: {
    package: "com.seed.retail.staff",
    blockedPermissions: ["android.permission.RECORD_AUDIO"],
    ...(googleServicesFile ? { googleServicesFile } : {}),
  },
  plugins: [
    ["expo-dev-client", { launchMode: "most-recent" }],
    ["expo-camera", { cameraPermission: "Use the camera to scan product barcodes.", recordAudioAndroid: false, barcodeScannerEnabled: true }],
    ["expo-secure-store", { configureAndroidBackup: true }],
    ["expo-notifications", { defaultChannel: "warehouse" }],
    ["expo-build-properties", { android: { usesCleartextTraffic: local } }],
  ],
  ...(projectId ? { extra: { eas: { projectId } } } : {}),
};

export default config;

