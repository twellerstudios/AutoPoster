<?php
/** Photo Storage — galleries and culling photos in a storage bucket instead of on the server's disk. */
if ( ! defined( 'ABSPATH' ) ) exit;

$S        = 'TwellerFlow2_Storage';
$settings = $S::settings();
$counts   = $S::counts();
$status   = (array) get_option( $S::OPT_STATUS, array() );
$free     = class_exists( 'TwellerFlow2_Storage_Guard' ) ? TwellerFlow2_Storage_Guard::free_bytes() : null;
$human    = function ( $b ) { return class_exists( 'TwellerFlow2_Storage_Guard' ) ? TwellerFlow2_Storage_Guard::human( $b ) : size_format( $b ); };
$test     = ! empty( $_GET['tested'] ) ? get_transient( 'tf2_storage_test_' . get_current_user_id() ) : false;
$total    = $counts['local'] + $counts['s3'];
$pct      = $total ? (int) floor( 100 * $counts['s3'] / $total ) : 0;
$curl     = function_exists( 'curl_init' );
$from_cfg = defined( 'TWELLER_STORAGE_SECRET' ) && TWELLER_STORAGE_SECRET;
$secret_saved = $settings['secret'] !== '';
$paused       = $S::paused();
$last_run     = (int) ( $status['last_run'] ?? 0 );
?>
<div class="wrap tf2-wrap">
    <div class="tf2-page-header"><h1>Photo Storage</h1></div>

    <?php if ( ! empty( $_GET['saved'] ) ) : ?><div class="tf2-alert tf2-alert--success">Storage settings saved.</div><?php endif; ?>
    <?php if ( ! $curl ) : ?><div class="tf2-alert tf2-alert--error">PHP cURL is not available on this server, so photos can't be sent to a bucket. Ask your host to enable the PHP cURL extension.</div><?php endif; ?>

    <?php if ( is_array( $test ) ) : ?>
        <div class="tf2-card tf2-mb-6">
            <h2 style="margin:0 0 8px;">Connection test</h2>
            <ul class="tf2-st-steps">
                <?php foreach ( $test as $step ) : ?>
                    <li class="<?php echo $step[0] ? 'is-ok' : 'is-bad'; ?>"><?php echo $step[0] ? '&#10003;' : '&#10007;'; ?> <?php echo esc_html( $step[1] ); ?></li>
                <?php endforeach; ?>
            </ul>
            <?php $all_ok = ! in_array( false, array_map( function ( $s ) { return (bool) $s[0]; }, $test ), true ); ?>
            <p class="tf2-muted" style="margin:8px 0 0;"><?php echo $all_ok
                ? ( $settings['enabled'] ? 'All good — new gallery and culling uploads now go to the bucket.' : 'All good. Tick "Send new gallery and culling uploads to the bucket" and save to start using it.' )
                : 'Fix the item marked ✗ and test again. Nothing has been moved.'; ?></p>
        </div>
    <?php endif; ?>

    <!-- ══════════ STATUS ══════════ -->
    <div class="tf2-card tf2-mb-6">
        <h2 style="margin:0 0 10px;">Where your photos are</h2>
        <div class="tf2-st-stats">
            <div><div class="tf2-st-num" id="tf2-st-s3"><?php echo (int) $counts['s3']; ?></div><div class="tf2-muted">in the bucket<?php echo $counts['s3_bytes'] ? ' (' . esc_html( $human( $counts['s3_bytes'] ) ) . ')' : ''; ?></div></div>
            <div><div class="tf2-st-num" id="tf2-st-local"><?php echo (int) $counts['local']; ?></div><div class="tf2-muted">still on the server</div></div>
            <div><div class="tf2-st-num" id="tf2-st-free"><?php echo $free !== null ? esc_html( $human( $free ) ) : '—'; ?></div><div class="tf2-muted">free on the server</div></div>
        </div>
        <div class="tf2-st-bar" aria-hidden="true"><span id="tf2-st-fill" style="width:<?php echo (int) $pct; ?>%"></span></div>

        <p class="tf2-muted" style="margin:10px 0 0;">Culling photos: <strong id="tf2-st-c-s3"><?php echo (int) $counts['culling']['s3']; ?></strong> in the bucket, <strong id="tf2-st-c-local"><?php echo (int) $counts['culling']['local']; ?></strong> still on the server. The rest are gallery photos.</p>
        <?php if ( $counts['raws']['count'] ) : ?><p class="tf2-muted" style="margin:6px 0 0;">RAW files: <strong><?php echo (int) $counts['raws']['count']; ?></strong> in the bucket (<?php echo esc_html( $human( $counts['raws']['bytes'] ) ); ?>). They are never kept on the server.</p><?php endif; ?>

        <?php if ( $counts['missing'] ) : ?>
            <p class="tf2-muted" style="margin:8px 0 0;"><?php echo (int) $counts['missing']; ?> photo(s) were already missing from the server, so there was nothing to move.</p>
        <?php endif; ?>
        <?php if ( ! empty( $status['last_error'] ) ) : ?>
            <p class="tf2-st-err" id="tf2-st-lasterr">Last problem: <?php echo esc_html( $status['last_error'] ); ?></p>
        <?php endif; ?>

        <?php if ( $S::active() && ( $counts['local'] || $counts['stuck'] || $paused ) ) : ?>
            <div class="tf2-st-state" id="tf2-st-state">
                <span class="tf2-st-dot" aria-hidden="true"></span>
                <span><strong id="tf2-st-state-title"></strong> <span class="tf2-muted" id="tf2-st-state-sub"></span></span>
            </div>
            <div class="tf2-st-actions">
                <button type="button" class="tf2-btn tf2-btn--primary" id="tf2-st-move">Move photos to the bucket now</button>
                <button type="button" class="tf2-btn tf2-btn--primary" id="tf2-st-resume" hidden>&#9654;&nbsp; Resume moving</button>
                <button type="button" class="tf2-btn tf2-btn--secondary" id="tf2-st-pause" hidden>&#10074;&#10074;&nbsp; Pause moving</button>
                <?php if ( $counts['stuck'] ) : ?><button type="button" class="tf2-btn tf2-btn--secondary" id="tf2-st-retry">Try the <?php echo (int) $counts['stuck']; ?> stuck photo(s) again</button><?php endif; ?>
            </div>
            <p class="tf2-muted" id="tf2-st-msg" style="margin:8px 0 0;"></p>
            <p class="tf2-muted" style="margin:8px 0 0;">Each photo is checked in the bucket before the server copy is deleted, so pausing, closing this page or updating the plugin never loses a photo. Galleries and photo selection keep working the whole time, and new uploads always go straight to the bucket.</p>
        <?php elseif ( $S::active() ) : ?>
            <p class="tf2-muted" style="margin:10px 0 0;">Every gallery and culling photo is in the bucket. New uploads go straight there.</p>
        <?php endif; ?>
    </div>

    <!-- ══════════ SETTINGS ══════════ -->
    <div class="tf2-card tf2-mb-6">
        <h2 style="margin:0 0 6px;">Bucket</h2>
        <p class="tf2-description" style="margin:0 0 14px;">Your website, gallery pages, passwords and downloads stay exactly as they are — only the photo files move. The setup guide is below.</p>
        <form method="post">
            <?php wp_nonce_field( 'tf2_storage' ); ?>
            <div class="tf2-row tf2-row--3">
                <div class="tf2-field"><label class="tf2-field__label" for="tf2-st-provider">Storage service</label>
                    <select name="provider" id="tf2-st-provider">
                        <?php foreach ( $S::providers() as $k => $label ) : ?>
                            <option value="<?php echo esc_attr( $k ); ?>" <?php selected( $settings['provider'], $k ); ?>><?php echo esc_html( $label ); ?></option>
                        <?php endforeach; ?>
                    </select></div>
                <div class="tf2-field tf2-st-ep"><label class="tf2-field__label" for="tf2-st-endpoint">Endpoint</label>
                    <input type="text" name="endpoint" id="tf2-st-endpoint" value="<?php echo esc_attr( preg_replace( '#^https://#', '', $settings['endpoint'] ) ); ?>" placeholder="s3.us-east-005.backblazeb2.com">
                    <span class="tf2-muted tf2-st-hint" data-for="b2">On the bucket's card in Backblaze.</span>
                    <span class="tf2-muted tf2-st-hint" data-for="r2">https://&lt;account id&gt;.r2.cloudflarestorage.com</span>
                    <span class="tf2-muted tf2-st-hint" data-for="wasabi">e.g. s3.us-east-1.wasabisys.com</span></div>
                <div class="tf2-field"><label class="tf2-field__label" for="tf2-st-region">Region</label>
                    <input type="text" name="region" id="tf2-st-region" value="<?php echo esc_attr( $settings['region'] ); ?>" placeholder="">
                    <span class="tf2-muted tf2-st-hint" data-for="aws">The bucket's region, e.g. us-east-1.</span>
                    <span class="tf2-muted tf2-st-hint" data-for="b2 r2 wasabi other">Leave blank — it's read from the endpoint.</span></div>
            </div>
            <div class="tf2-row tf2-row--3">
                <div class="tf2-field"><label class="tf2-field__label" for="tf2-st-bucket">Bucket name</label>
                    <input type="text" name="bucket" id="tf2-st-bucket" value="<?php echo esc_attr( $settings['bucket'] ); ?>" placeholder="tweller-galleries" autocomplete="off"></div>
                <div class="tf2-field"><label class="tf2-field__label" for="tf2-st-keyid"><span class="tf2-st-lbl" data-for="b2">keyID</span><span class="tf2-st-lbl" data-for="aws r2 wasabi other">Access key ID</span></label>
                    <input type="text" name="key_id" id="tf2-st-keyid" value="<?php echo esc_attr( $settings['key_id'] ); ?>" autocomplete="off" <?php disabled( defined( 'TWELLER_STORAGE_KEY_ID' ) && TWELLER_STORAGE_KEY_ID ); ?>></div>
                <div class="tf2-field"><label class="tf2-field__label" for="tf2-st-secret"><span class="tf2-st-lbl" data-for="b2">applicationKey</span><span class="tf2-st-lbl" data-for="aws r2 wasabi other">Secret access key</span></label>
                    <input type="password" name="secret" id="tf2-st-secret" value="" autocomplete="new-password"
                        placeholder="<?php echo esc_attr( $from_cfg ? 'Set in wp-config.php' : ( $secret_saved ? 'Saved — leave blank to keep it' : '' ) ); ?>" <?php disabled( $from_cfg ); ?>></div>
            </div>
            <div class="tf2-field" style="max-width:520px;"><label class="tf2-field__label" for="tf2-st-public">Your own photo address (optional)</label>
                <input type="text" name="public_url" id="tf2-st-public" value="<?php echo esc_attr( $settings['public_url'] ); ?>" placeholder="https://photos.twellerstudios.com">
                <span class="tf2-muted">Leave blank to start: photos load through signed links that work straight away with a private bucket. Fill this in once the address is set up (guide below).</span></div>

            <label style="display:flex; gap:8px; align-items:center; margin:14px 0 8px;"><input type="checkbox" name="enabled" value="1" <?php checked( ! empty( $settings['enabled'] ) ); ?>> <strong>Send new gallery and culling uploads to the bucket</strong></label>
            <label style="display:flex; gap:8px; align-items:center; margin:0 0 16px;"><input type="checkbox" name="auto_move" value="1" <?php checked( ! empty( $settings['auto_move'] ) ); ?>> Move older galleries and culling photos over in the background</label>

            <div style="display:flex; gap:8px; flex-wrap:wrap;">
                <button class="tf2-btn tf2-btn--primary" name="tf2_storage_action" value="save_test">Save &amp; test connection</button>
                <button class="tf2-btn tf2-btn--secondary" name="tf2_storage_action" value="save">Save</button>
            </div>
            <p class="tf2-muted" style="margin:10px 0 0;">Once photos are in the bucket, keep these details filled in — galleries load their photos with them.</p>
        </form>
    </div>

    <!-- ══════════ GUIDE ══════════ -->
    <div class="tf2-card tf2-mb-6 tf2-st-guide">
        <h2 style="margin:0 0 6px;">Setup guide</h2>

        <details <?php echo $settings['provider'] === 'b2' && ! $S::configured() ? 'open' : ''; ?>>
            <summary>Backblaze B2</summary>
            <ol>
                <li><strong>Buckets → Create a Bucket.</strong> Name: e.g. <code>tweller-galleries</code>. Files in bucket: <strong>Private</strong>. Object Lock: <strong>Disable</strong>.</li>
                <li>On the bucket's card, open <strong>Lifecycle Settings</strong> and choose <strong>Keep only the last version of the file</strong>. Otherwise Backblaze keeps, and charges for, photos you delete here.</li>
                <li>Copy the bucket's <strong>Endpoint</strong> (e.g. <code>s3.us-east-005.backblazeb2.com</code>) into <em>Endpoint</em> above.</li>
                <li><strong>Application Keys → Add a New Application Key.</strong> Name <code>tweller-website</code>, access to <strong>that bucket only</strong>, <strong>Read and Write</strong>. Paste the <em>keyID</em> and <em>applicationKey</em> above — the applicationKey is shown only once.</li>
                <li><strong>Billing:</strong> add a card, or uploads stop at the free 10 GB.</li>
                <li>Choose Backblaze B2 above, fill in the bucket name, then <strong>Save &amp; test connection</strong>.</li>
            </ol>
        </details>

        <details <?php echo $settings['provider'] === 'aws' && ! $S::configured() ? 'open' : ''; ?>>
            <summary>Amazon S3</summary>
            <ol>
                <li><strong>S3 → Create bucket.</strong> Name e.g. <code>tweller-galleries</code>, region <strong>us-east-1</strong> (closest to Trinidad). Leave <em>Block all public access</em> <strong>on</strong>.</li>
                <li><strong>IAM → Users → Create user</strong> <code>tweller-website</code> (no console access). Add an inline policy (change the bucket name if yours differs):
                    <pre class="tf2-st-pre">{"Version":"2012-10-17","Statement":[
 {"Effect":"Allow","Action":["s3:PutObject","s3:GetObject","s3:DeleteObject"],"Resource":"arn:aws:s3:::<?php echo esc_html( $settings['bucket'] ?: 'tweller-galleries' ); ?>/*"},
 {"Effect":"Allow","Action":["s3:ListBucket"],"Resource":"arn:aws:s3:::<?php echo esc_html( $settings['bucket'] ?: 'tweller-galleries' ); ?>"}]}</pre></li>
                <li>On that user: <strong>Security credentials → Create access key → "Application running outside AWS"</strong>. Paste the Access key ID and Secret access key above.</li>
                <li>Choose Amazon S3 above, enter the bucket name and region, then <strong>Save &amp; test connection</strong>.</li>
            </ol>
        </details>

        <details>
            <summary>Later: your own address (photos.twellerstudios.com)</summary>
            <p>Optional — signed links already work. With your own address, photos are cached close to your clients.</p>
            <ul>
                <li><strong>Backblaze + Cloudflare:</strong> make the bucket Public (the random gallery folders keep photos unguessable). In Cloudflare: a proxied CNAME <code>photos</code> → the bucket's <code>f00X.backblazeb2.com</code> host; a URL Rewrite rule for that hostname to <code>concat("/file/&lt;bucket&gt;", http.request.uri.path)</code>; a Configuration Rule setting SSL to Full (strict) for that hostname only; a Cache Rule. Then enter <code>https://photos.twellerstudios.com</code> above and test.</li>
                <li><strong>Amazon S3:</strong> a CloudFront distribution in front of the bucket (Origin Access Control, so the bucket stays private) with <code>photos.twellerstudios.com</code> as an alternate domain and a certificate from ACM in us-east-1; in Cloudflare a CNAME <code>photos</code> → the <code>d….cloudfront.net</code> address, <strong>DNS only</strong> (grey cloud).</li>
            </ul>
        </details>

        <p class="tf2-muted" style="margin:12px 0 0;">Keys can live in wp-config.php instead: <code>define( 'TWELLER_STORAGE_KEY_ID', '…' );</code> and <code>define( 'TWELLER_STORAGE_SECRET', '…' );</code></p>
    </div>
</div>

<style>
.tf2-st-stats { display:grid; grid-template-columns:repeat(auto-fit, minmax(160px, 1fr)); gap:14px; }
.tf2-st-num { font-size:24px; font-weight:700; color:#111827; }
.tf2-st-bar { height:8px; border-radius:99px; background:#F3F4F6; overflow:hidden; margin-top:14px; }
.tf2-st-bar span { display:block; height:100%; background:#10B981; transition:width .3s ease; }
.tf2-st-err { margin:10px 0 0; color:#B91C1C; }
.tf2-st-state { display:flex; align-items:center; gap:10px; margin-top:16px; padding:10px 14px; border-radius:8px; background:#F9FAFB; border:1px solid #E5E7EB; }
.tf2-st-dot { width:10px; height:10px; border-radius:50%; background:#9CA3AF; flex:none; }
.tf2-st-state.is-running .tf2-st-dot { background:#10B981; box-shadow:0 0 0 0 rgba(16,185,129,.5); animation:tf2-st-pulse 1.6s infinite; }
.tf2-st-state.is-background .tf2-st-dot { background:#10B981; }
.tf2-st-state.is-paused { background:#FFFBEB; border-color:#FDE68A; }
.tf2-st-state.is-paused .tf2-st-dot { background:#F59E0B; }
@keyframes tf2-st-pulse { 70% { box-shadow:0 0 0 8px rgba(16,185,129,0); } 100% { box-shadow:0 0 0 0 rgba(16,185,129,0); } }
.tf2-st-actions { display:flex; flex-wrap:wrap; gap:8px; align-items:center; margin-top:12px; }
.tf2-st-actions [hidden] { display:none !important; }
.tf2-st-steps { margin:0; padding:0; list-style:none; }
.tf2-st-steps li { padding:3px 0; }
.tf2-st-steps li.is-ok { color:#065F46; }
.tf2-st-steps li.is-bad { color:#B91C1C; font-weight:600; }
.tf2-st-guide details { border:1px solid #E5E7EB; border-radius:8px; padding:10px 14px; margin:8px 0; }
.tf2-st-guide summary { cursor:pointer; font-weight:600; }
.tf2-st-guide ol, .tf2-st-guide ul { margin:10px 0 4px 20px; }
.tf2-st-guide li { margin:6px 0; line-height:1.55; }
.tf2-st-pre { background:#F9FAFB; border:1px solid #E5E7EB; border-radius:6px; padding:8px 10px; font-size:12px; white-space:pre-wrap; word-break:break-all; margin:6px 0 0; }
.tf2-st-hint, .tf2-st-lbl { display:none; }
.tf2-st-hint.is-on { display:block; margin-top:4px; }
.tf2-st-lbl.is-on { display:inline; }
</style>
<script>
(function () {
    var sel = document.getElementById('tf2-st-provider');
    function sync() {
        var p = sel.value;
        document.querySelectorAll('[data-for]').forEach(function (el) {
            el.classList.toggle('is-on', (' ' + el.getAttribute('data-for') + ' ').indexOf(' ' + p + ' ') !== -1);
        });
        var ep = document.querySelector('.tf2-st-ep');
        if (ep) ep.style.display = p === 'aws' ? 'none' : '';
        var rg = document.getElementById('tf2-st-region');
        if (rg) rg.placeholder = p === 'aws' ? 'us-east-1' : 'leave blank';
    }
    if (sel) { sel.addEventListener('change', sync); sync(); }

    var btn = document.getElementById('tf2-st-move'), retry = document.getElementById('tf2-st-retry');
    var pauseBtn = document.getElementById('tf2-st-pause'), resumeBtn = document.getElementById('tf2-st-resume');
    var stateBox = document.getElementById('tf2-st-state');
    var msg = document.getElementById('tf2-st-msg');
    if (!btn) return;

    var NONCE = <?php echo wp_json_encode( wp_create_nonce( 'tf2_storage_move' ) ); ?>;
    var AUTO = <?php echo ! empty( $settings['auto_move'] ) ? 'true' : 'false'; ?>;
    var LAST_RUN = <?php echo $last_run ? wp_json_encode( human_time_diff( $last_run ) . ' ago' ) : "''"; ?>;
    var PAUSED_AT = <?php echo $paused ? wp_json_encode( wp_date( get_option( 'time_format', 'g:i a' ), $paused ) ) : "''"; ?>;
    var state = PAUSED_AT ? 'paused' : 'idle';
    var running = false, movedRun = 0, t0 = 0, left = <?php echo (int) $counts['local']; ?>;

    function human(b) {
        if (b === null || b === undefined) return '—';
        if (b >= 1073741824) return (b / 1073741824).toFixed(1) + ' GB';
        return Math.round(b / 1048576) + ' MB';
    }
    function eta() {
        var secs = (Date.now() - t0) / 1000;
        if (movedRun < 5 || secs < 10 || !left) return '';
        var mins = Math.ceil(left / (movedRun / secs) / 60);
        if (mins < 2) return 'about a minute left';
        if (mins < 60) return 'about ' + mins + ' min left';
        var h = Math.floor(mins / 60), m = mins % 60;
        return 'about ' + h + ' h' + (m ? ' ' + m + ' min' : '') + ' left';
    }
    function render(s, sub) {
        state = s;
        stateBox.className = 'tf2-st-state is-' + (s === 'idle' && AUTO ? 'background' : s);
        var title = document.getElementById('tf2-st-state-title'), subEl = document.getElementById('tf2-st-state-sub');
        if (s === 'running') {
            title.textContent = 'Moving now';
            subEl.textContent = sub || (movedRun ? movedRun + ' moved' + (eta() ? ' · ' + eta() : '') : 'starting…');
        } else if (s === 'paused') {
            title.textContent = 'Paused';
            subEl.textContent = sub || ((PAUSED_AT ? 'since ' + PAUSED_AT + '. ' : '') + 'No older photos are being moved. New uploads still go to the bucket.');
        } else {
            title.textContent = AUTO ? 'Moving in the background' : 'Not moving';
            subEl.textContent = sub || (AUTO ? 'A batch every few minutes' + (LAST_RUN ? ' (last one ' + LAST_RUN + ')' : '') + '. Moving now is much faster.' : 'Click "Move photos to the bucket now" to start.');
        }
        btn.hidden = s === 'paused';
        btn.disabled = s === 'running';
        btn.textContent = s === 'running' ? 'Moving…' : 'Move photos to the bucket now';
        resumeBtn.hidden = s !== 'paused';
        pauseBtn.hidden = !(s === 'running' || (s === 'idle' && AUTO));
        if (retry) retry.hidden = s === 'paused';
    }
    function post(fields) {
        var body = new FormData();
        body.append('_ajax_nonce', NONCE);
        Object.keys(fields).forEach(function (k) { body.append(k, fields[k]); });
        return fetch(ajaxurl, { method: 'POST', body: body, credentials: 'same-origin' })
            .then(function (r) { return r.json(); })
            .then(function (j) { if (!j || !j.success) throw new Error((j && j.data) || 'Request failed'); return j.data; });
    }
    function showCounts(c, free) {
        left = c.local;
        document.getElementById('tf2-st-s3').textContent = c.s3;
        document.getElementById('tf2-st-local').textContent = c.local;
        document.getElementById('tf2-st-c-s3').textContent = c.culling.s3;
        document.getElementById('tf2-st-c-local').textContent = c.culling.local;
        if (free !== undefined) document.getElementById('tf2-st-free').textContent = human(free);
        var tot = c.s3 + c.local;
        document.getElementById('tf2-st-fill').style.width = (tot ? Math.floor(100 * c.s3 / tot) : 0) + '%';
    }
    function stop(s, text, bad) {
        running = false;
        render(s);
        msg.textContent = text || '';
        msg.style.color = bad ? '#B91C1C' : '';
    }
    function step(isRetry) {
        var f = { action: 'tf2_storage_move' };
        if (isRetry) f.retry = '1';
        post(f).then(function (d) {
            if (!running) return;                         // paused while this batch ran
            var c = d.counts, run = d.run;
            movedRun += run.moved;
            showCounts(c, d.free);
            if (run.paused) { PAUSED_AT = ''; return stop('paused', 'Moving was paused (from another tab or device).'); }
            if (run.errors && run.errors.length && !run.moved) return stop('idle', 'Stopped: ' + run.errors[run.errors.length - 1], true);
            if (c.local > 0 && (run.moved > 0 || run.busy)) {
                render('running');
                msg.textContent = 'You can leave this page — the rest keeps moving in the background' + (AUTO ? '' : ' only if "Move older galleries and culling photos over in the background" is ticked') + ', just more slowly.';
                setTimeout(function () { if (running) step(false); }, run.busy ? 4000 : 200);
            } else if (c.local === 0) {
                stop('idle', 'Done — every photo is in the bucket.');
                stateBox.hidden = true; btn.hidden = true; pauseBtn.hidden = true;
            } else if (c.local <= (c.recent || 0)) {
                stop('idle', 'Done — the ' + c.local + ' photo(s) uploaded in the last few minutes finish moving by themselves.');
            } else {
                stop('idle', 'Stopped with ' + c.local + ' left — see the problem above, or try again.', true);
            }
        }).catch(function (e) { if (running) stop('idle', 'Could not continue: ' + e.message, true); });
    }
    function start(isRetry) {
        if (running) return;
        running = true; movedRun = 0; t0 = Date.now(); msg.textContent = ''; msg.style.color = '';
        render('running');
        step(isRetry);
    }

    btn.addEventListener('click', function () { start(false); });
    if (retry) retry.addEventListener('click', function () { start(true); });
    pauseBtn.addEventListener('click', function () {
        running = false;                                 // no further batches from this page
        pauseBtn.disabled = true;
        post({ action: 'tf2_storage_pause', state: 'pause' }).then(function (d) {
            PAUSED_AT = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).toLowerCase();
            showCounts(d.counts);
            stop('paused', 'Paused. A photo already on its way finishes first, so nothing is lost. Resume any time — it carries on where it stopped.');
        }).catch(function (e) { msg.textContent = 'Could not pause: ' + e.message; msg.style.color = '#B91C1C'; })
          .then(function () { pauseBtn.disabled = false; });
    });
    resumeBtn.addEventListener('click', function () {
        resumeBtn.disabled = true;
        post({ action: 'tf2_storage_pause', state: 'resume' }).then(function (d) {
            PAUSED_AT = '';
            showCounts(d.counts);
            if (d.counts.local > 0) start(false); else stop('idle', 'Nothing left to move.');
        }).catch(function (e) { msg.textContent = 'Could not resume: ' + e.message; msg.style.color = '#B91C1C'; })
          .then(function () { resumeBtn.disabled = false; });
    });
    render(state);
})();
</script>
