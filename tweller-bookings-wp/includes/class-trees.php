<?php
if ( ! defined( 'ABSPATH' ) ) exit;

/**
 * Under the Tree — /send-a-gift/
 *
 * A free, public page: anyone (not only clients) makes a 3D Christmas tree,
 * shares its link, and friends wrap virtual gifts and leave them under it.
 *
 *   /send-a-gift/          make a tree
 *   /send-a-gift/{slug}    someone's tree
 *   /tree/...              the first address, forwarded
 *
 * There are no accounts. Making a tree returns a secret key, kept in the
 * maker's browser and in their private link after the "#" (so it never
 * reaches server logs or referrers). Only its hash is stored. The key opens
 * gifts, changes the tree and removes things.
 *
 * What is inside a gift, and its message, are only ever sent to the key
 * holder, after the tree's opening time, once they open it. Everyone else
 * sees the wrapping and the name on the tag.
 */
class TwellerFlow2_Trees {

    const OPT        = 'tweller_flow_2_trees';
    const DB_OPT     = 'tweller_flow_2_trees_db';
    const DB_VER     = '1';
    const BASE       = 'send-a-gift';
    const OLD_BASE   = 'tree';
    const NS         = 'tweller-flow-2/v1';
    const PAGE       = 'tweller-flow-2-trees';
    const MAX_GIFTS  = 150;
    const CRON       = 'tweller_trees_notify';

    public static function init() {
        self::maybe_create_tables();
        add_action( 'parse_request', array( __CLASS__, 'route' ), 0 );
        add_action( 'rest_api_init', array( __CLASS__, 'routes' ) );
        add_action( 'rest_api_init', array( __CLASS__, 'app_routes' ) );
        add_action( 'admin_menu', array( __CLASS__, 'admin_menu' ), 25 );
        add_action( 'admin_post_tweller_flow_2_trees_save', array( __CLASS__, 'admin_save' ) );
        add_action( 'admin_post_tweller_flow_2_trees_act', array( __CLASS__, 'admin_act' ) );
        add_action( self::CRON, array( __CLASS__, 'send_notice' ) );
        add_shortcode( 'tweller_tree', array( __CLASS__, 'shortcode' ) );
    }

    // ── Settings and tables ──────────────────────────

    public static function settings() {
        $s = get_option( self::OPT, array() );
        return wp_parse_args( is_array( $s ) ? $s : array(), array(
            'enabled'  => 1,
            'emails'   => 1,
            'cta_text' => 'Book a family photo session',
            'cta_url'  => '',
        ) );
    }

    private static function trees_table() { global $wpdb; return $wpdb->prefix . 'tweller_trees'; }
    private static function gifts_table() { global $wpdb; return $wpdb->prefix . 'tweller_tree_gifts'; }

    public static function maybe_create_tables() {
        if ( get_option( self::DB_OPT ) === self::DB_VER ) return;
        global $wpdb;
        $c = $wpdb->get_charset_collate();
        $t = self::trees_table();
        $g = self::gifts_table();
        require_once ABSPATH . 'wp-admin/includes/upgrade.php';
        dbDelta( "CREATE TABLE $t (
            id bigint(20) unsigned NOT NULL AUTO_INCREMENT,
            slug varchar(60) NOT NULL,
            key_hash char(64) NOT NULL,
            name varchar(80) NOT NULL,
            greeting varchar(200) DEFAULT '',
            email varchar(190) DEFAULT '',
            style text,
            open_at bigint(20) NOT NULL DEFAULT 0,
            status varchar(12) NOT NULL DEFAULT 'live',
            reports int NOT NULL DEFAULT 0,
            notified_at bigint(20) NOT NULL DEFAULT 0,
            created_at bigint(20) NOT NULL DEFAULT 0,
            PRIMARY KEY  (id),
            UNIQUE KEY slug (slug),
            KEY created_at (created_at)
        ) $c;" );
        dbDelta( "CREATE TABLE $g (
            id bigint(20) unsigned NOT NULL AUTO_INCREMENT,
            uid varchar(16) NOT NULL,
            tree_id bigint(20) unsigned NOT NULL,
            from_name varchar(60) NOT NULL DEFAULT '',
            design text,
            item varchar(24) NOT NULL DEFAULT '',
            message text,
            status varchar(12) NOT NULL DEFAULT 'live',
            opened_at bigint(20) NOT NULL DEFAULT 0,
            created_at bigint(20) NOT NULL DEFAULT 0,
            PRIMARY KEY  (id),
            UNIQUE KEY uid (uid),
            KEY tree_id (tree_id)
        ) $c;" );
        // Only remember success: a host that blocked the CREATE is asked again next time.
        if ( $wpdb->get_var( $wpdb->prepare( 'SHOW TABLES LIKE %s', $wpdb->esc_like( $g ) ) ) === $g ) {
            update_option( self::DB_OPT, self::DB_VER );
        }
    }

    // ── What people can choose ───────────────────────
    // public/js/tree draws these. A key missing there is a bug, so
    // tests/trees-test.php compares the two lists.

    /** item => what the maker hears when they shake the sealed box. */
    public static function items() {
        return array(
            'teddy'     => 'soft',   'scarf'    => 'soft',
            'blackcake' => 'heavy',  'sorrel'   => 'slosh',
            'pastelle'  => 'soft',   'cuatro'   => 'strum',
            'maracas'   => 'rattle', 'camera'   => 'click',
            'frame'     => 'heavy',  'star'     => 'jingle',
            'ring'      => 'tiny',   'book'     => 'heavy',
            'car'       => 'rattle', 'mug'      => 'heavy',
            'plane'     => 'rustle', 'heart'    => 'soft',
        );
    }

    public static function choices() {
        return array(
            'shape'   => array( 'cube', 'flat', 'tall', 'long', 'round' ),
            'pattern' => array( 'plain', 'stripe', 'candy', 'dots', 'check', 'stars', 'trees', 'snow', 'holly', 'hibiscus' ),
            'finish'  => array( 'matte', 'satin', 'foil', 'kraft' ),
            'ribbon'  => array( 'cross', 'band', 'corner', 'twine', 'none' ),
            'bow'     => array( 'classic', 'full', 'curls', 'none' ),
            'topper'  => array( 'none', 'holly', 'cane', 'cinnamon', 'bell', 'star' ),
            'tag'     => array( 'classic', 'round', 'star' ),
        );
    }

    public static function tree_choices() {
        return array(
            'tree'   => array( 'evergreen', 'frosted', 'blush', 'midnight' ),
            'lights' => array( 'warm', 'colour', 'ice' ),
            'room'   => array( 'dusk', 'ember', 'snowday' ),
            'top'    => array( 'star', 'angel', 'bow' ),
        );
    }

    private static function pick( $v, $list ) {
        return ( is_string( $v ) && in_array( $v, $list, true ) ) ? $v : $list[0];
    }

    private static function colour( $v, $default ) {
        return ( is_string( $v ) && preg_match( '/^#[0-9a-f]{6}$/i', $v ) ) ? strtolower( $v ) : $default;
    }

    public static function clean_design( $d ) {
        $d   = is_array( $d ) ? $d : array();
        $out = array();
        foreach ( self::choices() as $k => $list ) $out[ $k ] = self::pick( $d[ $k ] ?? '', $list );
        $out['paper']       = self::colour( $d['paper'] ?? '', '#a01d26' );
        $out['ink']         = self::colour( $d['ink'] ?? '', '#f7efdc' );
        $out['ribbonColor'] = self::colour( $d['ribbonColor'] ?? '', '#e2c27e' );
        $out['size']        = max( 0, min( 2, (int) ( $d['size'] ?? 1 ) ) );
        return $out;
    }

    public static function clean_style( $s ) {
        $s   = is_array( $s ) ? $s : array();
        $out = array();
        foreach ( self::tree_choices() as $k => $list ) $out[ $k ] = self::pick( $s[ $k ] ?? '', $list );
        return $out;
    }

    /** One line of plain text. Names go into emails and share cards, so no links. */
    private static function line( $v, $max, $links = false ) {
        $v = is_scalar( $v ) ? sanitize_text_field( (string) $v ) : '';
        if ( ! $links ) $v = preg_replace( '~(https?:|www\.)\S*|\S+\.(com|net|org|info|xyz|top|ru|cn|io|co|me|shop|site|online|link|click|live|app)\b\S*~iu', '', $v );
        return trim( mb_substr( trim( preg_replace( '/\s+/u', ' ', (string) $v ) ), 0, $max ) );
    }

    private static function text( $v, $max ) {
        $v = is_scalar( $v ) ? sanitize_textarea_field( (string) $v ) : '';
        return trim( mb_substr( preg_replace( "/\n{3,}/", "\n\n", str_replace( "\r", '', $v ) ), 0, $max ) );
    }

    /** Settings → Discussion → "Disallowed Comment Keys" also covers trees and gifts. */
    private static function blocked( $words ) {
        return function_exists( 'wp_check_comment_disallowed_list' )
            && wp_check_comment_disallowed_list( '', '', '', $words, '', '' );
    }

    // ── Lookups ──────────────────────────────────────

    private static function tree( $slug ) {
        global $wpdb;
        $slug = strtolower( (string) $slug );
        if ( ! preg_match( '/^[a-z0-9-]{3,60}$/', $slug ) ) return null;
        return $wpdb->get_row( $wpdb->prepare( 'SELECT * FROM ' . self::trees_table() . " WHERE slug = %s AND status = 'live'", $slug ) );
    }

    private static function owns( $tree, $request ) {
        $key = (string) $request->get_header( 'x_tree_key' );
        return $key !== '' && hash_equals( $tree->key_hash, hash( 'sha256', $key ) );
    }

    private static function gift( $tree, $uid ) {
        global $wpdb;
        return $wpdb->get_row( $wpdb->prepare( 'SELECT * FROM ' . self::gifts_table() . " WHERE tree_id = %d AND uid = %s AND status = 'live'", $tree->id, (string) $uid ) );
    }

    public static function url( $slug = '' ) {
        if ( ! get_option( 'permalink_structure' ) ) return add_query_arg( 'tweller_tree', $slug === '' ? 'new' : $slug, home_url( '/' ) );
        return home_url( '/' . self::BASE . '/' . ( $slug === '' ? '' : $slug . '/' ) );
    }

    private static function random( $n ) {
        $abc = 'abcdefghjkmnpqrstuvwxyz23456789';
        $out = '';
        for ( $i = 0; $i < $n; $i++ ) $out .= $abc[ random_int( 0, strlen( $abc ) - 1 ) ];
        return $out;
    }

    /** Christmas morning, midnight where the maker is. $tz is JS getTimezoneOffset() (minutes behind UTC). */
    public static function christmas( $tz, $now = null ) {
        $now  = $now ?? time();
        $tz   = max( -840, min( 720, (int) $tz ) );
        $year = (int) gmdate( 'Y', $now - $tz * 60 );
        return gmmktime( 0, 0, 0, 12, 25, $year ) + $tz * 60;   // already past: open straight away
    }

    // ── REST ─────────────────────────────────────────

    public static function routes() {
        $slug = '/trees/(?P<slug>[A-Za-z0-9-]+)';
        $gift = $slug . '/gifts/(?P<uid>[a-z0-9]+)';
        $map  = array(
            array( 'POST',   '/trees',          'rest_create' ),
            array( 'GET',    $slug,             'rest_view' ),
            array( 'POST',   $slug,             'rest_update' ),
            array( 'DELETE', $slug,             'rest_delete' ),
            array( 'POST',   $slug . '/gifts',  'rest_give' ),
            array( 'POST',   $gift . '/open',   'rest_open' ),
            array( 'DELETE', $gift,             'rest_remove_gift' ),
            array( 'POST',   $slug . '/report', 'rest_report' ),
            array( 'POST',   $slug . '/mute',   'rest_mute' ),
        );
        foreach ( $map as $r ) {
            register_rest_route( self::NS, $r[1], array(
                'methods'             => $r[0],
                'callback'            => function ( $request ) use ( $r ) {
                    if ( empty( self::settings()['enabled'] ) ) return self::fail( 'off', 'Trees are resting until next Christmas.', 403 );
                    return call_user_func( array( __CLASS__, $r[2] ), $request );
                },
                'permission_callback' => '__return_true',
            ) );
        }
    }

    private static function fail( $code, $message, $status ) {
        return self::reply( array( 'code' => $code, 'message' => $message ), $status );
    }

    private static function reply( $data, $status = 200 ) {
        $r = new WP_REST_Response( $data, $status );
        $r->header( 'Cache-Control', 'no-store, private' );
        return $r;
    }

    /**
     * True when this visitor has done $what too often. The limits are roomy:
     * phones on one mobile network can share a single address.
     */
    private static function limited( $what, $max, $seconds ) {
        $ip = '';
        foreach ( array( 'HTTP_CF_CONNECTING_IP', 'REMOTE_ADDR' ) as $k ) {
            if ( ! empty( $_SERVER[ $k ] ) && filter_var( wp_unslash( $_SERVER[ $k ] ), FILTER_VALIDATE_IP ) ) { $ip = wp_unslash( $_SERVER[ $k ] ); break; }
        }
        $key = 'tf2_tr_' . $what . '_' . md5( $ip );
        $hit = get_transient( $key );
        if ( ! is_array( $hit ) || $hit['until'] < time() ) $hit = array( 'n' => 0, 'until' => time() + $seconds );
        if ( $hit['n'] >= $max ) return true;
        $hit['n']++;
        set_transient( $key, $hit, max( 1, $hit['until'] - time() ) );
        return false;
    }

    private static function gone() {
        return self::fail( 'not_found', 'We could not find that tree. Check the link, or ask for it again.', 404 );
    }

    private static function not_yours() {
        return self::fail( 'not_owner', 'Only the person who made this tree can do that. Open it with your private link.', 403 );
    }

    private static function body( $request ) {
        $b = $request->get_json_params();
        return is_array( $b ) ? $b : array();
    }

    public static function rest_create( $request ) {
        global $wpdb;
        $b = self::body( $request );
        // A field people never see, so only bots fill it in.
        if ( ! empty( $b['website'] ) ) return self::fail( 'bad_request', 'That did not go through. Please try again.', 400 );
        $name = self::line( $b['name'] ?? '', 40 );
        if ( $name === '' ) return self::fail( 'name', 'Whose tree is it? Add a name first.', 400 );
        $greeting = self::line( $b['greeting'] ?? '', 140 );
        $raw      = is_scalar( $b['email'] ?? '' ) ? trim( (string) ( $b['email'] ?? '' ) ) : '';
        $email    = sanitize_email( $raw );
        if ( $raw !== '' && ! is_email( $email ) ) return self::fail( 'email', 'That email address does not look right.', 400 );
        if ( self::blocked( "$name $greeting" ) ) return self::fail( 'words', 'Please choose different words.', 400 );
        if ( self::limited( 'new', 30, HOUR_IN_SECONDS ) ) return self::fail( 'slow', 'Lots of trees are going up right now. Try again in a little while.', 429 );

        $base = trim( substr( sanitize_title( remove_accents( $name ) ), 0, 32 ), '-' );
        if ( $base === '' || ! preg_match( '/^[a-z0-9-]+$/', $base ) ) $base = 'our-tree';
        $key  = self::random( 32 );
        $slug = '';
        for ( $try = 0; $try < 5; $try++ ) {
            $slug = $base . '-' . self::random( 6 );
            $ok   = $wpdb->insert( self::trees_table(), array(
                'slug'       => $slug,
                'key_hash'   => hash( 'sha256', $key ),
                'name'       => $name,
                'greeting'   => $greeting,
                'email'      => $email,
                'style'      => wp_json_encode( self::clean_style( $b['style'] ?? array() ) ),
                'open_at'    => ( $b['opens'] ?? '' ) === 'anytime' ? 0 : self::christmas( $b['tz'] ?? 0 ),
                'created_at' => time(),
            ) );
            if ( $ok ) break;
        }
        if ( empty( $ok ) ) return self::fail( 'db', 'We could not save your tree. Please try again.', 500 );
        if ( $email && ! self::limited( 'mail', 10, HOUR_IN_SECONDS ) ) self::send_owner_link( self::tree( $slug ), $key );
        return self::reply( array( 'slug' => $slug, 'key' => $key, 'url' => self::url( $slug ), 'tree' => self::shape( self::tree( $slug ), true ) ), 201 );
    }

    /** A tree as the page needs it. Contents of gifts only for the owner, and only once opened. */
    private static function shape( $tree, $owner ) {
        global $wpdb;
        $rows  = $wpdb->get_results( $wpdb->prepare( 'SELECT * FROM ' . self::gifts_table() . " WHERE tree_id = %d AND status = 'live' ORDER BY id", $tree->id ) );
        $gifts = array();
        foreach ( $rows as $g ) $gifts[] = self::shape_gift( $g, $owner );
        $out = array(
            'slug'     => $tree->slug,
            'name'     => $tree->name,
            'greeting' => $tree->greeting,
            'style'    => self::clean_style( json_decode( (string) $tree->style, true ) ),
            'openAt'   => (int) $tree->open_at,
            'now'      => time(),
            'owner'    => (bool) $owner,
            'full'     => count( $gifts ) >= self::MAX_GIFTS,
            'gifts'    => $gifts,
            'url'      => self::url( $tree->slug ),
        );
        if ( $owner ) $out['email'] = $tree->email;
        return $out;
    }

    private static function shape_gift( $g, $owner ) {
        $out = array(
            'id'     => $g->uid,
            'from'   => $g->from_name,
            'design' => self::clean_design( json_decode( (string) $g->design, true ) ),
            'opened' => $g->opened_at > 0,
        );
        if ( $owner ) {
            $out['hint'] = self::items()[ $g->item ] ?? 'soft';
            if ( $g->opened_at > 0 ) { $out['item'] = $g->item; $out['message'] = $g->message; }
        }
        return $out;
    }

    public static function rest_view( $request ) {
        $tree = self::tree( $request['slug'] );
        if ( ! $tree ) return self::gone();
        return self::reply( self::shape( $tree, self::owns( $tree, $request ) ) );
    }

    public static function rest_update( $request ) {
        global $wpdb;
        $tree = self::tree( $request['slug'] );
        if ( ! $tree ) return self::gone();
        if ( ! self::owns( $tree, $request ) ) return self::not_yours();
        $b   = self::body( $request );
        $set = array();
        if ( isset( $b['name'] ) ) {
            $set['name'] = self::line( $b['name'], 40 );
            if ( $set['name'] === '' ) return self::fail( 'name', 'Whose tree is it? Add a name first.', 400 );
        }
        if ( isset( $b['greeting'] ) ) $set['greeting'] = self::line( $b['greeting'], 140 );
        if ( self::blocked( ( $set['name'] ?? '' ) . ' ' . ( $set['greeting'] ?? '' ) ) ) return self::fail( 'words', 'Please choose different words.', 400 );
        if ( isset( $b['style'] ) )    $set['style']   = wp_json_encode( self::clean_style( $b['style'] ) );
        if ( isset( $b['opens'] ) )    $set['open_at'] = $b['opens'] === 'anytime' ? 0 : self::christmas( $b['tz'] ?? 0 );
        if ( $set ) $wpdb->update( self::trees_table(), $set, array( 'id' => $tree->id ) );
        return self::reply( self::shape( self::tree( $tree->slug ), true ) );
    }

    /** The maker takes the tree down: it and every gift are erased, not hidden. */
    public static function rest_delete( $request ) {
        $tree = self::tree( $request['slug'] );
        if ( ! $tree ) return self::gone();
        if ( ! self::owns( $tree, $request ) ) return self::not_yours();
        self::erase( $tree->id );
        return self::reply( array( 'ok' => true ) );
    }

    private static function erase( $tree_id ) {
        global $wpdb;
        $wpdb->delete( self::gifts_table(), array( 'tree_id' => (int) $tree_id ) );
        $wpdb->delete( self::trees_table(), array( 'id' => (int) $tree_id ) );
        wp_clear_scheduled_hook( self::CRON, array( (int) $tree_id ) );
    }

    public static function rest_give( $request ) {
        global $wpdb;
        $tree = self::tree( $request['slug'] );
        if ( ! $tree ) return self::gone();
        $b = self::body( $request );
        if ( ! empty( $b['website'] ) ) return self::fail( 'bad_request', 'That did not go through. Please try again.', 400 );
        $from = self::line( $b['from'] ?? '', 30 );
        if ( $from === '' ) return self::fail( 'from', 'Sign the tag so they know who it is from.', 400 );
        $item = is_string( $b['item'] ?? null ) ? $b['item'] : '';
        if ( ! isset( self::items()[ $item ] ) ) return self::fail( 'item', 'Choose something to put in the box.', 400 );
        $message = self::text( $b['message'] ?? '', 500 );
        if ( self::blocked( "$from $message" ) ) return self::fail( 'words', 'Please choose different words.', 400 );
        $count = (int) $wpdb->get_var( $wpdb->prepare( 'SELECT COUNT(*) FROM ' . self::gifts_table() . " WHERE tree_id = %d AND status = 'live'", $tree->id ) );
        if ( $count >= self::MAX_GIFTS ) return self::fail( 'full', 'There is no more room under this tree.', 409 );
        if ( self::limited( 'gift', 60, 10 * MINUTE_IN_SECONDS ) ) return self::fail( 'slow', 'That is a lot of wrapping. Take a short break and try again.', 429 );

        $uid = self::random( 12 );
        $ok  = $wpdb->insert( self::gifts_table(), array(
            'uid'        => $uid,
            'tree_id'    => $tree->id,
            'from_name'  => $from,
            'design'     => wp_json_encode( self::clean_design( $b['design'] ?? array() ) ),
            'item'       => $item,
            'message'    => $message,
            'created_at' => time(),
        ) );
        if ( ! $ok ) return self::fail( 'db', 'We could not place your gift. Please try again.', 500 );
        self::queue_notice( $tree );
        return self::reply( array( 'gift' => self::shape_gift( self::gift( $tree, $uid ), false ), 'undo' => self::undo_token( $uid ) ), 201 );
    }

    /** Lets whoever left a gift take it back for a day, from the phone they left it on. */
    private static function undo_token( $uid ) {
        return substr( hash_hmac( 'sha256', 'undo|' . $uid, wp_salt( 'auth' ) ), 0, 32 );
    }

    public static function rest_open( $request ) {
        global $wpdb;
        $tree = self::tree( $request['slug'] );
        if ( ! $tree ) return self::gone();
        if ( ! self::owns( $tree, $request ) ) return self::not_yours();
        $g = self::gift( $tree, $request['uid'] );
        if ( ! $g ) return self::fail( 'not_found', 'That gift is no longer here.', 404 );
        if ( (int) $tree->open_at > time() ) return self::fail( 'sealed', 'No peeking! Gifts open on Christmas morning.', 403 );
        if ( ! (int) $g->opened_at ) $wpdb->update( self::gifts_table(), array( 'opened_at' => time() ), array( 'id' => $g->id ) );
        return self::reply( array( 'gift' => self::shape_gift( self::gift( $tree, $g->uid ), true ) ) );
    }

    public static function rest_remove_gift( $request ) {
        global $wpdb;
        $tree = self::tree( $request['slug'] );
        if ( ! $tree ) return self::gone();
        $g    = self::gift( $tree, $request['uid'] );
        $undo = (string) $request->get_header( 'x_gift_key' );
        if ( ! self::owns( $tree, $request ) ) {
            if ( ! $g || $undo === '' || ! hash_equals( self::undo_token( $g->uid ), $undo ) ) return self::not_yours();
            if ( (int) $g->opened_at || (int) $g->created_at < time() - DAY_IN_SECONDS ) return self::fail( 'late', 'This gift can no longer be taken back.', 409 );
        }
        if ( $g ) $wpdb->delete( self::gifts_table(), array( 'id' => $g->id ) );
        return self::reply( array( 'ok' => true ) );
    }

    public static function rest_report( $request ) {
        global $wpdb;
        $tree = self::tree( $request['slug'] );
        if ( ! $tree ) return self::gone();
        if ( ! self::limited( 'rep' . $tree->id, 1, DAY_IN_SECONDS ) ) {
            $wpdb->query( $wpdb->prepare( 'UPDATE ' . self::trees_table() . ' SET reports = reports + 1 WHERE id = %d', $tree->id ) );
        }
        return self::reply( array( 'ok' => true ) );
    }

    // ── Emails to the maker ──────────────────────────

    /**
     * Sent without TwellerFlow2_Notifications::send_raw(): that copies the
     * studio on everything, and strangers' trees are not studio mail.
     */
    private static function mail( $to, $subject, $body ) {
        if ( empty( self::settings()['emails'] ) || ! is_email( $to ) ) return false;
        $smtp = array( 'TwellerFlow2_Notifications', 'configure_smtp' );
        add_action( 'phpmailer_init', $smtp );
        $ok = wp_mail( $to, $subject, TwellerFlow2_Notifications::wrap_email_html( $body ), array( 'Content-Type: text/html; charset=UTF-8' ) );
        remove_action( 'phpmailer_init', $smtp );
        return $ok;
    }

    private static function mute_token( $tree ) {
        return substr( hash_hmac( 'sha256', 'mute|' . $tree->id . '|' . $tree->email, wp_salt( 'auth' ) ), 0, 32 );
    }

    /** The link opens the tree page, which asks first: mail scanners that follow links change nothing. */
    private static function mail_footer( $tree ) {
        return '<p style="margin:26px 0 0;font-size:12.5px;color:#8b857a;">You get this because this address was used to make a tree on twellerstudios.com. '
            . '<a href="' . esc_url( self::url( $tree->slug ) . '#mute=' . self::mute_token( $tree ) ) . '" style="color:#8b857a;">Stop these emails</a>.</p>';
    }

    private static function send_owner_link( $tree, $key ) {
        $body = '<p>Your Christmas tree is up.</p>'
            . '<p>This is your private link. It lets you open your gifts and change your tree, on any phone or computer, so keep it to yourself.</p>'
            . TwellerFlow2_Notifications::email_button_row( self::url( $tree->slug ) . '#key=' . $key, 'Open my tree' )
            . '<p>To invite people to leave you a gift, share this one instead:<br><a href="' . esc_url( self::url( $tree->slug ) ) . '">' . esc_html( self::url( $tree->slug ) ) . '</a></p>'
            . self::mail_footer( $tree );
        self::mail( $tree->email, 'Your Christmas tree is up. Keep this link', $body );
    }

    /** First gift: told within minutes. After that, at most one email every six hours. */
    private static function queue_notice( $tree ) {
        if ( ! $tree->email || empty( self::settings()['emails'] ) ) return;
        $args = array( (int) $tree->id );
        if ( wp_next_scheduled( self::CRON, $args ) ) return;
        wp_schedule_single_event( max( time() + 5 * MINUTE_IN_SECONDS, (int) $tree->notified_at + 6 * HOUR_IN_SECONDS ), self::CRON, $args );
    }

    public static function send_notice( $tree_id ) {
        global $wpdb;
        $tree = $wpdb->get_row( $wpdb->prepare( 'SELECT * FROM ' . self::trees_table() . " WHERE id = %d AND status = 'live'", $tree_id ) );
        if ( ! $tree || ! $tree->email ) return;
        $since = (int) $tree->notified_at;
        $new   = $wpdb->get_col( $wpdb->prepare( 'SELECT from_name FROM ' . self::gifts_table() . " WHERE tree_id = %d AND status = 'live' AND created_at > %d ORDER BY id", $tree->id, $since ) );
        if ( ! $new ) return;
        $wpdb->update( self::trees_table(), array( 'notified_at' => time() ), array( 'id' => $tree->id ) );
        $n    = count( $new );
        $who  = array_slice( array_values( array_unique( $new ) ), 0, 5 );
        $rest = count( array_unique( $new ) ) - count( $who );
        $body = '<p>' . ( $n === 1 ? 'There is a new gift under your tree' : "There are $n new gifts under your tree" ) . ', from ' . esc_html( implode( ', ', $who ) ) . ( $rest > 0 ? " and $rest more" : '' ) . '.</p>'
            . '<p>' . ( (int) $tree->open_at > time() ? 'They stay sealed until Christmas morning, but you can go and shake them.' : 'They are ready to open.' ) . '</p>'
            . TwellerFlow2_Notifications::email_button_row( self::url( $tree->slug ), 'See my tree' )
            . '<p style="font-size:13px;">On a new phone or computer? Use the private link from your first email to open gifts.</p>'
            . self::mail_footer( $tree );
        self::mail( $tree->email, $n === 1 ? 'A gift just landed under your tree' : "$n gifts just landed under your tree", $body );
    }

    public static function rest_mute( $request ) {
        global $wpdb;
        $tree = self::tree( $request['slug'] );
        if ( ! $tree ) return self::gone();
        $t = self::body( $request )['token'] ?? '';
        if ( $tree->email && ! hash_equals( self::mute_token( $tree ), is_string( $t ) ? $t : '' ) ) return self::fail( 'token', 'That link has expired.', 403 );
        $wpdb->update( self::trees_table(), array( 'email' => '' ), array( 'id' => $tree->id ) );
        return self::reply( array( 'ok' => true ) );
    }

    // ── Page ─────────────────────────────────────────

    /** Serve /send-a-gift/ and /send-a-gift/{slug}/ without rewrite rules, so no link depends on a permalink flush. */
    public static function route( $wp ) {
        if ( empty( self::settings()['enabled'] ) || is_admin() ) return;
        $path = trim( (string) wp_parse_url( (string) ( $_SERVER['REQUEST_URI'] ?? '' ), PHP_URL_PATH ), '/' );
        $home = trim( (string) wp_parse_url( home_url( '/' ), PHP_URL_PATH ), '/' );
        if ( $home !== '' && strpos( $path . '/', $home . '/' ) === 0 ) $path = trim( substr( $path, strlen( $home ) ), '/' );
        $slug = null;
        $old  = false;
        if ( isset( $_GET['tweller_tree'] ) && is_string( $_GET['tweller_tree'] ) ) {
            $slug = sanitize_key( wp_unslash( $_GET['tweller_tree'] ) );
            if ( $slug === 'new' ) $slug = '';
        } elseif ( preg_match( '~^(' . self::BASE . '|' . self::OLD_BASE . ')(?:/([A-Za-z0-9-]+))?$~i', $path, $m ) ) {
            $slug = strtolower( $m[2] ?? '' );
            $old  = strtolower( $m[1] ) === self::OLD_BASE;
        }
        if ( $slug === null ) return;

        // One address only. A tree's key is kept by the browser per host, so www and non-www must not differ.
        $host = (string) wp_parse_url( home_url(), PHP_URL_HOST );
        $here = strtolower( (string) preg_replace( '/:\d+$/', '', (string) ( $_SERVER['HTTP_HOST'] ?? '' ) ) );
        // Browsers carry the "#key" across a redirect by themselves.
        if ( $old || ( $here !== '' && $here !== $host && in_array( $here, array( 'www.' . $host, preg_replace( '/^www\./', '', $host ) ), true ) ) ) {
            $query = (string) ( $_SERVER['QUERY_STRING'] ?? '' );
            $to    = self::url( $slug );
            if ( $query !== '' && ! isset( $_GET['tweller_tree'] ) ) $to .= ( strpos( $to, '?' ) === false ? '?' : '&' ) . $query;
            wp_redirect( $to, 301 );
            exit;
        }

        $tree = $slug === '' ? null : self::tree( $slug );
        if ( ! defined( 'DONOTCACHEPAGE' ) ) define( 'DONOTCACHEPAGE', true );
        nocache_headers();
        status_header( $slug !== '' && ! $tree ? 404 : 200 );
        header( 'Content-Type: text/html; charset=utf-8' );
        // The private key sits after the "#"; keep even the address from other sites.
        header( 'Referrer-Policy: same-origin' );
        include TWELLER_FLOW_2_PLUGIN_DIR . 'templates/tree.php';
        exit;
    }

    public static function cta() {
        $s   = self::settings();
        $url = $s['cta_url'];
        if ( ! $url && class_exists( 'TwellerFlow2_Booking_Links' ) ) $url = TwellerFlow2_Booking_Links::page_url();
        return array( 'text' => $s['cta_text'], 'url' => $url ?: home_url( '/' ) );
    }

    /** [tweller_tree] — a plain button to the tree page, for any page or menu block. */
    public static function shortcode( $atts ) {
        if ( empty( self::settings()['enabled'] ) ) return '';
        $a = shortcode_atts( array( 'text' => 'Make your Christmas tree' ), $atts, 'tweller_tree' );
        return '<a class="wp-element-button button" href="' . esc_url( self::url() ) . '">' . esc_html( $a['text'] ) . '</a>';
    }

    // ── Admin ────────────────────────────────────────

    public static function admin_menu() {
        add_submenu_page( 'tweller-flow-2', 'Christmas Trees', 'Christmas Trees', 'manage_options', self::PAGE, array( __CLASS__, 'admin_page' ) );
    }

    public static function admin_page() {
        if ( ! current_user_can( 'manage_options' ) ) return;
        $s = self::settings();
        $stats = self::stats();
        $rows  = self::newest();
        include TWELLER_FLOW_2_PLUGIN_DIR . 'admin/views/trees.php';
    }

    private static function stats() {
        global $wpdb;
        $t = self::trees_table();
        $g = self::gifts_table();
        return $wpdb->get_row( "SELECT (SELECT COUNT(*) FROM $t) trees, (SELECT COUNT(*) FROM $g) gifts, (SELECT COUNT(*) FROM $g WHERE opened_at > 0) opened, (SELECT COUNT(DISTINCT tree_id) FROM $g) with_gifts, (SELECT COUNT(*) FROM $t WHERE reports > 0 AND status = 'live') reported" );
    }

    /** Newest 100 trees, reported ones first. */
    private static function newest() {
        global $wpdb;
        $t = self::trees_table();
        $g = self::gifts_table();
        return $wpdb->get_results( "SELECT t.*, (SELECT COUNT(*) FROM $g g WHERE g.tree_id = t.id) gifts FROM $t t ORDER BY (t.reports > 0 AND t.status = 'live') DESC, t.id DESC LIMIT 100" );
    }

    /** hide | show | clear (reports) | erase. False for anything else. */
    private static function act( $id, $do ) {
        global $wpdb;
        if ( $do === 'hide' )      $wpdb->update( self::trees_table(), array( 'status' => 'hidden' ), array( 'id' => $id ) );
        elseif ( $do === 'show' )  $wpdb->update( self::trees_table(), array( 'status' => 'live', 'reports' => 0 ), array( 'id' => $id ) );
        elseif ( $do === 'clear' ) $wpdb->update( self::trees_table(), array( 'reports' => 0 ), array( 'id' => $id ) );
        elseif ( $do === 'erase' ) self::erase( $id );
        else return false;
        return true;
    }

    // ── Studio app ───────────────────────────────────

    /** For the app's Home screen. */
    public static function app_summary() {
        $n = self::stats();
        return array(
            'enabled' => (bool) self::settings()['enabled'], 'url' => self::url(), 'image' => TWELLER_FLOW_2_PLUGIN_URL . 'public/img/tree-og.jpg',
            'trees' => (int) ( $n->trees ?? 0 ), 'gifts' => (int) ( $n->gifts ?? 0 ), 'opened' => (int) ( $n->opened ?? 0 ), 'reported' => (int) ( $n->reported ?? 0 ),
        );
    }

    public static function app_routes() {
        $auth = array( 'TwellerFlow2_Photo_Automation', 'verify_api_key' );
        register_rest_route( self::NS, '/automation/trees', array( 'methods' => 'GET', 'permission_callback' => $auth, 'callback' => function () {
            // Like the admin screen: no gift contents, messages, emails or keys.
            $rows = array_map( function ( $r ) {
                return array(
                    'id' => (int) $r->id, 'name' => $r->name, 'greeting' => (string) $r->greeting, 'url' => self::url( $r->slug ), 'gifts' => (int) $r->gifts,
                    'made' => wp_date( 'Y-m-d H:i:s', (int) $r->created_at ), 'reports' => (int) $r->reports, 'live' => $r->status === 'live',
                );
            }, (array) self::newest() );
            return rest_ensure_response( array( 'ok' => true, 'summary' => self::app_summary(), 'emails' => (bool) self::settings()['emails'], 'trees' => $rows ) );
        } ) );
        register_rest_route( self::NS, '/automation/trees/settings', array( 'methods' => 'POST', 'permission_callback' => $auth, 'callback' => function ( $q ) {
            $s = self::settings();
            foreach ( array( 'enabled', 'emails' ) as $k ) if ( $q->get_param( $k ) !== null ) $s[ $k ] = $q->get_param( $k ) === '1' ? 1 : 0;
            update_option( self::OPT, $s );
            return rest_ensure_response( array( 'ok' => true ) );
        } ) );
        register_rest_route( self::NS, '/automation/trees/(?P<id>\d+)', array( 'methods' => 'POST', 'permission_callback' => $auth, 'callback' => function ( $q ) {
            global $wpdb;
            if ( ! $wpdb->get_var( $wpdb->prepare( 'SELECT id FROM ' . self::trees_table() . ' WHERE id = %d', (int) $q['id'] ) ) ) {
                return new WP_Error( 'not_found', 'That tree is no longer there.', array( 'status' => 404 ) );
            }
            if ( ! self::act( (int) $q['id'], (string) $q->get_param( 'do' ) ) ) return new WP_Error( 'bad_action', 'Unknown action.', array( 'status' => 400 ) );
            return rest_ensure_response( array( 'ok' => true ) );
        } ) );
    }

    private static function back( $msg ) {
        wp_safe_redirect( add_query_arg( 'msg', $msg, admin_url( 'admin.php?page=' . self::PAGE ) ) );
        exit;
    }

    public static function admin_save() {
        if ( ! current_user_can( 'manage_options' ) ) wp_die( 'Not allowed.' );
        check_admin_referer( 'tweller_flow_2_trees_save' );
        $p = wp_unslash( $_POST );
        update_option( self::OPT, array(
            'enabled'  => empty( $p['enabled'] ) ? 0 : 1,
            'emails'   => empty( $p['emails'] ) ? 0 : 1,
            'cta_text' => sanitize_text_field( $p['cta_text'] ?? '' ),
            'cta_url'  => esc_url_raw( $p['cta_url'] ?? '' ),
        ) );
        self::back( 'saved' );
    }

    public static function admin_act() {
        if ( ! current_user_can( 'manage_options' ) ) wp_die( 'Not allowed.' );
        $id = (int) ( $_POST['tree'] ?? 0 );
        check_admin_referer( 'tweller_flow_2_trees_' . $id );
        $do = sanitize_key( $_POST['do'] ?? '' );
        self::act( $id, $do );
        self::back( 'done' );
    }
}
