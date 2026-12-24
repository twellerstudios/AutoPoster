<?php
/**
 * Upload from Card: put the memory card in a laptop, open this page and the
 * JPGs go up for culling. The page (admin/js/card-upload.js) reads the card,
 * makes each photo small and sends it; this class gives it the bookings and
 * keeps the photos in the order they were taken. Nothing is emailed to a
 * client from here until the button is pressed.
 */
if ( ! defined( 'ABSPATH' ) ) exit;

class TwellerFlow2_Card_Upload {

    public static function init() {
        add_action( 'rest_api_init', array( __CLASS__, 'routes' ) );
    }

    public static function routes() {
        $admin = function () { return current_user_can( 'manage_options' ); };
        $ns    = 'tweller-flow-2/v1';
        register_rest_route( $ns, '/card/sessions', array(
            'methods' => 'GET', 'callback' => array( __CLASS__, 'rest_sessions' ), 'permission_callback' => $admin,
        ) );
        register_rest_route( $ns, '/card/(?P<code>[a-zA-Z0-9\-]+)', array(
            'methods' => 'GET', 'callback' => array( __CLASS__, 'rest_session' ), 'permission_callback' => $admin,
        ) );
        register_rest_route( $ns, '/card/(?P<code>[a-zA-Z0-9\-]+)/arrange', array(
            'methods' => 'POST', 'callback' => array( __CLASS__, 'rest_arrange' ), 'permission_callback' => $admin,
        ) );
        register_rest_route( $ns, '/card/(?P<code>[a-zA-Z0-9\-]+)/included', array(
            'methods' => 'POST', 'callback' => array( 'TwellerFlow2_Studio', 'rest_included' ), 'permission_callback' => $admin,
        ) );
    }

    /** The bookings to choose from, newest first. */
    public static function rest_sessions() {
        global $wpdb;
        $table = $wpdb->prefix . TWELLER_FLOW_2_TABLE_SESSIONS;
        $type  = TwellerFlow2_Session::has_column( 'session_type' ) ? 'session_type' : "'' AS session_type";
        $rows  = $wpdb->get_results( "SELECT tracking_code, client_name, session_date, session_time, package_type, $type FROM $table
            WHERE current_stage <> 'cancelled' ORDER BY (session_date IS NULL) DESC, session_date DESC, id DESC LIMIT 500" );
        $list = array();
        foreach ( (array) $rows as $r ) {
            $at     = $r->session_time ? strtotime( '2000-01-01 ' . $r->session_time ) : false;
            $list[] = array(
                'code' => $r->tracking_code,
                'name' => $r->client_name,
                'date' => (string) $r->session_date,
                'time' => $at ? gmdate( 'H:i', $at ) : '',
                'type' => ucwords( str_replace( array( '-', '_' ), ' ', $r->session_type ?: $r->package_type ) ),
            );
        }
        return rest_ensure_response( array( 'ok' => true, 'sessions' => $list ) );
    }

    /** What this client already has, so nothing is sent twice. */
    public static function rest_session( $request ) {
        $session = TwellerFlow2_Session::get_by_code( sanitize_text_field( $request['code'] ) );
        if ( ! $session ) return new WP_Error( 'not_found', 'Session not found', array( 'status' => 404 ) );
        TwellerFlow2_Studio::ensure_columns();
        $keys = array();
        $names = array();
        foreach ( TwellerFlow2_Culling::get_proofs( $session->id ) as $p ) {
            if ( $p->source_key !== '' ) $keys[] = $p->source_key;
            else $names[] = strtoupper( $p->original_filename ?: $p->filename );
        }
        $sum = TwellerFlow2_Culling::get_summary( $session->id );
        return rest_ensure_response( array(
            'ok'        => true,
            'keys'      => $keys,
            'names'     => $names,   // sent some other way: app, Lightroom, the session page
            'count'     => count( $keys ) + count( $names ),
            'emailed'   => (bool) $sum['ready'],
            'submitted' => (bool) $sum['submitted'] && ( $keys || $names ),
            'photos'    => TwellerFlow2_Studio::included_info( $session ),
            'mail'      => self::mail( $session ),
            'has_email' => ! empty( $session->client_email ),
            'page'      => TwellerFlow2_Culling::get_culling_page_url( $session->tracking_code ),
        ) );
    }

    /**
     * The last "choose your photos" email, from the website's own log: who it
     * went to, when, and whether the website's mailer took it. Null when none.
     */
    public static function mail( $session ) {
        $ready = (string) get_option( 'tweller_culling_ready_' . $session->id, '' );
        if ( ! strtotime( $ready ) ) return null;
        global $wpdb;
        // The page is opened to the client just before the email goes out
        $row = $wpdb->get_row( $wpdb->prepare(
            "SELECT recipient, status, sent_at FROM {$wpdb->prefix}" . TWELLER_FLOW_2_TABLE_NOTIFICATIONS . "
             WHERE session_id = %d AND body LIKE %s AND sent_at BETWEEN %s AND %s ORDER BY id DESC LIMIT 1",
            $session->id, '%' . $wpdb->esc_like( 'code=' . $session->tracking_code ) . '%',
            gmdate( 'Y-m-d H:i:s', strtotime( $ready ) - 5 ), gmdate( 'Y-m-d H:i:s', strtotime( $ready ) + 5 * MINUTE_IN_SECONDS )
        ) );
        if ( ! $row ) return null;
        return array( 'ok' => $row->status === 'sent', 'to' => $row->recipient, 'at' => mysql2date( 'g:i a, j F', $row->sent_at ) );
    }

    /** Photos go up several at once, so put them back in the order they were taken. */
    public static function rest_arrange( $request ) {
        $session = TwellerFlow2_Session::get_by_code( sanitize_text_field( $request['code'] ) );
        if ( ! $session ) return new WP_Error( 'not_found', 'Session not found', array( 'status' => 404 ) );
        return rest_ensure_response( array( 'ok' => true, 'moved' => self::arrange( $session->id ) ) );
    }

    /** Only photos from a card change places, and only with each other. */
    public static function arrange( $session_id ) {
        global $wpdb;
        TwellerFlow2_Studio::ensure_columns();
        $table = $wpdb->prefix . TwellerFlow2_Culling::TABLE_PROOFS;
        $rows  = (array) $wpdb->get_results( $wpdb->prepare( "SELECT id, sort_order, source_key FROM $table WHERE session_id = %d ORDER BY sort_order, id", $session_id ) );
        $card  = array_values( array_filter( $rows, function ( $r ) { return $r->source_key !== ''; } ) );
        usort( $card, function ( $a, $b ) { return strcmp( $a->source_key, $b->source_key ); } );
        $moved = 0;
        $next  = 0;
        foreach ( $rows as $i => $r ) {
            $put = $r->source_key !== '' ? $card[ $next++ ] : $r;
            if ( (int) $put->sort_order === $i ) continue;
            $wpdb->update( $table, array( 'sort_order' => $i ), array( 'id' => $put->id ) );
            $moved++;
        }
        return $moved;
    }

    /** "2026-12-24T10:00:00|DSC00012.JPG|8123456": when, which, how big. */
    public static function clean_key( $key ) {
        $key = (string) $key;
        return preg_match( '/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\|[^|\/\\\\<>"\']{1,120}\|\d{1,12}$/', $key ) ? $key : '';
    }

    /** The photo already sent under this key, or null. */
    public static function find( $session_id, $key ) {
        global $wpdb;
        $table = $wpdb->prefix . TwellerFlow2_Culling::TABLE_PROOFS;
        return $wpdb->get_row( $wpdb->prepare( "SELECT * FROM $table WHERE session_id = %d AND source_key = %s LIMIT 1", $session_id, $key ) );
    }

    /** One request at a time per photo: a retry waits for the first try to finish. */
    public static function lock( $session_id, $key ) {
        global $wpdb;
        return (int) $wpdb->get_var( $wpdb->prepare( 'SELECT GET_LOCK(%s, 40)', self::lock_name( $session_id, $key ) ) ) === 1;
    }

    public static function unlock( $session_id, $key ) {
        global $wpdb;
        $wpdb->get_var( $wpdb->prepare( 'SELECT RELEASE_LOCK(%s)', self::lock_name( $session_id, $key ) ) );
    }

    private static function lock_name( $session_id, $key ) {
        global $wpdb;
        return 'tw_' . md5( $wpdb->prefix . $session_id . '|' . $key );
    }
}
