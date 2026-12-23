<?php
if ( ! defined( 'ABSPATH' ) ) exit;

/**
 * Who uses /send-a-gift/ and how much, for the studio: the admin page, the
 * app and a spreadsheet. Names, emails, counts and dates only. Notes and
 * pictures stay between the two people, so they are never read here.
 *
 * A person is an email address. Without one, a tree counts as its own person
 * and gifts are grouped by the name on the tag.
 */
class TwellerFlow2_Tree_Insights {

    const DAYS = 30;

    public static function init() {
        add_action( 'admin_post_tweller_flow_2_trees_csv', array( __CLASS__, 'csv' ) );
    }

    /** Everyone, most recently active first. */
    public static function people() {
        global $wpdb;
        $t   = TwellerFlow2_Trees::trees_table();
        $g   = TwellerFlow2_Trees::gifts_table();
        $out = array();
        $add = function ( $key, $name, $email, $first, $last ) use ( &$out ) {
            if ( ! isset( $out[ $key ] ) ) $out[ $key ] = array( 'name' => $name, 'email' => $email, 'trees' => 0, 'sent' => 0, 'to' => array(), 'by_hand' => 0, 'got' => 0, 'opened' => 0, 'first' => $first, 'last' => $last );
            if ( $last >= $out[ $key ]['last'] ) $out[ $key ]['name'] = $name;
            $out[ $key ]['first'] = min( $out[ $key ]['first'], $first );
            $out[ $key ]['last']  = max( $out[ $key ]['last'], $last );
        };
        foreach ( (array) $wpdb->get_results( "SELECT t.id, t.name, t.email, t.created_at, COUNT(g.id) got, COALESCE(SUM(g.opened_at > 0), 0) opened, COALESCE(MAX(g.opened_at), 0) last_open FROM $t t LEFT JOIN $g g ON g.tree_id = t.id GROUP BY t.id" ) as $r ) {
            $k = $r->email !== '' ? strtolower( $r->email ) : 'tree:' . $r->id;
            $add( $k, $r->name, $r->email, (int) $r->created_at, max( (int) $r->created_at, (int) $r->last_open ) );
            $out[ $k ]['trees']++;
            $out[ $k ]['got']    += (int) $r->got;
            $out[ $k ]['opened'] += (int) $r->opened;
        }
        foreach ( (array) $wpdb->get_results( "SELECT g.from_name, g.email, g.created_at, t.name tree_name, (g.design LIKE '%\"hand\":1%') by_hand FROM $g g JOIN $t t ON t.id = g.tree_id ORDER BY g.id" ) as $r ) {
            $k = $r->email !== '' ? strtolower( $r->email ) : 'name:' . mb_strtolower( $r->from_name );
            $add( $k, $r->from_name, $r->email, (int) $r->created_at, (int) $r->created_at );
            $out[ $k ]['sent']++;
            $out[ $k ]['by_hand'] += (int) $r->by_hand;
            $out[ $k ]['to'][ $r->tree_name ] = true;
        }
        foreach ( $out as &$p ) $p['to'] = array_map( 'strval', array_keys( $p['to'] ) );
        unset( $p );
        $out = array_values( $out );
        usort( $out, function ( $a, $b ) { return $b['last'] <=> $a['last']; } );
        return $out;
    }

    public static function totals( $people = null ) {
        global $wpdb;
        $g = TwellerFlow2_Trees::gifts_table();
        $n = TwellerFlow2_Trees::stats();
        $r = $wpdb->get_row( "SELECT COALESCE(SUM(design LIKE '%\"hand\":1%'), 0) by_hand, COALESCE(SUM(item = 'custom'), 0) custom, COALESCE(SUM(photo <> ''), 0) photos, COALESCE(SUM(open_at = 0), 0) right_away FROM $g" );
        return array(
            'people' => count( $people ?? self::people() ), 'trees' => (int) $n->trees, 'gifts' => (int) $n->gifts, 'opened' => (int) $n->opened,
            'by_hand' => (int) $r->by_hand, 'custom' => (int) $r->custom, 'photos' => (int) $r->photos, 'right_away' => (int) $r->right_away,
        );
    }

    /** The last 30 days in the site's time zone: day => trees, gifts, visits, started, shared. */
    public static function days() {
        global $wpdb;
        $out   = array();
        $today = new DateTimeImmutable( 'today', wp_timezone() );
        for ( $i = self::DAYS - 1; $i >= 0; $i-- ) $out[ $today->modify( "-$i days" )->format( 'Y-m-d' ) ] = array( 'trees' => 0, 'gifts' => 0, 'visits' => 0, 'started' => 0, 'shared' => 0 );
        $from = $today->modify( '-' . ( self::DAYS - 1 ) . ' days' );
        foreach ( array( 'trees' => TwellerFlow2_Trees::trees_table(), 'gifts' => TwellerFlow2_Trees::gifts_table() ) as $k => $table ) {
            foreach ( $wpdb->get_col( $wpdb->prepare( "SELECT created_at FROM $table WHERE created_at >= %d", $from->getTimestamp() ) ) as $ts ) {
                $d = wp_date( 'Y-m-d', (int) $ts );
                if ( isset( $out[ $d ] ) ) $out[ $d ][ $k ]++;
            }
        }
        $as = array( 'home' => 'visits', 'tree' => 'visits', 'start' => 'started', 'share' => 'shared' );
        foreach ( (array) $wpdb->get_results( $wpdb->prepare( 'SELECT * FROM ' . TwellerFlow2_Trees::counts_table() . ' WHERE day >= %s', $from->format( 'Y-m-d' ) ) ) as $r ) {
            if ( isset( $out[ $r->day ], $as[ $r->what ] ) ) $out[ $r->day ][ $as[ $r->what ] ] += (int) $r->n;
        }
        return $out;
    }

    public static function item_name( $key ) {
        $names = array( 'teddy' => 'Teddy bear', 'blackcake' => 'Black cake', 'pastelle' => 'Pastelles', 'frame' => 'Family photo', 'plane' => 'Trip', 'star' => 'Lucky star', 'heart' => 'All my love', 'book' => 'Good book', 'mug' => 'Cocoa', 'car' => 'Toy car', 'custom' => 'Their own idea' );
        return $names[ $key ] ?? ucfirst( $key );
    }

    /** What people put in the box, most popular first. */
    public static function items() {
        global $wpdb;
        $out = array();
        foreach ( (array) $wpdb->get_results( 'SELECT item, COUNT(*) n FROM ' . TwellerFlow2_Trees::gifts_table() . ' GROUP BY item ORDER BY n DESC, item LIMIT 8' ) as $r ) $out[] = array( 'name' => self::item_name( $r->item ), 'n' => (int) $r->n );
        return $out;
    }

    /** Newest gifts: who to whom. Never what was written. */
    public static function gifts( $limit = 100 ) {
        global $wpdb;
        return (array) $wpdb->get_results( $wpdb->prepare( 'SELECT g.from_name, g.email, g.created_at, g.opened_at, t.name tree_name, t.slug, CASE WHEN g.open_at < 0 THEN t.open_at ELSE g.open_at END opens, g.told_at, g.thanked_at, t.email tree_email'
            . ' FROM ' . TwellerFlow2_Trees::gifts_table() . ' g JOIN ' . TwellerFlow2_Trees::trees_table() . ' t ON t.id = g.tree_id ORDER BY g.id DESC LIMIT %d', $limit ) );
    }

    public static function for_app() {
        $people = self::people();
        $days   = array();
        foreach ( self::days() as $d => $n ) $days[] = array( 'day' => $d ) + $n;
        return array( 'totals' => self::totals( $people ), 'days' => $days, 'items' => self::items(), 'people' => array_map( function ( $p ) {
            $p['to']    = array_slice( $p['to'], 0, 20 );
            $p['first'] = wp_date( 'Y-m-d H:i:s', $p['first'] );
            $p['last']  = wp_date( 'Y-m-d H:i:s', $p['last'] );
            return $p;
        }, array_slice( $people, 0, 300 ) ) );
    }

    public static function csv() {
        if ( ! current_user_can( 'manage_options' ) ) wp_die( 'Not allowed.' );
        check_admin_referer( 'tweller_flow_2_trees_csv' );
        nocache_headers();
        header( 'Content-Type: text/csv; charset=utf-8' );
        header( 'Content-Disposition: attachment; filename="send-a-gift-people-' . wp_date( 'Y-m-d' ) . '.csv"' );
        $f    = fopen( 'php://output', 'w' );
        // A name starting with = or + would run as a formula in Excel.
        $safe = function ( $v ) { return is_string( $v ) && preg_match( '/^[=+\-@\t\r]/', $v ) ? "'" . $v : $v; };
        fwrite( $f, "\xEF\xBB\xBF" );
        fputcsv( $f, array( 'Name', 'Email', 'Trees made', 'Gifts sent', 'Sent to', 'Wrapped by hand', 'Gifts received', 'Gifts opened', 'First seen', 'Last active' ), ',', '"', '\\' );
        foreach ( self::people() as $p ) {
            fputcsv( $f, array_map( $safe, array( $p['name'], $p['email'], $p['trees'], $p['sent'], implode( ', ', $p['to'] ), $p['by_hand'], $p['got'], $p['opened'], wp_date( 'Y-m-d H:i', $p['first'] ), wp_date( 'Y-m-d H:i', $p['last'] ) ) ), ',', '"', '\\' );
        }
        fclose( $f );
        exit;
    }
}
