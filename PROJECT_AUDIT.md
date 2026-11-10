# PROJECT_AUDIT — Auto Poster + Journey To

Audit only. No code changed, nothing committed or pushed, no `.env` read (none exists in either clone), no network calls to WordPress or any platform.
Repos inspected (cloned at `/home/user/`): `twellerstudios/AutoPoster` (branch `claude/new-session-ozqh2w`, == `main`) and `twellerstudios/JourneyTo` (same).

**Limits of this audit**
- I only had the Git clones. I did **not** have access to your real export folder, real `.publish.json`/article files, the live WordPress site, the Lightsail host, or the S3 bucket. Section C of the brief (actual content files) is therefore answered from the repos plus the Journey To article skill, not from real export output. See Questions.
- Nothing was executed (no `npm install`, no builds).

---

## 1. Executive summary

**Auto Poster today is not a video publisher at all.** It is a ~1,000-line Node/Express + React app that asks Claude (Anthropic API) to write a blog post for a topic, fetches a Pexels stock photo, and posts it to WordPress via the REST API with an Application Password. It has no video handling, no folder watching, no upload, no database, no queue, no authentication, no approval step, and no social-platform integrations (Facebook/Instagram/YouTube/TikTok appear only as unchecked README roadmap items). Its default behaviour is to **publish immediately** (`publish = true`).

**Journey To is a separate, working product — an Android "poster" app for letsjourneyto.com**, not a server. The actively maintained `mobile/` (Capacitor, plain JS, v1.0.0) talks straight to WordPress `wp/v2` using an Application Password; `android-app/` is an older Kotlin/Compose version kept "for reference"; `wordpress-plugin/autoposter-companion` is a small PHP plugin (social links + `GET /autoposter/v1/site-info`). It already has the pieces the new workflow needs on the WordPress side: **article JSON import schema, Markdown→Gutenberg block composer, YouTube/TikTok embed handling, category/tag resolve-or-create, media upload, draft/publish/pending/future statuses.** It has no backend and no database.

**Working today**
- Auto Poster: WP connection test, multi-business config via `BUSINESS_N_*` env vars, WP post + tag/category + featured-image publish, SEO meta fields (Yoast/Rank Math), basic rate limiting, a clean React form.
- Journey To: the whole editor/publisher flow above, release pipeline (signed APK via GitHub Actions + in-app update check), companion plugin.

**Biggest gaps vs. the desired workflow** (all of it is new): video intake (watcher + upload), package/sidecar matching and validation, SHA-256 duplicate detection, persistence (DB), review/approval UI with video player, per-destination approval enforced in the backend, durable job queue with idempotency, Facebook/Instagram/YouTube clients and OAuth, encrypted token storage, audit log, auth.

**Recommended direction**
1. **Keep the Auto Poster repo and its stack** (Node 18+/Express/React/axios) — it is small enough that "building on it" mostly means adding modules; but treat its current Claude-writes-the-post path as a *legacy/optional* feature, not the core, and do not make it a required stage.
2. **Add SQLite** (local file, via `better-sqlite3`) as the one new piece of infrastructure — fits local-first Windows, needs no service, and a SQLite-backed job table avoids Redis entirely.
3. **Do not merge the repos.** Auto Poster should publish articles to WordPress **directly via the WP REST API**, reusing Journey To's *logic* (block composer, import schema) by porting/sharing it, not by calling the mobile app (it has no API to call). The Journey To article JSON is already the de-facto article format.
4. First fix a handful of safety issues in Auto Poster (immediate-publish default, open CORS, no auth) before any video work.

---

## 2. Repository and technology inventory

### 2.1 AutoPoster (`twellerstudios/AutoPoster`)

| Item | Detail |
|---|---|
| Size / history | 33 tracked files, 8 commits (v1 → "/autoposter" Claude Code skill → session hook). No tests, no CI, no Docker. |
| Backend | Node ≥18, Express 4, `axios`, `cors`, `express-rate-limit`, `dotenv`, `@anthropic-ai/sdk ^0.39`. Declared but **unused**: `multer`, `node-fetch`, `uuid`. |
| Frontend | Create React App (`react-scripts 5.0.1`, React 18); plain CSS; dev proxy to `:3001` (`frontend/package.json`). Single screen (`PostGenerator.js`), `PostResult`, `Toast`, `Header`. |
| DB | **None.** State = env vars + in-memory request lifecycle. |
| Entry points | `backend/src/index.js`, `backend/src/config.js`, `backend/src/routes/{businesses,posts}.js`, `backend/src/services/{claudeService,imageService,wordpressService}.js`, `frontend/src/App.js`, `frontend/src/services/api.js`. |
| Run | `npm run install:all`, `npm run dev` (concurrently). A prior commit removed inline env vars from scripts "Windows incompatible", so Windows dev was clearly attempted; not verified here. |
| Other | `.claude/skills/autoposter.md` (a Claude Code slash command that reads `backend/.env` with an absolute `/home/user/...` path and publishes via `curl`); `.claude/hooks/session-start.sh` (installs deps in web sessions). |
| Model | `claude-opus-4-6` hard-coded in `claudeService.js`. |

### 2.2 JourneyTo (`twellerstudios/JourneyTo`)

| Item | Detail |
|---|---|
| Size / history | 80 tracked files, 10 commits. |
| `mobile/` (active) | Capacitor 6 (`@capacitor/android|browser|core|preferences`), vanilla JS in `www/` (`js/app.js` 1,159 lines, `js/api.js` 604, `css/app.css`). `android/` is generated and gitignored. Scripts: `patch-android.js`, `set-version.js`. |
| `android-app/` (legacy) | Kotlin + Jetpack Compose, Retrofit-style `WordPressApi.kt`, `EncryptedSharedPreferences` credential store. |
| `wordpress-plugin/autoposter-companion` v1.2.0 | PHP: Settings page for social URLs (sanitised with `esc_url_raw`), public `GET /wp-json/autoposter/v1/site-info`, "Follow us" row + responsive-embed CSS. |
| CI/deploy | `.github/workflows/android-release.yml`: on `v*` tag → build, sign (secrets `ANDROID_KEYSTORE_*`), attach APK to GitHub Release. App self-checks `twellerstudios/JourneyTo` releases (requires a public repo, or switch to hosted JSON — `js/version.js`). |
| DB / backend | **None.** Source of truth is WordPress itself. |
| Auth | WP Application Password (Basic auth) typed in by the user; no app-level users/roles. |

---

## 3. Existing feature inventory

| Feature / component | Repo | Current state | Class. | Evidence | Recommendation |
|---|---|---|---|---|---|
| Express API skeleton, rate limiter, error handler | AutoPoster | Works | KEEP / IMPROVE | `backend/src/index.js` | Keep; restrict CORS, add auth, raise body/limit handling, request IDs. |
| Multi-business config (`BUSINESS_N_*`) | AutoPoster | Works, WP-only, env-only | IMPROVE | `config.js` | Becomes "workspace" seed; move to DB-backed workspaces + destinations, keep env as bootstrap. Startup `validate()` currently *exits* without Anthropic key and WP creds — must be relaxed. |
| WP connection test | AutoPoster | Works (untested live) | KEEP | `routes/businesses.js`, `wordpressService.testConnection` | Keep. |
| WP post publish (tags, categories, featured image, SEO meta) | AutoPoster | Works; publishes `status:'publish'` unconditionally; swallows tag/category errors; falls back to cat ID 1 | IMPROVE | `wordpressService.js` | Add `draft`/`future` status, idempotency (look up by slug/meta before create), surface partial failures. |
| WP media upload | AutoPoster | Images only, hard-coded `image/jpeg` | IMPROVE | `uploadImage` | Detect real MIME. No video upload (and not needed). |
| Claude blog generation | AutoPoster | Works; no input validation | KEEP as optional, de-emphasise | `claudeService.js` | Must not be on the video path (brief forbids a required AI stage). Leave or hide behind a feature flag. |
| Pexels image fetch | AutoPoster | Works, optional | KEEP (optional) | `imageService.js` | Same — legacy/optional. |
| React UI shell, toast, header | AutoPoster | Works; single form | IMPROVE | `frontend/src/*` | Reuse styling/components; add routes (Inbox, Package, Review, History). |
| Auth / users / sessions | AutoPoster | **Absent** | NEW DEVELOPMENT | — | Local-only single-user login at minimum. |
| Database | AutoPoster | **Absent** | NEW DEVELOPMENT | — | SQLite. |
| Folder watcher / file discovery | AutoPoster | **Absent** | NEW DEVELOPMENT | — | `chokidar` (or polling) + size-stable check. |
| Manual video upload | AutoPoster | **Absent** (`multer` installed, unused) | NEW DEVELOPMENT | `backend/package.json` | Stream to disk; reference-in-place preferred over copy for 15 TB archive. |
| Video probe / thumbnail / SHA-256 / duplicate detection | AutoPoster | **Absent** | NEW DEVELOPMENT | — | `ffprobe`/`ffmpeg` (external binary — needs your OK), Node `crypto`. |
| Sidecar association + package validation | AutoPoster | **Absent** | NEW DEVELOPMENT | — | See §4/§8. |
| Review UI, player, per-platform editor | AutoPoster | **Absent** | NEW DEVELOPMENT | — | |
| Approval workflow (per-destination, backend-enforced) | AutoPoster | **Absent** — `/posts/generate` publishes by default | NEW DEVELOPMENT (+ REPAIR the default) | `routes/posts.js` L20 `publish = true` | |
| Job queue / retries / restart recovery / idempotency | AutoPoster | **Absent** | NEW DEVELOPMENT | — | SQLite job table + worker loop. |
| Facebook Pages / Instagram / YouTube / TikTok | AutoPoster | **Absent** | NEW DEVELOPMENT | README roadmap only | |
| Credential storage | AutoPoster | Plaintext `.env` (gitignored) | REPLACE for tokens | `config.js`, `.gitignore` | `.env` OK for bootstrap; OAuth tokens need encrypted-at-rest DB storage. |
| Audit log | AutoPoster | Console `console.log` only | NEW DEVELOPMENT | — | |
| `/autoposter` Claude Code skill | AutoPoster | Works as a separate path; hard-coded `/home/user` path | KEEP (low priority) | `.claude/skills/autoposter.md` | Leave. Note it bypasses the backend entirely. |
| Compose WP post from article + media (Markdown→blocks) | JourneyTo | Works | KEEP — **reuse** | `mobile/www/js/api.js` `composeContent`, `splitParagraphs`, block builders | Port to Node module (it's DOM-free for composition; `parseExistingContent` uses `DOMParser`). |
| Article JSON import schema | JourneyTo | Works, documented, validated | KEEP — **adopt as article format** | `parseImportedPost`, `mobile/README.md` | Auto Poster should accept the same schema. |
| YouTube/TikTok embed handling, TikTok short-link resolve | JourneyTo | Works | KEEP | `videoBlock`, `detectPlatform` | Reuse the YouTube embed block for "embed published video in article". |
| WP REST client (posts, media, tax) | JourneyTo | Works; browser-side fetch | KEEP (reference) | `api.js` | Auto Poster already has a Node equivalent; unify behaviour, don't depend. |
| Credentials on device | JourneyTo/mobile | Capacitor Preferences (**unencrypted** SharedPreferences) | IMPROVE | `app.js` L36-70 | Legacy app used EncryptedSharedPreferences; mobile regressed. |
| Companion plugin / site-info | JourneyTo | Works | KEEP | `wordpress-plugin/…` | Unchanged. |
| APK release + in-app updates | JourneyTo | Works | KEEP | workflow, `version.js` | Leave alone. |
| Native Kotlin app | JourneyTo | Superseded | KEEP (untouched) | `android-app/` | Out of scope; don't delete. |

---

## 4. Current workflow diagrams

### 4.1 Auto Poster — how it receives a video (current)
It doesn't. There is no video input of any kind.

### 4.2 Content storage / association (current)
None. Content exists only in the HTTP response of one request; nothing is persisted.

### 4.3 Publishing (current — blog only)
```
React form ──POST /api/posts/generate {businessId, topic, ...}──▶ Express
   └─ Claude (claude-opus-4-6) writes HTML + <seo_data>
   └─ Pexels search → download → WP /media upload (non-fatal if fails)
   └─ WP /tags, /categories resolve-or-create
   └─ WP POST /posts status=publish   ← immediate, no approval
   └─ response {id,url,editUrl,...}
```
No persistence, no retry, no dedupe: a client timeout then re-submit creates a second live post.

### 4.4 Journey To (current)
```
Operator (phone) ─ pastes article / imports article.json ─▶ app composes Gutenberg blocks
   ├─ uploads photos → WP /wp/v2/media
   ├─ embeds YouTube/TikTok via iframe blocks
   └─ POST WP /wp/v2/posts (draft | publish | pending | future)   [Application Password, direct]
```
Existing article-JSON (produced outside by Claude "journey-to-article" skill) is the handoff format:
`{title, status, body(Markdown-lite), images[{url,altText}], videos[{url,isShort}], categories[], tags[]}`.
Other generators (`journey-to-shorts`, `journey-to-longform` skills) produce a PDF script and **captions delivered in chat**, i.e. not machine-readable files — I could not see any `.publish.json` convention.

### 4.5 PROPOSAL (not existing) — target workflow
```
Editor export ─▶ EXPORTS/<name>.mp4 (+ sidecars, whatever the pipeline actually writes)
   ▼ folder watcher / manual upload
size-stable check → SHA-256 → ffprobe → thumbnail → sidecar match → validate
   ▼ (SQLite) package: ready | incomplete | invalid | duplicate
Review dashboard: player + per-platform editable drafts + workspace + destinations
   ▼ explicit approval PER destination (backend-checked; content-hash bound)
publish_jobs (one per destination, persisted, idempotency key)
   ├─ YouTube (resumable upload) ─▶ video URL ─┐
   ├─ Facebook Page Reel                        ├─▶ results + audit log
   ├─ Instagram Reel (needs public temp URL)    │
   └─ WordPress article (embeds YouTube URL) ◀──┘  (after YouTube succeeds)
```

---

## 5. Integration assessment

**Reuse between apps**
- Journey To → Auto Poster: article JSON schema; Markdown→block composer; YouTube/TikTok embed markup; category/tag-by-name resolution; the "short first, long-form under a Watch heading" layout convention.
- Auto Poster → Journey To: nothing needed. The mobile app is a manual WP editor; it has no API.

**Direct API integration between the two?** No. Journey To exposes no service. Recommended: **Auto Poster talks to WordPress REST directly** (already implemented in `wordpressService.js`). Share logic by copying/porting the composer into a small Node module (or later extracting to a tiny shared package) — the least risky route. Keep repos separate.

**WordPress**: Application Password + REST is sufficient and already in place. Defaults: create as `draft`/`pending` until approved, then `publish`/`future`. Embed the published YouTube URL (publish YouTube first, then WP). Native video upload stays optional. Need a WP-side idempotency marker (e.g., post meta `autoposter_package_id`) — REST allows registering meta; the companion plugin is a natural place if needed (one small PHP change, with your approval). `letsjourneyto.com` on Lightsail was not inspected: unknown whether Application Passwords are enabled, whether a security plugin blocks REST, or upload limits.

**YouTube (Data API v3)**: Google Cloud project, OAuth consent screen, `youtube.upload` scope, resumable upload. Caveat: **unverified API projects have uploads locked to private** and a small daily quota (~6 uploads/day at default 10,000 units, ~1,600/upload) until an audit passes — plan for this.

**Facebook Pages**: Meta app, Page access token via Facebook Login; Reels publishing via Graph API (`/{page-id}/video_reels`, resumable upload from a local file — no public URL needed). Needs `pages_manage_posts`, `pages_read_engagement`, etc.; Standard access works for your own assets in dev mode, **App Review/Business Verification** for others (client accounts).

**Instagram Reels**: Instagram Graph API (professional account linked to a Page). Container creation takes a **public `video_url`** (resumable upload exists for some flows but support varies — verify at implementation). This is the one place a temporary public URL is needed: stage to `s3://tweller-video-projects-2026/<dedicated-prefix>/` with presigned URL + lifecycle expiry (1 day). Not configured/verified — I did not touch the bucket. Alternative: Cloudflare/ngrok tunnel to the local file; weaker (PC must stay up, exposes a local path).

**OAuth callbacks**: Meta and Google require HTTPS redirect URIs (Google allows `http://localhost` for desktop/loopback; Meta needs HTTPS, localhost allowed only in dev mode). Use a Cloudflare Tunnel/ngrok only during account connect.

**TikTok**: defer (audit-gated Content Posting API; unaudited clients post private-only).

**Credentials/permissions needed (summary)**: Google Cloud OAuth client; Meta developer app + Page/IG linking; AWS IAM user/role limited to the staging prefix; WP Application Password per site (already used); ffmpeg/ffprobe binary on the Windows machine.

---

## 6. Data and database assessment

**Existing:** no tables/migrations/ORM in either repo. "Data model" = env-var businesses (`id, name, wordpress{url,username,appPassword}`) in AutoPoster, and WordPress itself for Journey To.

**Gaps → candidate entities** (SQLite; reuse the env "business" concept as the seed for `workspaces`):

| Entity | Needed? | Notes |
|---|---|---|
| users | Yes, minimal | Single local admin initially. |
| workspaces/brands | Yes | Seeded from `BUSINESS_N_*`; Tweller Studios, Journey To, clients. |
| destinations (social accounts + WP sites) | Yes | One table, `platform` column; workspace FK; encrypted token blob, expiry, scopes, status. WP site = destination of type `wordpress`. |
| packages (videos) | Yes | path, original path, size, mtime, SHA-256, stable package id, probe JSON, status. |
| package_assets | Yes | video, thumbnail, sidecars; role, path, hash. |
| content_drafts | Yes | per package × destination: fields JSON, `source` (imported vs edited), content hash. |
| approvals | Yes | per destination, stores approved content/media/settings hash; invalidated on change. Could be columns on draft rows rather than a table. |
| publish_jobs | Yes | state machine, attempts, idempotency key, next_run, lock/lease, `ambiguous` state. |
| publications | Yes | external ID, URL, API response excerpt, timestamps. |
| audit_log | Yes | append-only; no secrets. |

Not duplicating anything — nothing exists to duplicate.

---

## 7. Security and reliability assessment

### Critical
1. **Immediate, unapproved publishing is the default.** `POST /api/posts/generate` has `publish = true`; frontend uses it. Impact: any request goes live on letsjourneyto.com / twellerstudios.com. Fix: default to draft; removal of this path once approval workflow exists.
2. **No authentication on any API route + wide-open CORS.** `cors({origin: (o,cb)=>cb(null,true), credentials:true})` and no auth middleware (`index.js`). Impact: anyone who can reach the port (LAN, or a future tunnel) can publish to WP with stored credentials and burn Anthropic credits; any website the user visits can drive the local API from the browser (CSRF-style localhost attack). Fix: bind to 127.0.0.1, restrict origin, require a session/token before the app ever gets a tunnel.

### High
3. **No idempotency/duplicate protection**; no persistence. Timeout/retry = duplicate live post. `publishPost` never looks up existing slug/meta.
4. **Tokens in plaintext `.env`** and the `/autoposter` skill reads them and passes them in `curl` command lines (visible in process list/session logs). Fine for bootstrap, unacceptable for OAuth refresh tokens.
5. **Raw upstream error bodies returned to client** — `res.status(502).json({detail: err.response.data})` and `/businesses/:id/test`. Can leak internal WP responses; Axios errors might include request config (auth header) if serialised elsewhere. Return sanitised errors.
6. **Startup hard-fails** without `ANTHROPIC_API_KEY` and WP creds (`validate()`): a video publisher shouldn't require them.

### Medium
7. Unused `multer` etc. — when upload is added, enforce size/type/limits, no user-supplied paths; folder-watch API must restrict to configured roots (path traversal). Not yet exploitable (no such code).
8. Rate limit is global per IP, 20/min — not per-resource; no job concurrency control.
9. Partial failure hidden: tag/category/image failures swallowed (`catch {}`); post succeeds with wrong categories ("Uncategorized" fallback) and UI cannot tell.
10. Journey To `mobile/` stores the Application Password in unencrypted Preferences/localStorage (legacy app used EncryptedSharedPreferences). Per-app risk (rooted/backed-up device).
11. Journey To in-app update feed depends on repo being **public**; no APK signature pinning beyond Android's own (acceptable).
12. `express.json({limit:'10mb'})` and no input length validation on `topic`/`keywords` — cost abuse once exposed.
13. No tests, CI, or lint for AutoPoster.

### Low
14. Hard-coded model id `claude-opus-4-6`; unmaintained deps (`node-fetch@2`, CRA is deprecated).
15. Skill file hard-codes `/home/user/AutoPoster/backend/.env`.
16. `uploadImage` always labels files `image/jpeg`; photographer credit HTML appended with unescaped `photographer` string (minor stored-XSS-in-WP risk from Pexels data).
17. Logging is `console.log` of topics/titles; no secrets observed in logs, but no structure/rotation.

Secrets in source control: **none found** (`.env.example` placeholders only; `.gitignore` excludes `backend/.env`; history shows no `.env`). A `run_secret_scanning` pass was not run (would send content to an external service).

---

## 8. Recommended implementation plan (staged, existing code preserved)

**Stage 0 — Stabilise AutoPoster (small, 1–2 sessions).** Reuse: everything. Change: `routes/posts.js` (default `publish=false` / WP `draft`), `index.js` (bind 127.0.0.1, CORS allowlist, simple local auth token), `routes/*` (sanitise errors), `config.js` (make Anthropic key optional; env creds stay bootstrap), add tests for `parseGeneratedContent`/wp payload. Risks: low. Accept: nothing can publish without explicit flag; server rejects cross-origin and unauthenticated calls.

**Stage 1 — Persistence foundation.** New: SQLite + migration runner, `workspaces`, `destinations`, `audit_log`; seed workspaces from `BUSINESS_N_*`. Credential encryption (AES-GCM with key from Windows DPAPI/env or user-supplied passphrase — decision needed). Accept: restart keeps state; no secret returned by any endpoint.

**Stage 2 — Package importer.** After seeing a *real* export folder. New `services/importer`, `packages`, `package_assets`; SHA-256, size-stable wait, ffprobe, thumbnail, sidecar matching rules, validation report, duplicate detection, reference-in-place (never move/modify originals; open read-only). Needs ffmpeg binary. Accept: partial copy not imported; same file twice = one package; invalid shows reasons.

**Stage 3 — Folder watcher + manual import + rescan.** `chokidar` with polling fallback (network drives), startup reconcile scan to recover after restart; upload endpoint (stream, size cap, extension/MIME sniff, server-chosen filename). Accept: restart mid-copy recovers; no path accepted from client outside configured roots.

**Stage 4 — Package inspector API/UI.** Pure view of validation results. Reuse React shell/CSS.

**Stage 5 — Review dashboard + editor.** Inbox, player (serve with range requests from allow-listed paths only), platform tabs, workspace/destination selection, edit drafts. Reuse existing components/styles; replace single-form `App.js` with routes.

**Stage 6 — Destination-specific approval.** Backend-enforced; approval row binds a hash of (content + media hash + destination settings); any change invalidates; publish job creation refuses without valid approval. Accept: API tests proving YouTube approval does not enable Instagram.

**Stage 7 — Publishing queue + history.** Persisted `publish_jobs`, lease-based worker, per-destination isolation, idempotency key, `ambiguous`/"needs verification" state on timeouts (verify via platform API before any retry), exponential backoff, history/error UI. Reuse `wordpressService` as first adapter (extend: draft/future, meta marker, lookup-before-create).

**Stage 8 — Platform adapters (one at a time, each behind approval).** Order suggestion: YouTube → Facebook Reels → Instagram Reels (with S3 staging). Needs OAuth apps, tokens, tunnel for connect only. Accept: sandbox/private test uploads succeed; token refresh works; failure of one doesn't block others.

**Stage 9 — WordPress article for Journey To.** Port composer + article-JSON schema from `mobile/www/js/api.js`; embed YouTube URL after YouTube success; create as draft→approve→publish. Reuse Journey To logic; no change to the mobile app.

**Stage 10 — TikTok** (later).
**Stage 11 — Hardening.** Restart/duplicate/timeout tests, dependency audit, backups of SQLite, Windows packaging (service or tray launcher), scheduled publishing and configurable automation last.

---

## 9. Questions and decisions requiring your approval

1. **Real export samples.** Can you provide (or point me at) one real export folder with the video and every companion file (redact private text if needed)? The importer design must follow what your pipeline *actually* emits; this audit could only see the article-JSON schema and the skills' chat/PDF output.
2. **Are there existing `.publish.json`-style files, or are captions only in chat/PDF today?** If only chat, the smallest change is making the existing skills also write one JSON sidecar next to the MP4.
3. **SQLite as the one new dependency (and `better-sqlite3`, native build on Windows)** — OK? (Alternative: no native deps with `node:sqlite` on Node 22+.)
4. **ffmpeg/ffprobe** installed on the Windows machine — OK to require?
5. **Reference-in-place vs copy** of videos into a managed library (recommend reference-in-place given 15 TB).
6. **Token encryption key custody** (Windows DPAPI vs passphrase vs env var).
7. **Instagram media hosting**: confirm S3 staging prefix + lifecycle (e.g., 1 day) is acceptable, and who creates the scoped IAM credentials.
8. **Is `AutoPoster` the right name/repo to keep**, given the Journey To mobile app is also internally called "AutoPoster" (package ids, plugin name, REST namespace `autoposter/v1`)? Naming collision risk only.
9. **Keep the Claude blog-writing feature** (optional, off by default) or remove it later?
10. Which accounts/workspaces exist today (Tweller Studios, Journey To, clients) and which platform approvals (Meta app, Google Cloud project) already exist?

---

## 10. Safe next steps

Smallest valuable task after approval: **Stage 0**, a single small commit on `claude/new-session-ozqh2w` in AutoPoster:
- default `publish` to `false` / WP `draft`;
- restrict CORS and bind to localhost;
- stop returning raw upstream error bodies;
- make `ANTHROPIC_API_KEY` optional at startup;
- add a minimal Jest test or two.

In parallel (no code): answer Questions 1–2 by supplying one real export folder so Stage 2 can be designed against reality.

---

## Notes on this report
- Only file created: `/home/user/AutoPoster/PROJECT_AUDIT.md` (untracked, uncommitted). Placed in the AutoPoster clone because that is the working directory you can open; copy it to a shared parent folder if preferred.
- Platform API constraints in §5 (quotas, review requirements, Instagram URL requirement) come from my general knowledge of those APIs and **should be re-verified against current official docs before implementation**.

---

## 11. Addendum — direction change: build into the Journey To app via Postiz

**Decision (owner):** instead of extending the AutoPoster web app into a video publisher, publishing to YouTube, Facebook and Instagram is built **into the Journey To mobile app**, using **Postiz** (its Public API) for the platform connections.

**What was built** (JourneyTo repo, branch `claude/new-session-ozqh2w`, commit "Add Share tab…"):
- `mobile/www/js/postiz.js` — Postiz client: `GET /integrations`, `POST /upload`, `POST /upload-from-url`, `POST /posts`. Auth is `Authorization: <api key>` (no Bearer). Cloud base `https://api.postiz.com/public/v1`; self-hosted uses the user's `/public/v1` URL.
- `mobile/www/js/share.js` — "Share" tab: Postiz connection, video (file or https URL), destinations (YouTube/Facebook/Instagram only), caption, YouTube title/tags/visibility, and a mode of draft / schedule / now.
- Existing files touched minimally: `index.html` (tab + scripts), `js/app.js` (one router line), `mobile/README.md` (new section).

**Safety defaults:** draft by default; YouTube defaults to private; confirmation before schedule/now; local duplicate log; "outcome unknown" state after an ambiguous network failure so a blind retry is discouraged.

**Effect on this audit:** Postiz now provides the platform OAuth, token storage and multi-channel publishing that Stages 6–8 planned to build. The following stay **out of scope** unless later requested: folder watcher, SQLite, package importer/validator, backend-enforced per-destination approval, S3 staging for Instagram, and the Auto Poster hardening in Stage 0. The Critical/High findings in section 7 still apply to the existing AutoPoster web app (default immediate publish, no auth, open CORS) and remain unfixed.

**Open items / caveats:**
1. `type: "draft"` is not on Postiz's public API intro page (only `schedule` and `now`); verify against the Postiz version in use.
2. Postiz must permit cross-origin requests from the app; otherwise calls fail as connection errors.
3. The Postiz API key is stored unencrypted in device Preferences (same as the WordPress login).
4. Large videos are uploaded from the phone in one multipart request.
5. Facebook/Instagram settings (`__type`, Instagram `post_type: "post"`) are unverified against a live account; Reels behaviour needs a real test.
6. Not tested against a live Postiz instance; no APK built.
7. Postiz Cloud vs self-hosted is not yet confirmed. Cloud API limit is 100 create-post requests/hour.

Sources: Postiz Public API docs (https://docs.postiz.com/public-api/introduction).
