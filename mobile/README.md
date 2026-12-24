# Tweller Bookings Mobile

The studio in your pocket. Full client management from your phone — create
bookings, track the pipeline, upload culling proofs, deliver full-quality
galleries, curate the gallery before the client sees it, and handle print
orders.

## What it does

- **Home** — **Up next** first, then the pipeline dashboard: tappable stat tiles (jump straight to the
  filtered client list), needs-your-attention, upcoming shoots, print orders,
  **＋ New booking**, and **Share a link** (send the booking page, one
  session's booking link, or the gift cards page to a client via any app —
  the gift cards page shows while gift cards are on sale, plugin 3.80.0+).
- **Clients** — every session, cache-first (opens instantly, refreshes in the
  background), searchable, filterable by stage, ＋ New booking.
- **Session detail** — tapping a client anywhere opens their account, at the
  section you came from (Ready to post → Posting, Up next → Booking, a receipt to
  verify → Payment). Hero card, shoot code with **Copy** (or tap the code pill), tap-to-call/email contact info, payment
  summary with mark-as-paid, culling status with the client's picks, delivery
  gallery, full stage timeline, stage control, notes — and delete (removes the
  session, proofs and gallery from the website, double-confirmed).
- **Upload for Culling** — watermarked selection proofs. Photos are resized
  on the phone (2048px, same as the Lightroom export), grouped by capture-time
  gaps, matched against the shoot date, and the server adds the watermark.
  Sources: this phone's gallery, or a WD My Passport Wireless Pro (JPEGs only;
  RAW files are left alone).
- **Upload to Gallery** — the finished photos. Files upload **exactly as
  exported — zero compression** (export from Lightroom Mobile at full quality
  first). Picked photos are queued instantly, so nothing is lost if you leave
  the screen.
- **Manage gallery** — see every delivered photo in-app before the client
  does, set the cover photo, tap to place its focal point, and delete photos
  (singly or in a batch).
- **Posting permission** — every account shows what the client agreed to at
  booking (OK to post / up to 5 with how many are left / do not post), also as a
  pill in the header, with **Choose photos to post or save** right there.
- **Post or save photos** — from a client's Posting permission card: tap photos, then **Share** to Instagram / Facebook / WhatsApp at full
  quality, or **Save to phone** (Pictures/Tweller Studios/<client>, shows in
  Google Photos). Follows each client's sharing choice from booking: "do not
  post" blocks sharing, "up to 5" is counted across every post, already-posted
  photos are tagged.
- **WhatsApp** — two green buttons on every client: **Send message** starts with
  your intro ("Hey {name},") plus suggestions you tap to add, **Open chat** goes
  straight to their chat with nothing typed. Edit both under **Settings**.
- **What was booked** — session type, package and backdrop (with its picture and
  any extras) on the client's screen, in **Up next** and in the client list.
- **Albums** — finished shoots show as pictures (Home, and **Clients → Albums**),
  cropped to the faces. The app looks at the first six photos and uses the
  clearest one; a cover picked in **Cover & delete** always wins. Faces are found
  on the phone, nothing is sent anywhere (`www/js/faces.js`, MIT-licensed
  detector in `www/vendor/face-api/`). A client's photos sit at the top of
  their screen; tap to open the full gallery and swipe through it.
- **Reschedule, date to be decided** — takes the session off its date, opens the
  slot, removes the calendar event, and keeps it under **Needs a new date** on
  Home (with a badge) until a date is set in the app or wp-admin. The original
  date, when it was rescheduled and why are kept, with a log of every change.
- **Reschedule / cancel** — on any session: **Reschedule…** picks a new date and
  time (optionally emailing the client), and the Google Calendar event moves
  with it. **Cancel session…** keeps the record but marks it cancelled, frees
  the time slot on the booking page and removes the calendar event
  (optionally emailing the client with a note). A cancelled session can be
  **reinstated**, which puts it back at its old stage and on the calendar.
  Payments are never refunded automatically.
- **Print orders** — every order from client galleries and the public print
  page: items with thumbnails, totals, one-tap status updates (with optional
  customer email), and a copy-ready print list for the lab.
- **Uploads** — a persistent queue (survives app restarts) showing the exact
  MB before anything moves. Wi-Fi-only by default; mobile data always asks
  first with the size shown. Photos from the drive go by themselves on Wi-Fi
  with internet while the app is open. When the internet goes, what is left
  stays in the queue. After a gallery upload finishes: view the gallery
  first, then mark delivered.
- **Drive** — the My Passport Wireless Pro. The camera's SD card, when it is in the
  drive's slot, comes first and opens as one gallery whatever folders the camera
  used: by date with a calendar, or as a folder for each day. Below it are the
  drive's own folders. Tap to view (RAW and video too), save to the phone, or send
  for culling: photos are split into shoots by time and each is offered to the
  client booked that day.
- **Back up the card** — copies the card's photos, RAWs and videos to
  `Camera Backup/2026-12-20/` on the drive, by the day they were taken. What is
  there already is skipped, sizes are checked, and nothing is ever deleted from the
  card or written over. It goes through the phone, so keep the app open.
- **RAW files** — on a client's screen, and on the Drive tab for everyone who has
  picked. The app finds the RAWs on the drive (card, Camera Backup, SD Card Imports,
  last folder used) by the names of the client's picks and the shoot date, and
  uploads them, or the whole shoot, straight from the drive to the photo storage.
  They are never kept on the phone or the website's server, so sending needs the
  drive and the internet together: mobile data, or the drive on the home Wi-Fi.
  In Lightroom, **Library > Plug-in Extras > Get RAW Files** brings them to the
  computer and imports them.
- **The camera's card in the phone (USB/OTG reader)** — shows at the top of
  Upload for Culling and Drive. Android asks once per card: "Use this folder",
  "Allow" (`native/CardFiles.java`). RAW and JPG both work, nothing is copied to
  the phone first, and RAWs can go up from it too.
- **No internet** — the client list and the shoots from two weeks back to a month
  ahead are kept on the phone whenever the app has internet.

## Run in a browser (quickest way to try it)

```bash
cd mobile
npm install
npm start          # opens http://localhost:8100
```

Enter your website URL + the automation API key (same one the Lightroom plugin
uses) under **Settings**. Browser builds can do everything except talk to the WD
box (that needs the installed app) — use "Pick from this phone" there.

## Build the Android app (APK)

Requires Android Studio (or just its SDK + JDK 17).

```bash
cd mobile
npm install
npm run android:init    # once — creates android/
npm run android:sync    # after any change to www/
npm run android:open    # opens Android Studio; Build > Build APK
# or, with a device connected:
npm run android:run
```

### The My Passport drive

The drive's web address (`http://192.168.60.1`) refuses its file list without a
sign-in, so the app reads the drive over file sharing (SMB), as a computer does.
The code is in `native/`, which `scripts/patch-android.js` copies into `android/`
on every build: `DriveClient` talks to the drive (listing, copying, backing up), `PhotoPeek` finds the small
pictures cameras put inside photos and RAW files, `DriveStream` plays a video
without copying it, `CloudPut` sends a file on to the photo storage, `PhoneNet` chooses the connection, and `DrivePlugin` connects
them to the app.

The drive's Wi-Fi has no internet. While the phone is on it and mobile data is
on, the website goes over mobile data and only the drive's own traffic uses the
Wi-Fi. This needs Android 6 or later.

**Drive settings and check** runs every check and shows a log with one button to
copy all of it. The log never contains the drive's password.

`tests/drive-test.sh` runs the drive code on a computer against any SMB server
(`cloud` sends from it to `tests/fake-bucket.php`).

## Moving to a new phone

The app isn't on the Play Store — it's built from this folder and installed
straight onto the phone. Nothing lives only on the old phone (sessions,
galleries and orders are all on the website), so a new phone just needs:

1. On the computer: `git pull`, then in `mobile/` run `npm install` (app 0.11
   added the Filesystem + Share plugins — always `npm install` after a pull), then
   `npm run android:init` (first time on this computer — skip if `android/`
   already exists) or `npm run android:sync`.
2. On the phone: Settings → About phone → tap **Build number** 7 times, then
   Settings → Developer options → turn on **USB debugging**. Plug it in and
   accept the "Allow USB debugging?" prompt.
3. `npm run android:open`, pick the phone in Android Studio's device list,
   press **Run ▶**. (Or Build → Build APK, and copy the APK to the phone.)
4. Open the app → **Settings** → enter the website URL and the automation API
   key (WordPress → Tweller Bookings → Settings → Folder Watcher → API Key).

## Field workflow

1. **Before leaving Wi-Fi**: open the app once, so the phone has the client list.
2. At the shoot's end: put the camera's card in the drive, join the drive's Wi-Fi
   and open **Drive**. Tap **Back up** if you want a copy on the drive. Then **View
   photos**, tap **Select** beside the day, and **Send for culling**. Check the client for each shoot, then **Add to
   Uploads**. (Or open the client → **Upload for Culling** to pick from the phone.)
3. With mobile data on, tap **Upload now on mobile data**; it shows the exact MB
   first. Without it, the photos wait on the phone and go by themselves the next
   time the app is open on Wi-Fi with internet. When they are up, tap
   **Notify client** — they get the "choose your photos" email while you pack up.
4. After editing in Lightroom Mobile: export full-quality JPEGs → open the
   client → **Deliver to Gallery** → pick the exports → upload → **Mark
   delivered** sends the gallery email.

Server requirements: Tweller Bookings WP **3.13.0+** (adds the mobile
management endpoints: `/automation/overview`, `/automation/session/{code}`,
`/automation/session/{code}/update`). Backdrops, albums and "date to be decided"
need **3.83.0+**. Rescheduling and cancelling need
**3.78.0+** (`/automation/session/{code}/cancel`, date/time on `/update`).

## Getting an APK without Android Studio (cloud / any Linux box)

```bash
scripts/build-apk.sh
```

Every build is signed with the committed key in `mobile/signing/`, so an APK
installs as an update over any earlier one (an app signed by a different key,
e.g. Android Studio's debug key, must be uninstalled once first).

Installs JDK 17 + the Android SDK if missing (needs `dl.google.com`), syncs,
builds a sideloadable debug-signed APK to `dist/tweller-bookings-<version>.apk`
and prints its versionName/versionCode. `scripts/patch-android.js` stamps
`versionName` from `package.json` and a strictly increasing `versionCode`
(minutes since 2024-01-01; override with `VERSION_CODE=n`) on every
`android:init`/`android:sync`, so the phone shows the real version and updates
install over the old build. Bump `mobile/package.json` to release a new version.
