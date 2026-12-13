# SEED Warehouse Staff for Android and iOS

The `mobile/` package uses Expo development builds and the existing Next.js API at `/api/native/v1`. The mobile app, **Inventory**, **Packing & shipments**, and the **Warehouse mobile** PWA share PostgreSQL records and warehouse services. The native app handles warehouse inventory lookup, picking, packages, dispatch, delivery, and shipment issues. Order creation, purchase receiving, accounting and administrative setup are available in the web app.

## Start the isolated backend

Follow [Start the local services](feature-workspace.md#start-the-local-services) from the enhancement checkout. Run `npm.cmd run db:migrate`, `npm.cmd run fixture:auth`, and `npm.cmd run dev:workspace` there after PostgreSQL and Supabase are ready. The existing migration `20261205090000_native_devices` creates device sessions and push storage. Request recovery uses the existing warehouse operation history and needs no additional migration.

| Location | Variables |
| --- | --- |
| Enhancement root `.env` | `DATABASE_URL`, `DIRECT_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SECRET_ROLE_KEY`, optional `SEED_NATIVE_ENABLED` |
| `mobile/.env` | `EXPO_PUBLIC_SEED_API_URL` (origin only), `SEED_MOBILE_LOCAL_BUILD` |
| Optional push in root `.env` | `SEED_NATIVE_PUSH_PROJECT_ID`, `SEED_NATIVE_PUSH_ACCESS_TOKEN` |
| Optional push in `mobile/.env` | `EXPO_PUBLIC_EXPO_PROJECT_ID`, `SEED_ANDROID_GOOGLE_SERVICES_FILE` for Android |

The native binary only needs the API origin and, for push, the Expo project ID. Use the isolated backend and a dedicated Expo/Firebase/APNs test setup. Keep secrets and signing files in ignored local storage or the provider credential manager.

## Android development build

Install Android Studio, the Android SDK and Platform-Tools, and create and boot an Android Virtual Device. Configure `ANDROID_HOME` and add its `platform-tools` directory to `PATH`. Use `adb devices` to confirm that the target is connected. [Expo Android emulator setup](https://docs.expo.dev/workflow/android-studio-emulator/)

From the enhancement checkout, use PowerShell.

```powershell
Set-Location mobile
npm.cmd ci
if (!(Test-Path .env)) { Copy-Item .env.example .env }
npx.cmd --no-install expo prebuild --platform android
npm.cmd run android
```

The Android emulator uses `http://10.0.2.2:3000` to reach the workstation. For a USB Android device, enable USB debugging, authorize the computer, and run the following with that device connected.

```powershell
adb reverse tcp:3000 tcp:3000
adb reverse tcp:8081 tcp:8081
npm.cmd run android -- --device
```

For USB, set `EXPO_PUBLIC_SEED_API_URL=http://127.0.0.1:3000` in `mobile/.env` before starting Metro. Native sign-in is proxied through Next, so the device only needs the Next port and Metro. Use `npm.cmd start` for subsequent JavaScript sessions. Run prebuild again when native configuration changes. [Expo local development builds](https://docs.expo.dev/guides/local-app-development/)

## iOS development build

On a Mac with Xcode and an installed Simulator, open the same enhancement source and boot a simulator in Xcode. Run with `EXPO_PUBLIC_SEED_API_URL=http://127.0.0.1:3000` and `SEED_MOBILE_LOCAL_BUILD=1` if the isolated server is reachable on the Mac's loopback. With established SSH access to the Windows development host, run `ssh -N -L 3000:127.0.0.1:3000 user@windows-dev-host` from the Mac to forward that port. For a physical iPhone, use a reachable trusted HTTPS origin for the isolated Next server and set `SEED_MOBILE_LOCAL_BUILD=0`.

```sh
cd mobile
npm ci
test -f .env || cp .env.example .env
# Set the iOS API origin in .env before prebuilding.
npx --no-install expo prebuild --platform ios
npm run ios
```

For a physical iPhone, enable Developer Mode and configure your Apple development team and provisioning for the bundle identifier in Xcode. Connect the iPhone and run `npm run ios -- --device`. Use `npm start` for subsequent sessions. [Expo local development builds](https://docs.expo.dev/guides/local-app-development/) · [iOS Developer Mode](https://docs.expo.dev/guides/ios-developer-mode/)

## Test as warehouse staff

1. In the local web app, sign in as the owner using `9876500001` and code `123456`. Select **Fixture Shop A**. In **Inventory → Staff access**, select **Sam Fixture (EMPLOYEE)** and one **Access warehouse**. Check **View** and **Pack**, then click **Save access**.
2. From **Inventory → Orders & backorders**, choose that warehouse and **Fulfillment orders**. Select **Fixture Item A** in **Product**, enter **3** in **Ordered quantity**, then click **Confirm order**. Use the default warehouse or receive stock first so there are at least three available units. Note the order number.
3. Open **SEED Warehouse Staff**. Enter `+919876500002`, tap **Send verification code**, enter `123456`, and tap **Verify and sign in**. Tap **Fixture Shop A** and the granted warehouse.
4. Tap **Inventory**, enter **Fixture Item A** in **Search products**, then tap **Search**. For an exact lookup, enter the fixture SKU or a configured barcode and tap **Use code**. On a device with a camera, tap **Scan with camera**, allow access, and point at the printed barcode. The text field remains available if permission is denied.
5. Tap **Orders**, enter the number, tap **Find order** and **Open order #…**. In **Pick Fixture Item A**, enter **2**, then tap **Save picked items as draft** and **Mark packed**.
6. Under **Dispatch package**, confirm the shipping date, enter **Fixture Carrier** and a unique tracking number, then tap **Mark shipped**. Under **Update delivery**, enter **2** for the delivered quantity and tap **Record delivery**. The package becomes **Delivered** and on-hand stock decreases by two at the shipping step. Payment remains separate.
7. In the web app, open **Inventory → Packing & shipments**, select the same warehouse and find the package by its tracking number. **Inventory → Warehouse mobile** opens the existing PWA, which can read the same package.

Updates refresh every 15 seconds in the foreground, immediately on return from the background and when a notification arrives. Use **Refresh** to check sooner. Warehouse writes require the current **Pack** grant and an online server connection. Devices expire after seven days or immediately on revocation. Re-enrolling the same account on the same installation rotates its session.

## Resolve an interrupted update

Return to the original warehouse and tap **Check request status**. If the operation committed, SEED opens its package. If the outcome is still unconfirmed, tap **Retry same request** when offered, or re-enter the exact original fields to reuse the same operation ID. After closing the app or signing in again, the same account and warehouse can still look up the secure operation reference. These references store identifiers and fingerprints.

If you want to start over, tap **Discard unconfirmed request**, then **Discard request**. The server either opens an already saved package or closes the unused operation ID. A delayed copy of a discarded request cannot make the change. If access was removed, have a business administrator verify the record in **Packing & shipments** or restore the grant so you can resolve the reference. Avoid submitting another shipment or delivery for the same units until the earlier outcome is clear.

## Notifications and device access

With a configured test project and sandbox FCM/APNs credentials, set the same project UUID on the server and app. Enable enhanced security for the Expo Push service, set the server access token, rebuild with the platform credentials, and run the worker from the enhancement root.

```powershell
npm.cmd run worker:native-push
```

The worker accepts `-- --once` for a single poll. Each device can subscribe to one warehouse. Select the warehouse, open **Devices**, and tap **Enable for selected warehouse**. A dispatch or delivery can trigger a generic alert. The preview omits customer, order and tracking details. The worker rechecks device validity and warehouse access. [Expo Push setup](https://docs.expo.dev/push-notifications/push-notifications-setup/) · [Push tickets and receipts](https://docs.expo.dev/push-notifications/sending-notifications/)

Tap **Turn off notifications** to remove the subscription. Sign in on a second installation, open **Devices**, and tap **Revoke device** on the first installation to end that session and stop new notifications. **Sign out** revokes the current session while connected. To pause native access for the sandbox, set `SEED_NATIVE_ENABLED=0`, restart Next and stop the push worker. Keep device and operation records for recovery. The warehouse ledger and package history remain available to authorized web users.

Local simulator and emulator builds are for development testing. Android release signing and a Play Console account are needed for a future Google Play submission. Physical iOS push testing uses an Apple Developer team, a development provisioning profile, and APNs credentials. A future App Store submission also requires App Store Connect access. [Expo credential requirements](https://docs.expo.dev/app-signing/managed-credentials/)
