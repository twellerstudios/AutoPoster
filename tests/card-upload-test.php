<?php
/**
 * Upload from Card, and the client's picks for Lightroom.
 *   WP_LOAD=/path/to/wp-load.php php tests/card-upload-test.php   (a test site: it makes and removes its own shoot)
 */
error_reporting( E_ALL & ~E_DEPRECATED & ~E_NOTICE );
$_SERVER['HTTP_HOST'] = $_SERVER['HTTP_HOST'] ?? 'localhost';
require getenv( 'WP_LOAD' );
global $wpdb;
$fails = 0;
function ok( $c, $m, $x = null ) { global $fails; if ( ! $c ) $fails++; echo ( $c ? 'PASS ' : 'FAIL ' ) . $m . ( $c || $x === null ? '' : ' -> ' . wp_json_encode( $x ) ) . "\n"; }
function rest( $m, $path, $args = array() ) { $r = new WP_REST_Request( $m, '/tweller-flow-2/v1' . $path ); foreach ( $args as $k => $v ) $r->set_param( $k, $v ); return rest_do_request( $r ); }
$C = 'TwellerFlow2_Card_Upload';

ok( $C::clean_key( '2026-12-24T10:00:00|DSC00012.JPG|8123456' ) !== '', 'a card key is accepted' );
foreach ( array( '', 'x', '2026-12-24T10:00:00|../a.jpg|1', '2026-12-24T10:00:00|<b>|1', '2026-12-24T10:00:00|a.jpg' ) as $bad ) ok( $C::clean_key( $bad ) === '', 'not a key: "' . $bad . '"' );

$id = TwellerFlow2_Session::create( array( 'client_name' => 'Card Test', 'client_email' => 'c@example.test', 'package_type' => 'mini', 'session_date' => '2026-12-20', 'session_time' => '14:30' ) );
$id = is_object( $id ) ? $id->id : ( is_array( $id ) ? ( $id['id'] ?? $id['session_id'] ) : $id );
$s  = TwellerFlow2_Session::get( $id );
TwellerFlow2_Studio::ensure_columns();
$P  = $wpdb->prefix . TwellerFlow2_Culling::TABLE_PROOFS;
$add = function ( $name, $order, $key = '' ) use ( $wpdb, $P, $s ) {
    $wpdb->insert( $P, array( 'session_id' => $s->id, 'session_code' => $s->tracking_code, 'filename' => $name, 'original_filename' => preg_replace( '/-\d+(?=\.)/', '', $name ), 'sort_order' => $order, 'source_key' => $key ) );
    return (int) $wpdb->insert_id;
};
$app = $add( 'APP1.jpg', 0 );
$b   = $add( 'DSC00002.JPG', 1, '2026-12-20T14:31:00|DSC00002.JPG|20' );
$c   = $add( 'DSC00002-1.JPG', 2, '2026-12-20T14:45:00|DSC00002.JPG|21' ); // a second camera
$a   = $add( 'DSC00001.JPG', 3, '2026-12-20T14:30:30|DSC00001.JPG|19' );
ok( $C::arrange( $s->id ) > 0 && array_map( function ( $p ) { return (int) $p->id; }, TwellerFlow2_Culling::get_proofs( $s->id ) ) === array( $app, $a, $b, $c ), 'photos go back in the order they were taken; others keep their place' );
ok( $C::arrange( $s->id ) === 0, 'nothing to do the second time' );
ok( (int) $C::find( $s->id, '2026-12-20T14:45:00|DSC00002.JPG|21' )->id === $c && ! $C::find( $s->id, '2026-12-20T14:45:00|DSC00002.JPG|22' ), 'a photo already sent is known' );

foreach ( array( '/card/sessions', '/card/' . $s->tracking_code, '/studio/picks' ) as $path ) ok( rest( 'GET', $path )->get_status() >= 401, 'closed to visitors: ' . $path );
wp_set_current_user( 1 );
$list = rest( 'GET', '/card/sessions' )->get_data()['sessions'];
$mine = array_values( array_filter( $list, function ( $x ) use ( $s ) { return $x['code'] === $s->tracking_code; } ) );
ok( $mine && $mine[0]['time'] === '14:30' && $mine[0]['date'] === '2026-12-20', 'the bookings carry their time', $mine );
TwellerFlow2_Culling::enable_culling( $s->id );
$d = rest( 'GET', '/card/' . $s->tracking_code )->get_data();
ok( count( $d['keys'] ) === 3 && $d['names'] === array( 'APP1.JPG' ) && ! $d['emailed'] && ! $d['submitted'] && $d['has_email'], 'what the client already has', $d );

$T = $wpdb->prefix . TwellerFlow2_Culling::TABLE_SELECTIONS;
foreach ( array( array( $c, 'DSC00002.JPG', 1 ), array( $app, 'APP1.jpg', 2 ) ) as $x ) $wpdb->insert( $T, array( 'session_id' => $s->id, 'proof_id' => $x[0], 'filename' => $x[1], 'star_rating' => $x[2] ) );
$picks = function () use ( $s ) {
    $r = new WP_REST_Request( 'GET', '/tweller-flow-2/v1/studio/picks' );
    foreach ( TwellerFlow2_Studio::rest_picks( $r )->get_data()['sessions'] as $x ) if ( $x['code'] === $s->tracking_code ) return $x;
    return null;
};
ok( $picks() === null, 'nothing for Lightroom before the client sends their choices' );
update_option( 'tweller_culling_submitted_' . $s->id, current_time( 'mysql' ) );
$x = $picks();
ok( $x && $x['client_name'] === 'Card Test' && count( $x['picks'] ) === 2, 'then the client is there', $x );
ok( $x && $x['picks'][0]['frame'] === 'DSC00002' && $x['picks'][0]['taken'] === '2026-12-20T14:45:00' && ! $x['picks'][0]['extra'], 'with the time each photo was taken', $x );
ok( $x && $x['picks'][1]['taken'] === '' && $x['picks'][1]['frame'] === 'APP1', 'or none, when it came another way', $x );
// How many photos they can choose
$St   = 'TwellerFlow2_Studio';
$base = $St::included_info( $s )['package'];
$put  = function ( $n, $path = '/card/' ) use ( $s ) { return rest( 'POST', $path . $s->tracking_code . '/included', array( 'included' => $n ) ); };
foreach ( range( 1, $base + 2 ) as $i ) $wpdb->insert( $T, array( 'session_id' => $s->id, 'proof_id' => 90000 + $i, 'filename' => "X$i.jpg", 'star_rating' => 1 ) );
$St::record_extras( $s, $St::quote( $s, $base + 4, false, 99 ), $base + 4 );
ok( $St::extras_state( $s->id )['due'] == 200, 'four over the package: TT$200' );
$d = $put( $base + 3 )->get_data();
ok( $d['photos']['included'] === $base + 3 && $d['photos']['changed'] && $St::pricing( $s )['included'] === $base + 3, 'this session can choose more', $d );
ok( $d['extras']['due'] == 50 && $d['extras']['extra_count'] === 1, 'and choices already sent are priced again', $d );
$two = array_filter( TwellerFlow2_Culling::get_selections( $s->id ), function ( $x ) { return (int) $x->star_rating === 2; } );
ok( count( $two ) === 1, 'only one is an extra now' );
$St::mark_extras_paid( $s, 50, 'cash' );
$d = $put( $base + 10 )->get_data();
ok( $d['extras']['due'] == 0 && $d['extras']['paid_amount'] == 50, 'money received is kept', $d );
foreach ( array( 'abc', '-3', '1000', '2.5' ) as $bad ) ok( $put( $bad )->get_status() === 400, 'refused: ' . $bad );
$d = $put( '' )->get_data();
ok( $d['photos']['included'] === $base && ! $d['photos']['changed'] && $d['extras']['amount'] == 200, 'and back to the package', $d );
wp_set_current_user( 0 );
ok( $put( 50 )->get_status() >= 401 && $put( 50, '/automation/session/' )->get_status() >= 401 && $St::included_info( $s )['included'] === $base, 'closed to visitors' );

update_option( 'tweller_culling_submitted_' . $s->id, '2020-01-01 10:00:00' );
ok( $picks() === null, 'old shoots are left out' );

TwellerFlow2_Session::delete( $s->id );
delete_option( 'tweller_culling_submitted_' . $s->id );
echo $fails ? "$fails FAILED\n" : "ALL PASS\n";
exit( $fails ? 1 : 0 );
