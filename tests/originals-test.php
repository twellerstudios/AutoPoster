<?php
/**
 * White background originals, end to end over HTTP on a real WordPress.
 * Use a throwaway site only: it creates sessions and changes settings.
 *   WP_LOAD=/path/wp-load.php php tests/originals-test.php
 */
error_reporting( E_ALL & ~E_DEPRECATED );
$load = getenv( 'WP_LOAD' ) or exit( "Set WP_LOAD to a throwaway site's wp-load.php\n" );
$_SERVER['HTTP_HOST'] = 'localhost';
require $load;
$fail = 0;
function ok( $c, $m, $x = null ) { global $fail; echo ( $c ? 'PASS ' : 'FAIL ' ) . $m . ( $c || $x === null ? '' : ' -> ' . json_encode( $x ) ) . "\n"; if ( ! $c ) $fail++; }
function http( $method, $path, $body = null, $key = true ) {
    $c = curl_init( home_url( '/?rest_route=/tweller-flow-2/v1' ) . str_replace( '?', '&', $path ) );
    $o = array( CURLOPT_RETURNTRANSFER => 1, CURLOPT_CUSTOMREQUEST => $method, CURLOPT_PROXY => '', CURLOPT_HTTPHEADER => $key ? array( 'X-Tweller-Key: k' ) : array() );
    if ( $body !== null ) $o[ CURLOPT_POSTFIELDS ] = $body;
    curl_setopt_array( $c, $o );
    $r = curl_exec( $c );
    $GLOBALS['http_code'] = curl_getinfo( $c, CURLINFO_HTTP_CODE );
    return json_decode( $r, true ) ?? $r;
}
function jpg( $w, $h, $shade = 255 ) { $i = imagecreatetruecolor( $w, $h ); imagefill( $i, 0, 0, imagecolorallocate( $i, $shade, $shade, $shade ) ); $f = tempnam( sys_get_temp_dir(), 'wb' ) . '.jpg'; imagejpeg( $i, $f, 92 ); return $f; }
function send( $path, $file, $name, $f = array() ) { return http( 'POST', $path, $f + array( 'photo' => new CURLFile( $file, 'image/jpeg', $name ) ) ); }
function fresh( $n, $stage = 'delivered' ) {
    global $big; static $i = 0; $i++;
    $r = TwellerFlow2_Session::create( array( 'client_name' => "Client $i " . wp_generate_password( 6, false ), 'client_email' => "c$i@example.test", 'package_type' => 'mini', 'session_date' => '2026-12-1' . $i ) );
    $s = TwellerFlow2_Session::get( is_array( $r ) ? $r['id'] : $r );
    $GLOBALS['wpdb']->update( $GLOBALS['wpdb']->prefix . 'tweller_sessions', array( 'current_stage' => $stage ), array( 'id' => $s->id ) );
    for ( $k = 1; $k <= $n; $k++ ) send( "/originals/$s->tracking_code/preview", $big, "DSC_$k.jpg", array( 'original_filename' => "DSC_$k.NEF", 'source_id' => "U$i-$k" ) );
    return TwellerFlow2_Session::get( $s->id );
}
function ids( $s ) { return array_column( http( 'GET', "/originals/$s->tracking_code", null, false )['photos'], 'id' ); }
function buy( $s, $ids, $all = false ) { return http( 'POST', "/originals/$s->tracking_code/order", http_build_query( array( 'ids' => implode( ',', $ids ), 'all' => $all ? 1 : '' ) ), false ); }
function pay( $r, $s ) { return http( 'POST', "/originals/$s->tracking_code/order-status", array( 'ref' => $r['order']['ref'], 'action' => 'paid' ) ); }

$ps = TwellerFlow2_Photo_Automation::get_settings(); $ps['api_key'] = 'k';
foreach ( array( 'tweller_flow_2_automation', 'tweller_flow_2_photo_automation' ) as $k ) update_option( $k, $ps );
delete_option( TwellerFlow2_Originals::OPTION );
$big = jpg( 2400, 3000 );

foreach ( array( 1 => 50, 3 => 150, 4 => 200, 5 => 200, 6 => 250, 9 => 400, 10 => 400, 12 => 500, 13 => 500, 80 => 500 ) as $n => $want ) ok( TwellerFlow2_Originals::price_for( $n ) == $want, "$n photos cost $want", TwellerFlow2_Originals::price_for( $n ) );

$s = fresh( 14 ); $c = $s->tracking_code;
$offer = http( 'GET', "/originals/$c", null, false );
ok( count( $offer['photos'] ?? array() ) === 14, 'client sees every preview', $offer );
ok( ! str_contains( json_encode( $offer ), 'DSC_' ), 'client is not told the original filenames' );
$p = TwellerFlow2_Originals::state( $s->id )['previews']; $p1 = reset( $p );
$path = wp_upload_dir()['basedir'] . "/tweller-originals/$s->id/$p1->file"; $im = imagecreatefromjpeg( $path );
ok( max( imagesx( $im ), imagesy( $im ) ) === 1200, 'preview is low res', array( imagesx( $im ), imagesy( $im ) ) );
$dark = function ( $y0, $y1 ) use ( $im ) { $m = 255; for ( $y = $y0; $y < $y1; $y += 2 ) for ( $x = 0; $x < imagesx( $im ); $x += 2 ) $m = min( $m, imagecolorat( $im, $x, $y ) & 255 ); return $m; };
ok( $dark( 980, 1200 ) < 130, 'watermark shows on white, at the bottom', $dark( 980, 1200 ) );
ok( $dark( 0, 980 ) > 245, 'rest of the photo is clear' );
http( 'POST', "/originals/$c/preview", array(), false ); ok( $http_code === 401 || $http_code === 403, 'uploading needs the key', $http_code );
http( 'GET', '/originals-purchases', null, false ); ok( $http_code === 401 || $http_code === 403, 'purchases need the key', $http_code );

$r = send( "/originals/$c/preview", $big, 'DSC_1.jpg', array( 'original_filename' => 'DSC_1.NEF', 'source_id' => 'U1-1' ) );
ok( ! empty( $r['replaced'] ) && count( ids( $s ) ) === 14, 'sending a photo again replaces it' , $r );
$r = send( "/originals/$c/preview", $big, 'DSC_1.jpg', array( 'original_filename' => 'DSC_1.NEF', 'source_id' => 'CAM2' ) );
ok( empty( $r['replaced'] ) && count( ids( $s ) ) === 15, 'same filename from a second camera is its own photo' );
http( 'POST', "/originals/$c/remove", array( 'ids' => $r['id'] ) );

$id = ids( $s ); $o = buy( $s, array( $id[0], $id[1], $id[2], $id[2], 999999 ) );
ok( $o['order']['amount'] == 150 && $o['order']['count'] === 3, '3 singles = 150; repeats and foreign ids ignored', $o );
$r = send( '/photo-upload', $big, 'DSC_1.jpg', array( 'session_code' => $c, 'category' => 'originals', 'source_id' => 'U1-1' ) );
ok( ( $r['code'] ?? '' ) === 'not_bought', 'unpaid photo cannot be delivered', $r );
$o2 = buy( $s, array_slice( $id, 0, 2 ) );
ok( is_wp_error( TwellerFlow2_Originals::wipay_details( $o['order']['ref'] ) ) && TwellerFlow2_Originals::wipay_details( $o2['order']['ref'] )['amount'] == 100, 'choosing again replaces the unpaid order' );
do_action( 'tweller_wipay_paid', 'originals', $o2['order']['ref'], array( 'transaction_id' => 'T1', 'total' => '103.5' ) );
do_action( 'tweller_wipay_paid', 'originals', $o2['order']['ref'], array( 'transaction_id' => 'T1' ) );
$sum = TwellerFlow2_Originals::summary( $s );
ok( $sum['bought'] === 2 && $sum['paid'] == 100 && $sum['waiting'] === 2, 'card payment counted once', $sum );
$o = buy( $s, array_slice( $id, 0, 5 ) );
ok( $o['order']['amount'] == 100 && $o['order']['count'] === 3, 'topping 2 up to 5 costs the rest of the set', $o );
$f = jpg( 300, 400 );
$r = http( 'POST', "/originals/$c/receipt", array( 'ref' => $o['order']['ref'], 'receipt' => new CURLFile( __FILE__, 'image/jpeg', 'x.php' ) ), false );
ok( ( $r['code'] ?? '' ) === 'upload', 'receipt must be an image or PDF', $r );
$r = http( 'POST', "/originals/$c/receipt", array( 'ref' => $o['order']['ref'], 'receipt' => new CURLFile( $f, 'image/jpeg', 'r.jpg' ) ), false );
ok( ( $r['order']['status'] ?? '' ) === 'verifying', 'receipt goes to be checked', $r );
$r = buy( $s, $id ); ok( ( $r['code'] ?? '' ) === 'checking', 'no second order while one is being checked', $r );
ok( array_filter( http( 'GET', '/automation/overview' )['originals'], fn( $x ) => $x['tracking_code'] === $c && $x['verifying'] === 1 ), 'shows on the app Home' );
$r = pay( $o, $s ); ok( $r['summary']['bought'] === 5, 'approving it gives the photos', $r );
$r = pay( $o, $s ); ok( ( $r['code'] ?? '' ) === 'closed', 'cannot approve twice', $r );
$o = buy( $s, array(), true ); ok( $o['order']['amount'] == 300 && $o['order']['count'] === 9 && $o['order']['all'], 'upgrade to everything: 500 less the 200 paid', $o );

$stage = TwellerFlow2_Session::get( $s->id )->current_stage;
send( '/photo-upload', $big, 'DSC_1.jpg', array( 'session_code' => $c ) );
$pl = http( 'GET', '/originals-purchases' );
$mine = array_values( array_filter( $pl['sessions'], fn( $x ) => $x['code'] === $c ) )[0];
ok( $mine['waiting'] === 5 && $mine['photos'][0]['source_id'] === 'U1-1', 'Lightroom gets the 5 bought photos', $mine );
$r = send( '/photo-upload', $big, 'DSC_1-Edit.jpg', array( 'session_code' => $c, 'category' => 'originals', 'source_name' => 'DSC_1-Edit.tif', 'source_id' => 'NEW' ) );
ok( ! empty( $r['ok'] ), 'a Photoshop edit still matches its photo', $r );
$r = send( '/photo-upload', $big, 'DSC_1-Edit.jpg', array( 'session_code' => $c, 'category' => 'originals', 'source_name' => 'DSC_1-Edit.tif' ) );
$g = http( 'GET', "/gallery/$c", null, false );
ok( count( $g['photos'] ) === 2 && $g['photos'][0]['category'] === '' && $g['photos'][1]['category'] === 'originals', 'album has one edited photo, then one original (re-sent, not doubled)', $g['photos'] );
$r = send( '/photo-upload', $big, 'DSC_10.jpg', array( 'session_code' => $c, 'category' => 'originals' ) );
ok( ( $r['code'] ?? '' ) === 'not_bought', 'DSC_10 is not mistaken for DSC_1', $r );
ok( http( 'GET', "/gallery/$c/filenames" )['filenames'] === array( 'DSC_1.jpg' ), 'album duplicate check ignores originals' );
foreach ( array( 2, 3, 4, 5, 11, 12, 13, 14 ) as $k ) send( '/photo-upload', $big, "DSC_$k.jpg", array( 'session_code' => $c, 'category' => 'originals', 'source_id' => "U1-$k" ) );
$sum = TwellerFlow2_Originals::summary( $s );
ok( $sum['waiting'] === 0 && ! array_filter( http( 'GET', '/originals-purchases' )['sessions'], fn( $x ) => $x['code'] === $c ), 'finished clients leave the Lightroom list', $sum );
ok( TwellerFlow2_Session::get( $s->id )->current_stage === $stage, 'delivery leaves the booking stage alone' );
$r = http( 'POST', "/originals/$c/remove", array( 'ids' => 'all' ) ); ok( $r['kept'] === 14, 'photos bought or being paid for cannot be removed', $r );
$zip = http( 'GET', "/gallery/$c/download-all", null, false ); ok( is_string( $zip ) && str_contains( $zip, 'Originals/DSC_2.jpg' ), 'Download All puts originals in their own folder' );
pay( $o, $s ); send( "/originals/$c/preview", $big, 'late.jpg', array( 'original_filename' => 'late.NEF', 'source_id' => 'L' ) );
ok( TwellerFlow2_Originals::summary( $s )['bought'] === 15, 'full set covers photos added later' );

$s2 = fresh( 13 ); $o = buy( $s2, array_slice( ids( $s2 ), 0, 12 ) );
ok( $o['order']['all'] && $o['order']['count'] === 13 && $o['order']['amount'] == 500, 'choices that reach 500 become the full set', $o );
TwellerFlow2_Gallery::set_password( $s2->id, 'pw' );
http( 'GET', "/originals/$s2->tracking_code", null, false ); ok( $http_code === 403, 'gallery password protects the set too', $http_code );
$tok = http( 'POST', "/gallery/$s2->tracking_code/verify", array( 'password' => 'pw' ), false )['token'];
ok( count( http( 'GET', "/originals/$s2->tracking_code?token=" . rawurlencode( $tok ), null, false )['photos'] ) === 13, 'unlocked, it opens' );
$s3 = fresh( 1, 'editing' ); http( 'GET', "/originals/$s3->tracking_code", null, false ); ok( $http_code === 404, 'nothing on offer before the album is live' );
$r = http( 'POST', "/originals/$s3->tracking_code/offer", array() ); ok( ( $r['code'] ?? '' ) === 'not_live', 'offer email waits for a live album', $r );
$dir = wp_upload_dir()['basedir'] . "/tweller-originals/$s2->id"; TwellerFlow2_Session::delete( $s2->id );
ok( ! is_dir( $dir ) && ! TwellerFlow2_Originals::orders( $s2->id ), 'deleting a client removes their previews' );
echo $fail ? "\n$fail FAILED\n" : "\nALL PASS\n";
exit( $fail ? 1 : 0 );
