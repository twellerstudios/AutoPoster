<?php
/**
 * Album photos named after the shoot code, over HTTP on a real WordPress.
 * Use a throwaway site only: it creates sessions and changes settings.
 *   WP_LOAD=/path/wp-load.php php tests/album-names-test.php
 */
error_reporting( E_ALL & ~E_DEPRECATED );
$load = getenv( 'WP_LOAD' ) or exit( "Set WP_LOAD to a throwaway site's wp-load.php\n" );
$_SERVER['HTTP_HOST'] = 'localhost';
require $load;
$fail = 0;
function ok( $c, $m, $x = null ) { global $fail; echo ( $c ? 'PASS ' : 'FAIL ' ) . $m . ( $c || $x === null ? '' : ' -> ' . json_encode( $x ) ) . "\n"; if ( ! $c ) $fail++; }
$ps = TwellerFlow2_Photo_Automation::get_settings(); $ps['api_key'] = 'k';
foreach ( array( 'tweller_flow_2_automation', 'tweller_flow_2_photo_automation' ) as $k ) update_option( $k, $ps );
TwellerFlow2_Gallery::create_table();
$i = imagecreatetruecolor( 300, 200 ); $jpg = tempnam( sys_get_temp_dir(), 'an' ) . '.jpg'; imagejpeg( $i, $jpg, 92 );
function ready( $code, $name, $more ) {
    $c = curl_init( home_url( '/?rest_route=/tweller-flow-2/v1/photo-upload' ) );
    curl_setopt_array( $c, array( CURLOPT_RETURNTRANSFER => 1, CURLOPT_PROXY => '', CURLOPT_HTTPHEADER => array( 'X-Tweller-Key: k' ), CURLOPT_POSTFIELDS => $more + array( 'session_code' => $code, 'photo' => new CURLFile( $GLOBALS['jpg'], 'image/jpeg', $name ) ) ) );
    return $c;
}
function up( $code, $name, $more = array( 'name_by_code' => 1 ) ) { $r = json_decode( curl_exec( ready( $code, $name, $more ) ), true ); return $r['filename'] ?? $r; }
function names( $id ) { wp_cache_flush(); return array_map( function ( $p ) { return $p->filename; }, TwellerFlow2_Gallery::get_photos( $id ) ); }
function call( $method, $path, $body = array() ) {
    wp_set_current_user( 1 );
    $r = new WP_REST_Request( $method, '/tweller-flow-2/v1' . $path ); $r->set_header( 'X-Tweller-Key', 'k' );
    foreach ( $body as $k => $v ) $r->set_param( $k, $v );
    return rest_get_server()->dispatch( $r )->get_data();
}
$made = TwellerFlow2_Session::create( array( 'client_name' => 'Jane ' . wp_generate_password( 6, false ), 'client_email' => 'j@example.test', 'package_type' => 'mini', 'session_date' => '2026-12-20' ) );
$s = TwellerFlow2_Session::get( is_array( $made ) ? $made['id'] : $made ); $c = $s->tracking_code;

ok( up( $c, 'DSC_1.jpg' ) === "$c-001.jpg" && up( $c, 'DSC_2.jpg' ) === "$c-002.jpg", 'photos are named after the shoot code' );
ok( up( $c, "$c-001.jpg", array( 'name_by_code' => 1, 'source_name' => 'DSC_3.NEF', 'source_id' => 'U3' ) ) === "$c-003.jpg", 'a second export carries on the numbers' );
ok( up( $c, 'IMG_9.jpg', array() ) === 'IMG_9.jpg', 'older apps that do not ask keep their names' );
$got = call( 'GET', "/gallery/$c/filenames" );
ok( $got['count'] === 4 && in_array( 'DSC_1.jpg', $got['filenames'], true ) && in_array( 'DSC_3.NEF', $got['filenames'], true ), 'the names they had before are still known, so the app can skip them', $got );

// Several at once
$m = curl_multi_init(); $all = array();
for ( $n = 10; $n < 18; $n++ ) { $all[] = $h = ready( $c, "DSC_$n.jpg", array( 'name_by_code' => 1 ) ); curl_multi_add_handle( $m, $h ); }
do { curl_multi_exec( $m, $on ); curl_multi_select( $m ); } while ( $on );
$got = array_map( function ( $h ) { return json_decode( curl_multi_getcontent( $h ), true )['filename'] ?? ''; }, $all ); sort( $got );
ok( $got === array_map( function ( $n ) use ( $c ) { return sprintf( '%s-%03d.jpg', $c, $n ); }, range( 4, 11 ) ), 'eight uploads at the same moment get eight names', $got );

// Deleted, then exported again in another order
$rows = TwellerFlow2_Gallery::get_photos( $s->id );
$del = call( 'POST', "/gallery/$c/batch-delete", array( 'photo_ids' => array_map( function ( $p ) { return $p->id; }, $rows ) ) );
ok( ( $del['deleted'] ?? 0 ) === 12 && ! names( $s->id ), 'album emptied', $del );
ok( up( $c, 'NEW.jpg' ) === "$c-012.jpg", 'a new photo never takes a number another photo had' );
ok( up( $c, 'x.jpg', array( 'name_by_code' => 1, 'source_name' => 'DSC_3-Edit.tif', 'source_id' => 'U3' ) ) === "$c-003.jpg", 'the same photo gets its number back, by its Lightroom id' );
ok( up( $c, 'DSC_1.jpg' ) === "$c-001.jpg", 'or by its name' );
ok( up( $c, 'DSC_1.jpg' ) === "$c-013.jpg", 'the same photo twice does not replace itself' );

ok( is_file( TwellerFlow2_Gallery::get_gallery_dir( $c ) . "/$c-001.jpg" ) || TwellerFlow2_Gallery::in_bucket( TwellerFlow2_Gallery::get_photo_by_filename( $s->id, "$c-001.jpg" ) ), 'the file is there under its name' );
echo $fail ? "$fail FAILED\n" : "ALL PASS\n";
exit( $fail ? 1 : 0 );
