<?php
if ( ! defined( 'ABSPATH' ) ) exit;

/**
 * Social media portal: a separate sign-in where the studio's social media
 * person sees the albums that may be posted, picks photos and downloads them.
 *
 * - Shown: delivered albums whose client allows posting. Older bookings that
 *   were never asked stay out until the studio switches them on, and any album
 *   can be switched off.
 * - Downloading counts against the client's limit (TwellerFlow2_Social_Posting::claim).
 *   A full-size file is only served once its photo has been claimed.
 * - People have a portal password of their own, apart from any website account
 *   with the same email. Nothing here can open or change a WordPress login.
 * - Pages and errors never carry a photo's public address or the shoot code:
 *   either would open the client's own gallery and get round the limit.
 */
class TwellerFlow2_Social_Portal {

    const ROLE        = 'tweller_social'; // 3.86.0 only, see migrate()
    const OPT_PEOPLE  = 'tweller_social_people'; // id => name, email, pass, token, key, key_until
    const OPT_SEEN    = 'tweller_social_seen_';  // + id
    const COOKIE      = 'tweller_social_session';
    const PATH        = 'social-portal';
    const PAGE        = 'tweller-flow-2-social-portal';
    const OPT_ALBUMS  = 'tweller_social_portal_albums'; // session id => 1 shown / 0 hidden, where the studio decided
    const STAY_DAYS   = 30;
    const LINK_DAYS   = 7;
    const MIN_PASS    = 10;

    public static function init() {
        add_action( 'parse_request', array( __CLASS__, 'maybe_serve' ), 0 );
        add_action( 'rest_api_init', array( __CLASS__, 'register_routes' ) );
        add_action( 'admin_menu', array( __CLASS__, 'admin_menu' ), 32 );
        add_action( 'admin_post_tweller_social_portal', array( __CLASS__, 'admin_save' ) );
    }

    public static function url( $args = array() ) {
        $base = get_option( 'permalink_structure' ) ? home_url( '/' . self::PATH . '/' ) : home_url( '/?tweller_social=1' );
        return $args ? add_query_arg( $args, $base ) : $base;
    }

    // ── People ───────────────────────────────────────

    private static function records() { $p = get_option( self::OPT_PEOPLE, array() ); return is_array( $p ) ? $p : array(); }

    private static function save_record( $id, $row ) {
        wp_cache_delete( self::OPT_PEOPLE, 'options' );
        $all = self::records();
        if ( $row ) $all[ $id ] = $row; else unset( $all[ $id ] );
        update_option( self::OPT_PEOPLE, $all, false );
    }

    private static function by_email( $email ) {
        foreach ( self::records() as $id => $p ) if ( $email !== '' && strcasecmp( $p['email'], $email ) === 0 ) return $p + array( 'id' => $id );
        return null;
    }

    /** 3.86.0 made a WordPress user per person. Bring them over, password included. */
    private static function migrate() {
        if ( ! get_role( self::ROLE ) ) return;
        require_once ABSPATH . 'wp-admin/includes/user.php';
        foreach ( get_users( array( 'role' => self::ROLE ) ) as $u ) {
            if ( ! self::by_email( $u->user_email ) ) {
                $joined = get_user_meta( $u->ID, 'tweller_social_joined', true );
                self::save_record( self::next_id(), array( 'name' => $u->display_name, 'email' => $u->user_email, 'pass' => $joined ? $u->user_pass : '', 'token' => wp_generate_password( 40, false ), 'key' => '', 'key_until' => 0 ) );
            }
            if ( array_values( (array) $u->roles ) === array( self::ROLE ) && ! is_multisite() ) wp_delete_user( $u->ID );
            else $u->remove_role( self::ROLE );
        }
        remove_role( self::ROLE );
    }

    /** Never one that was used before. */
    private static function next_id() {
        $n = (int) get_option( 'tweller_social_last_id', 0 ) + 1;
        update_option( 'tweller_social_last_id', $n, false );
        return $n;
    }

    public static function people() {
        self::migrate();
        $out = array();
        foreach ( self::records() as $id => $p ) {
            $out[] = array( 'id' => (int) $id, 'name' => $p['name'], 'email' => $p['email'], 'joined' => $p['pass'] !== '', 'seen' => (string) get_option( self::OPT_SEEN . $id, '' ) );
        }
        return $out;
    }

    /** @return array|WP_Error { id, name, link, emailed } */
    public static function add_person( $name, $email ) {
        self::migrate();
        $name  = sanitize_text_field( $name );
        $email = sanitize_email( $email );
        if ( $name === '' ) return new WP_Error( 'no_name', 'Add their name.', array( 'status' => 400 ) );
        if ( ! is_email( $email ) ) return new WP_Error( 'bad_email', 'That email address does not look right.', array( 'status' => 400 ) );
        $have = self::by_email( $email );
        if ( $have ) return new WP_Error( 'already_on', $have['name'] . ' is already on the portal with that email. Tap their name to send the link again.', array( 'status' => 409 ) );
        $id = self::next_id();
        self::save_record( $id, array( 'name' => $name, 'email' => $email, 'pass' => '', 'token' => wp_generate_password( 40, false ), 'key' => '', 'key_until' => 0 ) );
        return self::invite( $id );
    }

    /** A fresh set-password link, emailed to them and returned for WhatsApp. */
    public static function invite( $id ) {
        self::migrate();
        $p = self::records()[ (int) $id ] ?? null;
        if ( ! $p ) return new WP_Error( 'not_found', 'That person is not on the portal.', array( 'status' => 404 ) );
        $key = (int) $id . '-' . wp_generate_password( 40, false );
        $p['key'] = hash( 'sha256', $key );
        $p['key_until'] = time() + self::LINK_DAYS * DAY_IN_SECONDS;
        self::save_record( (int) $id, $p );
        $link = self::url( array( 'key' => $key ) );
        $N    = 'TwellerFlow2_Notifications';
        $body = "<h2 style='color:#101010; font-weight:600;'>Hi " . esc_html( $p['name'] ) . "</h2>"
            . '<p>Use the button below to choose your password for the Tweller Studios social media portal. There you can see the albums that are OK to post, then pick and download photos.</p>'
            . $N::email_button_row( $link, 'Choose my password' )
            . '<p>The link works for ' . self::LINK_DAYS . ' days. After that, sign in with this email address at ' . esc_html( self::url() ) . '</p>'
            . '<p>This password is only for the portal. If you also have an account on our website, that one stays as it is.</p>';
        $sent = $N::send_raw( $p['email'], 'Your Tweller Studios social media portal', $body );
        return array( 'id' => (int) $id, 'name' => $p['name'], 'link' => $link, 'emailed' => (bool) $sent );
    }

    public static function remove_person( $id ) {
        self::migrate();
        if ( ! isset( self::records()[ (int) $id ] ) ) return new WP_Error( 'not_found', 'That person is not on the portal.', array( 'status' => 404 ) );
        self::save_record( (int) $id, null );
        delete_option( self::OPT_SEEN . (int) $id );
        return true;
    }

    // ── Staying signed in ────────────────────────────

    // The cookie is signed with the person's own token, which changes with
    // their password and goes when they are removed.
    private static function sign( $id, $until, $token ) { return hash_hmac( 'sha256', "$id|$until|$token", wp_salt( 'auth' ) ); }

    private static function set_cookie( $value, $until ) {
        setcookie( self::COOKIE, $value, array( 'expires' => $until, 'path' => '/', 'secure' => is_ssl(), 'httponly' => true, 'samesite' => 'Lax' ) );
    }

    /** Whoever is looking: a portal person, the studio itself, or null. */
    private static function visitor() {
        $c = explode( '|', (string) wp_unslash( is_string( $_COOKIE[ self::COOKIE ] ?? '' ) ? ( $_COOKIE[ self::COOKIE ] ?? '' ) : '' ) );
        if ( count( $c ) === 3 && (int) $c[1] > time() ) {
            $p = self::records()[ (int) $c[0] ] ?? null;
            if ( $p && $p['pass'] !== '' && hash_equals( self::sign( (int) $c[0], (int) $c[1], $p['token'] ), $c[2] ) ) return array( 'id' => (int) $c[0], 'name' => $p['name'], 'token' => $p['token'] );
        }
        return current_user_can( 'manage_options' ) ? array( 'id' => 0, 'name' => wp_get_current_user()->display_name, 'token' => '' ) : null;
    }

    // ── Albums ───────────────────────────────────────

    private static function choices() { $c = get_option( self::OPT_ALBUMS, array() ); return is_array( $c ) ? $c : array(); }

    /** Delivered albums whose client allows posting, newest delivery first. */
    public static function albums() {
        global $wpdb;
        $st = $wpdb->prefix . TWELLER_FLOW_2_TABLE_SESSIONS;
        $ht = $wpdb->prefix . TWELLER_FLOW_2_TABLE_STAGE_HISTORY;
        $pt = $wpdb->prefix . 'tweller_gallery_photos';
        $rows = (array) $wpdb->get_results( "SELECT s.*, g.n AS photo_count,
                ( SELECT MIN( h.timestamp ) FROM $ht h WHERE h.session_id = s.id AND h.stage = 'delivered' ) AS delivered_at
            FROM $st s JOIN ( SELECT session_id, COUNT(*) AS n FROM $pt GROUP BY session_id ) g ON g.session_id = s.id
            WHERE s.current_stage = 'delivered' ORDER BY COALESCE( delivered_at, s.session_date ) DESC, s.id DESC LIMIT 400" );
        $chosen = self::choices();
        $out = array();
        foreach ( $rows as $s ) {
            $info = TwellerFlow2_Social_Posting::info( $s );
            if ( $info['limit'] === 0 ) continue;
            $out[] = array( 'session' => $s, 'info' => $info, 'shown' => self::shown( $s->id, $info, $chosen ) );
        }
        return $out;
    }

    private static function shown( $id, $info, $chosen = null ) {
        if ( $chosen === null ) $chosen = self::choices();
        return isset( $chosen[ (int) $id ] ) ? (bool) $chosen[ (int) $id ] : (bool) $info['recorded'];
    }

    /** The session, only if the portal may show it right now. */
    private static function open_album( $id ) {
        $s = $id ? TwellerFlow2_Session::get( (int) $id ) : null;
        if ( ! $s || $s->current_stage !== 'delivered' ) return null;
        $info = TwellerFlow2_Social_Posting::info( $s );
        return $info['limit'] !== 0 && self::shown( $s->id, $info ) ? $s : null;
    }

    /** @param int[] $ids */
    public static function set_shown( $ids, $on ) {
        $c = self::choices();
        foreach ( $ids as $id ) $c[ (int) $id ] = $on ? 1 : 0;
        update_option( self::OPT_ALBUMS, $c, false );
    }

    private static function not_asked_ids() {
        $ids = array();
        foreach ( self::albums() as $a ) if ( ! $a['info']['recorded'] ) $ids[] = (int) $a['session']->id;
        return $ids;
    }

    private static function first_name( $s ) { return strtok( trim( (string) $s->client_name ), ' ' ) ?: 'Client'; }

    // ── App ──────────────────────────────────────────

    public static function register_routes() {
        $auth = array( 'TwellerFlow2_Photo_Automation', 'verify_api_key' );
        $add  = function ( $path, $method, $cb ) use ( $auth ) {
            register_rest_route( 'tweller-flow-2/v1', '/automation/social-portal' . $path, array( 'methods' => $method, 'callback' => $cb, 'permission_callback' => $auth ) );
        };
        $done = function ( $r ) { return is_wp_error( $r ) ? $r : rest_ensure_response( array( 'ok' => true ) + ( is_array( $r ) ? $r : array() ) ); };
        $add( '', 'GET', array( __CLASS__, 'rest_overview' ) );
        $add( '/people', 'POST', function ( $q ) use ( $done ) { return $done( self::add_person( (string) $q->get_param( 'name' ), (string) $q->get_param( 'email' ) ) ); } );
        $add( '/people/(?P<id>\d+)/invite', 'POST', function ( $q ) use ( $done ) { return $done( self::invite( (int) $q['id'] ) ); } );
        $add( '/people/(?P<id>\d+)/remove', 'POST', function ( $q ) use ( $done ) { return $done( self::remove_person( (int) $q['id'] ) ); } );
        $add( '/albums', 'POST', function ( $q ) use ( $done ) {
            $ids = $q->get_param( 'not_asked' ) ? self::not_asked_ids() : array_filter( array( (int) $q->get_param( 'id' ) ) );
            if ( ! $ids ) return new WP_Error( 'no_album', 'No album given.', array( 'status' => 400 ) );
            self::set_shown( $ids, $q->get_param( 'shown' ) === '1' );
            return $done( true );
        } );
    }

    public static function rest_overview() {
        $albums = array();
        foreach ( self::albums() as $a ) {
            $s = $a['session'];
            $pics = TwellerFlow2_Photo_Automation::album_pictures( $s );
            $albums[] = array(
                'id' => (int) $s->id, 'tracking_code' => $s->tracking_code, 'client_name' => $s->client_name,
                'type' => TwellerFlow2_Photo_Automation::shoot_info( $s )['type'], 'session_date' => $s->session_date,
                'photo_count' => (int) $s->photo_count, 'shown' => $a['shown'], 'asked' => $a['info']['recorded'],
                'remaining' => $a['info']['remaining'], 'photos' => array_slice( $pics['photos'], 0, 1 ), 'focus' => $pics['focus'],
            );
        }
        return rest_ensure_response( array( 'ok' => true, 'url' => self::url(), 'people' => self::people(), 'albums' => $albums, 'log' => self::log_rows( 30 ) ) );
    }

    /** Who downloaded what, newest first. */
    public static function log_rows( $n = 50 ) {
        $out = array();
        foreach ( array_slice( array_reverse( (array) get_option( TwellerFlow2_Social_Posting::OPT_LOG, array() ) ), 0, $n ) as $l ) {
            $s = TwellerFlow2_Session::get( (int) $l['session'] );
            $out[] = array( 'who' => $l['who'], 'at' => $l['at'], 'count' => count( $l['ids'] ), 'client_name' => $s ? $s->client_name : 'Deleted album' );
        }
        return $out;
    }

    // ── wp-admin ─────────────────────────────────────

    public static function admin_menu() {
        add_submenu_page( 'tweller-flow-2', 'Social Media Portal', 'Social Portal', 'manage_options', self::PAGE, function () {
            $fresh = get_transient( 'tweller_social_link_' . get_current_user_id() );
            delete_transient( 'tweller_social_link_' . get_current_user_id() );
            $people = self::people(); $albums = self::albums(); $log = self::log_rows();
            include TWELLER_FLOW_2_PLUGIN_DIR . 'admin/views/social-portal.php';
        } );
    }

    public static function admin_save() {
        if ( ! current_user_can( 'manage_options' ) ) wp_die( 'Not allowed.', 403 );
        check_admin_referer( 'tweller_social_portal' );
        $do = sanitize_key( $_POST['do'] ?? '' );
        $id = (int) ( $_POST['id'] ?? 0 );
        $r  = true;
        if ( $do === 'add' ) $r = self::add_person( (string) wp_unslash( $_POST['name'] ?? '' ), (string) wp_unslash( $_POST['email'] ?? '' ) );
        elseif ( $do === 'invite' ) $r = self::invite( $id );
        elseif ( $do === 'remove' ) $r = self::remove_person( $id );
        elseif ( $do === 'show' || $do === 'hide' ) self::set_shown( array( $id ), $do === 'show' );
        elseif ( $do === 'show_not_asked' ) self::set_shown( self::not_asked_ids(), true );
        if ( is_array( $r ) ) set_transient( 'tweller_social_link_' . get_current_user_id(), $r, 5 * MINUTE_IN_SECONDS );
        $args = is_wp_error( $r ) ? array( 'err' => rawurlencode( $r->get_error_message() ) ) : array( 'saved' => 1 );
        wp_safe_redirect( add_query_arg( $args, admin_url( 'admin.php?page=' . self::PAGE ) ) );
        exit;
    }

    // ── The portal itself ────────────────────────────

    private static $nonce = 'tweller_social_portal';

    public static function maybe_serve( $wp ) {
        if ( trim( (string) $wp->request, '/' ) !== self::PATH && empty( $_GET['tweller_social'] ) ) return;
        if ( ! defined( 'DONOTCACHEPAGE' ) ) define( 'DONOTCACHEPAGE', true );
        nocache_headers();
        header( 'X-Robots-Tag: noindex, nofollow' );
        header( 'X-Frame-Options: DENY' );
        header( 'Referrer-Policy: same-origin' );

        self::migrate();
        $me = self::visitor();
        // The token makes it this person's: signed-out visitors all share one nonce.
        self::$nonce = 'tweller_social_portal' . ( $me['token'] ?? '' );
        $post = ( $_SERVER['REQUEST_METHOD'] ?? '' ) === 'POST' ? sanitize_key( $_POST['do'] ?? '' ) : '';
        if ( $post && ! wp_verify_nonce( (string) ( $_POST['_wpnonce'] ?? '' ), self::$nonce ) ) {
            if ( $post === 'claim' ) wp_send_json( array( 'message' => 'Your page is out of date. Reload it and try again.' ), 403 );
            self::view( 'login', array( 'error' => 'That took a while, so please try again.' ) );
        }

        // Also when the studio is signed in to WordPress in the same browser.
        if ( isset( $_REQUEST['key'] ) ) self::do_password( $post === 'password' );
        if ( ! $me ) {
            if ( isset( $_GET['preview'] ) || isset( $_GET['file'] ) || isset( $_GET['zip'] ) ) self::stop( 403 );
            if ( $post === 'claim' ) wp_send_json( array( 'message' => 'Please sign in again.' ), 401 );
            if ( $post === 'forgot' ) self::do_forgot();
            if ( $post === 'login' ) self::do_login();
            self::view( isset( $_GET['forgot'] ) ? 'forgot' : 'login' );
        }

        if ( $post === 'logout' ) {
            self::set_cookie( '', time() - DAY_IN_SECONDS );
            if ( ! $me['id'] ) wp_logout();
            self::go( self::url() );
        }
        if ( $post === 'claim' ) self::do_claim( $me['name'] );
        if ( isset( $_GET['preview'] ) ) self::send_photo( (int) $_GET['preview'], true );
        if ( isset( $_GET['file'] ) )    self::send_photo( (int) $_GET['file'], false );
        if ( isset( $_GET['zip'] ) )     self::send_zip( (int) $_GET['zip'], self::ids( $_GET['ids'] ?? '' ) );

        if ( $me['id'] ) update_option( self::OPT_SEEN . $me['id'], current_time( 'mysql' ), false );
        if ( isset( $_GET['album'] ) ) {
            $s = self::open_album( (int) $_GET['album'] );
            if ( ! $s ) self::go( self::url() );
            self::view( 'album', array( 's' => $s, 'info' => TwellerFlow2_Social_Posting::info( $s ), 'photos' => TwellerFlow2_Gallery::get_photos( $s->id ) ) );
        }
        self::view( 'albums', array( 'albums' => array_values( array_filter( self::albums(), function ( $a ) { return $a['shown']; } ) ) ) );
    }

    private static function view( $screen, $vars = array() ) {
        $nonce = wp_create_nonce( self::$nonce );
        $error = $notice = '';
        extract( $vars, EXTR_OVERWRITE );
        header( 'Content-Type: text/html; charset=UTF-8' );
        status_header( 200 );
        include TWELLER_FLOW_2_PLUGIN_DIR . 'public/social-portal.php';
        exit;
    }

    private static function go( $url ) { wp_safe_redirect( $url ); exit; }
    private static function stop( $code ) { status_header( $code ); header( 'Content-Type: text/plain' ); echo $code === 403 ? 'Not allowed.' : 'Not found.'; exit; }
    private static function ids( $raw ) { return array_values( array_unique( array_filter( array_map( 'intval', is_array( $raw ) ? $raw : explode( ',', (string) $raw ) ) ) ) ); }

    /** Count a try; true once there have been more than $max in $seconds. */
    private static function too_many( $what, $max, $seconds ) {
        $k = 'tw_sp_' . md5( $what . '|' . ( $_SERVER['REMOTE_ADDR'] ?? '' ) );
        $n = (int) get_transient( $k ) + 1;
        set_transient( $k, $n, $seconds );
        return $n > $max;
    }

    private static function do_login() {
        $email = sanitize_email( (string) wp_unslash( $_POST['email'] ?? '' ) );
        if ( self::too_many( 'login', 40, 900 ) || self::too_many( 'login' . strtolower( $email ), 8, 900 ) ) {
            self::view( 'login', array( 'error' => 'Too many tries. Wait 15 minutes, or use “Forgot your password?”.', 'email' => $email ) );
        }
        $p = self::by_email( $email );
        if ( ! $p || $p['pass'] === '' || ! wp_check_password( (string) wp_unslash( $_POST['password'] ?? '' ), $p['pass'] ) ) {
            self::view( 'login', array( 'error' => 'That email and password don’t match.', 'email' => $email ) );
        }
        self::sign_in( $p['id'], $p['token'] );
    }

    private static function sign_in( $id, $token ) {
        $until = time() + self::STAY_DAYS * DAY_IN_SECONDS;
        self::set_cookie( "$id|$until|" . self::sign( $id, $until, $token ), $until );
        self::go( self::url() );
    }

    private static function do_forgot() {
        $p = self::by_email( sanitize_email( (string) wp_unslash( $_POST['email'] ?? '' ) ) );
        if ( ! self::too_many( 'forgot', 5, HOUR_IN_SECONDS ) && $p ) self::invite( $p['id'] );
        self::view( 'login', array( 'notice' => 'If that email has a portal account, a link to choose a new password is on its way.' ) );
    }

    private static function do_password( $save ) {
        $key   = is_string( $_REQUEST['key'] ) ? wp_unslash( $_REQUEST['key'] ) : '';
        $id    = (int) $key;
        $p     = self::too_many( 'key', 40, 900 ) ? null : ( self::records()[ $id ] ?? null );
        if ( ! $p || $p['key'] === '' || $p['key_until'] < time() || ! hash_equals( $p['key'], hash( 'sha256', $key ) ) ) {
            self::view( 'login', array( 'error' => 'That link has expired or was already used. Sign in, or use “Forgot your password?” for a new one.' ) );
        }
        if ( ! $save ) self::view( 'password', array( 'key' => $key ) );
        $pass = (string) wp_unslash( $_POST['password'] ?? '' );
        if ( strlen( $pass ) < self::MIN_PASS ) self::view( 'password', array( 'key' => $key, 'error' => 'Use at least ' . self::MIN_PASS . ' characters.' ) );
        $p = array( 'pass' => wp_hash_password( $pass ), 'token' => wp_generate_password( 40, false ), 'key' => '', 'key_until' => 0 ) + $p;
        self::save_record( $id, $p );
        self::sign_in( $id, $p['token'] );
    }

    /** Count the chosen photos as posted and say where to fetch them. */
    private static function do_claim( $who ) {
        $s = self::open_album( (int) ( $_POST['album'] ?? 0 ) );
        if ( ! $s ) wp_send_json( array( 'message' => 'This album is no longer available.' ), 404 );
        $ids = self::ids( $_POST['ids'] ?? '' );
        $r   = TwellerFlow2_Social_Posting::claim( $s, $ids, $who );
        if ( is_wp_error( $r ) ) wp_send_json( array( 'message' => $r->get_error_message() ), $r->get_error_data()['status'] ?? 400 );
        $files = array();
        foreach ( TwellerFlow2_Gallery::get_photos( $s->id ) as $p ) {
            if ( in_array( (int) $p->id, $ids, true ) ) $files[] = array( 'name' => $p->filename, 'url' => self::url( array( 'file' => (int) $p->id ) ) );
        }
        wp_send_json( array( 'files' => $files, 'zip' => self::url( array( 'zip' => (int) $s->id, 'ids' => implode( ',', $ids ) ) ) ) );
    }

    private static function send_photo( $id, $preview ) {
        global $wpdb;
        $p = $wpdb->get_row( $wpdb->prepare( "SELECT * FROM {$wpdb->prefix}tweller_gallery_photos WHERE id = %d", $id ) );
        $s = $p ? self::open_album( (int) $p->session_id ) : null;
        if ( ! $s ) self::stop( 404 );
        if ( ! $preview && ! isset( TwellerFlow2_Social_Posting::posted( $s->id )[ $id ] ) ) self::stop( 403 );

        if ( function_exists( 'set_time_limit' ) ) @set_time_limit( 0 );
        @ini_set( 'zlib.output_compression', 'Off' );
        $bucket = TwellerFlow2_Gallery::in_bucket( $p );
        $dir    = TwellerFlow2_Gallery::get_gallery_dir( $s->tracking_code );
        $path   = $dir . ( $preview ? '/thumbs/' : '/' ) . $p->filename;
        if ( ! $bucket && $preview && ! is_file( $path ) && is_file( $dir . '/' . $p->filename ) ) {
            wp_mkdir_p( $dir . '/thumbs' );
            TwellerFlow2_Gallery::create_thumbnail( $dir . '/' . $p->filename, $path );
        }
        if ( ! $bucket && ! is_file( $path ) ) self::stop( 404 );

        $type = wp_check_filetype( $p->filename )['type'] ?: 'image/jpeg';
        while ( ob_get_level() > 0 ) ob_end_clean();
        $head = function ( $size ) use ( $preview, $p, $type ) {
            header( 'Content-Type: ' . $type );
            header( 'X-Content-Type-Options: nosniff' );
            if ( $size > 0 ) header( 'Content-Length: ' . $size );
            if ( $preview ) { header_remove( 'Expires' ); header( 'Cache-Control: private, max-age=3600' ); }
            else header( 'Content-Disposition: attachment; filename="' . str_replace( '"', '', $p->filename ) . '"' );
        };
        if ( ! $bucket ) { $head( filesize( $path ) ); readfile( $path ); exit; }
        $started = false;
        $r = TwellerFlow2_Storage::stream( $preview ? TwellerFlow2_Storage::thumb_key( $p->remote_key ) : $p->remote_key, function ( $bytes ) use ( &$started, $head, $preview, $p ) {
            if ( ! $started ) { $started = true; $head( $preview ? 0 : (int) $p->file_size ); }
            echo $bytes; flush();
        } );
        if ( is_wp_error( $r ) && ! $started ) self::stop( 404 );
        exit;
    }

    private static function send_zip( $album, $ids ) {
        $s = self::open_album( $album );
        if ( ! $s ) self::stop( 404 );
        $ok   = TwellerFlow2_Social_Posting::posted( $s->id );
        $rows = array_filter( TwellerFlow2_Gallery::get_photos( $s->id ), function ( $p ) use ( $ids, $ok ) {
            return in_array( (int) $p->id, $ids, true ) && isset( $ok[ (int) $p->id ] );
        } );
        $entries = TwellerFlow2_Gallery::zip_entries( $s->tracking_code, $rows );
        if ( ! $entries ) self::stop( 404 );
        TwellerFlow2_Zip_Stream::send( $entries, sanitize_file_name( self::first_name( $s ) ) . '-to-post.zip' );
    }
}
