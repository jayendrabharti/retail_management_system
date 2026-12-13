# Warehouse mobile PWA

Open **Inventory → Warehouse mobile** or [the local staff entry](http://127.0.0.1:3000/staff). Use the existing isolated database and local Supabase Auth. Warehouse mobile reuses the existing package and stock workflow. It adds no database migration, dependencies, queue, or scheduler.

```powershell
Set-Location '<path-to-enhancement-checkout>'
npm.cmd run db:verify
npm.cmd run db:migrate
npm.cmd run fixture:auth
npm.cmd run dev:workspace
```

For a fresh machine, follow the [local services setup](feature-workspace.md#start-the-local-services). The same ignored `.env` supplies `DATABASE_URL`, `DIRECT_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and `SUPABASE_SECRET_ROLE_KEY`. Keep the loopback fixture phone and services in the enhancement environment.

## Install and open

- Android Chrome. Open the secure sandbox address ending in `/staff`. Tap the menu, **Add to Home screen → Install**, or use **Warehouse mobile → Install Warehouse → Install app** when Chrome offers it. Tap the SEED icon to open the standalone window. [Chrome for Android web apps](https://support.google.com/chrome/answer/9658361?co=GENIE.Platform%3DAndroid)
- To reach this loopback sandbox on a USB-connected Android test device, authorize USB debugging on your device and run the following from the computer with Android Platform Tools installed. Open `http://127.0.0.1:3000/staff` on that phone. The second rule lets browser Auth reach this project's pinned local Supabase URL. Remove the two forwarding rules after the device test with `adb reverse --remove tcp:3000` and `adb reverse --remove tcp:55431`. [Android adb command reference](https://developer.android.com/tools/adb)
- iPhone or iPad. Open the reachable trusted **HTTPS** sandbox URL ending in `/staff` in Safari. Tap **Share → Add to Home Screen**, turn on **Open as Web App** if shown, then tap **Add**. The Windows loopback address works only in its own browser unless forwarded. Physical iOS testing needs a reachable trusted HTTPS origin and a reachable test Supabase browser URL. [Safari on iPhone](https://support.apple.com/guide/iphone/open-as-web-app-iphea86e5236/ios) · [Safari on iPad](https://support.apple.com/guide/ipad/ipad8f1f7a29/ipados)
- Chrome or Edge on a computer. Open the local URL. Use the address-bar or browser-menu install control, or **Install app** inside **Install Warehouse** when offered. Chrome DevTools phone emulation can verify layout, service-worker behavior, and install criteria. Home-screen installation and hardware use need to be tested on the actual device. [Web app installation](https://web.dev/learn/pwa/installation/)

```powershell
adb devices
adb reverse tcp:3000 tcp:3000
adb reverse tcp:55431 tcp:55431
```

## Find items and handle shipments

1. Tap **Sign in**. On the local stack, use fixture staff phone `9876500002` and OTP `123456`. Choose **Fixture Shop A** and the **Warehouse** you can access. The owner can assign **View** and **Pack** in the existing Inventory warehouse access screen.
2. In **Inventory**, type the start of a product name, SKU, or barcode in **Search products**. For an exact match, focus **Barcode or exact SKU**, scan with a keyboard-style scanner set to send Enter, or type the code and tap **Use code**.
3. In **Orders**, use **Order number → Find order** or tap an order card. **Scan item barcode or exact SKU** adds one matching allocated unit to that pick, up to the quantity shown. You can enter the numbers manually. Tap **Save picked items as draft**. A draft records picked quantities. **Mark packed** claims the allocation using the existing package workflow.
4. On the packed package, enter **Shipping date**, **Carrier**, and **Tracking number**, then tap **Mark shipped**. This posts the stock issue. In **Shipments**, find the package by tracking number or open its card. Enter the delivered quantities and click **Record delivery**. **Shipment issue or tracking correction** records an issue or an authorized carrier/tracking correction.
5. With a supported secure-context browser that exposes `BarcodeDetector`, tap **Scan with camera** and allow access. This uses the formats reported by the device, including common retail barcodes when supported. The video stops when a code is read, the control is closed, the page is hidden, or the view changes. If the camera is unavailable or denied, use manual entry or a keyboard-style scanner. Camera access alone does not guarantee barcode detection, including on Safari. [Chrome Barcode Detection API](https://developer.chrome.com/docs/capabilities/shape-detection)
6. The header shows **Connected**, **Offline**, or a connection/access error and the time of the last successful check. The foreground view checks every 20 seconds and on return, reconnect, or **Refresh**. During an interruption, private rows are hidden. Use **Retry same request** or **Check request status** when the server did not confirm a write. If the tab was reloaded, select the original warehouse and enter the original values to reuse its reference.

## Verification and recovery

```powershell
npm.cmd run test:staff-mobile
```

The integration tests use isolated PostgreSQL and the existing warehouse services. The mobile cache contains the public icons and an offline message. Staff pages and APIs are fetched with current authorization. A tab can keep an opaque operation ID and fingerprints for an unconfirmed request. It does not store the original form values, item rows, or shipment information. Logout, account/business changes, and detected warehouse permission loss clear scoped retry references and in-memory warehouse details. A saved pick or shipment remains in the database.

Use normal **Inventory**, **Orders & backorders**, and **Packing & shipments** to work in the full app. To stop mobile use on a device, remove its installed icon, or revoke the user's warehouse grant to stop access across devices. Chrome DevTools can unregister `/seed-staff-sw.js` and remove only the `seed-staff-shell-*` caches when troubleshooting installation. Clearing retry references does not reverse an accepted operation. Inspect the existing package and shipment before repeating an operation that was in flight.

