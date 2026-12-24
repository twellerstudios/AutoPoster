<?php
// 20 photos with a mini session, 30 with a full one, for clients who chose already too.
//   WP_LOAD=/path/to/wp-load.php php tests/photo-limits-test.php
require getenv( 'WP_LOAD' );
$fails = 0;
function ok( $c, $m ) { global $fails, $wpdb; echo ( $c ? 'PASS ' : 'FAIL ' ) . "$m\n"; if ( ! $c ) $fails++; }
global $wpdb;
$S = 'TwellerFlow2_Studio'; $D = 'TwellerFlow2_Database'; $C = 'TwellerFlow2_Culling';
$kept = array(); foreach ( array( 'packages', 'photo_limits_rev', 'photo_limits_log' ) as $k ) $kept[ $k ] = get_option( "tweller_flow_2_$k", null );

$pk = (array) $kept['packages'];
$pk['mini']      = array_merge( $pk['mini'], array( 'images' => 10, 'features' => array( 'Up to 30 minutes', '10 fully edited images', 'All digital copies included' ) ) );
$pk['full']      = array_merge( $pk['full'], array( 'images' => 30 ) );
$pk['xmas_mini'] = array( 'name' => 'Christmas Mini', 'images' => 5, 'price' => 550, 'features' => array( '5 edited images', '5 minutes extra' ) );
$pk['xmas_full'] = array( 'name' => 'Christmas Full', 'images' => 10, 'price' => 750, 'features' => array( '10 edited images' ) );
$others = array( 'extended' => $pk['extended'], 'event_2hr' => $pk['event_2hr'] );
update_option( 'tweller_flow_2_packages', $pk );

$ids = array();
function shoot( $pkg, $photos, $picks, $stage = 'culled' ) {
    global $wpdb, $ids;
    $id = TwellerFlow2_Session::create( array( 'client_name' => 'Limit Test', 'client_email' => '', 'package_type' => $pkg, 'session_date' => date( 'Y-m-d' ), 'session_time' => '10:00', 'skip_notifications' => true ) );
    $ids[] = $id; $s = TwellerFlow2_Session::get( $id );
    TwellerFlow2_Culling::enable_culling( $id );
    update_option( "tweller_culling_ready_$id", current_time( 'mysql' ) );
    $p = array();
    for ( $i = 1; $i <= $photos; $i++ ) { $wpdb->insert( $wpdb->prefix . TwellerFlow2_Culling::TABLE_PROOFS, array( 'session_id' => $id, 'session_code' => $s->tracking_code, 'filename' => "L$i.jpg", 'original_filename' => "L$i.jpg" ) ); $p[] = $wpdb->insert_id; }
    if ( $picks ) {
        $r = new WP_REST_Request( 'POST' ); $r->set_param( 'code', $s->tracking_code ); $r->set_param( 'proof_ids', array_slice( $p, 0, $picks ) );
        TwellerFlow2_Culling::rest_admin_select( $r );
    }
    $wpdb->update( $wpdb->prefix . 'tweller_sessions', array( 'current_stage' => $stage ), array( 'id' => $id ) );
    return array( TwellerFlow2_Session::get( $id ), $p );
}
list( $a, $ap ) = shoot( 'mini', 40, 10 );
list( $b )  = shoot( 'mini', 40, 13 );                       // three extras, not paid
list( $c )  = shoot( 'mini', 40, 12, 'delivered' );          // finished
list( $d )  = shoot( 'xmas_full', 15, 10 );                  // fewer photos than the new number
list( $e )  = shoot( 'mini', 40, 0, 'culling' ); $S::set_included( $e, 15 );
list( $f )  = shoot( 'mini', 40, 0, 'culling' ); $S::set_included( $f, 25 );
list( $g )  = shoot( 'mini', 40, 0, 'culling' ); $S::set_included( $g, 6 );
ok( $S::extras_state( $b->id )['due'] == 150, 'three extras are owed before' );

delete_option( 'tweller_flow_2_photo_limits_rev' );
$D::apply_photo_limits();
$now = get_option( 'tweller_flow_2_packages' );
ok( array( $now['mini']['images'], $now['xmas_mini']['images'], $now['full']['images'], $now['xmas_full']['images'] ) === array( 20, 20, 30, 30 ), 'minis 20, full sessions 30' );
ok( $now['mini']['features'][1] === '20 fully edited images' && $now['xmas_mini']['features'] === array( '20 edited images', '5 minutes extra' ), 'the package text says the same number' );
ok( $now['extended'] == $others['extended'] && $now['event_2hr'] == $others['event_2hr'], 'other packages are untouched' );
ok( $S::free_room( $a ) === 10 && $S::choice_line( $a ) === '10 of 20 photos chosen', 'chose 10 before: 10 more to choose' );
ok( $S::extras_state( $b->id )['due'] == 0 && $S::free_room( $b ) === 7, 'unpaid extras are now in the package: ' . $S::choice_line( $b ) );
ok( $S::included_info( $c )['included'] === 10 && $S::free_room( $c ) === 0, 'a delivered shoot keeps its number' );
ok( $S::extras_state( $c->id )['due'] == 100, 'and what it owes' );
ok( $S::free_room( $d ) === 5, 'never more than there are photos' );
ok( array( $S::included_info( $e )['included'], $S::included_info( $f )['included'], $S::included_info( $g )['included'] ) === array( 20, 25, 6 ), 'own numbers: 15 becomes 20, 25 stays, a lower one stays' );

$r = new WP_REST_Request( 'POST' ); $r->set_param( 'code', $a->tracking_code ); $r->set_param( 'proof_ids', array_slice( $ap, 10, 10 ) );
$x = $C::rest_addon( $r ); $x = is_wp_error( $x ) ? array( 'extra_cost' => $x->get_error_message(), 'selected' => 0 ) : $x->get_data();
ok( $x['selected'] === 20 && $x['extra_cost'] == 0 && $S::free_room( $a ) === 0, 'they add 10 more for free' );
$r->set_param( 'proof_ids', array( $ap[25] ) );
ok( $C::rest_addon( $r )->get_data()['extra_cost'] == 50, 'the 21st is an extra' );

$now['mini']['images'] = 12; update_option( 'tweller_flow_2_packages', $now ); $D::apply_photo_limits();
ok( get_option( 'tweller_flow_2_packages' )['mini']['images'] === 12, 'a later change in Offerings is kept' );

foreach ( $ids as $id ) { TwellerFlow2_Session::delete( $id ); $wpdb->delete( $wpdb->prefix . $C::TABLE_PROOFS, array( 'session_id' => $id ) ); $wpdb->delete( $wpdb->prefix . $C::TABLE_SELECTIONS, array( 'session_id' => $id ) ); foreach ( array( 'included', 'submitted', 'upsell', 'ready', 'enabled' ) as $k ) delete_option( "tweller_culling_{$k}_$id" ); }
foreach ( $kept as $k => $v ) $v === null ? delete_option( "tweller_flow_2_$k" ) : update_option( "tweller_flow_2_$k", $v );
echo $fails ? "$fails FAILED\n" : "ALL PASS\n"; exit( $fails ? 1 : 0 );
