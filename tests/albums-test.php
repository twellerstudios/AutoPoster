<?php
/**
 * Album order, stage and session types for the app, on a throwaway WordPress.
 * The site must be running, as photos are uploaded to it.
 *   WP_LOAD=/path/wp-load.php PHOTOS=/dir/of/jpgs php tests/albums-test.php
 */
error_reporting( E_ALL & ~E_DEPRECATED );
$load = getenv( 'WP_LOAD' ) or exit( "Set WP_LOAD to a throwaway site's wp-load.php\n" );
$_SERVER['HTTP_HOST'] = 'localhost';
require $load;
$fail = 0;
function ok( $c, $m, $x = null ) { global $fail; echo ( $c ? 'PASS ' : 'FAIL ' ) . $m . ( $c || $x === null ? '' : ' -> ' . json_encode( $x ) ) . "\n"; if ( ! $c ) $fail++; }
function call( $method, $path, $p = array() ) {
    $r = new WP_REST_Request( $method, '/tweller-flow-2/v1' . $path );
    $r->set_header( 'X-Tweller-Key', 'k' );
    foreach ( $p as $k => $v ) $r->set_param( $k, $v );
    return json_decode( json_encode( rest_do_request( $r )->get_data() ), true );
}
global $wpdb; $T = $wpdb->prefix;
$ps = TwellerFlow2_Photo_Automation::get_settings(); $ps['api_key'] = 'k';
foreach ( array( 'tweller_flow_2_automation', 'tweller_flow_2_photo_automation' ) as $k ) update_option( $k, $ps );
foreach ( (array) $wpdb->get_col( "SELECT id FROM {$T}tweller_sessions" ) as $id ) {
    TwellerFlow2_Gallery::delete_photo_files( TwellerFlow2_Session::get( $id )->tracking_code, TwellerFlow2_Gallery::get_photos( $id ) );
    TwellerFlow2_Session::delete( $id );
}
$wpdb->query( "DELETE FROM {$T}tweller_gallery_photos" );
update_option( 'tweller_flow_2_session_types', array(
    'christmas' => array( 'name' => 'Christmas Photos', 'allowed_packages' => array( 'xmas_mini' ) ),
    'birthday'  => array( 'name' => 'Birthday', 'allowed_packages' => array( 'mini' ) ),
    'event'     => array( 'name' => 'Event', 'allowed_packages' => array( 'mini', 'event3' ) ),
) );
$jpgs = glob( ( getenv( 'PHOTOS' ) ?: '/nonexistent' ) . '/*.jpg' ); $pi = 0;
$i = imagecreatetruecolor( 300, 400 ); $plain = tempnam( sys_get_temp_dir(), 'al' ) . '.jpg'; imagejpeg( $i, $plain );
function add( $name, $type, $pkg, $shot, $stage, $sent, $up, $n = 4 ) {
    global $wpdb, $T, $jpgs, $pi, $plain;
    $r = TwellerFlow2_Session::create( array( 'client_name' => $name, 'client_email' => sanitize_title( $name ) . '@example.test', 'package_type' => $pkg, 'session_type' => $type, 'session_date' => $shot ) );
    $s = TwellerFlow2_Session::get( is_array( $r ) ? $r['id'] : $r );
    for ( $k = 0; $k < $n; $k++ ) {
        $c = curl_init( home_url( '/?rest_route=/tweller-flow-2/v1/photo-upload' ) );
        curl_setopt_array( $c, array( CURLOPT_RETURNTRANSFER => 1, CURLOPT_PROXY => '', CURLOPT_HTTPHEADER => array( 'X-Tweller-Key: k' ), CURLOPT_POSTFIELDS => array(
            'session_code' => $s->tracking_code, 'photo' => new CURLFile( $jpgs ? $jpgs[ $pi++ % count( $jpgs ) ] : $plain, 'image/jpeg', "P$k.jpg" ) ) ) );
        curl_exec( $c );
    }
    $wpdb->update( "{$T}tweller_sessions", array( 'current_stage' => $stage ), array( 'id' => $s->id ) );
    $wpdb->query( $wpdb->prepare( "UPDATE {$T}tweller_gallery_photos SET uploaded_at = %s WHERE session_id = %d", $up, $s->id ) );
    if ( $sent ) foreach ( (array) $sent as $at ) $wpdb->insert( "{$T}tweller_stage_history", array( 'session_id' => $s->id, 'stage' => 'delivered', 'stage_index' => 11, 'timestamp' => $at, 'notes' => '' ) );
    return TwellerFlow2_Session::get( $s->id );
}
// shot order is deliberately different from delivery order
$a = add( 'Avery Joseph', 'christmas', 'xmas_mini', '2026-12-18', 'delivered', '2026-12-19 10:00:00', '2026-12-18 10:00:00' );
$b = add( 'Blake Thomas', 'birthday', 'mini', '2026-11-02', 'delivered', array( '2026-12-21 09:00:00', '2026-12-22 23:00:00' ), '2026-12-20 10:00:00' );
$c = add( 'Casey Ali', 'event', 'event3', '2026-12-10', 'uploaded', null, '2026-12-22 08:00:00' );
$d = add( 'Drew Mohammed', '', 'xmas_mini', '2026-12-05', 'delivered', '2026-12-10 10:00:00', '2026-12-09 10:00:00' );
$e = add( 'Emery Charles', '', 'mini', '2026-12-12', 'uploading', null, '2026-12-20 12:00:00' );
$f = add( 'Finley Singh', 'christmas', 'xmas_mini', '2026-12-28', 'booked', null, '2026-12-01 00:00:00', 0 );

$al = call( 'GET', '/automation/albums' )['albums'];
ok( array_column( $al, 'client_name' ) === array( 'Casey Ali', 'Blake Thomas', 'Emery Charles', 'Avery Joseph', 'Drew Mohammed' ), 'newest delivered or uploaded first, whatever the shoot date', array_column( $al, 'client_name' ) );
ok( $al[1]['album_date'] === '2026-12-21 09:00:00', 'a later note on a delivered shoot does not move it up', $al[1]['album_date'] );
ok( array_column( $al, 'current_stage' ) === array( 'uploaded', 'delivered', 'uploading', 'delivered', 'delivered' ), 'each album says its stage' );
ok( $al[4]['shoot']['type'] === 'Christmas Photos', 'type worked out from a package only one type uses', $al[4]['shoot'] );
ok( $al[2]['shoot']['type'] === '', 'not guessed when the package fits several types' );
$wpdb->query( "UPDATE {$T}tweller_gallery_photos SET category = 'originals', uploaded_at = '2026-12-23 10:00:00' WHERE session_id = $c->id LIMIT 1" );
ok( call( 'GET', '/automation/albums' )['albums'][0]['album_date'] === '2026-12-22 08:00:00', 'originals added later do not count as a new upload' );
$r = call( 'POST', "/automation/session/$e->tracking_code/update", array( 'session_type' => 'nope' ) ); ok( ( $r['code'] ?? '' ) === 'bad_type', 'unknown type refused', $r );
call( 'POST', "/automation/session/$e->tracking_code/update", array( 'session_type' => 'event' ) );
ok( call( 'GET', "/automation/session/$e->tracking_code" )['shoot']['type'] === 'Event', 'type can be set from the app' );
$r = call( 'POST', '/automation/create-session', array( 'client_name' => 'Gray Baptiste', 'session_date' => '2026-12-30', 'package_type' => 'mini', 'session_type' => 'birthday' ) );
ok( TwellerFlow2_Session::get_by_code( $r['tracking_code'] )->session_type === 'birthday', 'new booking keeps its type', $r );
$ov = call( 'GET', '/automation/overview' );
ok( count( $ov['session_types'] ) === 3, 'app gets the list of types' );
$g = array_values( array_filter( $ov['social_ready'], fn( $x ) => $x['client_name'] === 'Avery Joseph' ) )[0];
ok( count( $g['photos'] ) === 4, 'ready to post sends photos', $g );
update_option( 'tweller_social_posted_' . $a->id, array( $g['photos'][0]['id'] => time() ) );
if ( count( TwellerFlow2_Social_Posting::posted( $a->id ) ) ) ok( count( TwellerFlow2_Photo_Automation::postable_pictures( $a, array( $g['photos'][0]['id'] ) ) ) === 3, 'photos already posted are left out' );
TwellerFlow2_Session::update( $e->id, array( 'session_type' => '' ) );
echo $fail ? "\n$fail FAILED\n" : "\nALL PASS\n"; exit( $fail ? 1 : 0 );
