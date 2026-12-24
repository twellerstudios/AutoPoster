<?php
/**
 * Tweller Studio: the API the studio desktop app, the Lightroom plug-in and
 * the Android app use during and after a shoot, plus the extra-photo pricing
 * the culling portal sells.
 *
 * Every shot keeps one identity from camera to delivery: its frame id, the
 * camera's file stem (DSC02263). Proofs store it, selections are reported by
 * it, and Lightroom matches RAWs by it.
 *
 * Pricing (TTD): extra retouched photos at a per-photo price (default 50),
 * by ones, fives and tens, or every photo from the session for one price
 * (defaults: Mini / Christmas Mini 200, Full / Christmas Full 400; other
 * packages off until set in Offerings).
 *
 * Extras state lives in the existing tweller_culling_upsell_<id> option so
 * older admin screens keep reading it:
 *   extra_count, price_each, total_price, count       (pre-3.77 keys)
 *   tier: none|per_photo|bundle, amount, paid_amount, paid, paid_method,
 *   paid_at, txn, rounds (selection rounds, newest last)
 */
if ( ! defined( 'ABSPATH' ) ) exit;

class TwellerFlow2_Studio {

    const API_VERSION         = 1;
    const DEFAULT_EXTRA_PRICE = 50;
    const SCHEMA_VERSION      = 2;
    const FLAGS               = array( 'studio_pick', 'client_heart' );
    const NS                  = 'tweller-flow-2/v1';

    /** What extra photos cost, for every package: one, five, ten, or all of them. Changed in Offerings. */
    public static function extra_prices() {
        $saved = (array) get_option( 'tweller_extra_photo_prices', array() );
        $out   = array();
        foreach ( array( 1 => self::DEFAULT_EXTRA_PRICE, 5 => 200, 10 => 350, 'all' => 450 ) as $n => $price ) {
            $out[ $n ] = max( 0, (float) ( $saved[ $n ] ?? $price ) );
        }
        return $out;
    }

    /** The least $n extra photos can cost: 3 = three singles, 5 = one five, never more than the price for all of them. */
    public static function extras_cost( $n, $prices = null ) {
        $prices = array_filter( $prices ?: self::extra_prices() );
        $all    = $prices['all'] ?? 0;
        unset( $prices['all'] );
        $cost   = array( 0.0 );
        for ( $i = 1; $i <= $n; $i++ ) {
            $ways = array();
            foreach ( $prices as $size => $price ) $ways[] = $cost[ max( 0, $i - $size ) ] + $price;
            if ( $all ) $ways[] = $all;
            $cost[ $i ] = $ways ? min( $ways ) : 0.0;
        }
        return round( $cost[ max( 0, (int) $n ) ], 2 );
    }

    /** "TT$50 for one, 5 for TT$200, 10 for TT$350, all for TT$450", or '' when extras are not sold. */
    public static function extra_prices_text() {
        $bits = array();
        foreach ( array_filter( self::extra_prices() ) as $n => $price ) {
            $money  = 'TT$' . number_format( $price, floor( $price ) == $price ? 0 : 2 );
            $bits[] = $n === 1 ? $money . ' for one' : $n . ' for ' . $money;
        }
        return implode( ', ', $bits );
    }

    public static function init() {
        add_action( 'rest_api_init', array( __CLASS__, 'routes' ) );
        add_action( 'tweller_wipay_paid', array( __CLASS__, 'on_wipay_paid' ), 10, 3 );
    }

    // ── Schema ─────────────────────────────────────────

    /**
     * Proofs gain `frame` (camera file stem) and `flags` (studio_pick,
     * client_heart). Runs once per schema version, no reactivation needed.
     */
    public static function ensure_columns() {
        if ( (int) get_option( 'tweller_studio_schema', 0 ) >= self::SCHEMA_VERSION ) return;
        global $wpdb;
        $table = $wpdb->prefix . TwellerFlow2_Culling::TABLE_PROOFS;
        if ( $wpdb->get_var( $wpdb->prepare( 'SHOW TABLES LIKE %s', $table ) ) !== $table ) {
            TwellerFlow2_Culling::create_tables();
        }
        $cols = array(
            'frame' => "varchar(60) NOT NULL DEFAULT '' AFTER `original_filename`",
            'flags' => "varchar(60) NOT NULL DEFAULT '' AFTER `frame`",
            'source_key' => "varchar(170) NOT NULL DEFAULT '' AFTER `flags`", // which file on the memory card
        );
        foreach ( $cols as $name => $def ) {
            if ( ! $wpdb->get_results( $wpdb->prepare( "SHOW COLUMNS FROM `$table` LIKE %s", $name ) ) ) {
                $wpdb->query( "ALTER TABLE `$table` ADD COLUMN `$name` $def" );
            }
        }
        if ( ! $wpdb->get_results( $wpdb->prepare( "SHOW INDEX FROM `$table` WHERE Key_name = %s", 'session_frame' ) ) ) {
            $wpdb->query( "ALTER TABLE `$table` ADD KEY `session_frame` (`session_id`, `frame`)" );
        }
        update_option( 'tweller_studio_schema', self::SCHEMA_VERSION );
    }

    /** DSC02263.ARW → DSC02263. Letters, digits, _ and - only, uppercase. */
    public static function frame_of( $name ) {
        $stem = pathinfo( (string) $name, PATHINFO_FILENAME );
        $stem = preg_replace( '/-\d+$/', '', $stem ); // "-1" suffixes from older duplicate uploads
        return strtoupper( substr( preg_replace( '/[^A-Za-z0-9_\-]/', '', $stem ), 0, 60 ) );
    }

    public static function proof_frame( $proof ) {
        $f = isset( $proof->frame ) ? (string) $proof->frame : '';
        return $f !== '' ? $f : self::frame_of( $proof->original_filename ?: $proof->filename );
    }

    public static function proof_flags( $proof ) {
        $raw = isset( $proof->flags ) ? (string) $proof->flags : '';
        return array_values( array_intersect( self::FLAGS, array_filter( explode( ',', $raw ) ) ) );
    }

    private static function clean_flags( $value ) {
        $list = is_array( $value ) ? $value : explode( ',', (string) $value );
        $list = array_map( 'sanitize_key', array_map( 'trim', $list ) );
        return implode( ',', array_values( array_intersect( self::FLAGS, $list ) ) );
    }

    // ── Pricing ────────────────────────────────────────

    public static function package( $session ) {
        $packages = get_option( 'tweller_flow_2_packages', array() );
        return (array) ( $packages[ $session->package_type ] ?? array() );
    }

    /**
     * How many photos this client can choose without paying extra: the
     * package's number, unless the studio set another for this session (they
     * paid for more on the day).
     */
    public static function included_info( $session ) {
        $package = (int) ( self::package( $session )['images'] ?? 15 ) + (int) TwellerFlow2_Culling::FREEBIES;
        $own     = (int) get_option( 'tweller_culling_included_' . $session->id, 0 );
        return array(
            'included'  => $own > 0 ? $own : $package,
            'package'   => $package,
            'changed'   => $own > 0 && $own !== $package,
            'unlimited' => ( $own > 0 ? $own : $package ) >= 999,
        );
    }

    /** How many more a client who sent their choices can add for free. 0 once their gallery is out. */
    public static function free_room( $session ) {
        if ( ! get_option( 'tweller_culling_submitted_' . $session->id, false ) || in_array( $session->current_stage, array( 'uploaded', 'delivered', 'cancelled' ), true ) ) return 0;
        $n = self::included_info( $session );
        if ( $n['unlimited'] || self::extras_state( $session->id )['tier'] === 'bundle' ) return 0;
        $chosen = count( TwellerFlow2_Culling::get_selections_in_order( $session->id ) );
        return max( 0, min( $n['included'], TwellerFlow2_Culling::count_proofs( $session->id ) ) - $chosen );
    }

    /** "12 of 20 photos chosen", or how many there are to choose. */
    public static function choice_line( $session ) {
        $n = self::included_info( $session );
        $chosen = get_option( 'tweller_culling_submitted_' . $session->id, false ) ? count( TwellerFlow2_Culling::get_selections_in_order( $session->id ) ) : 0;
        if ( $n['unlimited'] ) return $chosen ? $chosen . ' photos chosen' : 'Can choose every photo';
        return $chosen ? $chosen . ' of ' . $n['included'] . ' photos chosen' : 'Can choose ' . $n['included'] . ' photos';
    }

    /** Set it (0 = back to the package's number). Choices already sent are priced again; money received is kept. */
    public static function set_included( $session, $n ) {
        $was = self::included_info( $session );
        $n   = max( 0, min( 998, (int) $n ) );
        if ( $n === 0 || $n === $was['package'] ) delete_option( 'tweller_culling_included_' . $session->id );
        else update_option( 'tweller_culling_included_' . $session->id, $n, false );
        $now = self::included_info( $session );
        if ( $now['included'] === $was['included'] ) return $now;

        if ( get_option( 'tweller_culling_submitted_' . $session->id, false ) ) self::price_again( $session );
        TwellerFlow2_Session::record_stage_history( $session->id, $session->current_stage, (int) $session->current_stage_index,
            sprintf( 'Photos included changed from %d to %d', $was['included'], $now['included'] ) );
        return $now;
    }

    /** The number they can choose changed after they sent their choices: what do the extras cost now? */
    public static function price_again( $session ) {
        $raw    = get_option( 'tweller_culling_upsell_' . $session->id, array() );
        $raw    = is_array( $raw ) ? $raw : array();
        $bundle = self::extras_state( $session->id )['tier'] === 'bundle';
        $count  = count( TwellerFlow2_Culling::get_selections( $session->id ) ); // also marks which ones are extras
        $q      = self::quote( $session, $count, $bundle, TwellerFlow2_Culling::count_proofs( $session->id ) );
        $rounds = (array) ( $raw['rounds'] ?? array() );
        $rounds[] = array( 'at' => current_time( 'mysql' ), 'kind' => 'included', 'count' => $count, 'tier' => $bundle ? 'bundle' : $q['tier'], 'amount' => $q['amount'] );
        update_option( 'tweller_culling_upsell_' . $session->id, array_merge( $raw, array(
            'extra_count' => (int) $q['extra'],
            'price_each'  => (float) $q['pricing']['extra_each'],
            'total_price' => $q['amount'],
            'amount'      => $q['amount'],
            'count'       => $count,
            'tier'        => $bundle ? 'bundle' : $q['tier'],
            'rounds'      => array_slice( $rounds, -12 ),
        ) ), false );
    }

    /** From the website and the app: how many photos this client can choose. */
    public static function rest_included( $request ) {
        $session = self::session_or_error( $request );
        if ( is_wp_error( $session ) ) return $session;
        $n = trim( (string) $request->get_param( 'included' ) );
        if ( $n !== '' && ( ! ctype_digit( $n ) || (int) $n > 998 ) ) {
            return new WP_Error( 'bad_number', 'Enter a number from 1 to 998.', array( 'status' => 400 ) );
        }
        return rest_ensure_response( array( 'ok' => true, 'photos' => self::set_included( $session, (int) $n ), 'extras' => self::extras_state( $session->id ) ) );
    }

    /**
     * What this session's extras cost.
     * @return array{included:int,unlimited:bool,extra_each:float,extra_prices:object,bundle_price:float,package_name:string}
     */
    public static function pricing( $session ) {
        $pkg      = self::package( $session );
        $included = self::included_info( $session )['included'];
        $prices   = self::extra_prices();
        $over     = max( 0, TwellerFlow2_Culling::count_proofs( $session->id ) - $included );
        $out = array(
            'included'     => $included,
            'unlimited'    => $included >= 999,
            'extra_each'   => $prices[1],
            'extra_prices' => (object) $prices,               // for 1, 5, 10 and all extras
            'bundle_price' => self::extras_cost( $over ),     // keeping every photo of this session
            'package_name' => (string) ( $pkg['name'] ?? ucfirst( (string) $session->package_type ) ),
            'currency'     => 'TTD',
        );
        return apply_filters( 'tweller_studio_pricing', $out, $session );
    }

    /**
     * Price a selection. $bundle = the client chose "every photo".
     * Extras cost the best mix of ones, fives and tens, up to the price for all of them.
     */
    public static function quote( $session, $count, $bundle, $proof_count ) {
        $p = self::pricing( $session );
        if ( $p['unlimited'] ) {
            return array( 'tier' => 'none', 'extra' => 0, 'amount' => 0.0, 'pricing' => $p );
        }
        if ( $bundle ) {
            $all_extra = max( 0, (int) $proof_count - $p['included'] );
            return array( 'tier' => $all_extra ? 'bundle' : 'none', 'extra' => $all_extra, 'amount' => self::extras_cost( $all_extra ), 'pricing' => $p );
        }
        $extra = max( 0, (int) $count - $p['included'] );
        return array(
            'tier'    => $extra > 0 ? 'per_photo' : 'none',
            'extra'   => $extra,
            'amount'  => self::extras_cost( $extra ),
            'pricing' => $p,
        );
    }

    /** Extras state with every key present. */
    public static function extras_state( $session_id ) {
        $u = get_option( 'tweller_culling_upsell_' . (int) $session_id, null );
        $u = is_array( $u ) ? $u : array();
        $amount = isset( $u['amount'] ) ? (float) $u['amount'] : (float) ( $u['total_price'] ?? 0 );
        $paid   = (float) ( $u['paid_amount'] ?? 0 );
        return array(
            'tier'        => (string) ( $u['tier'] ?? ( ! empty( $u['extra_count'] ) ? 'per_photo' : 'none' ) ),
            'extra_count' => (int) ( $u['extra_count'] ?? 0 ),
            'count'       => (int) ( $u['count'] ?? 0 ),
            'price_each'  => (float) ( $u['price_each'] ?? 0 ),
            'amount'      => round( $amount, 2 ),
            'paid_amount' => round( $paid, 2 ),
            'due'         => round( max( 0, $amount - $paid ), 2 ),
            'paid'        => $amount > 0 && $paid + 0.004 >= $amount,
            'paid_method' => (string) ( $u['paid_method'] ?? '' ),
            'paid_at'     => (string) ( $u['paid_at'] ?? '' ),
            'txn'         => (string) ( $u['txn'] ?? '' ),
            'rounds'      => array_values( (array) ( $u['rounds'] ?? array() ) ),
        );
    }

    /**
     * Save a priced selection round. Payment already received is kept; a
     * later round only ever adds to what is owed (the bundle is a ceiling:
     * after it, nothing more is charged).
     */
    public static function record_extras( $session, $quote, $count, $kind = 'select' ) {
        $prev = self::extras_state( $session->id );
        $raw  = get_option( 'tweller_culling_upsell_' . $session->id, array() );
        $raw  = is_array( $raw ) ? $raw : array();

        $amount = (float) $quote['amount'];
        if ( $prev['tier'] === 'bundle' ) {
            $amount = $prev['amount']; // already bought everything
            $quote['tier'] = 'bundle';
        }

        $rounds   = $prev['rounds'];
        $rounds[] = array( 'at' => current_time( 'mysql' ), 'kind' => $kind, 'count' => (int) $count, 'tier' => $quote['tier'], 'amount' => round( $amount, 2 ) );

        $raw = array_merge( $raw, array(
            'extra_count' => (int) $quote['extra'],
            'price_each'  => (float) $quote['pricing']['extra_each'],
            'total_price' => round( $amount, 2 ),
            'count'       => (int) $count,
            'tier'        => $quote['tier'],
            'amount'      => round( $amount, 2 ),
            'paid_amount' => $prev['paid_amount'],
            'rounds'      => array_slice( $rounds, -12 ),
        ) );
        update_option( 'tweller_culling_upsell_' . $session->id, $raw, false );
        return self::extras_state( $session->id );
    }

    /** Record money received for extras (card, bank, cash in studio). */
    public static function mark_extras_paid( $session, $amount, $method, $txn = '' ) {
        $raw  = get_option( 'tweller_culling_upsell_' . $session->id, array() );
        $raw  = is_array( $raw ) ? $raw : array();
        $state = self::extras_state( $session->id );
        $amount = $amount > 0 ? (float) $amount : $state['due'];
        $raw['paid_amount'] = round( $state['paid_amount'] + $amount, 2 );
        $raw['paid_method'] = sanitize_key( $method );
        $raw['paid_at']     = current_time( 'mysql' );
        if ( $txn !== '' ) $raw['txn'] = sanitize_text_field( $txn );
        update_option( 'tweller_culling_upsell_' . $session->id, $raw, false );
        TwellerFlow2_Session::record_stage_history( $session->id, $session->current_stage, (int) $session->current_stage_index,
            sprintf( 'Extra photos paid: TT$%s by %s%s', number_format( $amount, 2 ), $method, $txn !== '' ? ' (TXN ' . $txn . ')' : '' ) );
        if ( class_exists( 'TwellerFlow2_Client_Activity' ) ) {
            TwellerFlow2_Client_Activity::log( $session->id, $session->tracking_code, 'extras_paid', 'TT$' . number_format( $amount, 2 ) . ' · ' . $method );
        }
        return self::extras_state( $session->id );
    }

    /** "Pay by card" link for extras, or '' when WiPay is off or nothing is due. */
    public static function extras_pay_url( $session ) {
        if ( ! class_exists( 'TwellerFlow2_WiPay' ) || ! TwellerFlow2_WiPay::is_enabled() ) return '';
        return self::extras_state( $session->id )['due'] >= 1 ? TwellerFlow2_WiPay::checkout_url( 'extras', $session->tracking_code ) : '';
    }

    /** WiPay: amount + customer for an extras checkout. */
    public static function wipay_details( $code ) {
        $session = TwellerFlow2_Session::get_by_code( $code );
        if ( ! $session ) return new WP_Error( 'not_found', 'Session not found.' );
        $due = self::extras_state( $session->id )['due'];
        if ( $due < 1 ) return new WP_Error( 'nothing_due', 'Your extra photos are already paid. Thank you!' );
        return array( 'amount' => $due, 'name' => $session->client_name, 'email' => $session->client_email, 'phone' => $session->client_phone ?? '', 'session' => $session );
    }

    public static function on_wipay_paid( $type, $ref, $params = array() ) {
        if ( $type !== 'extras' ) return;
        $session = TwellerFlow2_Session::get_by_code( $ref );
        if ( ! $session ) return;
        $total = isset( $params['total'] ) && $params['total'] !== '' ? (float) $params['total'] : 0;
        $due   = self::extras_state( $session->id )['due'];
        // WiPay's total can include the card fee the customer paid; credit what was owed.
        self::mark_extras_paid( $session, $total > 0 ? min( $total, $due ) : $due, 'card', (string) ( $params['transaction_id'] ?? '' ) );
    }

    // ── Session cards ──────────────────────────────────

    private static function backdrops_for( $session ) {
        if ( ! class_exists( 'TwellerFlow2_Backdrop_Edits' ) ) return null;
        $plan = TwellerFlow2_Backdrop_Edits::plan_for( $session );
        if ( ! $plan ) return null;
        $cat = TwellerFlow2_Backdrop_Edits::catalogue( $plan['session_type'] );
        $one = function ( $k ) use ( $cat ) {
            $c = $cat[ $k ] ?? null;
            return $c ? array( 'key' => $c['key'], 'name' => $c['name'], 'thumb' => $c['thumb'], 'full' => $c['full'], 'digital' => (bool) $c['digital'] ) : null;
        };
        return array(
            'primary' => $one( $plan['primary'] ),
            'scenes'  => array_values( array_filter( array_map( $one, TwellerFlow2_Backdrop_Edits::scenes( $plan ) ) ) ),
            'custom'  => (string) ( $plan['custom'] ?? '' ),
        );
    }

    public static function studio_url( $session ) {
        $url = TwellerFlow2_Culling::get_culling_page_url( $session->tracking_code );
        return $url . '&t=' . rawurlencode( TwellerFlow2_Gallery::generate_token( $session->id ) ) . '&studio=1';
    }

    public static function card( $session, $full = false ) {
        $p        = self::pricing( $session );
        $stages   = TwellerFlow2_Database::get_stages();
        $culling  = TwellerFlow2_Culling::get_summary( $session->id );
        $checkin  = get_option( 'tweller_studio_checkin_' . $session->id, '' );
        $time     = $session->session_time ? substr( $session->session_time, 0, 5 ) : '';
        $total    = (float) $session->total_amount;
        $paid     = $session->payment_status === 'paid' ? $total : (float) $session->deposit_amount;
        $first    = trim( explode( ' ', trim( (string) $session->client_name ) )[0] );

        $card = array(
            'code'          => $session->tracking_code,
            'client_name'   => $session->client_name,
            'first_name'    => $first,
            'email'         => (string) $session->client_email,
            'phone'         => (string) ( $session->client_phone ?? '' ),
            'date'          => (string) $session->session_date,
            'time'          => $time,
            'duration'      => (int) TwellerFlow2_Session::duration_minutes( $session ),
            'members'       => (int) $session->members_count,
            'package_key'   => (string) $session->package_type,
            'package_name'  => $p['package_name'],
            'included'      => $p['included'],
            'unlimited'     => $p['unlimited'],
            'session_type'  => (string) ( $session->session_type ?? '' ),
            'session_type_label' => TwellerFlow2_Session::session_type_label( $session ),
            'stage'         => (string) $session->current_stage,
            'stage_label'   => (string) ( $stages[ $session->current_stage ]['label'] ?? $session->current_stage ),
            'payment'       => array(
                'status' => (string) $session->payment_status,
                'total'  => round( $total, 2 ),
                'paid'   => round( $paid, 2 ),
                'due'    => round( max( 0, $total - $paid ), 2 ),
            ),
            'checked_in_at' => (string) $checkin,
            'culling'       => array(
                'enabled'         => (bool) $culling['enabled'],
                'ready'           => (bool) $culling['ready'],
                'submitted'       => (bool) $culling['submitted'],
                'submitted_at'    => $culling['submitted'] ? (string) $culling['submitted'] : '',
                'proof_count'     => (int) TwellerFlow2_Culling::count_proofs( $session->id ),
                'selection_count' => (int) $culling['selection_count'],
            ),
            'extras'        => self::extras_state( $session->id ),
            'pricing'       => $p,
            'links'         => array(
                'portal'  => TwellerFlow2_Culling::get_culling_page_url( $session->tracking_code ),
                'tracker' => TwellerFlow2_Notifications::get_tracker_url( $session->tracking_code ),
            ),
        );
        $card['backdrops'] = self::backdrops_for( $session );
        if ( $full ) {
            $card['location']       = (string) $session->location;
            $card['notes']          = (string) $session->notes;
            $card['links']['studio'] = self::studio_url( $session );
            $card['links']['pay']    = self::extras_pay_url( $session );
            $card['gallery_count']   = class_exists( 'TwellerFlow2_Gallery' ) ? (int) TwellerFlow2_Gallery::count_photos( $session->id ) : 0;
        }
        return $card;
    }

    // ── REST ───────────────────────────────────────────

    public static function routes() {
        $auth = array( 'TwellerFlow2_Photo_Automation', 'verify_api_key' );
        $code = '(?P<code>[a-zA-Z0-9\-]+)';
        $r = array(
            array( '/studio/ping', 'GET', 'rest_ping' ),
            array( '/studio/sessions', 'GET', 'rest_sessions' ),
            array( '/studio/walkin', 'POST', 'rest_walkin' ),
            array( "/studio/session/$code", 'GET', 'rest_session' ),
            array( "/studio/session/$code/checkin", 'POST', 'rest_checkin' ),
            array( "/studio/session/$code/proof", 'POST', 'rest_proof' ),
            array( "/studio/session/$code/publish", 'POST', 'rest_publish' ),
            array( "/studio/session/$code/selections", 'GET', 'rest_selections' ),
            array( '/studio/picks', 'GET', 'rest_picks' ),
            array( "/studio/session/$code/extras-paid", 'POST', 'rest_extras_paid' ),
            array( "/studio/session/$code/flags", 'POST', 'rest_flags' ),
        );
        foreach ( $r as $x ) {
            register_rest_route( self::NS, $x[0], array( 'methods' => $x[1], 'callback' => array( __CLASS__, $x[2] ), 'permission_callback' => $auth ) );
        }
        // Client add-on round (public, token-gated like /select).
        register_rest_route( self::NS, "/culling/$code/addon", array(
            'methods' => 'POST', 'callback' => array( 'TwellerFlow2_Culling', 'rest_addon' ), 'permission_callback' => '__return_true',
        ) );
    }

    private static function session_or_error( $request ) {
        $session = TwellerFlow2_Session::get_by_code( sanitize_text_field( $request['code'] ) );
        return $session ?: new WP_Error( 'not_found', 'No session with that shoot code on the website.', array( 'status' => 404 ) );
    }

    public static function rest_ping( $request ) {
        return rest_ensure_response( array(
            'ok'          => true,
            'api'         => self::API_VERSION,
            'plugin'      => TWELLER_FLOW_2_VERSION,
            'site'        => get_bloginfo( 'name' ),
            'timezone'    => wp_timezone_string(),
            'today'       => current_time( 'Y-m-d' ),
            'now'         => current_time( 'mysql' ),
            'wipay'       => class_exists( 'TwellerFlow2_WiPay' ) && TwellerFlow2_WiPay::is_enabled(),
            'extra_price' => self::extra_prices()[1],
            'extra_prices' => (object) self::extra_prices(),
            'packages'    => array_map( function ( $p ) { return array( 'name' => $p['name'] ?? '', 'images' => (int) ( $p['images'] ?? 0 ) ); }, (array) get_option( 'tweller_flow_2_packages', array() ) ),
            'session_types' => array_map( function ( $t ) { return $t['name'] ?? ''; }, (array) get_option( 'tweller_flow_2_session_types', array() ) ),
        ) );
    }

    /** Day sheet: sessions between from and to (inclusive, max 31 days), by date then time. */
    public static function rest_sessions( $request ) {
        $today = current_time( 'Y-m-d' );
        $from  = sanitize_text_field( (string) $request->get_param( 'from' ) );
        $to    = sanitize_text_field( (string) $request->get_param( 'to' ) );
        if ( ! preg_match( '/^\d{4}-\d{2}-\d{2}$/', $from ) ) $from = $today;
        if ( ! preg_match( '/^\d{4}-\d{2}-\d{2}$/', $to ) ) $to = $from;
        if ( $to < $from ) list( $from, $to ) = array( $to, $from );
        if ( ( strtotime( $to ) - strtotime( $from ) ) > 31 * DAY_IN_SECONDS ) $to = gmdate( 'Y-m-d', strtotime( $from ) + 31 * DAY_IN_SECONDS );

        global $wpdb;
        $table = $wpdb->prefix . TWELLER_FLOW_2_TABLE_SESSIONS;
        $rows  = $wpdb->get_results( $wpdb->prepare(
            "SELECT * FROM $table WHERE session_date BETWEEN %s AND %s ORDER BY session_date ASC, (session_time IS NULL) ASC, session_time ASC, id ASC LIMIT 200",
            $from, $to
        ) );
        $search = sanitize_text_field( (string) $request->get_param( 'q' ) );
        if ( $search !== '' ) {
            $like = '%' . $wpdb->esc_like( $search ) . '%';
            $rows = array_merge( $rows, $wpdb->get_results( $wpdb->prepare(
                "SELECT * FROM $table WHERE (client_name LIKE %s OR tracking_code LIKE %s) AND (session_date NOT BETWEEN %s AND %s OR session_date IS NULL) ORDER BY session_date DESC LIMIT 20",
                $like, $like, $from, $to
            ) ) );
        }
        return rest_ensure_response( array(
            'ok'       => true,
            'from'     => $from,
            'to'       => $to,
            'today'    => $today,
            'sessions' => array_map( array( __CLASS__, 'card' ), $rows ),
        ) );
    }

    public static function rest_session( $request ) {
        $session = self::session_or_error( $request );
        if ( is_wp_error( $session ) ) return $session;
        return rest_ensure_response( array( 'ok' => true, 'session' => self::card( $session, true ) ) );
    }

    /** A client who walked in without booking online. */
    public static function rest_walkin( $request ) {
        $name = sanitize_text_field( (string) $request->get_param( 'client_name' ) );
        if ( $name === '' ) return new WP_Error( 'missing_name', 'Enter the client\'s name.', array( 'status' => 400 ) );
        $pkg_key  = sanitize_key( (string) ( $request->get_param( 'package_type' ) ?: 'mini' ) );
        $packages = (array) get_option( 'tweller_flow_2_packages', array() );
        if ( ! isset( $packages[ $pkg_key ] ) ) return new WP_Error( 'bad_package', 'That package is not on the website.', array( 'status' => 400 ) );
        $date = sanitize_text_field( (string) $request->get_param( 'session_date' ) );
        if ( ! preg_match( '/^\d{4}-\d{2}-\d{2}$/', $date ) ) $date = current_time( 'Y-m-d' );
        $time = sanitize_text_field( (string) $request->get_param( 'session_time' ) );
        if ( ! preg_match( '/^\d{1,2}:\d{2}$/', $time ) ) $time = current_time( 'H:i' );
        $price = (float) ( $packages[ $pkg_key ]['price'] ?? 0 );
        $paid  = in_array( $request->get_param( 'payment_status' ), array( 'paid', 'pending', 'deposit' ), true ) ? $request->get_param( 'payment_status' ) : 'pending';

        $id = TwellerFlow2_Session::create( array(
            'client_name'        => $name,
            'client_email'       => sanitize_email( (string) $request->get_param( 'client_email' ) ),
            'client_phone'       => sanitize_text_field( (string) $request->get_param( 'client_phone' ) ),
            'package_type'       => $pkg_key,
            'session_type'       => sanitize_key( (string) $request->get_param( 'session_type' ) ),
            'session_date'       => $date,
            'session_time'       => $time . ':00',
            'members_count'      => max( 1, (int) $request->get_param( 'members_count' ) ),
            'total_amount'       => $price,
            'deposit_amount'     => $paid === 'paid' ? $price : 0,
            'payment_status'     => $paid,
            'notes'              => 'Walk-in, created in the studio app',
            'skip_notifications' => empty( $request->get_param( 'send_email' ) ),
        ) );
        if ( ! $id ) return new WP_Error( 'create_failed', 'The website could not create the session.', array( 'status' => 500 ) );
        $session = TwellerFlow2_Session::get( $id );
        update_option( 'tweller_studio_checkin_' . $id, current_time( 'mysql' ), false );
        return rest_ensure_response( array( 'ok' => true, 'session' => self::card( $session, true ) ) );
    }

    public static function rest_checkin( $request ) {
        $session = self::session_or_error( $request );
        if ( is_wp_error( $session ) ) return $session;
        $arrived = $request->get_param( 'arrived' );
        if ( $arrived === null || $arrived === '' || (int) $arrived === 1 ) {
            if ( ! get_option( 'tweller_studio_checkin_' . $session->id ) ) {
                update_option( 'tweller_studio_checkin_' . $session->id, current_time( 'mysql' ), false );
                TwellerFlow2_Session::record_stage_history( $session->id, $session->current_stage, (int) $session->current_stage_index, 'Arrived at the studio' );
            }
        } else {
            delete_option( 'tweller_studio_checkin_' . $session->id );
        }
        return rest_ensure_response( array( 'ok' => true, 'session' => self::card( TwellerFlow2_Session::get( $session->id ) ) ) );
    }

    /**
     * Upload one proof. Idempotent by frame: sending a frame that is already
     * on the site returns the existing proof (and updates its flags) unless
     * replace=1, which swaps the image in place.
     */
    public static function rest_proof( $request ) {
        $session = self::session_or_error( $request );
        if ( is_wp_error( $session ) ) return $session;
        self::ensure_columns();
        global $wpdb;
        $table = $wpdb->prefix . TwellerFlow2_Culling::TABLE_PROOFS;
        $code  = $session->tracking_code;

        $files = $request->get_file_params();
        $file  = $files['photo'] ?? null;
        $frame = self::frame_of( (string) ( $request->get_param( 'frame' ) ?: ( $file['name'] ?? '' ) ) );
        if ( $frame === '' ) return new WP_Error( 'no_frame', 'Missing frame id (the camera file name).', array( 'status' => 400 ) );
        $flags_param = $request->get_param( 'flags' );
        $flags   = $flags_param === null ? null : self::clean_flags( $flags_param );
        $replace = ! empty( $request->get_param( 'replace' ) );
        $raw_name = sanitize_file_name( (string) $request->get_param( 'raw_name' ) );

        $existing = $wpdb->get_row( $wpdb->prepare( "SELECT * FROM $table WHERE session_id = %d AND frame = %s", $session->id, $frame ) );
        if ( ! $existing ) {
            // Proofs uploaded before 3.77 (Lightroom export) have no frame yet.
            foreach ( TwellerFlow2_Culling::get_proofs( $session->id ) as $p ) {
                if ( empty( $p->frame ) && self::frame_of( $p->original_filename ?: $p->filename ) === $frame ) {
                    $wpdb->update( $table, array( 'frame' => $frame ), array( 'id' => $p->id ) );
                    $existing = $p;
                    break;
                }
            }
        }
        if ( $existing && ! $replace ) {
            if ( $flags !== null ) $wpdb->update( $table, array( 'flags' => $flags ), array( 'id' => $existing->id ) );
            return rest_ensure_response( array( 'ok' => true, 'duplicate' => true, 'proof_id' => (int) $existing->id, 'frame' => $frame, 'thumb_url' => TwellerFlow2_Culling::proof_urls( $code, $existing )['thumb_url'] ) );
        }

        if ( ! $file ) return new WP_Error( 'no_file', 'No photo file was sent.', array( 'status' => 400 ) );
        if ( $file['error'] !== UPLOAD_ERR_OK ) {
            return new WP_Error( 'upload_error', TwellerFlow2_Storage_Guard::upload_error_message( $file['error'] ), array( 'status' => (int) $file['error'] === UPLOAD_ERR_CANT_WRITE ? 507 : 400 ) );
        }
        $finfo = finfo_open( FILEINFO_MIME_TYPE );
        $mime  = finfo_file( $finfo, $file['tmp_name'] );
        finfo_close( $finfo );
        if ( ! in_array( $mime, array( 'image/jpeg', 'image/png', 'image/webp' ), true ) ) {
            return new WP_Error( 'invalid_type', 'Proofs must be JPEG, PNG or WebP.', array( 'status' => 400 ) );
        }

        if ( ! TwellerFlow2_Culling::is_culling_enabled( $session->id ) ) TwellerFlow2_Culling::enable_culling( $session->id );
        if ( ! $existing && TwellerFlow2_Culling::count_proofs( $session->id ) === 0 && get_option( 'tweller_culling_submitted_' . $session->id, false ) ) {
            TwellerFlow2_Culling::reset_culling_round( $session->id );
        }

        $dir = TwellerFlow2_Culling::get_proof_dir( $code );
        wp_mkdir_p( $dir . '/thumbs' );
        $ext      = $mime === 'image/png' ? 'png' : ( $mime === 'image/webp' ? 'webp' : 'jpg' );
        $filename = $existing ? $existing->filename : sanitize_file_name( $frame . '.' . $ext );
        $dest     = $dir . '/' . $filename;
        if ( ! $existing ) {
            $i = 1;
            while ( file_exists( $dest ) || TwellerFlow2_Culling::name_taken( $session->id, $filename ) ) { $filename = sanitize_file_name( $frame . '-' . $i++ . '.' . $ext ); $dest = $dir . '/' . $filename; }
        }
        // A background move of the old photo must not carry off the new one.
        if ( $existing ) $wpdb->update( $table, array( 'uploaded_at' => current_time( 'mysql' ) ), array( 'id' => $existing->id ) );
        if ( ! move_uploaded_file( $file['tmp_name'], $dest ) && ! @rename( $file['tmp_name'], $dest ) ) {
            return new WP_Error( 'move_failed', 'The website could not save the file (disk full or permissions).', array( 'status' => 500 ) );
        }
        TwellerFlow2_Culling::process_proof_image( $dest );
        TwellerFlow2_Culling::create_thumbnail( $dest, $dir . '/thumbs/' . $filename, 600 );

        $original = $raw_name !== '' ? $raw_name : sanitize_file_name( $file['name'] );
        if ( $existing ) {
            // The bucket copy of the old photo goes once the new one has replaced it.
            $data = array( 'original_filename' => $original, 'uploaded_at' => current_time( 'mysql' ), 'storage' => 'local' );
            if ( $flags !== null ) $data['flags'] = $flags;
            $wpdb->update( $table, $data, array( 'id' => $existing->id ) );
            $proof_id = (int) $existing->id;
        } else {
            $max = $wpdb->get_var( $wpdb->prepare( "SELECT MAX(sort_order) FROM $table WHERE session_id = %d", $session->id ) );
            $wpdb->insert( $table, array(
                'session_id'        => $session->id,
                'session_code'      => $code,
                'filename'          => $filename,
                'original_filename' => $original,
                'frame'             => $frame,
                'flags'             => (string) $flags,
                'sort_order'        => ( $max === null ? -1 : (int) $max ) + 1,
                'uploaded_at'       => current_time( 'mysql' ),
            ) );
            $proof_id = (int) $wpdb->insert_id;
            if ( ! $proof_id ) return new WP_Error( 'db_error', 'The website could not record the proof.', array( 'status' => 500 ) );
        }
        $stored = TwellerFlow2_Culling::to_bucket( $proof_id );
        $thumb  = TwellerFlow2_Culling::proof_urls( $code, TwellerFlow2_Culling::get_proof( $proof_id ) )['thumb_url'];
        return rest_ensure_response( array( 'ok' => true, 'stored' => $stored, 'duplicate' => false, 'replaced' => (bool) $existing, 'proof_id' => $proof_id, 'frame' => $frame, 'thumb_url' => $thumb ) );
    }

    /** Open the portal. notify=1 emails the client the link (default on). */
    public static function rest_publish( $request ) {
        $session = self::session_or_error( $request );
        if ( is_wp_error( $session ) ) return $session;
        $count = TwellerFlow2_Culling::count_proofs( $session->id );
        if ( $count === 0 ) return new WP_Error( 'no_proofs', 'Upload the proofs before publishing.', array( 'status' => 409 ) );

        TwellerFlow2_Culling::enable_culling( $session->id );
        $pw = sanitize_text_field( (string) $request->get_param( 'password' ) );
        if ( $pw !== '' ) TwellerFlow2_Culling::set_password( $session->id, $pw );

        $first = ! get_option( 'tweller_culling_ready_' . $session->id, false );
        update_option( 'tweller_culling_ready_' . $session->id, current_time( 'mysql' ) );
        $portal = TwellerFlow2_Culling::get_culling_page_url( $session->tracking_code );
        update_option( 'tweller_culling_url_' . $session->id, $portal );

        $keys = TwellerFlow2_Database::get_stage_keys();
        $cur  = array_search( $session->current_stage, $keys );
        $cul  = array_search( 'culling', $keys );
        if ( $cur !== false && $cul !== false && $cur < $cul ) {
            TwellerFlow2_Session::set_stage( $session->id, 'culling', 'Proofs published from the studio (' . $count . ' photos)', false );
        } elseif ( $first ) {
            TwellerFlow2_Session::record_stage_history( $session->id, $session->current_stage, (int) $session->current_stage_index, 'Proofs published from the studio (' . $count . ' photos)' );
        }

        $notify = $request->get_param( 'notify' );
        $emailed = false;
        if ( ( $notify === null || (int) $notify === 1 ) && ! empty( $session->client_email ) ) {
            $emailed = TwellerFlow2_Culling::send_culling_email( $session );
        }
        return rest_ensure_response( array(
            'ok'          => true,
            'proof_count' => $count,
            'emailed'     => $emailed,
            'portal_url'  => $portal,
            'studio_url'  => self::studio_url( $session ),
        ) );
    }

    /** The client's picks, by frame, for the desktop app and Lightroom. */
    /** What the client chose, in their order. `taken` is the camera's own time, for photos uploaded from the card. */
    private static function picks_of( $session, $proofs ) {
        $plan   = class_exists( 'TwellerFlow2_Backdrop_Edits' ) ? TwellerFlow2_Backdrop_Edits::plan_for( $session ) : null;
        $assign = $plan ? (array) ( $plan['assign'] ?? array() ) : array();

        $picks = array();
        $order = 0;
        foreach ( TwellerFlow2_Culling::get_selections( $session->id ) as $s ) {
            $order++;
            $proof = $proofs[ (int) $s->proof_id ] ?? null;
            $picks[] = array(
                'frame'    => $proof ? self::proof_frame( $proof ) : self::frame_of( $s->filename ),
                'filename' => $s->filename,
                'taken'    => $proof ? substr( (string) strtok( (string) $proof->source_key, '|' ), 0, 19 ) : '',
                'star'     => (int) $s->star_rating,
                'extra'    => (int) $s->star_rating === 2,
                'order'    => $order,
                'backdrop' => (string) ( $assign[ (int) $s->proof_id ]['key'] ?? '' ),
            );
        }
        return $picks;
    }

    /**
     * Every client who has sent their choices lately, for Lightroom's Mark
     * Client Picks: it finds the photos itself, so no shoot code is needed.
     */
    public static function rest_picks( $request ) {
        global $wpdb;
        self::ensure_columns();
        $days = min( 365, max( 1, (int) ( $request->get_param( 'days' ) ?: 90 ) ) );
        $from = gmdate( 'Y-m-d H:i:s', strtotime( current_time( 'mysql' ) ) - $days * DAY_IN_SECONDS );
        $pre  = 'tweller_culling_submitted_';
        $rows = $wpdb->get_results( $wpdb->prepare(
            "SELECT option_name, option_value FROM {$wpdb->options} WHERE option_name LIKE %s AND option_value >= %s ORDER BY option_value DESC LIMIT 100",
            $wpdb->esc_like( $pre ) . '%', $from
        ) );
        $list = array();
        foreach ( (array) $rows as $r ) {
            $session = TwellerFlow2_Session::get( (int) substr( $r->option_name, strlen( $pre ) ) );
            if ( ! $session ) continue;
            $proofs = array();
            foreach ( TwellerFlow2_Culling::get_proofs( $session->id ) as $p ) $proofs[ (int) $p->id ] = $p;
            $picks = self::picks_of( $session, $proofs );
            if ( ! $picks ) continue;
            $list[] = array(
                'code'         => $session->tracking_code,
                'client_name'  => $session->client_name,
                'date'         => (string) $session->session_date,
                'submitted_at' => (string) $r->option_value,
                'picks'        => $picks,
            );
        }
        return rest_ensure_response( array( 'ok' => true, 'sessions' => $list ) );
    }

    public static function rest_selections( $request ) {
        $session = self::session_or_error( $request );
        if ( is_wp_error( $session ) ) return $session;
        self::ensure_columns();
        $submitted = get_option( 'tweller_culling_submitted_' . $session->id, false );
        $proofs = array();
        foreach ( TwellerFlow2_Culling::get_proofs( $session->id ) as $p ) $proofs[ (int) $p->id ] = $p;
        $picks  = self::picks_of( $session, $proofs );
        $flags = array();
        foreach ( $proofs as $p ) {
            $f = self::proof_flags( $p );
            if ( $f ) $flags[ self::proof_frame( $p ) ] = $f;
        }
        return rest_ensure_response( array(
            'ok'           => true,
            'code'         => $session->tracking_code,
            'client_name'  => $session->client_name,
            'submitted'    => (bool) $submitted,
            'submitted_at' => $submitted ? (string) $submitted : '',
            'proof_count'  => count( $proofs ),
            'count'        => count( $picks ),
            'picks'        => $picks,
            'filenames'    => array_map( function ( $x ) { return $x['filename']; }, $picks ),
            'flags'        => (object) $flags,
            'pricing'      => self::pricing( $session ),
            'extras'       => self::extras_state( $session->id ),
        ) );
    }

    public static function rest_extras_paid( $request ) {
        $session = self::session_or_error( $request );
        if ( is_wp_error( $session ) ) return $session;
        $state = self::extras_state( $session->id );
        if ( $state['amount'] <= 0 ) return new WP_Error( 'nothing_due', 'This client has no extra photos to pay for.', array( 'status' => 409 ) );
        $method = sanitize_key( (string) ( $request->get_param( 'method' ) ?: 'cash' ) );
        if ( ! in_array( $method, array( 'cash', 'card', 'bank', 'linx', 'other' ), true ) ) $method = 'other';
        $state = self::mark_extras_paid( $session, (float) $request->get_param( 'amount' ), $method );
        return rest_ensure_response( array( 'ok' => true, 'extras' => $state ) );
    }

    /** Set or clear a flag on proofs by frame: frames[]=DSC1&flag=studio_pick&on=1 */
    public static function rest_flags( $request ) {
        $session = self::session_or_error( $request );
        if ( is_wp_error( $session ) ) return $session;
        self::ensure_columns();
        $flag = sanitize_key( (string) $request->get_param( 'flag' ) );
        if ( ! in_array( $flag, self::FLAGS, true ) ) return new WP_Error( 'bad_flag', 'Unknown flag.', array( 'status' => 400 ) );
        $on     = (int) ( $request->get_param( 'on' ) ?? 1 ) === 1;
        $frames = array_map( array( __CLASS__, 'frame_of' ), (array) $request->get_param( 'frames' ) );
        global $wpdb;
        $table = $wpdb->prefix . TwellerFlow2_Culling::TABLE_PROOFS;
        $n = 0;
        foreach ( TwellerFlow2_Culling::get_proofs( $session->id ) as $p ) {
            if ( ! in_array( self::proof_frame( $p ), $frames, true ) ) continue;
            $f = self::proof_flags( $p );
            $f = $on ? array_unique( array_merge( $f, array( $flag ) ) ) : array_diff( $f, array( $flag ) );
            $wpdb->update( $table, array( 'flags' => implode( ',', $f ) ), array( 'id' => $p->id ) );
            $n++;
        }
        return rest_ensure_response( array( 'ok' => true, 'updated' => $n ) );
    }
}
