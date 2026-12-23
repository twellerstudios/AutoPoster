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
 * - Pages and errors never carry a photo's public address or the shoot code:
 *   either would open the client's own gallery and get round the limit.
 */
class TwellerFlow2_Social_Portal {

    const ROLE        = 'tweller_social';
    const PATH        = 'social-portal';
    const PAGE        = 'tweller-flow-2-social-portal';
    const OPT_ALBUMS  = 'tweller_social_portal_albums'; // session id => 1 shown / 0 hidden, where the studio decided
    const LINK_DAYS   = 7;
    const MIN_PASS    = 10;

    public static function init() {
        add_action( 'parse_request', array( __CLASS__, 'maybe_serve' ), 0 );
        add_action( 'rest_api_init', array( __CLASS__, 'register_routes' ) );
        add_action( 'admin_menu', array( __CLASS__, 'admin_menu' ), 32 );
        add_action( 'admin_post_tweller_social_portal', array( __CLASS__, 'admin_save' ) );
        // On init: without any WordPress rights they'd get a bare "not allowed" before admin_init.
        add_action( 'init', array( __CLASS__, 'block_admin' ), 99 );
        add_filter( 'show_admin_bar', function ( $show ) { return self::only_portal( wp_get_current_user() ) ? false : $show; } );
    }

    public static function url( $args = array() ) {
        $base = get_option( 'permalink_structure' ) ? home_url( '/' . self::PATH . '/' ) : home_url( '/?tweller_social=1' );
        return $args ? add_query_arg( $args, $base ) : $base;
    }

    // ── People ───────────────────────────────────────

    private static function has_role( $user ) {
        return $user instanceof WP_User && $user->exists() && in_array( self::ROLE, (array) $user->roles, true );
    }

    /** An account that exists for this portal and nothing else. */
    private static function only_portal( $user ) {
        return self::has_role( $user ) && array_values( (array) $user->roles ) === array( self::ROLE ) && ! is_super_admin( $user->ID );
    }

    public static function block_admin() {
        if ( ! is_admin() || wp_doing_ajax() || ! self::only_portal( wp_get_current_user() ) ) return;
        wp_safe_redirect( self::url() );
        exit;
    }

    public static function people() {
        return array_map( function ( $u ) {
            return array(
                'id'     => (int) $u->ID,
                'name'   => $u->display_name,
                'email'  => $u->user_email,
                'joined' => (bool) get_user_meta( $u->ID, 'tweller_social_joined', true ),
                'seen'   => (string) get_user_meta( $u->ID, 'tweller_social_seen', true ),
            );
        }, get_users( array( 'role' => self::ROLE, 'orderby' => 'display_name' ) ) );
    }

    /** @return array|WP_Error { id, link, emailed } */
    public static function add_person( $name, $email ) {
        $name  = sanitize_text_field( $name );
        $email = sanitize_email( $email );
        if ( $name === '' ) return new WP_Error( 'no_name', 'Add their name.', array( 'status' => 400 ) );
        if ( ! is_email( $email ) ) return new WP_Error( 'bad_email', 'That email address does not look right.', array( 'status' => 400 ) );
        if ( email_exists( $email ) ) {
            return new WP_Error( 'email_taken', 'That email already has an account on your website. Use a different email for the portal.', array( 'status' => 409 ) );
        }
        if ( ! get_role( self::ROLE ) ) add_role( self::ROLE, 'Social Media', array() );

        $base = sanitize_user( 'social-' . sanitize_title( $name ), true );
        $login = $base; $i = 2;
        while ( username_exists( $login ) ) $login = $base . '-' . $i++;
        $id = wp_insert_user( array(
            'user_login' => $login, 'user_email' => $email, 'user_pass' => wp_generate_password( 32 ),
            'display_name' => $name, 'first_name' => $name, 'role' => self::ROLE,
        ) );
        if ( is_wp_error( $id ) ) return new WP_Error( 'user_failed', $id->get_error_message(), array( 'status' => 400 ) );
        return self::invite( $id );
    }

    /** A fresh set-password link, emailed to them and returned for WhatsApp. */
    public static function invite( $id ) {
        $user = get_userdata( (int) $id );
        // Never for other accounts: this would hand out an admin's password reset.
        if ( ! self::only_portal( $user ) ) return new WP_Error( 'not_found', 'That person is not on the portal.', array( 'status' => 404 ) );
        $key = get_password_reset_key( $user );
        if ( is_wp_error( $key ) ) return new WP_Error( 'no_link', $key->get_error_message(), array( 'status' => 500 ) );
        $link = self::url( array( 'key' => $key, 'login' => rawurlencode( $user->user_login ) ) );
        $N    = 'TwellerFlow2_Notifications';
        $body = "<h2 style='color:#101010; font-weight:600;'>Hi " . esc_html( $user->display_name ) . "</h2>"
            . '<p>Use the button below to choose your password for the Tweller Studios social media portal. There you can see the albums that are OK to post, then pick and download photos.</p>'
            . $N::email_button_row( $link, 'Choose my password' )
            . '<p>The link works for ' . self::LINK_DAYS . ' days. After that, sign in with this email address at ' . esc_html( self::url() ) . '</p>';
        $sent = $N::send_raw( $user->user_email, 'Your Tweller Studios social media portal', $body );
        return array( 'id' => (int) $user->ID, 'name' => $user->display_name, 'link' => $link, 'emailed' => (bool) $sent );
    }

    public static function remove_person( $id ) {
        $user = get_userdata( (int) $id );
        if ( ! self::has_role( $user ) ) return new WP_Error( 'not_found', 'That person is not on the portal.', array( 'status' => 404 ) );
        if ( ! self::only_portal( $user ) ) { $user->remove_role( self::ROLE ); return true; }
        WP_Session_Tokens::get_instance( $user->ID )->destroy_all();
        require_once ABSPATH . 'wp-admin/includes/user.php';
        if ( is_multisite() ) $user->remove_role( self::ROLE ); else wp_delete_user( $user->ID );
        return true;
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

    public static function maybe_serve( $wp ) {
        if ( trim( (string) $wp->request, '/' ) !== self::PATH && empty( $_GET['tweller_social'] ) ) return;
        if ( ! defined( 'DONOTCACHEPAGE' ) ) define( 'DONOTCACHEPAGE', true );
        nocache_headers();
        header( 'X-Robots-Tag: noindex, nofollow' );
        header( 'X-Frame-Options: DENY' );
        header( 'Referrer-Policy: same-origin' );

        $user = wp_get_current_user();
        $in   = self::has_role( $user ) || current_user_can( 'manage_options' ); // the studio can look too
        $post = ( $_SERVER['REQUEST_METHOD'] ?? '' ) === 'POST' ? sanitize_key( $_POST['do'] ?? '' ) : '';
        if ( $post && ! wp_verify_nonce( (string) ( $_POST['_wpnonce'] ?? '' ), 'tweller_social_portal' ) ) {
            if ( $post === 'claim' ) wp_send_json( array( 'message' => 'Your page is out of date. Reload it and try again.' ), 403 );
            self::view( 'login', array( 'error' => 'That took a while, so please try again.' ) );
        }

        if ( ! $in ) {
            if ( isset( $_GET['preview'] ) || isset( $_GET['file'] ) || isset( $_GET['zip'] ) ) self::stop( 403 );
            if ( $post === 'claim' ) wp_send_json( array( 'message' => 'Please sign in again.' ), 401 );
            if ( $post === 'forgot' ) self::do_forgot();
            if ( isset( $_REQUEST['key'], $_REQUEST['login'] ) ) self::do_password( $post === 'password' );
            if ( $post === 'login' ) self::do_login();
            self::view( isset( $_GET['forgot'] ) ? 'forgot' : 'login' );
        }

        if ( $post === 'logout' ) { wp_logout(); self::go( self::url() ); }
        if ( isset( $_GET['key'] ) ) self::go( self::url() );
        if ( $post === 'claim' ) self::do_claim( $user );
        if ( isset( $_GET['preview'] ) ) self::send_photo( (int) $_GET['preview'], true );
        if ( isset( $_GET['file'] ) )    self::send_photo( (int) $_GET['file'], false );
        if ( isset( $_GET['zip'] ) )     self::send_zip( (int) $_GET['zip'], self::ids( $_GET['ids'] ?? '' ) );

        update_user_meta( $user->ID, 'tweller_social_seen', current_time( 'mysql' ) );
        if ( isset( $_GET['album'] ) ) {
            $s = self::open_album( (int) $_GET['album'] );
            if ( ! $s ) self::go( self::url() );
            self::view( 'album', array( 's' => $s, 'info' => TwellerFlow2_Social_Posting::info( $s ), 'photos' => TwellerFlow2_Gallery::get_photos( $s->id ) ) );
        }
        self::view( 'albums', array( 'albums' => array_values( array_filter( self::albums(), function ( $a ) { return $a['shown']; } ) ) ) );
    }

    private static function view( $screen, $vars = array() ) {
        $user = wp_get_current_user();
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
        $user = get_user_by( 'email', $email );
        // Other accounts keep to the normal WordPress sign-in and its protections.
        $ok = self::only_portal( $user ) ? wp_authenticate( $user->user_login, (string) wp_unslash( $_POST['password'] ?? '' ) ) : null;
        if ( ! $ok instanceof WP_User ) self::view( 'login', array( 'error' => 'That email and password don’t match.', 'email' => $email ) );
        self::sign_in( $ok );
    }

    private static function sign_in( $user ) {
        wp_set_auth_cookie( $user->ID, true, is_ssl() );
        do_action( 'wp_login', $user->user_login, $user );
        self::go( self::url() );
    }

    private static function do_forgot() {
        $user = get_user_by( 'email', sanitize_email( (string) wp_unslash( $_POST['email'] ?? '' ) ) );
        if ( ! self::too_many( 'forgot', 5, HOUR_IN_SECONDS ) && self::only_portal( $user ) ) self::invite( $user->ID );
        self::view( 'login', array( 'notice' => 'If that email has a portal account, a link to choose a new password is on its way.' ) );
    }

    private static function do_password( $save ) {
        $key   = is_string( $_REQUEST['key'] ) ? wp_unslash( $_REQUEST['key'] ) : '';
        $login = is_string( $_REQUEST['login'] ) ? wp_unslash( $_REQUEST['login'] ) : '';
        add_filter( 'password_reset_expiration', function () { return self::LINK_DAYS * DAY_IN_SECONDS; } );
        $user = self::too_many( 'key', 40, 900 ) ? null : check_password_reset_key( $key, $login );
        if ( ! self::only_portal( $user ) ) self::view( 'login', array( 'error' => 'That link has expired or was already used. Sign in, or use “Forgot your password?” for a new one.' ) );
        if ( ! $save ) self::view( 'password', array( 'key' => $key, 'login' => $login ) );
        $pass = (string) wp_unslash( $_POST['password'] ?? '' );
        if ( strlen( $pass ) < self::MIN_PASS ) self::view( 'password', array( 'key' => $key, 'login' => $login, 'error' => 'Use at least ' . self::MIN_PASS . ' characters.' ) );
        reset_password( $user, $pass );
        WP_Session_Tokens::get_instance( $user->ID )->destroy_all();
        update_user_meta( $user->ID, 'tweller_social_joined', 1 );
        self::sign_in( $user );
    }

    /** Count the chosen photos as posted and say where to fetch them. */
    private static function do_claim( $user ) {
        $s = self::open_album( (int) ( $_POST['album'] ?? 0 ) );
        if ( ! $s ) wp_send_json( array( 'message' => 'This album is no longer available.' ), 404 );
        $ids = self::ids( $_POST['ids'] ?? '' );
        $r   = TwellerFlow2_Social_Posting::claim( $s, $ids, $user->display_name );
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
