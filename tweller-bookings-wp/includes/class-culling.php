<?php
/**
 * Tweller Flow — Client Culling Portal
 *
 * Allows clients to view proof images and select which ones to retouch.
 * Handles proof uploads, selections, package limits, and upsell pricing.
 */
if ( ! defined( 'ABSPATH' ) ) exit;

class TwellerFlow2_Culling {

    const TABLE_PROOFS     = 'tweller_culling_proofs';
    const TABLE_SELECTIONS = 'tweller_culling_selections';
    const UPLOAD_SUBDIR    = 'tweller-culling';

    /** Legacy default; the live per-photo price comes from TwellerFlow2_Studio::pricing(). */
    const UPSELL_PRICE_PER_PHOTO = 50;

    const FREEBIES = 0;

    /** Proofs are heavily compressed previews, never delivery files */
    const PROOF_MAX_EDGE = 1600;
    const PROOF_QUALITY  = 60;

    public static function init() {
        add_action( 'tweller_flow_2_session_deleted', array( __CLASS__, 'on_session_deleted' ) );
        add_action( 'rest_api_init', array( __CLASS__, 'register_rest_routes' ) );
        add_shortcode( 'tweller_culling', array( __CLASS__, 'render_shortcode' ) );
    }

    // ── REST Routes ─────────────────────────────────────

    public static function register_rest_routes() {
        $ns = 'tweller-flow-2/v1';

        // Upload proof photo (from watcher, auth required)
        register_rest_route( $ns, '/culling/(?P<code>[a-zA-Z0-9\-]+)/upload', array(
            'methods'             => 'POST',
            'callback'            => array( __CLASS__, 'rest_upload_proof' ),
            'permission_callback' => array( 'TwellerFlow2_Photo_Automation', 'verify_api_key' ),
        ));

        // Get proofs for client (public, password-protected)
        register_rest_route( $ns, '/culling/(?P<code>[a-zA-Z0-9\-]+)', array(
            'methods'             => 'GET',
            'callback'            => array( __CLASS__, 'rest_get_proofs' ),
            'permission_callback' => '__return_true',
        ));

        // Submit selections (public)
        register_rest_route( $ns, '/culling/(?P<code>[a-zA-Z0-9\-]+)/select', array(
            'methods'             => 'POST',
            'callback'            => array( __CLASS__, 'rest_submit_selections' ),
            'permission_callback' => '__return_true',
        ));

        // Get selections (watcher pulls these)
        register_rest_route( $ns, '/culling/(?P<code>[a-zA-Z0-9\-]+)/selections', array(
            'methods'             => 'GET',
            'callback'            => array( __CLASS__, 'rest_get_selections' ),
            'permission_callback' => array( 'TwellerFlow2_Photo_Automation', 'verify_api_key' ),
        ));

        // Verify culling password
        register_rest_route( $ns, '/culling/(?P<code>[a-zA-Z0-9\-]+)/verify', array(
            'methods'             => 'POST',
            'callback'            => array( __CLASS__, 'rest_verify_password' ),
            'permission_callback' => '__return_true',
        ));

        // Batch upload status / mark culling ready (from watcher)
        register_rest_route( $ns, '/culling/(?P<code>[a-zA-Z0-9\-]+)/ready', array(
            'methods'             => 'POST',
            'callback'            => array( __CLASS__, 'rest_mark_ready' ),
            'permission_callback' => array( 'TwellerFlow2_Photo_Automation', 'verify_api_key' ),
        ));

        // Get existing proof filenames (dedup for watcher)
        register_rest_route( $ns, '/culling/(?P<code>[a-zA-Z0-9\-]+)/filenames', array(
            'methods'             => 'GET',
            'callback'            => array( __CLASS__, 'rest_get_filenames' ),
            'permission_callback' => array( 'TwellerFlow2_Photo_Automation', 'verify_api_key' ),
        ));

        // ── Admin-authenticated routes ─────────────────
        // Upload proofs from admin dashboard
        register_rest_route( $ns, '/culling/(?P<code>[a-zA-Z0-9\-]+)/upload-admin', array(
            'methods'             => 'POST',
            'callback'            => array( __CLASS__, 'rest_upload_admin' ),
            'permission_callback' => function() { return current_user_can( 'manage_options' ); },
        ));

        // List proofs for admin view
        register_rest_route( $ns, '/culling/(?P<code>[a-zA-Z0-9\-]+)/admin-proofs', array(
            'methods'             => 'GET',
            'callback'            => array( __CLASS__, 'rest_get_admin_proofs' ),
            'permission_callback' => function() { return current_user_can( 'manage_options' ); },
        ));

        // Delete a single proof
        register_rest_route( $ns, '/culling/proof/(?P<proof_id>\d+)', array(
            'methods'             => 'DELETE',
            'callback'            => array( __CLASS__, 'rest_delete_proof_admin' ),
            'permission_callback' => function() { return current_user_can( 'manage_options' ); },
        ));

        // Delete ALL proofs for a session (admin)
        register_rest_route( $ns, '/culling/(?P<code>[a-zA-Z0-9\-]+)/all-proofs', array(
            'methods'             => 'DELETE',
            'callback'            => array( __CLASS__, 'rest_delete_all_proofs' ),
            'permission_callback' => function() { return current_user_can( 'manage_options' ); },
        ));

        // Admin sets/edits selections on the client's behalf
        register_rest_route( $ns, '/culling/(?P<code>[a-zA-Z0-9\-]+)/admin-select', array(
            'methods'             => 'POST',
            'callback'            => array( __CLASS__, 'rest_admin_select' ),
            'permission_callback' => function() { return current_user_can( 'manage_options' ); },
        ));

        // Mark ready (admin version)
        register_rest_route( $ns, '/culling/(?P<code>[a-zA-Z0-9\-]+)/admin-ready', array(
            'methods'             => 'POST',
            'callback'            => array( __CLASS__, 'rest_mark_ready_admin' ),
            'permission_callback' => function() { return current_user_can( 'manage_options' ); },
        ));

        // Enable / disable culling for a session
        register_rest_route( $ns, '/culling/(?P<code>[a-zA-Z0-9\-]+)/toggle', array(
            'methods'             => 'POST',
            'callback'            => array( __CLASS__, 'rest_toggle_culling' ),
            'permission_callback' => function() { return current_user_can( 'manage_options' ); },
        ));

        // Download selections as CSV (admin)
        register_rest_route( $ns, '/culling/(?P<code>[a-zA-Z0-9\-]+)/download-selections', array(
            'methods'             => 'GET',
            'callback'            => array( __CLASS__, 'rest_download_selections' ),
            'permission_callback' => function() { return current_user_can( 'manage_options' ); },
        ));

        // Download selections as XMP metadata (admin) — for Lightroom import
        register_rest_route( $ns, '/culling/(?P<code>[a-zA-Z0-9\-]+)/download-xmp', array(
            'methods'             => 'GET',
            'callback'            => array( __CLASS__, 'rest_download_xmp' ),
            'permission_callback' => function() { return current_user_can( 'manage_options' ); },
        ));

        // Get all proofs with selection status (admin)
        register_rest_route( $ns, '/culling/(?P<code>[a-zA-Z0-9\-]+)/admin-proofs-status', array(
            'methods'             => 'GET',
            'callback'            => array( __CLASS__, 'rest_get_proofs_with_status' ),
            'permission_callback' => function() { return current_user_can( 'manage_options' ); },
        ));

        // The same for the app
        register_rest_route( $ns, '/culling/(?P<code>[a-zA-Z0-9\-]+)/proofs', array(
            'methods'             => 'GET',
            'callback'            => array( __CLASS__, 'rest_get_proofs_with_status' ),
            'permission_callback' => array( 'TwellerFlow2_Photo_Automation', 'verify_api_key' ),
        ));
    }

    // ── Database ───────────────────────────────────────

    public static function create_tables() {
        global $wpdb;
        $charset_collate = $wpdb->get_charset_collate();

        $proofs_table = $wpdb->prefix . self::TABLE_PROOFS;
        $sql_proofs = "CREATE TABLE $proofs_table (
            id bigint(20) unsigned NOT NULL AUTO_INCREMENT,
            session_id bigint(20) unsigned NOT NULL,
            session_code varchar(120) NOT NULL,
            filename varchar(255) NOT NULL,
            original_filename varchar(255) NOT NULL,
            frame varchar(60) NOT NULL DEFAULT '',
            flags varchar(60) NOT NULL DEFAULT '',
            source_key varchar(170) NOT NULL DEFAULT '',
            sort_order int DEFAULT 0,
            uploaded_at datetime DEFAULT CURRENT_TIMESTAMP,
            storage varchar(10) NOT NULL DEFAULT 'local',
            remote_key varchar(255) NOT NULL DEFAULT '',
            file_size bigint(20) unsigned NOT NULL DEFAULT 0,
            PRIMARY KEY (id),
            KEY storage (storage),
            KEY session_id (session_id),
            KEY session_code (session_code),
            KEY session_frame (session_id,frame)
        ) $charset_collate;";

        $selections_table = $wpdb->prefix . self::TABLE_SELECTIONS;
        $sql_selections = "CREATE TABLE $selections_table (
            id bigint(20) unsigned NOT NULL AUTO_INCREMENT,
            session_id bigint(20) unsigned NOT NULL,
            session_code varchar(120) NOT NULL,
            proof_id bigint(20) unsigned NOT NULL,
            filename varchar(255) NOT NULL,
            star_rating tinyint(1) DEFAULT 1,
            selected_at datetime DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (id),
            KEY session_id (session_id),
            UNIQUE KEY unique_selection (session_id, proof_id)
        ) $charset_collate;";

        require_once( ABSPATH . 'wp-admin/includes/upgrade.php' );
        dbDelta( $sql_proofs );
        dbDelta( $sql_selections );
    }

    // ── Upload Proof (from Watcher) ────────────────────

    public static function rest_upload_proof( $request ) {
        $code = sanitize_text_field( $request['code'] );

        $session = TwellerFlow2_Session::get_by_code( $code );
        if ( ! $session ) {
            return new WP_Error( 'not_found', 'Session not found', array( 'status' => 404 ) );
        }

        // API-key uploads (Lightroom / watcher) auto-enable culling so the
        // photographer doesn't have to flip the switch in the dashboard first.
        if ( ! self::is_culling_enabled( $session->id ) ) {
            self::enable_culling( $session->id );
        }

        // Fresh round: proofs arriving into an EMPTY gallery after a previous
        // submission means the old round was wiped — reset it so the client
        // portal shows the selection view again instead of "already received".
        if ( self::count_proofs( $session->id ) === 0
             && get_option( 'tweller_culling_submitted_' . $session->id, false ) ) {
            self::reset_culling_round( $session->id );
        }

        $files = $request->get_file_params();
        if ( empty( $files['photo'] ) ) {
            return new WP_Error( 'no_file', 'No photo file provided', array( 'status' => 400 ) );
        }

        $file = $files['photo'];
        if ( $file['error'] !== UPLOAD_ERR_OK ) {
            return new WP_Error( 'upload_error', TwellerFlow2_Storage_Guard::upload_error_message( $file['error'] ), array( 'status' => (int) $file['error'] === UPLOAD_ERR_CANT_WRITE ? 507 : 400 ) );
        }

        // Validate type
        $allowed = array( 'image/jpeg', 'image/jpg', 'image/png', 'image/webp' );
        $finfo = finfo_open( FILEINFO_MIME_TYPE );
        $mime  = finfo_file( $finfo, $file['tmp_name'] );
        finfo_close( $finfo );
        if ( ! in_array( $mime, $allowed ) ) {
            return new WP_Error( 'invalid_type', 'Only JPEG, PNG, and WebP allowed', array( 'status' => 400 ) );
        }

        $original_filename = sanitize_text_field( $request->get_param( 'original_filename' ) ) ?: $file['name'];

        // Save proof
        $proof_dir = self::get_proof_dir( $code );
        $thumbs_dir = $proof_dir . '/thumbs';
        wp_mkdir_p( $proof_dir );
        wp_mkdir_p( $thumbs_dir );

        $filename = sanitize_file_name( $file['name'] );
        $dest = $proof_dir . '/' . $filename;

        // Avoid overwrites
        $i = 1;
        while ( file_exists( $dest ) || self::name_taken( $session->id, $filename ) ) {
            $info = pathinfo( $filename );
            $filename = $info['filename'] . '-' . $i . '.' . $info['extension'];
            $dest = $proof_dir . '/' . $filename;
            $i++;
        }

        if ( ! move_uploaded_file( $file['tmp_name'], $dest ) ) {
            return new WP_Error( 'move_failed', 'Could not save file', array( 'status' => 500 ) );
        }

        // Compress to preview size and stamp the studio watermark —
        // proofs are for selection only, never delivery quality.
        self::process_proof_image( $dest );

        // Generate thumbnail (600px for proof grid, inherits the watermark)
        $thumb_path = $thumbs_dir . '/' . $filename;
        self::create_thumbnail( $dest, $thumb_path, 600 );

        // Insert DB record
        global $wpdb;
        $table = $wpdb->prefix . self::TABLE_PROOFS;
        $max_order = $wpdb->get_var( $wpdb->prepare(
            "SELECT MAX(sort_order) FROM $table WHERE session_id = %d", $session->id
        ));

        $wpdb->insert( $table, array(
            'session_id'        => $session->id,
            'session_code'      => $code,
            'filename'          => $filename,
            'original_filename' => sanitize_file_name( $original_filename ),
            'sort_order'        => ( $max_order ?? -1 ) + 1,
            'uploaded_at'       => current_time( 'mysql' ),
        ));

        $proof_id = (int) $wpdb->insert_id;

        return rest_ensure_response( array(
            'ok'       => true,
            'proof_id' => $proof_id,
            'filename' => $filename,
            'stored'   => self::to_bucket( $proof_id ),
        ));
    }

    // ── Get Proofs (Client) ────────────────────────────

    /** A client may read/act on the portal: no password, or a valid token. */
    private static function client_unlocked( $session, $token ) {
        $hash = get_option( 'tweller_culling_pw_' . $session->id, '' );
        if ( empty( $hash ) ) return true;
        return $token && TwellerFlow2_Gallery::verify_token( $session->id, $token );
    }

    private static function proof_payload( $proof, $code ) {
        $urls  = self::proof_urls( $code, $proof );
        $flags = TwellerFlow2_Studio::proof_flags( $proof );
        return array(
            'id'           => (int) $proof->id,
            'filename'     => $proof->filename,
            'frame'        => TwellerFlow2_Studio::proof_frame( $proof ),
            'thumb_url'    => $urls['thumb_url'],
            'url'          => $urls['url'],
            'studio_pick'  => in_array( 'studio_pick', $flags, true ),
            'client_heart' => in_array( 'client_heart', $flags, true ),
        );
    }

    public static function rest_get_proofs( $request ) {
        $code  = sanitize_text_field( $request['code'] );
        $token = sanitize_text_field( (string) $request->get_param( 'token' ) );

        $session = TwellerFlow2_Session::get_by_code( $code );
        if ( ! $session ) {
            return new WP_Error( 'not_found', 'Session not found', array( 'status' => 404 ) );
        }
        if ( class_exists( 'TwellerFlow2_Studio' ) ) TwellerFlow2_Studio::ensure_columns();

        if ( ! self::is_culling_enabled( $session->id ) ) {
            return rest_ensure_response( array( 'ok' => true, 'culling_enabled' => false ) );
        }

        $is_ready     = get_option( 'tweller_culling_ready_' . $session->id, false );
        $has_password = ! empty( get_option( 'tweller_culling_pw_' . $session->id, '' ) );

        if ( ! self::client_unlocked( $session, $token ) ) {
            return rest_ensure_response( array(
                'ok'              => true,
                'culling_enabled' => true,
                'ready'           => (bool) $is_ready,
                'has_password'    => true,
                'unlocked'        => false,
                'client_name'     => $session->client_name,
                'session_date'    => $session->session_date,
            ));
        }

        $submitted = get_option( 'tweller_culling_submitted_' . $session->id, false );
        $pricing   = TwellerFlow2_Studio::pricing( $session );

        // Closed until the client is emailed. The studio, logged in, can look at it before that.
        $preview   = ! $is_ready && ! $submitted && current_user_can( 'manage_options' );
        $proofs    = $is_ready || $submitted || $preview ? self::get_proofs( $session->id ) : array();
        $proof_list = array();
        foreach ( $proofs as $proof ) {
            $proof_list[] = self::proof_payload( $proof, $code );
        }

        // Selection order matters (first N are the included ones), so keep it.
        $selected_ids = array();
        foreach ( self::get_selections_in_order( $session->id ) as $s ) $selected_ids[] = (int) $s->proof_id;

        $extras = TwellerFlow2_Studio::extras_state( $session->id );

        return rest_ensure_response( array(
            'ok'                    => true,
            'culling_enabled'       => true,
            'ready'                 => (bool) $is_ready,
            'has_password'          => $has_password,
            'unlocked'              => true,
            'preview'               => $preview,
            'submitted'             => (bool) $submitted,
            'client_name'           => $session->client_name,
            'first_name'            => trim( explode( ' ', trim( (string) $session->client_name ) )[0] ),
            'session_date'          => $session->session_date,
            'package_name'          => $pricing['package_name'],
            'included_images'       => $pricing['included'],
            'freebies'              => self::FREEBIES,
            'gallery_out'           => in_array( $session->current_stage, array( 'uploaded', 'delivered' ), true ),
            'max_free'              => $pricing['included'],
            'upsell_price_per_photo'=> $pricing['extra_each'],
            'pricing'               => $pricing,
            'proofs'                => $proof_list,
            'proof_count'           => count( $proof_list ),
            'selected_ids'          => $selected_ids,
            'extras'                => $extras,
            'pay_url'               => TwellerFlow2_Studio::extras_pay_url( $session ),
            'bank_details'          => $extras['due'] > 0 ? (string) get_option( 'tweller_flow_2_banking', '' ) : '',
            'tracker_url'           => TwellerFlow2_Notifications::get_tracker_url( $session->tracking_code ),
            // Backdrops this client booked: which one goes on which photo is chosen here.
            'backdrops'             => class_exists( 'TwellerFlow2_Backdrop_Edits' ) ? TwellerFlow2_Backdrop_Edits::portal_data( $session ) : null,
        ));
    }

    // ── Submit Selections ──────────────────────────────

    public static function rest_submit_selections( $request ) {
        $code      = sanitize_text_field( $request['code'] );
        $token     = sanitize_text_field( (string) $request->get_param( 'token' ) );
        $proof_ids = $request->get_param( 'proof_ids' );
        $bundle    = ! empty( $request->get_param( 'bundle' ) );

        $session = TwellerFlow2_Session::get_by_code( $code );
        if ( ! $session ) {
            return new WP_Error( 'not_found', 'Session not found', array( 'status' => 404 ) );
        }
        if ( ! self::client_unlocked( $session, $token ) ) {
            return new WP_Error( 'locked', 'Please enter your password again.', array( 'status' => 403 ) );
        }
        if ( get_option( 'tweller_culling_submitted_' . $session->id, false ) ) {
            return new WP_Error( 'already_submitted', 'Your choices are already in. You can still add more photos below.', array( 'status' => 409 ) );
        }
        if ( ! get_option( 'tweller_culling_ready_' . $session->id, false ) ) {
            return new WP_Error( 'not_open', 'This page is not open to the client yet. Email them first.', array( 'status' => 400 ) );
        }

        if ( $bundle ) {
            if ( TwellerFlow2_Studio::extra_prices_text() === '' ) {
                return new WP_Error( 'no_bundle', '"Every photo" is not offered for this package.', array( 'status' => 400 ) );
            }
            // Their own picks first (they keep their order), then everything else.
            $all = array_map( function ( $p ) { return (int) $p->id; }, self::get_proofs( $session->id ) );
            $mine = is_array( $proof_ids ) ? array_values( array_intersect( array_map( 'intval', $proof_ids ), $all ) ) : array();
            $proof_ids = array_values( array_unique( array_merge( $mine, $all ) ) );
        }
        if ( ! is_array( $proof_ids ) || empty( $proof_ids ) ) {
            return new WP_Error( 'no_selections', 'Choose at least one photo.', array( 'status' => 400 ) );
        }

        $result = self::apply_selections( $session, $code, $proof_ids, 'Client submitted', $request->get_param( 'backdrops' ), $bundle );

        if ( class_exists( 'TwellerFlow2_Client_Activity' ) ) {
            TwellerFlow2_Client_Activity::log(
                $session->id, $code, 'culling_submitted',
                $result['total'] . ' photos selected' . ( $result['extra_cost'] > 0 ? ' (' . ( $bundle ? 'every photo' : '+' . $result['extra'] . ' extra' ) . ' = TT$' . $result['extra_cost'] . ')' : '' )
            );
        }

        self::send_selection_email( $session, $result['total'], $result['included'], $result['extra'], $result['extra_cost'], $result['tier'] );

        return rest_ensure_response( self::after_choice_payload( $session, $result ) );
    }

    /**
     * Add-on round: after submitting, a client can buy more photos (one by
     * one, or every remaining photo with the package's "every photo" price).
     */
    public static function rest_addon( $request ) {
        $code    = sanitize_text_field( $request['code'] );
        $token   = sanitize_text_field( (string) $request->get_param( 'token' ) );
        $bundle  = ! empty( $request->get_param( 'bundle' ) );
        $session = TwellerFlow2_Session::get_by_code( $code );
        if ( ! $session ) return new WP_Error( 'not_found', 'Session not found', array( 'status' => 404 ) );
        if ( ! self::client_unlocked( $session, $token ) ) return new WP_Error( 'locked', 'Please enter your password again.', array( 'status' => 403 ) );
        if ( ! get_option( 'tweller_culling_submitted_' . $session->id, false ) ) {
            return new WP_Error( 'not_submitted', 'Submit your first choices before adding more.', array( 'status' => 409 ) );
        }

        $all      = array_map( function ( $p ) { return (int) $p->id; }, self::get_proofs( $session->id ) );
        $current  = array_map( function ( $s ) { return (int) $s->proof_id; }, self::get_selections_in_order( $session->id ) );
        $wanted   = $bundle ? array_diff( $all, $current ) : array_intersect( array_map( 'intval', (array) $request->get_param( 'proof_ids' ) ), $all );
        $new      = array_values( array_diff( $wanted, $current ) );
        if ( ! $new ) return new WP_Error( 'nothing_new', 'Those photos are already in your selection.', array( 'status' => 400 ) );
        if ( $bundle && TwellerFlow2_Studio::extra_prices_text() === '' ) {
            return new WP_Error( 'no_bundle', '"Every photo" is not offered for this package.', array( 'status' => 400 ) );
        }

        $ids    = array_merge( $current, $new );
        $result = self::apply_selections( $session, $code, $ids, 'Client added', null, $bundle || TwellerFlow2_Studio::extras_state( $session->id )['tier'] === 'bundle', 'addon' );

        if ( class_exists( 'TwellerFlow2_Client_Activity' ) ) {
            TwellerFlow2_Client_Activity::log( $session->id, $code, 'culling_addon', 'Added ' . count( $new ) . ' photos' . ( $bundle ? ' (every photo)' : '' ) . ' · TT$' . $result['extra_cost'] . ' total extras' );
        }
        self::send_selection_email( $session, $result['total'], $result['included'], $result['extra'], $result['extra_cost'], $result['tier'] );

        $payload = self::after_choice_payload( $session, $result );
        $payload['added'] = count( $new );
        return rest_ensure_response( $payload );
    }

    private static function after_choice_payload( $session, $result ) {
        $extras = TwellerFlow2_Studio::extras_state( $session->id );
        return array(
            'ok'           => true,
            'selected'     => $result['total'],
            'extra'        => $result['extra'],
            'extra_cost'   => $result['extra_cost'],
            'tier'         => $result['tier'],
            'extras'       => $extras,
            'selected_ids' => array_map( function ( $s ) { return (int) $s->proof_id; }, self::get_selections_in_order( $session->id ) ),
            'pay_url'      => TwellerFlow2_Studio::extras_pay_url( $session ),
            'bank_details' => $extras['due'] > 0 ? (string) get_option( 'tweller_flow_2_banking', '' ) : '',
        );
    }

    /**
     * Persist a set of proof selections (in click order: the first
     * package-included picks get 1 star, extras get 2), mark the round
     * submitted, price the extras, and advance the pipeline to "culled".
     * Shared by the client portal, the add-on round and the admin editor.
     */
    private static function apply_selections( $session, $code, $proof_ids, $who = 'Client submitted', $bd_map = null, $bundle = false, $kind = 'select' ) {
        global $wpdb;
        $sel_table   = $wpdb->prefix . self::TABLE_SELECTIONS;
        $proof_table = $wpdb->prefix . self::TABLE_PROOFS;

        $proof_ids = array_values( array_unique( array_map( 'intval', (array) $proof_ids ) ) );
        $included  = TwellerFlow2_Studio::pricing( $session )['included'];

        // Clear old selections
        $wpdb->delete( $sel_table, array( 'session_id' => $session->id ) );

        $selection_index = 0;
        foreach ( $proof_ids as $pid ) {
            $proof = $wpdb->get_row( $wpdb->prepare(
                "SELECT * FROM $proof_table WHERE id = %d AND session_id = %d", $pid, $session->id
            ));
            if ( ! $proof ) continue;

            $selection_index++;
            // First $included selections = 1 star (base package), extras = 2 stars
            $wpdb->insert( $sel_table, array(
                'session_id'   => $session->id,
                'session_code' => $code,
                'proof_id'     => $pid,
                'filename'     => $proof->original_filename,
                'star_rating'  => ( $selection_index <= $included ) ? 1 : 2,
                'selected_at'  => current_time( 'mysql' ),
            ));
        }
        $total_selected = $selection_index;

        update_option( 'tweller_culling_submitted_' . $session->id, current_time( 'mysql' ) );

        // Advance the pipeline: selections are in, session moves to "culled"
        $stage_keys  = TwellerFlow2_Database::get_stage_keys();
        $current_idx = array_search( $session->current_stage, $stage_keys );
        $culled_idx  = array_search( 'culled', $stage_keys );
        if ( $current_idx !== false && $culled_idx !== false && $current_idx < $culled_idx ) {
            TwellerFlow2_Session::set_stage( $session->id, 'culled', $who . ' ' . $total_selected . ' photo selections', false );
        } elseif ( $kind === 'addon' ) {
            TwellerFlow2_Session::record_stage_history( $session->id, $session->current_stage, (int) $session->current_stage_index, $who . ' photos: now ' . $total_selected . ' selected' );
        }

        $quote  = TwellerFlow2_Studio::quote( $session, $total_selected, $bundle, self::count_proofs( $session->id ) );
        $extras = TwellerFlow2_Studio::record_extras( $session, $quote, $total_selected, $kind );

        // Which backdrop goes on which photo. An admin edit or add-on (no map)
        // keeps earlier choices for photos that are still selected.
        if ( class_exists( 'TwellerFlow2_Backdrop_Edits' ) ) {
            if ( ! is_array( $bd_map ) ) {
                $plan   = TwellerFlow2_Backdrop_Edits::plan_for( $session );
                $bd_map = array();
                foreach ( (array) ( $plan['assign'] ?? array() ) as $pid => $row ) $bd_map[ (int) $pid ] = $row['key'];
            }
            TwellerFlow2_Backdrop_Edits::save_assignments( $session, $bd_map, $proof_ids );
        }

        return array(
            'total'      => $total_selected,
            'extra'      => max( 0, $total_selected - $included ),
            'extra_cost' => $extras['amount'],
            'included'   => $included,
            'tier'       => $extras['tier'],
        );
    }

    /**
     * Admin edits selections on the client's behalf. Unlike the client
     * endpoint this may overwrite an existing submission, and sending an
     * empty list clears the selections (reopening the round for the client).
     */
    public static function rest_admin_select( $request ) {
        $code    = sanitize_text_field( $request['code'] );
        $session = TwellerFlow2_Session::get_by_code( $code );
        if ( ! $session ) {
            return new WP_Error( 'not_found', 'Session not found', array( 'status' => 404 ) );
        }

        $proof_ids = $request->get_param( 'proof_ids' );
        if ( ! is_array( $proof_ids ) ) {
            $proof_ids = array();
        }

        if ( empty( $proof_ids ) ) {
            // Clear everything — client can select again
            self::reset_culling_round( $session->id );
            return rest_ensure_response( array( 'ok' => true, 'selected' => 0, 'cleared' => true ) );
        }

        $keep_bundle = TwellerFlow2_Studio::extras_state( $session->id )['tier'] === 'bundle';
        $result = self::apply_selections( $session, $code, $proof_ids, 'Admin set', null, $keep_bundle, 'admin' );

        if ( class_exists( 'TwellerFlow2_Client_Activity' ) ) {
            TwellerFlow2_Client_Activity::log(
                $session->id, $code, 'culling_submitted',
                'Admin set ' . $result['total'] . ' photo selections'
            );
        }

        return rest_ensure_response( array(
            'ok'       => true,
            'selected' => $result['total'],
            'extra'    => $result['extra'],
        ));
    }

    // ── Get Selections (Watcher) ───────────────────────

    public static function rest_get_selections( $request ) {
        $code = sanitize_text_field( $request['code'] );
        $session = TwellerFlow2_Session::get_by_code( $code );
        if ( ! $session ) {
            return new WP_Error( 'not_found', 'Session not found', array( 'status' => 404 ) );
        }

        $submitted = get_option( 'tweller_culling_submitted_' . $session->id, false );
        if ( ! $submitted ) {
            return rest_ensure_response( array(
                'ok'        => true,
                'submitted' => false,
                'filenames' => array(),
            ));
        }

        $selections = self::get_selections( $session->id );
        $filenames = array();
        foreach ( $selections as $sel ) {
            $filenames[] = $sel->filename; // original_filename stored in selections
        }

        $upsell = get_option( 'tweller_culling_upsell_' . $session->id, null );

        return rest_ensure_response( array(
            'ok'             => true,
            'submitted'      => true,
            'submitted_at'   => $submitted,
            'filenames'      => $filenames,
            'count'          => count( $filenames ),
            'upsell'         => $upsell,
        ));
    }

    // ── Verify Password ────────────────────────────────

    public static function rest_verify_password( $request ) {
        $code     = sanitize_text_field( $request['code'] );
        $password = sanitize_text_field( $request->get_param( 'password' ) );

        $session = TwellerFlow2_Session::get_by_code( $code );
        if ( ! $session ) {
            return new WP_Error( 'not_found', 'Not found', array( 'status' => 404 ) );
        }

        $password_hash = get_option( 'tweller_culling_pw_' . $session->id, '' );
        if ( empty( $password_hash ) ) {
            $token = TwellerFlow2_Gallery::generate_token( $session->id );
            return rest_ensure_response( array( 'ok' => true, 'token' => $token ) );
        }

        if ( ! wp_check_password( $password, $password_hash ) ) {
            return new WP_Error( 'wrong_password', 'Incorrect password', array( 'status' => 403 ) );
        }

        $token = TwellerFlow2_Gallery::generate_token( $session->id );
        return rest_ensure_response( array( 'ok' => true, 'token' => $token ) );
    }

    // ── Mark Ready (Watcher) ───────────────────────────

    public static function rest_mark_ready( $request ) {
        $code = sanitize_text_field( $request['code'] );
        $session = TwellerFlow2_Session::get_by_code( $code );
        if ( ! $session ) {
            return new WP_Error( 'not_found', 'Session not found', array( 'status' => 404 ) );
        }

        $password = sanitize_text_field( $request->get_param( 'password' ) );
        if ( $password ) {
            self::set_password( $session->id, $password );
        }

        update_option( 'tweller_culling_ready_' . $session->id, current_time( 'mysql' ) );

        // Update culling URL on session
        $culling_url = self::get_culling_page_url( $code );
        if ( $culling_url ) {
            update_option( 'tweller_culling_url_' . $session->id, $culling_url );
        }

        // Move the session to the "culling" stage so the tracker shows
        // "Select Photos for Editing" (email below handles notification)
        $stage_keys  = TwellerFlow2_Database::get_stage_keys();
        $current_idx = array_search( $session->current_stage, $stage_keys );
        $culling_idx = array_search( 'culling', $stage_keys );
        if ( $current_idx !== false && $culling_idx !== false && $current_idx < $culling_idx ) {
            TwellerFlow2_Session::set_stage( $session->id, 'culling', 'Proofs uploaded — awaiting client selection', false );
        }

        // Send culling email to client
        $emailed = self::send_culling_email( $session );

        $proof_count = self::count_proofs( $session->id );

        return rest_ensure_response( array(
            'ok'          => true,
            'proof_count' => $proof_count,
            'culling_url' => $culling_url,
            'emailed'     => $emailed,
            'has_email'   => ! empty( $session->client_email ),
        ));
    }

    // ── Get Filenames (dedup) ──────────────────────────

    public static function rest_get_filenames( $request ) {
        $code = sanitize_text_field( $request['code'] );
        $session = TwellerFlow2_Session::get_by_code( $code );
        if ( ! $session ) {
            return new WP_Error( 'not_found', 'Session not found', array( 'status' => 404 ) );
        }

        $proofs = self::get_proofs( $session->id );
        $filenames = array();
        foreach ( $proofs as $p ) {
            $filenames[] = $p->filename;
        }

        return rest_ensure_response( array(
            'ok'        => true,
            'filenames' => $filenames,
            'count'     => count( $filenames ),
        ));
    }

    // ── Shortcode ──────────────────────────────────────

    public static function render_shortcode( $atts ) {
        // Block themes render page content before wp_head registers scripts, and
        // wp_localize_script() on an unregistered handle silently drops its data.
        if ( ! wp_script_is( 'tweller-flow-2-culling', 'registered' ) && function_exists( 'tweller_flow_2_public_assets' ) ) {
            tweller_flow_2_public_assets();
        }
        wp_enqueue_style( 'tweller-flow-2-culling' );
        wp_enqueue_script( 'tweller-flow-2-culling' );

        // The "edited preview" look: CSS-filter approximation of the studio's
        // Lightroom preset, tunable in Settings > Edited Preview.
        $preset = get_option( 'tweller_flow_2_culling_preset', array() );
        $preset = wp_parse_args( $preset, array(
            'brightness' => 1.06,
            'contrast'   => 1.12,
            'saturate'   => 1.16,
            'warmth'     => 0.12,
            'hue'        => -3,
        ) );
        $preset_filter = sprintf(
            'brightness(%s) contrast(%s) saturate(%s) sepia(%s) hue-rotate(%sdeg)',
            floatval( $preset['brightness'] ),
            floatval( $preset['contrast'] ),
            floatval( $preset['saturate'] ),
            floatval( $preset['warmth'] ),
            floatval( $preset['hue'] )
        );

        wp_localize_script( 'tweller-flow-2-culling', 'twellerCulling', array(
            'apiUrl'       => rest_url( 'tweller-flow-2/v1/culling/' ),
            'nonce'        => wp_create_nonce( 'wp_rest' ),
            'presetFilter' => $preset_filter,
        ));

        $code = isset( $_GET['code'] ) ? sanitize_text_field( $_GET['code'] ) : '';

        ob_start();

        if ( empty( $code ) ) {
            echo '<div class="tc-portal tc-portal--empty"><p>No session code provided.</p></div>';
        } else {
            $session = TwellerFlow2_Session::get_by_code( $code );
            if ( ! $session ) {
                echo '<div class="tc-portal tc-portal--error"><p>Session not found.</p></div>';
            } else {
                self::render_portal( $session );
            }
        }

        return ob_get_clean();
    }

    private static function render_portal( $session ) {
        $pricing  = TwellerFlow2_Studio::pricing( $session );
        $first    = trim( explode( ' ', trim( (string) $session->client_name ) )[0] );
        $studio   = ! empty( $_GET['studio'] );
        $money    = function ( $n ) { return 'TT$' . number_format( (float) $n, ( floor( $n ) == $n ) ? 0 : 2 ); };
        ?>
        <script>document.title = <?php echo wp_json_encode( $session->client_name . ' — Choose your photos | Tweller Studios' ); ?>;</script>
        <div class="tc-portal<?php echo $studio ? ' tc-portal--studio' : ''; ?>" data-code="<?php echo esc_attr( $session->tracking_code ); ?>" data-studio="<?php echo $studio ? '1' : '0'; ?>">

            <div class="tc-bar">
                <span class="tc-bar__brand">Tweller Studios</span>
                <span class="tc-bar__pkg"><?php echo esc_html( $pricing['package_name'] ); ?></span>
            </div>

            <header class="tc-head">
                <h1 class="tc-head__title">Choose your photos, <?php echo esc_html( $first ); ?></h1>
                <p class="tc-head__lede" id="tc-lede">
                    <?php if ( $pricing['unlimited'] ) : ?>
                        Every photo you choose is retouched and delivered to your gallery.
                    <?php else : ?>
                        You can choose <?php echo (int) $pricing['included']; ?> photos, retouched and included in your package. Tap a photo to choose it, then review your choices.
                    <?php endif; ?>
                </p>
                <?php if ( ! $pricing['unlimited'] ) : ?>
                <?php $extras = array_filter( (array) $pricing['extra_prices'] ); ?>
                <p class="tc-prices-line"><b><?php echo (int) $pricing['included']; ?> included</b><?php if ( $extras ) : ?> · extras <?php echo esc_html( TwellerFlow2_Studio::extra_prices_text() ); ?><?php endif; ?></p>
                <dl class="tc-prices" id="tc-prices">
                    <div><dt>Included</dt><dd><?php echo (int) $pricing['included']; ?> photos</dd></div>
                    <?php foreach ( $extras as $n => $price ) : ?><div<?php echo $n === 'all' ? ' class="tc-prices__deal"' : ''; ?>><dt><?php echo $n === 'all' ? 'Every photo' : ( $n === 1 ? '1 extra photo' : (int) $n . ' extra photos' ); ?></dt><dd><?php echo esc_html( $money( $price ) ); ?></dd></div><?php endforeach; ?>
                </dl>
                <?php endif; ?>
            </header>

            <section class="tc-gate" id="tc-password" hidden>
                <h2 class="tc-gate__title">This gallery is private</h2>
                <p>Enter the password from your email to see your photos.</p>
                <form class="tc-gate__form" id="tc-pw-form">
                    <label class="tc-sr" for="tc-pw-input">Password</label>
                    <input type="password" id="tc-pw-input" autocomplete="current-password" placeholder="Password" required>
                    <button type="submit" class="tc-btn tc-btn--primary">Show my photos</button>
                </form>
                <p class="tc-gate__error" id="tc-pw-error" role="alert" hidden>That password didn't match. Check your email and try again.</p>
            </section>

            <div class="tc-state" id="tc-loading" role="status"><span class="tc-spinner" aria-hidden="true"></span><p>Loading your photos…</p></div>
            <div class="tc-state" id="tc-not-ready" hidden><p>Your photos are still being prepared. We'll email you the moment they're ready.</p></div>
            <div class="tc-state tc-state--error" id="tc-error" role="alert" hidden><p id="tc-error-text"></p><button type="button" class="tc-btn tc-btn--quiet" id="tc-retry">Try again</button></div>

            <p class="tc-preview" id="tc-preview" role="status" hidden>Only you can see these photos. The page opens for the client when you email them.</p>

            <div id="tc-app" hidden>
                <nav class="tc-filter" id="tc-filter" aria-label="Show photos">
                    <button type="button" class="tc-filter__btn is-on" data-filter="all">All <span data-count="all"></span></button>
                    <button type="button" class="tc-filter__btn" data-filter="fav" hidden>Studio favourites <span data-count="fav"></span></button>
                    <button type="button" class="tc-filter__btn" data-filter="chosen">Chosen <span data-count="chosen"></span></button>
                </nav>

                <!-- The client's backdrops: which one goes on which photo (filled by culling.js) -->
                <div class="tc-bd" id="tc-bd" hidden></div>

                <div class="tc-grid" id="tc-grid"></div>
            </div>

            <!-- After submitting: thanks, what is owed, and adding more -->
            <section class="tc-done" id="tc-submitted" hidden>
                <h2 class="tc-done__title" id="tc-done-title">Thank you, <?php echo esc_html( $first ); ?>. We have your choices.</h2>
                <p class="tc-done__lede" id="tc-done-lede"></p>
                <div class="tc-room" id="tc-room" hidden>
                    <p class="tc-room__n" id="tc-room-n"></p>
                    <p class="tc-room__t" id="tc-room-t"></p>
                    <button type="button" class="tc-btn tc-btn--primary" id="tc-room-go"></button>
                </div>
                <div class="tc-pay" id="tc-pay" hidden></div>
                <div class="tc-done__strip" id="tc-done-strip"></div>
                <p class="tc-done__links">
                    <a href="<?php echo esc_url( TwellerFlow2_Notifications::get_tracker_url( $session->tracking_code ) ); ?>">Follow your edit on the session tracker</a>
                </p>
                <div class="tc-more" id="tc-more" hidden>
                    <h3 class="tc-more__title" id="tc-more-title">Want more of your photos?</h3>
                    <p class="tc-more__lede" id="tc-more-lede"></p>
                    <div class="tc-grid tc-grid--more" id="tc-more-grid"></div>
                    <div class="tc-more__actions" id="tc-more-actions"></div>
                </div>
                <?php if ( $studio ) : ?>
                    <p class="tc-done__handback">All done. Please hand the screen back to your photographer.</p>
                <?php endif; ?>
            </section>

            <!-- Sticky selection bar -->
            <div class="tc-dock" id="tc-counter" hidden>
                <div class="tc-dock__inner">
                    <p class="tc-dock__status" id="tc-dock-status" aria-live="polite"></p>
                    <div class="tc-dock__actions">
                        <?php if ( $studio ) : ?><button type="button" class="tc-btn tc-btn--quiet" id="tc-later">I'll choose at home</button><?php endif; ?>
                        <button type="button" class="tc-btn tc-btn--primary" id="tc-submit-btn" disabled>Review my choices</button>
                    </div>
                </div>
            </div>

            <!-- Review and confirm -->
            <div class="tc-modal" id="tc-confirm-modal" hidden>
                <div class="tc-modal__backdrop" data-close></div>
                <div class="tc-modal__content" role="dialog" aria-modal="true" aria-labelledby="tc-confirm-title">
                    <h3 id="tc-confirm-title">Ready to send your choices?</h3>
                    <div id="tc-confirm-body"></div>
                    <p class="tc-modal__note">After you send them, these photos go to retouching. You can still add more photos later.</p>
                    <div class="tc-modal__actions">
                        <button type="button" class="tc-btn tc-btn--quiet" id="tc-confirm-cancel">Keep choosing</button>
                        <button type="button" class="tc-btn tc-btn--primary" id="tc-confirm-yes">Send my choices</button>
                    </div>
                </div>
            </div>

            <div class="tc-toast" id="tc-toast" role="status" aria-live="polite" hidden></div>
        </div>
        <?php
    }

    // ── Email ──────────────────────────────────────────

    /** "TT$50" / "TT$12.50" */
    private static function ttd( $n ) {
        $n = (float) $n;
        return 'TT$' . number_format( $n, floor( $n ) == $n ? 0 : 2 );
    }

    /** True when the email was handed to the mail service. */
    public static function send_culling_email( $session ) {
        if ( empty( $session->client_email ) ) return false;

        $culling_url = self::get_culling_page_url( $session->tracking_code );
        $pricing     = TwellerFlow2_Studio::pricing( $session );
        $pkg_name    = $pricing['package_name'];
        $included    = $pricing['included'];

        $first_name = trim( explode( ' ', trim( $session->client_name ) )[0] );
        $subject = "Time to choose your photos, {$first_name} ✨";

        $lines = "<p style='margin:6px 0; color:#3D3630;'><strong>{$pkg_name}:</strong> {$included} retouched photos included.</p>";
        if ( ! $pricing['unlimited'] ) {
            $extras = TwellerFlow2_Studio::extra_prices_text();
            if ( $extras ) $lines .= "<p style='margin:6px 0; color:#3D3630;'><strong>Extra photos:</strong> {$extras}.</p>";
        }
        $package_details = TwellerFlow2_Notifications::email_card( 'Your Package', $lines );
        $choose_button = "<div style='text-align:center; margin:30px 0;'>" . TwellerFlow2_Notifications::email_button( $culling_url, 'Choose My Photos' ) . "</div>";
        $before_card   = TwellerFlow2_Notifications::email_card( 'Before You Start', "
                <p style='margin:0; color:#3D3630; line-height:1.7;'>Take your time. When you send your choices they go straight to retouching, and you can still add more photos afterwards.</p>
            " );

        $body = "
            <h2 style='color:#101010; font-weight:600;'>Your photos are ready</h2>
            <p style='color:#3D3630;'>Hi {$session->client_name},</p>
            <p style='color:#3D3630; line-height:1.7;'>Your photos from the studio are ready to view. Pick the ones you'd love us to retouch and finish for you.</p>

            {$package_details}

            {$choose_button}

            {$before_card}

            <p style='color:#3D3630;'>Warm regards,<br><strong>The Tweller Studios Team</strong></p>
        ";

        list( $subject, $body ) = TwellerFlow2_Email_Templates::resolve( 'culling_ready', $subject, $body, array(
            'client_name'     => esc_html( $session->client_name ),
            'first_name'      => esc_html( $first_name ),
            'package'         => esc_html( $pkg_name ),
            'package_details' => $package_details,
            'choose_button'   => $choose_button,
        ) );

        return (bool) TwellerFlow2_Notifications::send_email( $session, $subject, $body );
    }

    // ── Helpers ────────────────────────────────────────

    public static function is_culling_enabled( $session_id ) {
        return (bool) get_option( 'tweller_culling_enabled_' . $session_id, false );
    }

    public static function enable_culling( $session_id, $password = '' ) {
        update_option( 'tweller_culling_enabled_' . $session_id, true );
        if ( $password ) {
            self::set_password( $session_id, $password );
        }
    }

    public static function disable_culling( $session_id ) {
        delete_option( 'tweller_culling_enabled_' . $session_id );
    }

    /**
     * Reset a culling round: wipe selections and the submitted/ready/upsell
     * flags so the portal goes back to the selection view. Used when all
     * proofs are removed or a fresh set is uploaded after a wipe.
     */
    public static function reset_culling_round( $session_id ) {
        global $wpdb;
        $sel_table = $wpdb->prefix . self::TABLE_SELECTIONS;
        $wpdb->delete( $sel_table, array( 'session_id' => $session_id ) );

        delete_option( 'tweller_culling_submitted_' . $session_id );
        delete_option( 'tweller_culling_ready_' . $session_id );
        // Money already received is never forgotten by a reset.
        $upsell = get_option( 'tweller_culling_upsell_' . $session_id, array() );
        if ( is_array( $upsell ) && ! empty( $upsell['paid_amount'] ) ) {
            update_option( 'tweller_culling_upsell_' . $session_id, array_intersect_key( $upsell, array_flip( array( 'paid_amount', 'paid_method', 'paid_at', 'txn' ) ) ), false );
        } else {
            delete_option( 'tweller_culling_upsell_' . $session_id );
        }
    }

    public static function set_password( $session_id, $password ) {
        $hash = wp_hash_password( $password );
        update_option( 'tweller_culling_pw_' . $session_id, $hash );
    }

    public static function get_proofs( $session_id ) {
        global $wpdb;
        $table = $wpdb->prefix . self::TABLE_PROOFS;
        return $wpdb->get_results( $wpdb->prepare(
            "SELECT * FROM $table WHERE session_id = %d ORDER BY sort_order ASC", $session_id
        ));
    }

    public static function count_proofs( $session_id ) {
        global $wpdb;
        $table = $wpdb->prefix . self::TABLE_PROOFS;
        return (int) $wpdb->get_var( $wpdb->prepare(
            "SELECT COUNT(*) FROM $table WHERE session_id = %d", $session_id
        ));
    }

    public static function get_selections( $session_id ) {
        global $wpdb;
        $table = $wpdb->prefix . self::TABLE_SELECTIONS;
        $selections = $wpdb->get_results( $wpdb->prepare(
            "SELECT * FROM $table WHERE session_id = %d ORDER BY id ASC", $session_id
        ));

        // Ensure star ratings are set correctly
        if ( ! empty( $selections ) ) {
            $session = TwellerFlow2_Session::get( $session_id );
            if ( $session ) {
                $packages = get_option( 'tweller_flow_2_packages', array() );
                $pkg      = $packages[ $session->package_type ] ?? array();
                $included = TwellerFlow2_Studio::pricing( $session )['included'];

                $idx = 0;
                foreach ( $selections as $sel ) {
                    $idx++;
                    $correct_star = ( $idx <= $included ) ? 1 : 2;
                    if ( intval( $sel->star_rating ) !== $correct_star ) {
                        $wpdb->update( $table, array( 'star_rating' => $correct_star ), array( 'id' => $sel->id ) );
                        $sel->star_rating = $correct_star;
                    }
                }
            }
        }

        // Re-order by star rating for display
        usort( $selections, function( $a, $b ) {
            return intval( $a->star_rating ) <=> intval( $b->star_rating );
        });

        return $selections;
    }

    /** Selections in the order they were made (the first N are the included ones). */
    public static function get_selections_in_order( $session_id ) {
        global $wpdb;
        $table = $wpdb->prefix . self::TABLE_SELECTIONS;
        return $wpdb->get_results( $wpdb->prepare(
            "SELECT * FROM $table WHERE session_id = %d ORDER BY id ASC", $session_id
        ));
    }

    public static function get_proof_dir( $session_code ) {
        $upload_dir = wp_upload_dir();
        return $upload_dir['basedir'] . '/' . self::UPLOAD_SUBDIR . '/' . $session_code;
    }

    // ── Where the files are ───────────────────────────

    public static function get_proof( $id ) {
        global $wpdb;
        return $wpdb->get_row( $wpdb->prepare( "SELECT * FROM {$wpdb->prefix}" . self::TABLE_PROOFS . ' WHERE id = %d', $id ) );
    }

    /** Is this file name already used in the session? (Photos in the bucket are no longer on disk.) */
    public static function name_taken( $session_id, $filename ) {
        global $wpdb;
        return (bool) $wpdb->get_var( $wpdb->prepare( "SELECT id FROM {$wpdb->prefix}" . self::TABLE_PROOFS . ' WHERE session_id = %d AND filename = %s LIMIT 1', $session_id, $filename ) );
    }

    /**
     * Send a photo that has just arrived to the storage bucket and free the
     * server copy. If the bucket can't be reached it stays here, works as
     * usual, and moves in the background. Returns 'bucket' or 'server'.
     */
    public static function to_bucket( $proof_id ) {
        if ( ! class_exists( 'TwellerFlow2_Storage' ) || ! TwellerFlow2_Storage::active() ) return 'server';
        $proof = self::get_proof( $proof_id );
        $push  = $proof ? TwellerFlow2_Storage::push_proof( $proof ) : array();
        return ! empty( $push['ok'] ) ? 'bucket' : 'server';
    }

    /**
     * Up to 3.93.0 a photo named DSC0100.JPG left a second copy, DSC0100.jpg,
     * on the server that no record points to. Removes those copies only: never
     * a file that is, or could be, a photo in its own right. Returns how many.
     */
    public static function clear_stray_copies() {
        global $wpdb;
        $sets = array();
        foreach ( (array) $wpdb->get_results( "SELECT session_code, filename, storage FROM {$wpdb->prefix}" . self::TABLE_PROOFS ) as $p ) {
            $sets[ $p->session_code ][ $p->filename ] = $p->storage;
        }
        $gone = 0;
        foreach ( $sets as $code => $rows ) {
            $twins = array();
            foreach ( $rows as $name => $storage ) {
                $name = (string) $name;
                $ext  = pathinfo( $name, PATHINFO_EXTENSION );
                $twin = substr( $name, 0, strlen( $name ) - strlen( $ext ) ) . strtolower( $ext );
                if ( $code !== '' && $twin !== $name && ! isset( $rows[ $twin ] ) ) $twins[ $twin ] = array( $name, $storage );
            }
            if ( ! $twins ) continue;
            foreach ( array( '', '/thumbs' ) as $sub ) {
                $dir  = self::get_proof_dir( $code ) . $sub;
                $have = array_flip( is_dir( $dir ) ? (array) scandir( $dir ) : array() );
                foreach ( $twins as $twin => $of ) {
                    // The photo itself has to be safe: in the bucket, or here under its own name.
                    if ( isset( $have[ $twin ] ) && ( $of[1] === 's3' || isset( $have[ $of[0] ] ) ) && @unlink( $dir . '/' . $twin ) ) $gone++;
                }
            }
        }
        return $gone;
    }

    /** Full-size and small addresses for a proof row, wherever it is stored. */
    public static function proof_urls( $session_code, $proof ) {
        if ( TwellerFlow2_Gallery::in_bucket( $proof ) ) {
            return array(
                'url'       => TwellerFlow2_Storage::url( $proof->remote_key ),
                'thumb_url' => TwellerFlow2_Storage::url( TwellerFlow2_Storage::thumb_key( $proof->remote_key ) ),
            );
        }
        $base = self::get_proof_url( $session_code );
        return array( 'url' => $base . '/' . $proof->filename, 'thumb_url' => $base . '/thumbs/' . $proof->filename );
    }

    /** A deleted client's culling photos go too, or they would sit in the bucket unseen. */
    public static function on_session_deleted( $session_id ) {
        global $wpdb;
        $proofs = self::get_proofs( $session_id );
        if ( ! $proofs ) return;
        $wpdb->delete( $wpdb->prefix . self::TABLE_PROOFS, array( 'session_id' => $session_id ) );
        self::delete_proof_files( $proofs );
    }

    /** Remove proofs' files from the server and the bucket. */
    public static function delete_proof_files( $proofs ) {
        $keys = array();
        foreach ( (array) $proofs as $p ) {
            $dir = self::get_proof_dir( $p->session_code );
            @unlink( $dir . '/' . $p->filename );
            @unlink( $dir . '/thumbs/' . $p->filename );
            if ( ! empty( $p->remote_key ) ) array_push( $keys, $p->remote_key, TwellerFlow2_Storage::thumb_key( $p->remote_key ) );
        }
        if ( $keys && TwellerFlow2_Storage::configured() ) TwellerFlow2_Storage::delete_many( $keys );
    }

    public static function get_proof_url( $session_code ) {
        $upload_dir = wp_upload_dir();
        return $upload_dir['baseurl'] . '/' . self::UPLOAD_SUBDIR . '/' . $session_code;
    }

    public static function get_culling_page_url( $code ) {
        $page_url = get_option( 'tweller_flow_2_culling_page', '' );
        if ( $page_url ) {
            return $page_url . ( strpos( $page_url, '?' ) !== false ? '&' : '?' ) . 'code=' . $code;
        }
        return home_url( '/culling-portal/?code=' . $code );
    }

    public static function get_summary( $session_id ) {
        $enabled   = self::is_culling_enabled( $session_id );
        $ready     = get_option( 'tweller_culling_ready_' . $session_id, false );
        $submitted = get_option( 'tweller_culling_submitted_' . $session_id, false );
        $upsell    = get_option( 'tweller_culling_upsell_' . $session_id, null );

        return array(
            'enabled'      => $enabled,
            'ready'        => $ready,
            'submitted'    => $submitted,
            'proof_count'  => $enabled ? self::count_proofs( $session_id ) : 0,
            'selection_count' => $submitted ? count( self::get_selections( $session_id ) ) : 0,
            'upsell'       => $upsell,
        );
    }

    /**
     * Turn an uploaded proof into a compressed, watermarked preview:
     * downscale to PROOF_MAX_EDGE, re-encode at PROOF_QUALITY, and lay a
     * subtle diagonal "Tweller Studios" watermark across the middle.
     */
    public static function process_proof_image( $path ) {
        // 1) Downscale + recompress
        $editor = wp_get_image_editor( $path );
        if ( ! is_wp_error( $editor ) ) {
            $size = $editor->get_size();
            if ( max( $size['width'], $size['height'] ) > self::PROOF_MAX_EDGE ) {
                if ( $size['width'] >= $size['height'] ) {
                    $editor->resize( self::PROOF_MAX_EDGE, null, false );
                } else {
                    $editor->resize( null, self::PROOF_MAX_EDGE, false );
                }
            }
            $editor->set_quality( self::PROOF_QUALITY );
            $saved = TwellerFlow2_Gallery::save_as( $editor, $path );
            if ( is_wp_error( $saved ) ) {
                error_log( '[Tweller Bookings] Proof resize/save failed for ' . $path . ': ' . $saved->get_error_message() );
            }
        }

        // 2) Watermark (GD; skipped silently if GD or the asset is missing)
        if ( ! function_exists( 'imagecreatefrompng' ) ) return;
        $wm_file = TWELLER_FLOW_2_PLUGIN_DIR . 'public/img/watermark.png';
        if ( ! file_exists( $wm_file ) ) return;

        $info = @getimagesize( $path );
        if ( ! $info ) return;

        switch ( $info['mime'] ) {
            case 'image/jpeg': $img = @imagecreatefromjpeg( $path ); break;
            case 'image/png':  $img = @imagecreatefrompng( $path );  break;
            case 'image/webp': $img = function_exists( 'imagecreatefromwebp' ) ? @imagecreatefromwebp( $path ) : null; break;
            default: return;
        }
        if ( ! $img ) return;

        $wm = @imagecreatefrompng( $wm_file );
        if ( ! $wm ) { imagedestroy( $img ); return; }

        $img_w = imagesx( $img );
        $img_h = imagesy( $img );
        $wm_w  = imagesx( $wm );
        $wm_h  = imagesy( $wm );

        // Scale the watermark to ~78% of the photo's width, centered
        $target_w = (int) round( $img_w * 0.78 );
        $target_h = (int) round( $wm_h * ( $target_w / $wm_w ) );
        if ( $target_h > $img_h ) {
            $target_h = (int) round( $img_h * 0.9 );
            $target_w = (int) round( $wm_w * ( $target_h / $wm_h ) );
        }
        $dst_x = (int) round( ( $img_w - $target_w ) / 2 );
        $dst_y = (int) round( ( $img_h - $target_h ) / 2 );

        imagealphablending( $img, true );
        imagecopyresampled( $img, $wm, $dst_x, $dst_y, 0, 0, $target_w, $target_h, $wm_w, $wm_h );

        switch ( $info['mime'] ) {
            case 'image/jpeg': imagejpeg( $img, $path, self::PROOF_QUALITY ); break;
            case 'image/png':  imagepng( $img, $path, 8 ); break;
            case 'image/webp': if ( function_exists( 'imagewebp' ) ) imagewebp( $img, $path, self::PROOF_QUALITY ); break;
        }

        imagedestroy( $img );
        imagedestroy( $wm );
    }

    public static function create_thumbnail( $source, $dest, $max_width = 600 ) {
        $editor = wp_get_image_editor( $source );
        if ( is_wp_error( $editor ) ) {
            @copy( $source, $dest );
            return;
        }

        $size = $editor->get_size();
        // Compare against the longest edge, not just width — a portrait
        // photo (width < max_width, height > max_width) was skipping the
        // resize and then still hitting whatever made save() fail below.
        if ( max( $size['width'], $size['height'] ) > $max_width ) {
            if ( $size['width'] >= $size['height'] ) {
                $editor->resize( $max_width, null, false );
            } else {
                $editor->resize( null, $max_width, false );
            }
        }
        $editor->set_quality( 75 );
        $saved = TwellerFlow2_Gallery::save_as( $editor, $dest );

        // save() can fail without throwing (bad path, engine quirk with a
        // given source, disk issue) and this went unchecked — the proof
        // grid was then pointing at a thumbnail that never got written,
        // rendering as a broken/blank image even though the full photo
        // (a different file) was perfectly fine. Guarantee the URL never
        // 404s by falling back to the full processed image.
        if ( is_wp_error( $saved ) || ! file_exists( $dest ) || filesize( $dest ) === 0 ) {
            error_log( '[Tweller Bookings] Thumbnail save failed for ' . $source . ( is_wp_error( $saved ) ? ': ' . $saved->get_error_message() : ' (no error, empty output)' ) );
            @copy( $source, $dest );
        }
    }

    // ── Admin: Upload Proof ────────────────────────────

    /** From the dashboard. A photo from a memory card comes with a key and is only ever added once. */
    public static function rest_upload_admin( $request ) {
        $code = sanitize_text_field( $request['code'] );
        $session = TwellerFlow2_Session::get_by_code( $code );
        if ( ! $session ) {
            return new WP_Error( 'not_found', 'Session not found', array( 'status' => 404 ) );
        }
        $key = TwellerFlow2_Card_Upload::clean_key( $request->get_param( 'source_key' ) );
        if ( $key === '' ) return self::add_admin_proof( $request, $session, $code, '' );

        TwellerFlow2_Studio::ensure_columns();
        if ( ! TwellerFlow2_Card_Upload::lock( $session->id, $key ) ) {
            return new WP_Error( 'busy', 'This photo is still being saved', array( 'status' => 503 ) );
        }
        $had = TwellerFlow2_Card_Upload::find( $session->id, $key );
        $res = $had
            ? rest_ensure_response( array( 'ok' => true, 'proof_id' => (int) $had->id, 'filename' => $had->filename, 'already' => true ) )
            : self::add_admin_proof( $request, $session, $code, $key );
        TwellerFlow2_Card_Upload::unlock( $session->id, $key );
        return $res;
    }

    private static function add_admin_proof( $request, $session, $code, $key ) {

        // Auto-enable culling when admin uploads proofs
        if ( ! self::is_culling_enabled( $session->id ) ) {
            self::enable_culling( $session->id );
        }

        // Fresh round after a wipe: clear the stale "already submitted" state
        if ( self::count_proofs( $session->id ) === 0
             && get_option( 'tweller_culling_submitted_' . $session->id, false ) ) {
            self::reset_culling_round( $session->id );
        }

        $files = $request->get_file_params();
        if ( empty( $files['photo'] ) ) {
            return new WP_Error( 'no_file', 'No photo file provided', array( 'status' => 400 ) );
        }

        $file = $files['photo'];
        if ( $file['error'] !== UPLOAD_ERR_OK ) {
            return new WP_Error( 'upload_error', TwellerFlow2_Storage_Guard::upload_error_message( $file['error'] ), array( 'status' => (int) $file['error'] === UPLOAD_ERR_CANT_WRITE ? 507 : 400 ) );
        }

        $allowed = array( 'image/jpeg', 'image/jpg', 'image/png', 'image/webp' );
        $finfo   = finfo_open( FILEINFO_MIME_TYPE );
        $mime    = finfo_file( $finfo, $file['tmp_name'] );
        finfo_close( $finfo );
        if ( ! in_array( $mime, $allowed ) ) {
            return new WP_Error( 'invalid_type', 'Only JPEG, PNG, and WebP allowed', array( 'status' => 400 ) );
        }

        $proof_dir  = self::get_proof_dir( $code );
        $thumbs_dir = $proof_dir . '/thumbs';
        wp_mkdir_p( $proof_dir );
        wp_mkdir_p( $thumbs_dir );

        $filename = sanitize_file_name( $file['name'] );
        $dest     = $proof_dir . '/' . $filename;

        $i = 1;
        while ( file_exists( $dest ) || self::name_taken( $session->id, $filename ) ) {
            $info     = pathinfo( $filename );
            $filename = $info['filename'] . '-' . $i . '.' . $info['extension'];
            $dest     = $proof_dir . '/' . $filename;
            $i++;
        }

        if ( ! move_uploaded_file( $file['tmp_name'], $dest ) ) {
            return new WP_Error( 'move_failed', 'Could not save file', array( 'status' => 500 ) );
        }

        // Same treatment as watcher/LR proofs: compress + watermark
        self::process_proof_image( $dest );

        $thumb_path = $thumbs_dir . '/' . $filename;
        self::create_thumbnail( $dest, $thumb_path, 600 );

        global $wpdb;
        $table     = $wpdb->prefix . self::TABLE_PROOFS;
        $max_order = $wpdb->get_var( $wpdb->prepare(
            "SELECT MAX(sort_order) FROM $table WHERE session_id = %d", $session->id
        ));

        $original = $key !== '' ? sanitize_file_name( $file['name'] ) : $filename;
        $row      = array(
            'session_id'        => $session->id,
            'session_code'      => $code,
            'filename'          => $filename,
            'original_filename' => $original,
            'sort_order'        => ( $max_order ?? -1 ) + 1,
            'uploaded_at'       => current_time( 'mysql' ),
        );
        if ( $key !== '' ) $row['source_key'] = $key;
        if ( ! $wpdb->insert( $table, $row ) ) {
            @unlink( $dest );
            @unlink( $thumb_path );
            return new WP_Error( 'not_saved', 'Could not save the photo', array( 'status' => 500 ) );
        }

        $proof_id = (int) $wpdb->insert_id;
        $stored   = self::to_bucket( $proof_id );
        $urls     = self::proof_urls( $code, self::get_proof( $proof_id ) );

        return rest_ensure_response( array(
            'ok'        => true,
            'proof_id'  => $proof_id,
            'filename'  => $filename,
            'thumb_url' => $urls['thumb_url'],
            'url'       => $urls['url'],
            'stored'    => $stored,
        ));
    }

    // ── Admin: Get Proof List ──────────────────────────

    public static function rest_get_admin_proofs( $request ) {
        $code    = sanitize_text_field( $request['code'] );
        $session = TwellerFlow2_Session::get_by_code( $code );
        if ( ! $session ) {
            return new WP_Error( 'not_found', 'Session not found', array( 'status' => 404 ) );
        }

        $proofs    = self::get_proofs( $session->id );
        $list      = array();

        foreach ( $proofs as $p ) {
            $urls   = self::proof_urls( $code, $p );
            $list[] = array(
                'id'        => $p->id,
                'filename'  => $p->filename,
                'thumb_url' => $urls['thumb_url'],
                'url'       => $urls['url'],
            );
        }

        $included  = TwellerFlow2_Studio::pricing( $session )['included'];

        return rest_ensure_response( array(
            'ok'             => true,
            'proofs'         => $list,
            'proof_count'    => count( $list ),
            'culling_enabled'=> self::is_culling_enabled( $session->id ),
            'ready'          => (bool) get_option( 'tweller_culling_ready_' . $session->id, false ),
            'submitted'      => (bool) get_option( 'tweller_culling_submitted_' . $session->id, false ),
            'included_images'=> $included,
            'price_per_photo'=> TwellerFlow2_Studio::pricing( $session )['extra_each'],
        ));
    }

    // ── Admin: Get Proofs with Selection Status ────────

    public static function rest_get_proofs_with_status( $request ) {
        $code    = sanitize_text_field( $request['code'] );
        $session = TwellerFlow2_Session::get_by_code( $code );
        if ( ! $session ) {
            return new WP_Error( 'not_found', 'Session not found', array( 'status' => 404 ) );
        }

        $proofs     = self::get_proofs( $session->id );
        $selections = self::get_selections( $session->id );

        // Build map of selected proof IDs with their star ratings
        $selected_map = array();
        $idx = 0;
        foreach ( $selections as $sel ) {
            $idx++;
            $selected_map[ $sel->proof_id ] = intval( $sel->star_rating );
        }

        $packages = get_option( 'tweller_flow_2_packages', array() );
        $pkg      = $packages[ $session->package_type ] ?? array();
        $included = TwellerFlow2_Studio::pricing( $session )['included'];

        $list = array();
        foreach ( $proofs as $p ) {
            $is_selected = isset( $selected_map[ $p->id ] );
            $star_rating = $selected_map[ $p->id ] ?? null;
            $urls        = self::proof_urls( $code, $p );

            $list[] = array(
                'id'            => $p->id,
                'filename'      => $p->filename,
                'thumb_url'     => $urls['thumb_url'],
                'url'           => $urls['url'],
                'selected'      => $is_selected,
                'star_rating'   => $star_rating,
                'is_extra'      => $is_selected && $star_rating === 2,
            );
        }

        return rest_ensure_response( array(
            'ok'              => true,
            'proofs'          => $list,
            'total_proofs'    => count( $list ),
            'total_selected'  => count( $selections ),
            'included'        => $included,
            'price_per_photo' => TwellerFlow2_Studio::pricing( $session )['extra_each'],
            'submitted'       => (bool) get_option( 'tweller_culling_submitted_' . $session->id, false ),
        ));
    }

    // ── Admin: Delete Proof ────────────────────────────

    public static function rest_delete_proof_admin( $request ) {
        $proof_id = intval( $request['proof_id'] );
        global $wpdb;
        $table = $wpdb->prefix . self::TABLE_PROOFS;
        $proof = $wpdb->get_row( $wpdb->prepare( "SELECT * FROM $table WHERE id = %d", $proof_id ) );

        if ( ! $proof ) {
            return new WP_Error( 'not_found', 'Proof not found', array( 'status' => 404 ) );
        }

        // Delete files
        $wpdb->delete( $table, array( 'id' => $proof_id ) );
        self::delete_proof_files( array( $proof ) );

        // Last proof gone -> the round is over; reset so a re-upload starts fresh
        if ( self::count_proofs( $proof->session_id ) === 0 ) {
            self::reset_culling_round( $proof->session_id );
        }

        return rest_ensure_response( array( 'ok' => true ) );
    }

    // ── Admin: Delete ALL Proofs ───────────────────────

    /**
     * Wipe every proof for a session (files + thumbs + DB rows) and reset
     * the culling round: selections, submitted/ready flags, and upsell info
     * are cleared so a fresh set of proofs can be uploaded.
     */
    public static function rest_delete_all_proofs( $request ) {
        $code    = sanitize_text_field( $request['code'] );
        $session = TwellerFlow2_Session::get_by_code( $code );
        if ( ! $session ) {
            return new WP_Error( 'not_found', 'Session not found', array( 'status' => 404 ) );
        }

        global $wpdb;
        $proof_table = $wpdb->prefix . self::TABLE_PROOFS;
        $sel_table   = $wpdb->prefix . self::TABLE_SELECTIONS;

        $proofs  = self::get_proofs( $session->id );
        $deleted = count( $proofs );

        $wpdb->delete( $proof_table, array( 'session_id' => $session->id ) );
        $wpdb->delete( $sel_table, array( 'session_id' => $session->id ) );
        self::delete_proof_files( $proofs );

        delete_option( 'tweller_culling_submitted_' . $session->id );
        delete_option( 'tweller_culling_ready_' . $session->id );
        delete_option( 'tweller_culling_upsell_' . $session->id );

        return rest_ensure_response( array( 'ok' => true, 'deleted' => $deleted ) );
    }

    // ── Admin: Mark Ready ──────────────────────────────

    public static function rest_mark_ready_admin( $request ) {
        $code    = sanitize_text_field( $request['code'] );
        $session = TwellerFlow2_Session::get_by_code( $code );
        if ( ! $session ) {
            return new WP_Error( 'not_found', 'Session not found', array( 'status' => 404 ) );
        }

        $password = sanitize_text_field( $request->get_param( 'password' ) );
        if ( $password ) {
            self::set_password( $session->id, $password );
        }

        if ( ! self::is_culling_enabled( $session->id ) ) {
            self::enable_culling( $session->id );
        }

        update_option( 'tweller_culling_ready_' . $session->id, current_time( 'mysql' ) );

        $culling_url = self::get_culling_page_url( $code );
        update_option( 'tweller_culling_url_' . $session->id, $culling_url );

        // Send client email
        $emailed = self::send_culling_email( $session );

        return rest_ensure_response( array(
            'ok'          => true,
            'proof_count' => self::count_proofs( $session->id ),
            'culling_url' => $culling_url,
            'emailed'     => $emailed,
            'has_email'   => ! empty( $session->client_email ),
        ));
    }

    // ── Admin: Toggle Culling ──────────────────────────

    public static function rest_toggle_culling( $request ) {
        $code    = sanitize_text_field( $request['code'] );
        $session = TwellerFlow2_Session::get_by_code( $code );
        if ( ! $session ) {
            return new WP_Error( 'not_found', 'Session not found', array( 'status' => 404 ) );
        }

        $enable = (bool) $request->get_param( 'enabled' );
        if ( $enable ) {
            self::enable_culling( $session->id );
        } else {
            self::disable_culling( $session->id );
        }

        return rest_ensure_response( array( 'ok' => true, 'enabled' => $enable ) );
    }

    // ── Admin: Download Selections as CSV ─────────────

    public static function rest_download_selections( $request ) {
        $code    = sanitize_text_field( $request['code'] );
        $session = TwellerFlow2_Session::get_by_code( $code );
        if ( ! $session ) {
            return new WP_Error( 'not_found', 'Session not found', array( 'status' => 404 ) );
        }

        $selections = self::get_selections( $session->id );
        if ( empty( $selections ) ) {
            return new WP_Error( 'no_selections', 'No selections found', array( 'status' => 404 ) );
        }

        $packages = get_option( 'tweller_flow_2_packages', array() );
        $pkg      = $packages[ $session->package_type ] ?? array();
        $included = TwellerFlow2_Studio::pricing( $session )['included'];

        // Build CSV
        $lines   = array();
        $lines[] = 'Filename,Star Rating,Selection Order,Type';
        $idx     = 0;
        foreach ( $selections as $sel ) {
            $idx++;
            $star   = isset( $sel->star_rating ) ? (int) $sel->star_rating : ( $idx <= $included ? 1 : 2 );
            $type   = $star === 1 ? 'Included' : 'Extra';
            $lines[] = '"' . str_replace( '"', '""', $sel->filename ) . '",' . $star . ',' . $idx . ',"' . $type . '"';
        }

        $csv = implode( "\n", $lines );
        $filename = 'selections-' . $code . '.csv';

        // Return as a data response the admin JS can download
        return rest_ensure_response( array(
            'ok'       => true,
            'filename' => $filename,
            'csv'      => $csv,
            'count'    => count( $selections ),
        ));
    }

    // ── Admin: Download XMP Metadata (for Lightroom) ────

    public static function rest_download_xmp( $request ) {
        $code    = sanitize_text_field( $request['code'] );
        $session = TwellerFlow2_Session::get_by_code( $code );
        if ( ! $session ) {
            return new WP_Error( 'not_found', 'Session not found', array( 'status' => 404 ) );
        }

        $selections = self::get_selections( $session->id );
        if ( empty( $selections ) ) {
            return new WP_Error( 'no_selections', 'No selections found', array( 'status' => 404 ) );
        }

        $packages = get_option( 'tweller_flow_2_packages', array() );
        $pkg      = $packages[ $session->package_type ] ?? array();
        $included = TwellerFlow2_Studio::pricing( $session )['included'];

        // Create temporary zip file
        $temp_zip = tempnam( sys_get_temp_dir(), 'xmp_' );
        $zip      = new ZipArchive();
        $zip->open( $temp_zip, ZipArchive::CREATE | ZipArchive::OVERWRITE );

        $idx = 0;
        foreach ( $selections as $sel ) {
            $idx++;
            $star = isset( $sel->star_rating ) ? (int) $sel->star_rating : ( $idx <= $included ? 1 : 2 );

            // Generate XMP sidecar content
            $xmp_content = self::generate_xmp( $sel->filename, $star );

            // Add to zip with .xmp extension
            $xmp_filename = pathinfo( $sel->filename, PATHINFO_FILENAME ) . '.xmp';
            $zip->addFromString( $xmp_filename, $xmp_content );
        }

        $zip->close();

        // Read zip and return as data response
        if ( ! file_exists( $temp_zip ) ) {
            return new WP_Error( 'zip_failed', 'Could not create zip file', array( 'status' => 500 ) );
        }

        $zip_data = file_get_contents( $temp_zip );
        @unlink( $temp_zip );

        return rest_ensure_response( array(
            'ok'           => true,
            'filename'     => 'selections-' . $code . '.zip',
            'zip_base64'   => base64_encode( $zip_data ),
            'count'        => count( $selections ),
            'instruction'  => 'Extract the .xmp files into the same folder as your RAW files, then in Lightroom select those photos and run Metadata > Read Metadata from Files.',
        ));
    }

    private static function generate_xmp( $filename, $star_rating ) {
        // Lightroom sidecar: star rating + a standard colour label so LR
        // shows real label colours (Blue = included, Purple = extra).
        // The xpacket wrapper + padding is required for Adobe apps to
        // reliably recognize the file as a valid XMP sidecar.
        $label = ( intval( $star_rating ) === 1 ) ? 'Blue' : 'Purple';

        $xmp = '<?xpacket begin="' . "\xEF\xBB\xBF" . '" id="W5M0MpCehiHzreSzNTczkc9d"?>' . "\n" .
            '<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="Tweller Bookings WP">' . "\n" .
            ' <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' . "\n" .
            '  <rdf:Description rdf:about=""' . "\n" .
            '    xmlns:xmp="http://ns.adobe.com/xap/1.0/"' . "\n" .
            '    xmlns:lr="http://ns.adobe.com/lightroom/1.0/"' . "\n" .
            '   xmp:Rating="' . intval( $star_rating ) . '"' . "\n" .
            '   xmp:Label="' . esc_xml( $label ) . '"/>' . "\n" .
            ' </rdf:RDF>' . "\n" .
            '</x:xmpmeta>' . "\n" .
            str_repeat( ' ', 200 ) . "\n" .
            '<?xpacket end="w"?>';

        return $xmp;
    }

    // ── Selection Confirmation Email ───────────────────

    public static function send_selection_email( $session, $total_selected, $included, $extra_count, $extra_cost_ttd, $tier = '' ) {
        if ( empty( $session->client_email ) ) return;

        $banking     = get_option( 'tweller_flow_2_banking', '' );
        $pricing     = TwellerFlow2_Studio::pricing( $session );
        $extras      = TwellerFlow2_Studio::extras_state( $session->id );
        $pkg_name    = $pricing['package_name'];
        $tracker_url = TwellerFlow2_Notifications::get_tracker_url( $session->tracking_code );
        $tier        = $tier !== '' ? $tier : $extras['tier'];

        $subject = "We've Received Your Photo Selections! 📸";

        $extra_section = '';
        if ( $extras['amount'] > 0 ) {
            $card_url = TwellerFlow2_Studio::extras_pay_url( $session );
            if ( ! $card_url ) $card_url = (string) get_option( 'tweller_flow_2_wipay_url', '' );
            $payment_html = '';
            if ( $extras['due'] > 0 && $card_url ) {
                $payment_html .= "
                    <div style='margin-bottom:16px;'>
                        <strong style='display:block; color:#374151; margin-bottom:6px;'>Pay Online (Credit / Debit Card)</strong>"
                        . TwellerFlow2_Notifications::email_button( $card_url, 'Pay ' . self::ttd( $extras['due'] ) . ' by card' ) . "
                    </div>";
            }
            if ( $extras['due'] > 0 && $banking ) {
                $banking_escaped = nl2br( esc_html( $banking ) );
                $payment_html .= "
                    <div style='margin-bottom:16px;'>
                        <strong style='display:block; color:#374151; margin-bottom:6px;'>Bank Transfer</strong>
                        <div style='background:#F9FAFB; padding:14px 16px; border-radius:8px; border:1px solid #E5E7EB; font-size:14px; color:#374151; line-height:1.8;'>
                            {$banking_escaped}
                        </div>
                    </div>";
            }
            $what = $tier === 'bundle'
                ? "<tr><td style='padding:6px 0;'>Every photo from your session</td><td style='padding:6px 0; text-align:right; color:#B0922F; font-weight:600;'>" . self::ttd( $extras['amount'] ) . "</td></tr>"
                : "<tr><td style='padding:6px 0;'>Extra photos ({$extra_count})</td><td style='padding:6px 0; text-align:right; color:#B0922F; font-weight:600;'>" . self::ttd( $extras['amount'] ) . "</td></tr>";
            $paid_row = $extras['paid_amount'] > 0
                ? "<tr><td style='padding:6px 0;'>Already paid</td><td style='padding:6px 0; text-align:right; font-weight:600;'>− " . self::ttd( $extras['paid_amount'] ) . "</td></tr>"
                : '';
            $due_label = $extras['due'] > 0 ? 'Amount Due' : 'Paid in full — thank you';

            $extra_section = "
                <div style='background:#FBF7EC; border:1px solid #E7D7A6; border-radius:10px; padding:20px 24px; margin:24px 0;'>
                    <h3 style='margin:0 0 12px; color:#1A1A1A; font-size:16px;'>Your Extra Photos</h3>
                    <table style='width:100%; border-collapse:collapse; font-size:14px; color:#374151;'>
                        <tr><td style='padding:6px 0;'>Photos in your package</td><td style='padding:6px 0; text-align:right; font-weight:600;'>{$included}</td></tr>
                        <tr><td style='padding:6px 0;'>Photos you chose</td><td style='padding:6px 0; text-align:right; font-weight:600;'>{$total_selected}</td></tr>
                        {$what}
                        {$paid_row}
                        <tr style='border-top:2px solid #E7D7A6;'>
                            <td style='padding:10px 0 0; font-size:16px; font-weight:700; color:#1A1A1A;'>{$due_label}</td>
                            <td style='padding:10px 0 0; text-align:right; font-size:18px; font-weight:700; color:#1A1A1A;'>" . ( $extras['due'] > 0 ? self::ttd( $extras['due'] ) : '' ) . "</td>
                        </tr>
                    </table>
                </div>" . ( $payment_html ? "
                <div style='margin:20px 0;'>
                    <h3 style='font-size:16px; color:#111827; margin:0 0 14px;'>How to Pay</h3>
                    {$payment_html}
                    <p style='font-size:13px; color:#6B7280; margin-top:8px;'>Please use your shoot code <strong>{$session->tracking_code}</strong> as a reference when paying.</p>
                </div>" : '' );
        }

        $next_steps = "<div style='background:#F8FAFC; border-radius:10px; padding:20px 24px; margin:24px 0;'>
                <h3 style='font-size:15px; color:#374151; margin:0 0 10px;'>What Happens Next?</h3>
                <ol style='margin:0; padding-left:20px; font-size:14px; color:#374151; line-height:2;'>
                    <li>We retouch the photos you chose</li>
                    <li>Your gallery goes live for download</li>
                    <li>You'll receive an email the moment it's ready</li>
                </ol>
            </div>";
        $track_button = TwellerFlow2_Notifications::email_button_row( $tracker_url, 'Track My Session' );

        $body = "
            <h2 style='color:#111827; font-size:22px; margin:0 0 8px;'>Thank you, {$session->client_name}! 🎉</h2>
            <p style='color:#6B7280; font-size:15px; margin:0 0 24px;'>We've received your photo choices and we're excited to start editing.</p>

            <div style='background:#F0FDF4; border:1px solid #BBF7D0; border-radius:10px; padding:20px 24px; margin-bottom:24px;'>
                <div style='font-size:18px; font-weight:700; color:#15803D;'>{$total_selected} Photos Chosen</div>
                <div style='font-size:13px; color:#16A34A;'>{$pkg_name} &mdash; {$included} photos included</div>
            </div>

            {$extra_section}

            {$next_steps}

            <p style='font-size:14px; color:#374151;'>You can track your session progress anytime:</p>
            {$track_button}

            <p style='font-size:13px; color:#9CA3AF; text-align:center; margin-top:24px;'>Questions? Reply to this email — we're happy to help! 😊</p>
        ";

        list( $subject, $body ) = TwellerFlow2_Email_Templates::resolve( 'culling_selection', $subject, $body, array(
            'client_name'        => esc_html( $session->client_name ),
            'total_selected'     => (int) $total_selected,
            'package'            => esc_html( $pkg_name ),
            'included'           => (int) $included,
            'extra_cost_section' => $extra_section,
            'next_steps'         => $next_steps,
            'track_button'       => $track_button,
        ) );

        TwellerFlow2_Notifications::send_email( $session, $subject, $body );
    }
}
