<?php
if ( ! defined( 'ABSPATH' ) ) exit;

/**
 * White background originals: sell the full set of a shoot.
 *
 * 1. The studio uploads the whole shoot as previews (Lightroom or the app).
 *    Each is shrunk and watermarked along the bottom before it is saved, so
 *    no clean copy ever sits on the server.
 * 2. In their gallery the client picks photos: single, in sets, or all of
 *    them, and pays by card or bank transfer.
 * 3. Lightroom pulls the paid photos into a collection to be edited, then
 *    exports them into the client's album under "Originals".
 *
 * Money rule: a client never pays more in several goes than they would have
 * in one. The price is always worked out on everything they own plus what
 * they are adding, less what they already paid.
 */
class TwellerFlow2_Originals {

    const OPTION       = 'tweller_originals_settings';
    const UPLOAD_DIR   = 'tweller-originals';
    const PREVIEW_EDGE = 1200;
    const THUMB_EDGE   = 560;
    const PAGE         = 'tweller-flow-2-originals';

    public static function init() {
        add_action( 'rest_api_init', array( __CLASS__, 'routes' ) );
        add_action( 'tweller_wipay_paid', array( __CLASS__, 'on_wipay_paid' ), 10, 3 );
        add_action( 'tweller_flow_2_session_deleted', array( __CLASS__, 'on_session_deleted' ) );
        if ( is_admin() ) {
            add_action( 'admin_menu', array( __CLASS__, 'admin_menu' ), 30 );
            add_action( 'admin_post_tweller_originals_save', array( __CLASS__, 'admin_save' ) );
            add_action( 'admin_post_tweller_originals_order', array( __CLASS__, 'admin_order' ) );
        }
    }

    private static function previews_table() { global $wpdb; return $wpdb->prefix . 'tweller_originals'; }
    private static function orders_table()   { global $wpdb; return $wpdb->prefix . 'tweller_original_orders'; }

    public static function create_tables() {
        global $wpdb;
        require_once ABSPATH . 'wp-admin/includes/upgrade.php';
        $charset = $wpdb->get_charset_collate();
        dbDelta( 'CREATE TABLE ' . self::previews_table() . " (
            id bigint(20) unsigned NOT NULL AUTO_INCREMENT,
            session_id bigint(20) unsigned NOT NULL,
            file varchar(80) NOT NULL,
            source_name varchar(255) NOT NULL DEFAULT '',
            source_id varchar(80) NOT NULL DEFAULT '',
            width int NOT NULL DEFAULT 0,
            height int NOT NULL DEFAULT 0,
            uploaded_at datetime DEFAULT NULL,
            PRIMARY KEY  (id),
            KEY session_id (session_id)
        ) $charset;" );
        dbDelta( 'CREATE TABLE ' . self::orders_table() . " (
            id bigint(20) unsigned NOT NULL AUTO_INCREMENT,
            order_ref varchar(40) NOT NULL,
            session_id bigint(20) unsigned NOT NULL,
            photo_ids longtext,
            is_all tinyint(1) NOT NULL DEFAULT 0,
            amount decimal(10,2) NOT NULL DEFAULT 0,
            status varchar(20) NOT NULL DEFAULT 'pending',
            method varchar(20) NOT NULL DEFAULT '',
            txn varchar(100) NOT NULL DEFAULT '',
            receipt_url varchar(500) NOT NULL DEFAULT '',
            created_at datetime DEFAULT NULL,
            paid_at datetime DEFAULT NULL,
            fulfilled_at datetime DEFAULT NULL,
            PRIMARY KEY  (id),
            UNIQUE KEY order_ref (order_ref),
            KEY session_id (session_id),
            KEY status (status)
        ) $charset;" );
    }

    // ── Prices ─────────────────────────────────────────

    public static function settings() {
        $s = get_option( self::OPTION, array() );
        return array_merge( array( 'enabled' => 1, 'each' => 50, 'set_size' => 5, 'set_price' => 200, 'all' => 500 ), is_array( $s ) ? $s : array() );
    }

    /** Best price for owning $n photos: sets plus singles, never above the full-set price. */
    public static function price_for( $n, $s = null ) {
        $s = $s ?: self::settings();
        $n = max( 0, (int) $n );
        $size = max( 1, (int) $s['set_size'] );
        $rest = min( ( $n % $size ) * (float) $s['each'], (float) $s['set_price'] );
        return round( min( floor( $n / $size ) * (float) $s['set_price'] + $rest, (float) $s['all'] ), 2 );
    }

    /**
     * Price of adding $ids (or everything) for a session. When the photos
     * picked already cost as much as the whole set, the whole set is given.
     */
    public static function quote( $session, $ids, $all = false ) {
        $st    = self::state( $session->id );
        $total = count( $st['previews'] );
        $new   = array();
        foreach ( array_unique( array_map( 'intval', (array) $ids ) ) as $id ) {
            if ( isset( $st['previews'][ $id ] ) && ! isset( $st['owned'][ $id ] ) ) $new[] = $id;
        }
        $have = count( $st['owned'] );
        if ( ! $all && $new && self::price_for( $have + count( $new ) ) >= self::price_for( $total ) ) $all = true;
        if ( $all ) $new = array_values( array_diff( array_keys( $st['previews'] ), array_keys( $st['owned'] ) ) );
        return array(
            'ids'    => $new,
            'all'    => (bool) $all,
            'amount' => $new ? round( max( 0, self::price_for( $have + count( $new ) ) - $st['paid'] ), 2 ) : 0.0,
        );
    }

    private static function money( $n ) {
        return 'TT$' . number_format( (float) $n, floor( (float) $n ) == (float) $n ? 0 : 2 );
    }

    // ── Reading ────────────────────────────────────────

    public static function orders( $session_id ) {
        global $wpdb;
        return (array) $wpdb->get_results( $wpdb->prepare( 'SELECT * FROM ' . self::orders_table() . ' WHERE session_id = %d ORDER BY id DESC', $session_id ) );
    }

    public static function get_order( $ref ) {
        global $wpdb;
        return $wpdb->get_row( $wpdb->prepare( 'SELECT * FROM ' . self::orders_table() . ' WHERE order_ref = %s', $ref ) );
    }

    private static function order_ids( $order ) {
        return array_map( 'intval', (array) json_decode( (string) $order->photo_ids, true ) );
    }

    /**
     * Where a session stands: previews (id => row), owned (id => true),
     * delivered (preview id => gallery photo id), paid, orders.
     */
    public static function state( $session_id ) {
        global $wpdb;
        $previews = array();
        $rows     = (array) $wpdb->get_results( $wpdb->prepare( 'SELECT * FROM ' . self::previews_table() . ' WHERE session_id = %d ORDER BY id ASC', $session_id ) );
        usort( $rows, function ( $a, $b ) { return strnatcasecmp( $a->source_name, $b->source_name ); } ); // 2 before 10
        foreach ( $rows as $p ) $previews[ (int) $p->id ] = $p;
        $orders = self::orders( $session_id );
        $owned  = array();
        $paid   = 0.0;
        foreach ( $orders as $o ) {
            if ( $o->status !== 'paid' ) continue;
            $paid += (float) $o->amount;
            foreach ( $o->is_all ? array_keys( $previews ) : self::order_ids( $o ) as $id ) {
                if ( isset( $previews[ $id ] ) ) $owned[ $id ] = true;
            }
        }
        $delivered = array();
        if ( $owned ) {
            foreach ( (array) $wpdb->get_results( $wpdb->prepare(
                "SELECT id, original_id FROM {$wpdb->prefix}tweller_gallery_photos WHERE session_id = %d AND category = 'originals'", $session_id
            ) ) as $g ) {
                if ( isset( $owned[ (int) $g->original_id ] ) ) $delivered[ (int) $g->original_id ] = (int) $g->id;
            }
        }
        return compact( 'previews', 'orders', 'owned', 'delivered', 'paid' );
    }

    private static function dir( $session_id ) { return wp_upload_dir()['basedir'] . '/' . self::UPLOAD_DIR . '/' . (int) $session_id; }
    private static function url( $session_id ) { return wp_upload_dir()['baseurl'] . '/' . self::UPLOAD_DIR . '/' . (int) $session_id; }

    private static function photo_out( $p, $st ) {
        $base = self::url( $p->session_id );
        $id   = (int) $p->id;
        return array(
            'id'        => $id,
            'url'       => $base . '/' . $p->file,
            'thumb_url' => $base . '/t-' . $p->file,
            'w'         => (int) $p->width,
            'h'         => (int) $p->height,
            'owned'     => isset( $st['owned'][ $id ] ),
            'delivered' => isset( $st['delivered'][ $id ] ),
        );
    }

    private static function order_out( $o ) {
        return array(
            'ref'         => $o->order_ref,
            'status'      => $o->status,
            'all'         => (bool) $o->is_all,
            'count'       => count( self::order_ids( $o ) ),
            'amount'      => (float) $o->amount,
            'method'      => $o->method,
            'receipt_url' => $o->receipt_url,
            'created_at'  => $o->created_at,
            'paid_at'     => $o->paid_at,
        );
    }

    /** Is the client's album open to them yet? The offer lives inside it. */
    private static function live( $session ) {
        return in_array( $session->current_stage, array( 'uploaded', 'delivered' ), true );
    }

    public static function client_url( $session ) {
        $u = TwellerFlow2_Notifications::get_tracker_url( rawurlencode( $session->tracking_code ) );
        return $u . '&originals=1';
    }

    // ── Routes ─────────────────────────────────────────

    public static function routes() {
        $ns   = 'tweller-flow-2/v1';
        $key  = array( 'TwellerFlow2_Photo_Automation', 'verify_api_key' );
        $code = '/originals/(?P<code>[a-zA-Z0-9\-]+)';
        $add  = function ( $path, $method, $cb, $perm ) use ( $ns ) {
            register_rest_route( $ns, $path, array( 'methods' => $method, 'callback' => array( __CLASS__, $cb ), 'permission_callback' => $perm ) );
        };
        // Client (behind the gallery password, checked in client_session)
        $add( $code, 'GET', 'rest_offer', '__return_true' );
        $add( $code . '/order', 'POST', 'rest_order', '__return_true' );
        $add( $code . '/receipt', 'POST', 'rest_receipt', '__return_true' );
        // Studio (app and Lightroom)
        $add( '/originals-purchases', 'GET', 'rest_purchases', $key );
        $add( $code . '/studio', 'GET', 'rest_studio', $key );
        $add( $code . '/preview', 'POST', 'rest_preview', $key );
        $add( $code . '/remove', 'POST', 'rest_remove', $key );
        $add( $code . '/order-status', 'POST', 'rest_order_status', $key );
        $add( $code . '/offer', 'POST', 'rest_send_offer', $key );
        $add( $code . '/ready', 'POST', 'rest_send_ready', $key );
    }

    private static function session( $request ) {
        $s = TwellerFlow2_Session::get_by_code( sanitize_text_field( $request['code'] ) );
        return $s ?: new WP_Error( 'not_found', 'Session not found', array( 'status' => 404 ) );
    }

    /** The session, if this visitor may see its album. */
    private static function client_session( $request ) {
        $s = self::session( $request );
        if ( is_wp_error( $s ) ) return $s;
        if ( ! self::live( $s ) || ! self::settings()['enabled'] ) {
            return new WP_Error( 'not_ready', 'This is not available yet.', array( 'status' => 404 ) );
        }
        $locked = get_option( 'tweller_gallery_pw_' . $s->id, '' ) !== '' && ! current_user_can( 'manage_options' );
        if ( $locked && ! TwellerFlow2_Gallery::verify_token( $s->id, sanitize_text_field( (string) $request->get_param( 'token' ) ) ) ) {
            return new WP_Error( 'locked', 'Please unlock the gallery first.', array( 'status' => 403 ) );
        }
        return $s;
    }

    // ── Client ─────────────────────────────────────────

    public static function rest_offer( $request ) {
        $s = self::client_session( $request );
        if ( is_wp_error( $s ) ) return $s;
        $st  = self::state( $s->id );
        $set = self::settings();
        $checking = null;
        foreach ( $st['orders'] as $o ) {
            if ( $o->status === 'verifying' ) { $checking = self::order_out( $o ); break; }
        }
        $res = rest_ensure_response( array(
            'ok'       => true,
            'prices'   => array( 'each' => (float) $set['each'], 'set_size' => (int) $set['set_size'], 'set_price' => (float) $set['set_price'], 'all' => (float) $set['all'] ),
            'photos'   => array_map( function ( $p ) use ( $st ) { return self::photo_out( $p, $st ); }, array_values( $st['previews'] ) ),
            'paid'     => $st['paid'],
            'checking' => $checking,
        ) );
        $res->header( 'Cache-Control', 'no-store' );
        return $res;
    }

    public static function rest_order( $request ) {
        $s = self::client_session( $request );
        if ( is_wp_error( $s ) ) return $s;
        foreach ( self::orders( $s->id ) as $o ) {
            if ( $o->status === 'verifying' ) {
                return new WP_Error( 'checking', 'We are still checking your last payment. You can add more photos as soon as it is confirmed.', array( 'status' => 409 ) );
            }
        }
        $ids = $request->get_param( 'ids' );
        if ( ! is_array( $ids ) ) $ids = array_filter( explode( ',', (string) $ids ) );
        $q = self::quote( $s, $ids, ! empty( $request->get_param( 'all' ) ) );
        if ( ! $q['ids'] ) return new WP_Error( 'empty', 'Please choose at least one photo.', array( 'status' => 400 ) );

        global $wpdb;
        // One open order at a time: choosing again replaces the unpaid one.
        $wpdb->update( self::orders_table(), array( 'status' => 'replaced' ), array( 'session_id' => $s->id, 'status' => 'pending' ) );
        $ref = 'WB-' . strtoupper( wp_generate_password( 12, false ) );
        $ok  = $wpdb->insert( self::orders_table(), array(
            'order_ref'  => $ref,
            'session_id' => $s->id,
            'photo_ids'  => wp_json_encode( $q['ids'] ),
            'is_all'     => $q['all'] ? 1 : 0,
            'amount'     => $q['amount'],
            'status'     => 'pending',
            'created_at' => current_time( 'mysql' ),
        ) );
        if ( ! $ok ) return new WP_Error( 'save_failed', 'Your choices could not be saved. Please try again.', array( 'status' => 500 ) );
        if ( $q['amount'] < 1 ) self::mark_paid( self::get_order( $ref ), 'included' );

        $card = $q['amount'] >= 1 && class_exists( 'TwellerFlow2_WiPay' ) && TwellerFlow2_WiPay::is_enabled();
        return rest_ensure_response( array(
            'ok'      => true,
            'order'   => self::order_out( self::get_order( $ref ) ),
            'pay_url' => $card ? TwellerFlow2_WiPay::checkout_url( 'originals', $ref ) : '',
            'banking' => (string) get_option( 'tweller_flow_2_banking', '' ),
            'code'    => $s->tracking_code,
        ) );
    }

    public static function rest_receipt( $request ) {
        $s = self::client_session( $request );
        if ( is_wp_error( $s ) ) return $s;
        $o = self::get_order( sanitize_text_field( (string) $request->get_param( 'ref' ) ) );
        if ( ! $o || (int) $o->session_id !== (int) $s->id || $o->status !== 'pending' ) {
            return new WP_Error( 'bad_order', 'That order is no longer open. Please choose your photos again.', array( 'status' => 409 ) );
        }
        $files = $request->get_file_params();
        if ( empty( $files['receipt'] ) ) return new WP_Error( 'no_file', 'Please attach your receipt.', array( 'status' => 400 ) );
        if ( ! function_exists( 'wp_handle_upload' ) ) require_once ABSPATH . 'wp-admin/includes/file.php';
        $up = wp_handle_upload( $files['receipt'], array(
            'test_form' => false,
            'mimes'     => array( 'jpg|jpeg' => 'image/jpeg', 'png' => 'image/png', 'webp' => 'image/webp', 'heic' => 'image/heic', 'pdf' => 'application/pdf' ),
        ) );
        if ( empty( $up['url'] ) ) return new WP_Error( 'upload', $up['error'] ?? 'The receipt could not be uploaded.', array( 'status' => 400 ) );

        global $wpdb;
        $wpdb->update( self::orders_table(), array( 'status' => 'verifying', 'method' => 'bank', 'receipt_url' => $up['url'] ), array( 'id' => $o->id, 'status' => 'pending' ) );
        $o = self::get_order( $o->order_ref );
        self::log( $s, 'Bank receipt sent for white background originals: ' . self::describe( $o ) );
        self::email_studio( $s, $o, 'Receipt to check: ' . $s->client_name . ', white background originals',
            'sent a bank transfer receipt for white background originals. Approve it in the app (their client page) or in WordPress.' );
        return rest_ensure_response( array( 'ok' => true, 'order' => self::order_out( $o ) ) );
    }

    // ── Money in ───────────────────────────────────────

    /** WiPay checkout: amount and customer for an order. */
    public static function wipay_details( $ref ) {
        $o = self::get_order( $ref );
        $s = $o ? TwellerFlow2_Session::get( $o->session_id ) : null;
        if ( ! $s ) return new WP_Error( 'not_found', 'Order not found.' );
        if ( $o->status === 'paid' ) return new WP_Error( 'paid', 'These photos are already paid for. Thank you!' );
        if ( $o->status !== 'pending' ) return new WP_Error( 'closed', 'That order is no longer open. Please choose your photos again.' );
        return array( 'amount' => (float) $o->amount, 'name' => $s->client_name, 'email' => $s->client_email, 'phone' => $s->client_phone ?? '' );
    }

    public static function on_wipay_paid( $type, $ref, $params = array() ) {
        if ( $type !== 'originals' ) return;
        // Money that has arrived always counts, even if the client had since
        // started a new order in another tab.
        $o = self::get_order( $ref );
        if ( $o ) self::mark_paid( $o, 'card', (string) ( $params['transaction_id'] ?? '' ) );
    }

    /** Safe to call twice: only the first call changes anything or sends email. */
    public static function mark_paid( $order, $method, $txn = '' ) {
        global $wpdb;
        $n = $wpdb->query( $wpdb->prepare(
            'UPDATE ' . self::orders_table() . " SET status = 'paid', method = %s, txn = %s, paid_at = %s WHERE id = %d AND status <> 'paid'",
            $method, sanitize_text_field( $txn ), current_time( 'mysql' ), $order->id
        ) );
        if ( ! $n ) return false;
        $o = self::get_order( $order->order_ref );
        $s = TwellerFlow2_Session::get( $o->session_id );
        self::refresh_fulfilled( $o->session_id );
        if ( ! $s ) return true;
        self::log( $s, 'White background originals paid: ' . self::describe( $o ) . ' by ' . $method . ( $txn !== '' ? ' (TXN ' . $txn . ')' : '' ) );
        self::email_studio( $s, $o, 'Sold: white background originals to ' . $s->client_name,
            'bought white background originals. In Lightroom, choose Library > Plug-in Extras > Get Purchased Originals to pull them in.' );
        if ( is_email( $s->client_email ) ) {
            TwellerFlow2_Notifications::send_email( $s, 'Thank you! Your white background originals are on the way',
                "<h2 style='color:#101010; font-weight:600;'>Thank you, " . esc_html( $s->client_name ) . "</h2>
                <p style='color:#3D3630; line-height:1.7;'>We've received your order for <strong>" . esc_html( self::describe( $o ) ) . "</strong>.</p>
                <p style='color:#3D3630; line-height:1.7;'>We'll edit each one on its original white background and add them to your album under <strong>Originals</strong>. You'll get an email when they're ready.</p>"
                . TwellerFlow2_Notifications::email_button_row( TwellerFlow2_Notifications::get_tracker_url( rawurlencode( $s->tracking_code ) ), 'Open my album' ) );
        }
        return true;
    }

    private static function describe( $o ) {
        $n = count( self::order_ids( $o ) );
        return ( $o->is_all ? 'the full set (' . $n . ( $n === 1 ? ' photo' : ' photos' ) . ')' : $n . ( $n === 1 ? ' photo' : ' photos' ) ) . ', ' . self::money( $o->amount );
    }

    private static function log( $s, $text ) {
        TwellerFlow2_Session::record_stage_history( $s->id, $s->current_stage, (int) $s->current_stage_index, $text );
        if ( class_exists( 'TwellerFlow2_Client_Activity' ) ) TwellerFlow2_Client_Activity::log( $s->id, $s->tracking_code, 'originals', $text );
    }

    private static function email_studio( $s, $o, $subject, $line ) {
        $to = array_values( array_unique( array_filter( array( get_option( 'admin_email' ), TwellerFlow2_Notifications::STUDIO_EMAIL ) ) ) );
        TwellerFlow2_Notifications::send_raw( $to, $subject,
            "<p style='color:#3D3630; line-height:1.7;'><strong>" . esc_html( $s->client_name ) . '</strong> ' . esc_html( $line ) . '</p>'
            . TwellerFlow2_Notifications::email_card( 'Order',
                TwellerFlow2_Notifications::email_detail_row( 'Bought', esc_html( self::describe( $o ) ) )
                . TwellerFlow2_Notifications::email_detail_row( 'Shoot Code', esc_html( $s->tracking_code ) )
                . ( $o->receipt_url ? TwellerFlow2_Notifications::email_detail_row( 'Receipt', '<a href="' . esc_url( $o->receipt_url ) . '">Open receipt</a>' ) : '' ) )
            . TwellerFlow2_Notifications::email_button_row( admin_url( 'admin.php?page=' . self::PAGE ), 'View orders' ) );
    }

    // ── Studio: previews ───────────────────────────────

    private static function stem( $name ) {
        return strtolower( trim( preg_replace( '/\.[a-z0-9]{2,5}$/i', '', (string) $name ) ) );
    }

    /**
     * The preview a photo belongs to. Lightroom's own photo id is certain;
     * otherwise the filename, allowing for what editing adds to it
     * (DSC_1234.NEF became DSC_1234-Edit.tif).
     */
    public static function match_preview( $previews, $name, $source_id = '', $owned = array() ) {
        if ( $source_id !== '' ) {
            foreach ( $previews as $p ) if ( $p->source_id === $source_id ) return $p;
        }
        $stem = self::stem( $name );
        if ( $stem === '' ) return null;
        $best = null;
        foreach ( $previews as $p ) {
            $s = self::stem( $p->source_name );
            if ( $s === '' ) continue;
            if ( $stem !== $s && ! preg_match( '/^' . preg_quote( $s, '/' ) . '[-_ (.]/', $stem ) ) continue;
            // Two cameras can share a filename: then it is the one they bought.
            $gain = $best ? strlen( $s ) - strlen( self::stem( $best->source_name ) ) : 1;
            if ( $gain > 0 || ( $gain === 0 && isset( $owned[ (int) $p->id ] ) && ! isset( $owned[ (int) $best->id ] ) ) ) $best = $p;
        }
        return $best;
    }

    public static function rest_preview( $request ) {
        $s = self::session( $request );
        if ( is_wp_error( $s ) ) return $s;
        $file = $request->get_file_params()['photo'] ?? null;
        if ( ! $file ) return new WP_Error( 'no_file', 'No photo file provided', array( 'status' => 400 ) );
        if ( $file['error'] !== UPLOAD_ERR_OK ) {
            return new WP_Error( 'upload_error', TwellerFlow2_Storage_Guard::upload_error_message( $file['error'] ), array( 'status' => (int) $file['error'] === UPLOAD_ERR_CANT_WRITE ? 507 : 400 ) );
        }
        $info = @getimagesize( $file['tmp_name'] );
        if ( ! $info || ! in_array( $info['mime'], array( 'image/jpeg', 'image/png', 'image/webp' ), true ) ) {
            return new WP_Error( 'invalid_type', 'Only JPEG, PNG, and WebP images are allowed', array( 'status' => 400 ) );
        }
        $name = sanitize_text_field( (string) $request->get_param( 'original_filename' ) ) ?: sanitize_text_field( $file['name'] );
        $sid  = substr( sanitize_text_field( (string) $request->get_param( 'source_id' ) ), 0, 80 );

        // Sending the same photo again replaces its preview and keeps any purchase.
        global $wpdb;
        $old = null;
        foreach ( self::state( $s->id )['previews'] as $p ) {
            $same_name = self::stem( $p->source_name ) === self::stem( $name );
            if ( $sid !== '' && $p->source_id === $sid ) { $old = $p; break; }
            if ( $same_name && ( $sid === '' || $p->source_id === '' ) ) $old = $p;
        }

        $dir = self::dir( $s->id );
        if ( ! wp_mkdir_p( $dir ) ) return new WP_Error( 'disk', 'Could not create the folder for previews.', array( 'status' => 500 ) );
        $out  = wp_generate_password( 24, false ) . '.jpg';
        $made = self::make_preview( $file['tmp_name'], $dir . '/' . $out, $dir . '/t-' . $out );
        if ( is_wp_error( $made ) ) {
            @unlink( $dir . '/' . $out );
            @unlink( $dir . '/t-' . $out );
            return $made;
        }

        $row = array( 'file' => $out, 'width' => $made[0], 'height' => $made[1], 'source_name' => $name, 'uploaded_at' => current_time( 'mysql' ) );
        if ( $sid !== '' ) $row['source_id'] = $sid;
        if ( $old ) {
            $ok = $wpdb->update( self::previews_table(), $row, array( 'id' => $old->id ) );
            $id = (int) $old->id;
            if ( $ok !== false ) self::unlink_preview( $old );
        } else {
            $ok = $wpdb->insert( self::previews_table(), $row + array( 'session_id' => $s->id ) );
            $id = (int) $wpdb->insert_id;
        }
        if ( $ok === false ) return new WP_Error( 'save_failed', 'The preview could not be saved.', array( 'status' => 500 ) );
        self::refresh_fulfilled( $s->id );
        return rest_ensure_response( array( 'ok' => true, 'id' => $id, 'replaced' => (bool) $old ) );
    }

    /** Low-res, watermarked along the bottom. Refuses rather than publish an unmarked photo. */
    private static function make_preview( $src, $dest, $thumb ) {
        $fail = new WP_Error( 'preview_failed', 'The website could not watermark this photo, so it was not published.', array( 'status' => 500 ) );
        if ( ! function_exists( 'imagecreatefromjpeg' ) ) return $fail;
        $ed = wp_get_image_editor( $src );
        if ( is_wp_error( $ed ) ) return $fail;
        if ( method_exists( $ed, 'maybe_exif_rotate' ) ) $ed->maybe_exif_rotate();
        $size = $ed->get_size();
        if ( max( $size['width'], $size['height'] ) > self::PREVIEW_EDGE ) $ed->resize( self::PREVIEW_EDGE, self::PREVIEW_EDGE, false );
        $ed->set_quality( 90 );
        if ( is_wp_error( $ed->save( $dest, 'image/jpeg' ) ) ) return $fail;

        $img = @imagecreatefromjpeg( $dest );
        if ( ! $img ) return $fail;
        $w = imagesx( $img );
        $h = imagesy( $img );

        // The studio logo, small and centred low in the frame: dark on a light
        // floor, white on a dark one.
        $tw = (int) round( 0.17 * sqrt( $w * $h ) );
        $th = (int) round( $tw * 530 / 600 );
        $x  = (int) round( ( $w - $tw ) / 2 );
        $y  = max( 0, $h - $th - (int) round( $h * 0.04 ) );
        $px = imagecreatetruecolor( 1, 1 );
        imagecopyresampled( $px, $img, 0, 0, $x, $y, 1, 1, $tw, min( $th, $h - $y ) );
        $c  = imagecolorsforindex( $px, imagecolorat( $px, 0, 0 ) );
        $light = 0.3 * $c['red'] + 0.59 * $c['green'] + 0.11 * $c['blue'] > 125;
        $wm = @imagecreatefrompng( TWELLER_FLOW_2_PLUGIN_DIR . 'public/img/mark-' . ( $light ? 'dark' : 'white' ) . '.png' );
        if ( ! $wm ) return $fail;
        imagealphablending( $img, true );
        imagecopyresampled( $img, $wm, $x, $y, 0, 0, $tw, $th, imagesx( $wm ), imagesy( $wm ) );
        $ok = imagejpeg( $img, $dest, 68 );

        $k  = min( 1, self::THUMB_EDGE / max( $w, $h ) );
        $t  = imagescale( $img, max( 1, (int) round( $w * $k ) ), max( 1, (int) round( $h * $k ) ) );
        $ok = $ok && $t && imagejpeg( $t, $thumb, 74 );
        return $ok ? array( $w, $h ) : $fail;
    }

    private static function unlink_preview( $p ) {
        @unlink( self::dir( $p->session_id ) . '/' . $p->file );
        @unlink( self::dir( $p->session_id ) . '/t-' . $p->file );
    }

    /** Remove previews (ids, or all). Ones the client bought or is paying for stay. */
    public static function rest_remove( $request ) {
        $s = self::session( $request );
        if ( is_wp_error( $s ) ) return $s;
        $st   = self::state( $s->id );
        $keep = $st['owned'];
        foreach ( $st['orders'] as $o ) {
            if ( in_array( $o->status, array( 'pending', 'verifying' ), true ) ) foreach ( self::order_ids( $o ) as $id ) $keep[ $id ] = true;
        }
        $ids = $request->get_param( 'ids' );
        $ids = $ids === 'all' ? array_keys( $st['previews'] ) : array_map( 'intval', is_array( $ids ) ? $ids : explode( ',', (string) $ids ) );
        global $wpdb;
        $n = 0; $kept = 0;
        foreach ( $ids as $id ) {
            if ( ! isset( $st['previews'][ $id ] ) ) continue;
            if ( isset( $keep[ $id ] ) ) { $kept++; continue; }
            self::unlink_preview( $st['previews'][ $id ] );
            $wpdb->delete( self::previews_table(), array( 'id' => $id ) );
            $n++;
        }
        return rest_ensure_response( array( 'ok' => true, 'removed' => $n, 'kept' => $kept ) );
    }

    // ── Studio: orders ─────────────────────────────────

    public static function summary( $session ) {
        $st = self::state( $session->id );
        $open = array_values( array_filter( $st['orders'], function ( $o ) { return in_array( $o->status, array( 'pending', 'verifying' ), true ); } ) );
        return array(
            'previews'  => count( $st['previews'] ),
            'bought'    => count( $st['owned'] ),
            'delivered' => count( $st['delivered'] ),
            'waiting'   => count( $st['owned'] ) - count( $st['delivered'] ),
            'paid'      => $st['paid'],
            'verifying' => count( array_filter( $open, function ( $o ) { return $o->status === 'verifying'; } ) ),
        );
    }

    public static function rest_studio( $request ) {
        $s = self::session( $request );
        if ( is_wp_error( $s ) ) return $s;
        $st = self::state( $s->id );
        $orders = array_values( array_filter( $st['orders'], function ( $o ) { return in_array( $o->status, array( 'pending', 'verifying', 'paid' ), true ); } ) );
        return rest_ensure_response( array(
            'ok'       => true,
            'summary'  => self::summary( $s ),
            'prices'   => self::settings(),
            'photos'   => array_map( function ( $p ) use ( $st ) { return self::photo_out( $p, $st ) + array( 'filename' => $p->source_name ); }, array_values( $st['previews'] ) ),
            'orders'   => array_map( array( __CLASS__, 'order_out' ), $orders ),
            'live'     => self::live( $s ),
            'phone'    => (string) $s->client_phone,
            'link'     => self::client_url( $s ),
            'offer_sent' => (string) get_option( 'tweller_originals_offer_' . $s->id, '' ),
        ) );
    }

    /** Paid photos for Lightroom. Clients with nothing left to edit are skipped unless all=1. */
    public static function rest_purchases( $request ) {
        global $wpdb;
        $where = empty( $request->get_param( 'all' ) ) ? ' AND fulfilled_at IS NULL' : '';
        $out   = array();
        foreach ( (array) $wpdb->get_col( 'SELECT DISTINCT session_id FROM ' . self::orders_table() . " WHERE status = 'paid'$where ORDER BY session_id DESC LIMIT 200" ) as $sid ) {
            $s = TwellerFlow2_Session::get( $sid );
            if ( ! $s ) continue;
            $st = self::state( $sid );
            $photos = array();
            foreach ( array_intersect_key( $st['previews'], $st['owned'] ) as $id => $p ) {
                $photos[] = array( 'id' => (int) $id, 'name' => $p->source_name, 'source_id' => $p->source_id, 'delivered' => isset( $st['delivered'][ $id ] ) );
            }
            $all = (bool) array_filter( $st['orders'], function ( $o ) { return $o->status === 'paid' && $o->is_all; } );
            $out[] = array(
                'code'         => $s->tracking_code,
                'client_name'  => $s->client_name,
                'session_date' => (string) $s->session_date,
                'full_set'     => $all,
                'waiting'      => count( $st['owned'] ) - count( $st['delivered'] ),
                'photos'       => $photos,
            );
        }
        return rest_ensure_response( array( 'ok' => true, 'sessions' => $out ) );
    }

    /** For the app's Home: receipts to check and photos to edit. */
    public static function todo() {
        global $wpdb;
        $out = array();
        foreach ( (array) $wpdb->get_col( 'SELECT DISTINCT session_id FROM ' . self::orders_table() . " WHERE status = 'verifying' OR ( status = 'paid' AND fulfilled_at IS NULL ) LIMIT 50" ) as $sid ) {
            $s = TwellerFlow2_Session::get( $sid );
            if ( ! $s ) continue;
            $out[] = array( 'tracking_code' => $s->tracking_code, 'client_name' => $s->client_name ) + self::summary( $s );
        }
        return $out;
    }

    public static function set_order_status( $order, $action ) {
        global $wpdb;
        if ( $action === 'paid' ) {
            if ( ! in_array( $order->status, array( 'pending', 'verifying' ), true ) ) return new WP_Error( 'closed', 'This order is already ' . $order->status . '.', array( 'status' => 409 ) );
            self::mark_paid( $order, $order->status === 'verifying' ? 'bank' : 'studio' );
            return true;
        }
        if ( $action === 'reject' ) {
            $n = $wpdb->query( $wpdb->prepare( 'UPDATE ' . self::orders_table() . " SET status = 'rejected' WHERE id = %d AND status IN ('pending','verifying')", $order->id ) );
            if ( ! $n ) return new WP_Error( 'closed', 'This order is already ' . $order->status . '.', array( 'status' => 409 ) );
            $s = TwellerFlow2_Session::get( $order->session_id );
            if ( $s ) {
                self::log( $s, 'White background originals order turned down: ' . self::describe( $order ) );
                if ( $order->status === 'verifying' && is_email( $s->client_email ) ) {
                    TwellerFlow2_Notifications::send_email( $s, 'We could not confirm your payment',
                        "<p style='color:#3D3630; line-height:1.7;'>Hi " . esc_html( $s->client_name ) . ", we couldn't match the receipt you sent for your white background originals. Please check it and order again, or reply to this email and we'll help.</p>"
                        . TwellerFlow2_Notifications::email_button_row( self::client_url( $s ), 'Choose my photos' ) );
                }
            }
            return true;
        }
        return new WP_Error( 'bad_action', 'Unknown action', array( 'status' => 400 ) );
    }

    public static function rest_order_status( $request ) {
        $s = self::session( $request );
        if ( is_wp_error( $s ) ) return $s;
        $o = self::get_order( sanitize_text_field( (string) $request->get_param( 'ref' ) ) );
        if ( ! $o || (int) $o->session_id !== (int) $s->id ) return new WP_Error( 'not_found', 'Order not found', array( 'status' => 404 ) );
        $r = self::set_order_status( $o, sanitize_key( (string) $request->get_param( 'action' ) ) );
        return is_wp_error( $r ) ? $r : rest_ensure_response( array( 'ok' => true, 'summary' => self::summary( $s ) ) );
    }

    // ── Studio: delivery ───────────────────────────────

    /**
     * An edited original on its way into the album. Returns the preview it
     * fulfils, or an error when the client has not bought that photo.
     */
    public static function check_delivery( $session, $name, $source_id = '' ) {
        $st = self::state( $session->id );
        $p  = self::match_preview( $st['previews'], $name, $source_id, $st['owned'] );
        if ( $p && isset( $st['owned'][ (int) $p->id ] ) ) return (int) $p->id;
        return new WP_Error( 'not_bought', $name . ( $p ? ' was not bought by this client, so it was not added.' : ' does not match any photo in this client\'s white background set, so it was not added.' ), array( 'status' => 409 ) );
    }

    /** Close paid orders once every photo is in the album (and reopen them if not). */
    public static function refresh_fulfilled( $session_id ) {
        global $wpdb;
        $st   = self::state( $session_id );
        $done = count( $st['delivered'] ) >= count( $st['owned'] );
        $wpdb->query( $wpdb->prepare(
            'UPDATE ' . self::orders_table() . ' SET fulfilled_at = ' . ( $done ? 'COALESCE( fulfilled_at, %s )' : 'NULLIF( %s, %s )' ) . " WHERE session_id = %d AND status = 'paid'",
            ...( $done ? array( current_time( 'mysql' ), $session_id ) : array( '', '', $session_id ) )
        ) );
    }

    private static function send_to_client( $s, $subject, $body ) {
        if ( ! is_email( $s->client_email ) ) return new WP_Error( 'no_email', 'This client has no email address. Share the link with them instead.', array( 'status' => 400 ) );
        if ( ! self::live( $s ) ) return new WP_Error( 'not_live', 'Their album is not live yet. Deliver it first, then send this.', array( 'status' => 409 ) );
        return TwellerFlow2_Notifications::send_email( $s, $subject, $body ) ? true : new WP_Error( 'mail', 'The email could not be sent.', array( 'status' => 502 ) );
    }

    public static function rest_send_offer( $request ) {
        $s = self::session( $request );
        if ( is_wp_error( $s ) ) return $s;
        $st = self::state( $s->id );
        $left = count( $st['previews'] ) - count( $st['owned'] );
        if ( $left < 1 ) return new WP_Error( 'none', 'There are no previews left to offer. Upload them first.', array( 'status' => 409 ) );
        $c = self::settings();
        $n = count( $st['previews'] );
        $r = self::send_to_client( $s, 'See your full set on white', "
            <h2 style='color:#101010; font-weight:600;'>There's more from your shoot</h2>
            <p style='color:#3D3630; line-height:1.7;'>Hi " . esc_html( $s->client_name ) . ", all <strong>{$n}</strong> photos from your session are ready to view on their original white background. Choose your favourites and we'll edit them and add them to your album.</p>"
            . TwellerFlow2_Notifications::email_card( 'Prices',
                TwellerFlow2_Notifications::email_detail_row( 'One photo', self::money( $c['each'] ) )
                . TwellerFlow2_Notifications::email_detail_row( 'Any ' . (int) $c['set_size'], self::money( $c['set_price'] ) )
                . TwellerFlow2_Notifications::email_detail_row( 'The full set', self::money( self::price_for( $n ) ) ) )
            . TwellerFlow2_Notifications::email_button_row( self::client_url( $s ), 'See my photos' ) );
        if ( is_wp_error( $r ) ) return $r;
        update_option( 'tweller_originals_offer_' . $s->id, current_time( 'mysql' ), false );
        self::log( $s, 'White background set offered by email (' . $n . ' photos)' );
        return rest_ensure_response( array( 'ok' => true ) );
    }

    public static function rest_send_ready( $request ) {
        $s = self::session( $request );
        if ( is_wp_error( $s ) ) return $s;
        $sum = self::summary( $s );
        if ( ! $sum['delivered'] ) return new WP_Error( 'none', 'No originals are in the album yet.', array( 'status' => 409 ) );
        $r = self::send_to_client( $s, 'Your white background originals are ready', "
            <h2 style='color:#101010; font-weight:600;'>Your originals are ready</h2>
            <p style='color:#3D3630; line-height:1.7;'>Hi " . esc_html( $s->client_name ) . ", <strong>{$sum['delivered']}</strong> of your {$sum['bought']} edited photos on white are now in your album, under <strong>Originals</strong>. They're full quality and ready to download.</p>"
            . TwellerFlow2_Notifications::email_button_row( TwellerFlow2_Notifications::get_tracker_url( rawurlencode( $s->tracking_code ) ) . '&view=originals', 'Open my originals' ) );
        if ( is_wp_error( $r ) ) return $r;
        self::log( $s, 'Client told their originals are ready (' . $sum['delivered'] . ')' );
        return rest_ensure_response( array( 'ok' => true ) );
    }

    public static function on_session_deleted( $id ) {
        global $wpdb;
        $id = (int) $id;
        foreach ( (array) $wpdb->get_results( $wpdb->prepare( 'SELECT * FROM ' . self::previews_table() . ' WHERE session_id = %d', $id ) ) as $p ) self::unlink_preview( $p );
        @rmdir( self::dir( $id ) );
        $wpdb->delete( self::previews_table(), array( 'session_id' => $id ) );
        $wpdb->delete( self::orders_table(), array( 'session_id' => $id ) );
        delete_option( 'tweller_originals_offer_' . $id );
    }

    // ── wp-admin ───────────────────────────────────────

    public static function admin_menu() {
        add_submenu_page( 'tweller-flow-2', 'White Background Sets', 'White Background Sets', 'manage_options', self::PAGE, array( __CLASS__, 'admin_page' ) );
    }

    public static function admin_page() {
        if ( ! current_user_can( 'manage_options' ) ) return;
        global $wpdb;
        $s      = self::settings();
        $orders = (array) $wpdb->get_results( 'SELECT * FROM ' . self::orders_table() . " WHERE status IN ('pending','verifying','paid') ORDER BY id DESC LIMIT 100" );
        include TWELLER_FLOW_2_PLUGIN_DIR . 'admin/views/originals.php';
    }

    public static function admin_save() {
        if ( ! current_user_can( 'manage_options' ) ) wp_die( 'Not allowed.' );
        check_admin_referer( 'tweller_originals_save' );
        $p   = wp_unslash( $_POST );
        $num = function ( $k, $min ) use ( $p ) { return max( $min, round( (float) ( $p[ $k ] ?? 0 ), 2 ) ); };
        update_option( self::OPTION, array(
            'enabled'   => empty( $p['enabled'] ) ? 0 : 1,
            'each'      => $num( 'each', 1 ),
            'set_size'  => max( 2, (int) ( $p['set_size'] ?? 5 ) ),
            'set_price' => $num( 'set_price', 1 ),
            'all'       => $num( 'all', 1 ),
        ) );
        wp_safe_redirect( admin_url( 'admin.php?page=' . self::PAGE . '&saved=1' ) );
        exit;
    }

    public static function admin_order() {
        if ( ! current_user_can( 'manage_options' ) ) wp_die( 'Not allowed.' );
        check_admin_referer( 'tweller_originals_order' );
        $o = self::get_order( sanitize_text_field( wp_unslash( $_POST['ref'] ?? '' ) ) );
        $r = $o ? self::set_order_status( $o, sanitize_key( $_POST['do'] ?? '' ) ) : new WP_Error( 'x', 'Order not found.' );
        wp_safe_redirect( admin_url( 'admin.php?page=' . self::PAGE . ( is_wp_error( $r ) ? '&err=' . rawurlencode( $r->get_error_message() ) : '&saved=1' ) ) );
        exit;
    }
}
