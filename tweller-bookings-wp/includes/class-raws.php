<?php
if ( ! defined( 'ABSPATH' ) ) exit;

/**
 * RAW files in the storage bucket: a whole shoot, or only the photos the
 * client picked.
 *
 * The files are far too big to pass through the website. The app asks here
 * for an upload address that works once, for one file, and sends the file from
 * the drive straight to the bucket. This class keeps the list, checks that each
 * file arrived whole, and hands Lightroom signed links to download them.
 * Nothing is ever kept on the server.
 *
 * In the bucket: raws/<shoot code>-<16 random hex>/DSC00012.ARW
 */
class TwellerFlow2_Raws {

    const TABLE       = 'tweller_raws';
    const UPLOAD_LIFE = 7200;    // seconds an upload address lasts; only the start has to fall inside
    const LINK_LIFE   = 43200;   // and a download link, long enough for a big shoot on a slow line
    const KINDS       = array( 'arw', 'sr2', 'srf', 'cr2', 'cr3', 'crw', 'nef', 'nrw', 'raf', 'rw2', 'orf', 'dng', 'pef', 'srw', 'raw' );
    const MAX_BYTES   = 524288000;

    public static function init() {
        add_action( 'tweller_flow_2_session_deleted', array( __CLASS__, 'on_session_deleted' ) );
        add_action( 'rest_api_init', array( __CLASS__, 'register_routes' ) );
        add_action( 'admin_post_tweller_raws_remove', array( __CLASS__, 'admin_remove' ) );
    }

    public static function table() {
        global $wpdb;
        return $wpdb->prefix . self::TABLE;
    }

    public static function create_table() {
        global $wpdb;
        require_once ABSPATH . 'wp-admin/includes/upgrade.php';
        dbDelta( 'CREATE TABLE ' . self::table() . " (
            id bigint(20) unsigned NOT NULL AUTO_INCREMENT,
            session_id bigint(20) unsigned NOT NULL,
            filename varchar(191) NOT NULL,
            taken varchar(19) NOT NULL DEFAULT '',
            file_size bigint(20) unsigned NOT NULL DEFAULT 0,
            remote_key varchar(255) NOT NULL DEFAULT '',
            version varchar(150) NOT NULL DEFAULT '',
            status varchar(10) NOT NULL DEFAULT 'sending',
            created_at datetime NOT NULL,
            got_at datetime NULL,
            PRIMARY KEY (id),
            KEY session_id (session_id),
            KEY status (status)
        ) {$wpdb->get_charset_collate()};" );
    }

    // ── Reading ───────────────────────────────────────

    /** Uploaded RAWs, in name order. */
    public static function files( $session_id ) {
        global $wpdb;
        return (array) $wpdb->get_results( $wpdb->prepare( 'SELECT * FROM ' . self::table() . " WHERE session_id = %d AND status = 'ready' ORDER BY filename, id", $session_id ) );
    }

    /** DSC00012.ARW and DSC00012-1.jpg's original name both come down to dsc00012. */
    public static function stem( $name ) {
        return strtolower( preg_replace( '/\.[^.]+$/', '', (string) $name ) );
    }

    /** The names the client picked, once they have sent their choice. */
    public static function picks( $session_id ) {
        if ( ! get_option( 'tweller_culling_submitted_' . (int) $session_id, false ) ) return array();
        $names = array();
        foreach ( TwellerFlow2_Culling::get_selections_in_order( $session_id ) as $s ) $names[ self::stem( $s->filename ) ] = $s->filename;
        return $names;
    }

    /** For the client's screen: how many there are, and how many of the picks have theirs. */
    public static function summary( $session_id ) {
        $files = self::files( $session_id );
        $have  = array();
        foreach ( $files as $f ) $have[ self::first_stem( $f ) ] = true;
        $picks = self::picks( $session_id );
        return array(
            'on'     => TwellerFlow2_Storage::active(),
            'count'  => count( $files ),
            'bytes'  => (float) array_sum( array_map( function ( $f ) { return (float) $f->file_size; }, $files ) ),
            'picked' => count( $picks ),
            'ready'  => count( array_intersect_key( $picks, $have ) ),
        );
    }

    /** A second DSC00012 of the same shoot is kept as "DSC00012 (2).ARW"; it still answers to its own name. */
    public static function first_stem( $file ) {
        return preg_replace( '/ \(\d+\)$/', '', self::stem( $file->filename ) );
    }

    /** All RAWs in the bucket: how many, and how much room they take. */
    public static function totals() {
        global $wpdb;
        $r = $wpdb->get_row( 'SELECT COUNT(*) AS n, SUM(file_size) AS b FROM ' . self::table() . " WHERE status = 'ready'" );
        return array( 'count' => (int) ( $r->n ?? 0 ), 'bytes' => (float) ( $r->b ?? 0 ) );
    }

    /**
     * Shoots whose client has picked but whose RAWs are not all here:
     * [ session id => how many are missing ]. Only shoots still being edited,
     * chosen in the last 45 days, so old finished work does not come back.
     */
    public static function wanted( array $sessions ) {
        if ( ! TwellerFlow2_Storage::active() ) return array();
        $out = array();
        foreach ( $sessions as $s ) {
            if ( in_array( $s->current_stage, array( 'uploaded', 'delivered', 'cancelled' ), true ) ) continue;
            $when = get_option( 'tweller_culling_submitted_' . (int) $s->id, false );
            if ( ! $when || strtotime( (string) $when ) < time() - 45 * DAY_IN_SECONDS ) continue;
            $sum = self::summary( $s->id );
            if ( $sum['picked'] > $sum['ready'] ) $out[ (int) $s->id ] = $sum['picked'] - $sum['ready'];
        }
        return $out;
    }

    // ── The app and Lightroom ─────────────────────────

    public static function register_routes() {
        $ns   = 'tweller-flow-2/v1';
        $auth = array( 'TwellerFlow2_Photo_Automation', 'verify_api_key' );
        $code = '/raws/(?P<code>[a-zA-Z0-9\-]+)';
        $add  = function ( $path, $method, $fn ) use ( $ns, $auth ) {
            register_rest_route( $ns, $path, array( 'methods' => $method, 'callback' => array( __CLASS__, $fn ), 'permission_callback' => $auth ) );
        };
        $add( '/raws', 'GET', 'rest_waiting' );
        $add( $code, 'GET', 'rest_list' );
        $add( $code . '/start', 'POST', 'rest_start' );
        $add( $code . '/done', 'POST', 'rest_done' );
        $add( $code . '/got', 'POST', 'rest_got' );
        $add( $code . '/remove', 'POST', 'rest_remove' );
    }

    private static function session( $request ) {
        $s = TwellerFlow2_Session::get_by_code( sanitize_text_field( $request['code'] ) );
        return $s ?: new WP_Error( 'not_found', 'Session not found', array( 'status' => 404 ) );
    }

    public static function rest_list( $request ) {
        $s = self::session( $request );
        if ( is_wp_error( $s ) ) return $s;
        $proofs = array();
        foreach ( TwellerFlow2_Culling::get_proofs( $s->id ) as $p ) $proofs[] = $p->original_filename ?: $p->filename;
        return rest_ensure_response( array(
            'ok'      => true,
            'summary' => self::summary( $s->id ),
            'files'   => array_map( function ( $f ) {
                return array( 'id' => (int) $f->id, 'name' => $f->filename, 'size' => (float) $f->file_size, 'taken' => $f->taken, 'got' => (bool) $f->got_at );
            }, self::files( $s->id ) ),
            'picks'   => array_values( self::picks( $s->id ) ),
            'proofs'  => $proofs,
        ) );
    }

    /**
     * An address to send one file to. The same photo is not sent twice, and
     * two cameras' photos of the same name are both kept.
     */
    public static function rest_start( $request ) {
        global $wpdb;
        $s = self::session( $request );
        if ( is_wp_error( $s ) ) return $s;
        if ( ! TwellerFlow2_Storage::active() ) {
            return new WP_Error( 'no_storage', 'RAW files need your photo storage. Switch it on in your website under Tweller Bookings > Photo Storage.', array( 'status' => 409 ) );
        }
        $name  = trim( str_replace( array( '/', '\\', '"', "\r", "\n" ), '', sanitize_text_field( (string) $request->get_param( 'name' ) ) ) );
        $size  = (float) $request->get_param( 'size' );
        $taken = (string) $request->get_param( 'taken' );
        if ( ! preg_match( '/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/', $taken ) ) $taken = '';
        if ( ! in_array( strtolower( pathinfo( $name, PATHINFO_EXTENSION ) ), self::KINDS, true ) || strlen( $name ) > 120 ) {
            return new WP_Error( 'not_raw', 'This is not a RAW file.', array( 'status' => 400 ) );
        }
        if ( $size < 1 || $size > self::MAX_BYTES ) return new WP_Error( 'bad_size', 'This file is empty or too big.', array( 'status' => 400 ) );

        $row = null;
        for ( $n = 1; ; $n++ ) {
            $as  = $n === 1 ? $name : preg_replace( '/(\.[^.]+)$/', ' (' . $n . ')$1', $name );
            $row = $wpdb->get_row( $wpdb->prepare( 'SELECT * FROM ' . self::table() . ' WHERE session_id = %d AND filename = %s', $s->id, $as ) );
            // Uncompressed RAWs are all the same size, so the time it was taken decides.
            if ( ! $row || ( (float) $row->file_size === $size && ( $row->taken === $taken || $row->taken === '' || $taken === '' ) ) ) break;
        }
        if ( $row && $row->status === 'ready' ) return rest_ensure_response( array( 'ok' => true, 'already' => true, 'id' => (int) $row->id ) );
        if ( $row ) {
            // Sent before, but the phone never heard back.
            $h = TwellerFlow2_Storage::head( $row->remote_key );
            if ( ! is_wp_error( $h ) && $h['exists'] && (float) $h['size'] === $size ) {
                self::ready( $row->id, $h );
                return rest_ensure_response( array( 'ok' => true, 'already' => true, 'id' => (int) $row->id ) );
            }
            $id  = (int) $row->id;
            $key = $row->remote_key;
        } else {
            $key = TwellerFlow2_Storage::raws_dir( $s->id, $s->tracking_code ) . '/' . $as;
            $wpdb->insert( self::table(), array(
                'session_id' => $s->id, 'filename' => $as, 'taken' => $taken, 'file_size' => $size,
                'remote_key' => $key, 'created_at' => current_time( 'mysql' ),
            ) );
            $id = (int) $wpdb->insert_id;
            if ( ! $id ) return new WP_Error( 'db', 'The website could not save this.', array( 'status' => 500 ) );
        }
        return rest_ensure_response( array( 'ok' => true, 'id' => $id, 'url' => TwellerFlow2_Storage::presign( $key, self::UPLOAD_LIFE, array(), null, 'PUT' ) ) );
    }

    /** The phone says a file is up: count it only when the bucket has all of it. */
    public static function rest_done( $request ) {
        global $wpdb;
        $s = self::session( $request );
        if ( is_wp_error( $s ) ) return $s;
        $row = $wpdb->get_row( $wpdb->prepare( 'SELECT * FROM ' . self::table() . ' WHERE id = %d AND session_id = %d', (int) $request->get_param( 'id' ), $s->id ) );
        if ( ! $row ) return new WP_Error( 'not_found', 'This upload is not known.', array( 'status' => 404 ) );
        $h = TwellerFlow2_Storage::head( $row->remote_key );
        if ( is_wp_error( $h ) ) return new WP_Error( 'storage', 'Your photo storage did not answer. ' . $h->get_error_message(), array( 'status' => 502 ) );
        if ( ! $h['exists'] || (float) $h['size'] !== (float) $row->file_size ) {
            return new WP_Error( 'incomplete', 'The whole file did not arrive in your photo storage.', array( 'status' => 409 ) );
        }
        self::ready( $row->id, $h );
        return rest_ensure_response( array( 'ok' => true, 'stored' => 'bucket' ) );
    }

    private static function ready( $id, $h ) {
        global $wpdb;
        $wpdb->update( self::table(), array( 'status' => 'ready', 'version' => $h['version'] ), array( 'id' => $id ) );
    }

    /** For Lightroom: every shoot with RAWs it has not downloaded yet, with links to them. */
    public static function rest_waiting() {
        global $wpdb;
        $by = array();
        foreach ( (array) $wpdb->get_results( 'SELECT * FROM ' . self::table() . " WHERE status = 'ready' AND got_at IS NULL ORDER BY session_id, filename" ) as $f ) $by[ $f->session_id ][] = $f;
        $out = array();
        foreach ( $by as $sid => $files ) {
            $s = TwellerFlow2_Session::get( $sid );
            if ( ! $s ) continue;
            $picks = self::picks( $sid );
            $out[] = array(
                'code'         => $s->tracking_code,
                'client_name'  => $s->client_name,
                'session_date' => $s->session_date,
                'photos'       => array_map( function ( $f ) use ( $picks ) {
                    return array(
                        'id'     => (int) $f->id,
                        'name'   => $f->filename,
                        'size'   => (float) $f->file_size,
                        'picked' => isset( $picks[ self::first_stem( $f ) ] ),
                        'url'    => TwellerFlow2_Storage::presign( $f->remote_key, self::LINK_LIFE ),
                    );
                }, $files ),
            );
        }
        return rest_ensure_response( array( 'ok' => true, 'sessions' => $out ) );
    }

    private static function ids( $request ) {
        $ids = $request->get_param( 'ids' );
        return array_values( array_filter( array_map( 'intval', is_array( $ids ) ? $ids : explode( ',', (string) $ids ) ) ) );
    }

    /** Lightroom has these on the computer. They stay in the bucket until removed. */
    public static function rest_got( $request ) {
        global $wpdb;
        $s = self::session( $request );
        if ( is_wp_error( $s ) ) return $s;
        foreach ( self::ids( $request ) as $id ) $wpdb->update( self::table(), array( 'got_at' => current_time( 'mysql' ) ), array( 'id' => $id, 'session_id' => $s->id ) );
        return rest_ensure_response( array( 'ok' => true ) );
    }

    /** ids = some of them, or "all". */
    public static function rest_remove( $request ) {
        $s = self::session( $request );
        if ( is_wp_error( $s ) ) return $s;
        $n = self::remove( $s->id, $request->get_param( 'ids' ) === 'all' ? null : self::ids( $request ) );
        if ( is_wp_error( $n ) ) return $n;
        return rest_ensure_response( array( 'ok' => true, 'removed' => $n, 'summary' => self::summary( $s->id ) ) );
    }

    /** From the bucket, then from the list. $ids null = all of the shoot's. */
    public static function remove( $session_id, $ids = null ) {
        global $wpdb;
        $rows = array_filter( (array) $wpdb->get_results( $wpdb->prepare( 'SELECT * FROM ' . self::table() . ' WHERE session_id = %d', $session_id ) ),
            function ( $r ) use ( $ids ) { return $ids === null || in_array( (int) $r->id, $ids, true ); } );
        if ( ! $rows ) return 0;
        if ( TwellerFlow2_Storage::configured() && TwellerFlow2_Storage::delete_many( array_column( $rows, 'remote_key' ), array_column( $rows, 'version', 'remote_key' ) ) ) {
            return new WP_Error( 'storage', 'Your photo storage did not answer, so nothing was removed. Try again.', array( 'status' => 502 ) );
        }
        foreach ( $rows as $r ) $wpdb->delete( self::table(), array( 'id' => $r->id ) );
        return count( $rows );
    }

    public static function on_session_deleted( $session_id ) {
        self::remove( (int) $session_id );
        global $wpdb;
        $wpdb->delete( self::table(), array( 'session_id' => (int) $session_id ) );
        delete_option( TwellerFlow2_Storage::OPT_DIR . 'raw_' . (int) $session_id );
    }

    // ── wp-admin ──────────────────────────────────────

    public static function admin_remove() {
        $id = (int) ( $_POST['session_id'] ?? 0 );
        if ( ! current_user_can( 'manage_options' ) ) wp_die( 'Not allowed.' );
        check_admin_referer( 'tweller_raws_remove_' . $id );
        $r = self::remove( $id );
        if ( is_wp_error( $r ) ) wp_die( esc_html( $r->get_error_message() ), '', array( 'back_link' => true ) );
        wp_safe_redirect( wp_get_referer() ?: admin_url( 'admin.php?page=tweller-flow-2' ) );
        exit;
    }
}
