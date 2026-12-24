<?php
/**
 * Culling photos in the storage bucket, on a throwaway WordPress.
 * The site and tests/fake-bucket.php must be running.
 *   WP_LOAD=... PHOTOS=/dir/of/jpgs BUCKET=http://localhost:8140 BUCKET_DIR=/its/folder php tests/culling-storage-test.php
 */
error_reporting( E_ALL & ~E_DEPRECATED );
$load = getenv( 'WP_LOAD' ) or exit( "Set WP_LOAD to a throwaway site's wp-load.php\n" );
$_SERVER['HTTP_HOST'] = 'localhost';
require $load;
$fail = 0; $BD = getenv( 'BUCKET_DIR' );
function ok( $c, $m, $x = null ) { global $fail; echo ( $c ? 'PASS ' : 'FAIL ' ) . $m . ( $c || $x === null ? '' : ' -> ' . json_encode( $x ) ) . "\n"; if ( ! $c ) $fail++; }
function call( $method, $path, $p = array() ) {
    $r = new WP_REST_Request( $method, '/tweller-flow-2/v1' . $path );
    $r->set_header( 'X-Tweller-Key', 'k' );
    foreach ( $p as $k => $v ) $r->set_param( $k, $v );
    return json_decode( json_encode( rest_do_request( $r )->get_data() ), true );
}
function up( $path, $file, $name, $extra = array() ) {
    $ch = curl_init( rest_url( 'tweller-flow-2/v1' . $path ) );
    curl_setopt_array( $ch, array( CURLOPT_POST => true, CURLOPT_RETURNTRANSFER => true, CURLOPT_HTTPHEADER => array( 'X-Tweller-Key: k' ),
        CURLOPT_POSTFIELDS => $extra + array( 'photo' => new CURLFile( $file, 'image/jpeg', $name ), 'original_filename' => $name, 'api_key' => 'k' ) ) );
    $b = curl_exec( $ch ); return json_decode( $b, true ) ?: array( 'raw' => substr( $b, 0, 300 ) );
}
function loads( $url ) { $r = wp_remote_get( $url ); return wp_remote_retrieve_response_code( $r ) === 200 && @getimagesizefromstring( wp_remote_retrieve_body( $r ) ); }
function bucket_files() { global $BD; return glob( "$BD/*" ); }
function on_disk( $code ) { $d = TwellerFlow2_Culling::get_proof_dir( $code ); return count( glob( "$d/*.jpg" ) ) + count( glob( "$d/thumbs/*.jpg" ) ); }
global $wpdb; $PT = $wpdb->prefix . 'tweller_culling_proofs'; $GT = $wpdb->prefix . 'tweller_gallery_photos';
$ps = TwellerFlow2_Photo_Automation::get_settings(); $ps['api_key'] = 'k';
foreach ( array( 'tweller_flow_2_automation', 'tweller_flow_2_photo_automation' ) as $k ) update_option( $k, $ps );
@unlink( "$BD/down" );
$was = get_option( TwellerFlow2_Storage::OPT );
$conf = array( 'enabled' => true, 'provider' => 'custom', 'endpoint' => getenv( 'BUCKET' ), 'region' => 'us-test', 'bucket' => 'cull', 'key_id' => 'AK', 'secret' => 'SK', 'path_style' => true, 'auto_move' => false );
function conf( $o ) { global $conf; update_option( TwellerFlow2_Storage::OPT, array_merge( $conf, $o ) ); }
delete_option( TwellerFlow2_Storage::OPT_FAILS ); delete_option( TwellerFlow2_Storage::OPT_PAUSED );
$photos = glob( getenv( 'PHOTOS' ) . '/*.jpg' ); $a = $photos[0]; $b = $photos[1];
$sid = TwellerFlow2_Session::create( array( 'client_name' => 'Cull Test', 'client_email' => 'c@example.com', 'session_type' => 'christmas', 'session_date' => '2026-12-20' ) );
if ( is_array( $sid ) ) $sid = $sid['id'] ?? $sid['session_id'];
if ( is_object( $sid ) ) $sid = $sid->id;
$code = TwellerFlow2_Session::get( $sid )->tracking_code;
$row = function ( $id ) use ( $PT, $wpdb ) { return $wpdb->get_row( "SELECT * FROM $PT WHERE id = " . (int) $id ); };
$n0 = count( bucket_files() );

conf( array() );
$r1 = up( "/culling/$code/upload", $a, 'DSC_1.jpg' );
ok( ( $r1['stored'] ?? '' ) === 'bucket' && $row( $r1['proof_id'] )->storage === 's3', 'app and Lightroom upload goes to the bucket', $r1 );
ok( on_disk( $code ) === 0 && count( bucket_files() ) === $n0 + 2, 'nothing left on the server, photo and small copy in the bucket', array( on_disk( $code ), count( bucket_files() ) - $n0 ) );
$r2 = up( "/culling/$code/upload", $b, 'DSC_1.jpg' );
ok( $r2['ok'] && $r2['filename'] !== $r1['filename'] && $row( $r2['proof_id'] )->remote_key !== $row( $r1['proof_id'] )->remote_key, 'a second photo of the same name keeps both', $r2 );
$f = call( 'GET', "/culling/$code/filenames" );
ok( count( $f['filenames'] ?? array() ) === 2, 'the app still sees which photos are up', $f );
call( 'POST', "/culling/$code/ready" );
$u = TwellerFlow2_Culling::proof_urls( $code, $row( $r1['proof_id'] ) );
ok( strpos( $u['url'], 'X-Amz-Signature' ) && loads( $u['url'] ) && loads( $u['thumb_url'] ), 'signed links open the photo and the small copy', $u );

// Studio
$s1 = up( "/studio/session/$code/proof", $a, 'S1.jpg', array( 'frame' => '77' ) );
ok( ( $s1['stored'] ?? '' ) === 'bucket' && loads( $s1['thumb_url'] ), 'studio upload goes to the bucket', $s1 );
if ( ! empty( $s1['proof_id'] ) ) {
    $k = $row( $s1['proof_id'] )->remote_key;
    $d = up( "/studio/session/$code/proof", $a, 'S1.jpg', array( 'frame' => '77' ) );
    ok( $d['duplicate'] === true && loads( $d['thumb_url'] ), 'the same frame again is recognised', $d );
    $n = count( bucket_files() );
    $s2 = up( "/studio/session/$code/proof", $b, 'S1.jpg', array( 'frame' => '77', 'replace' => '1' ) );
    $k2 = $row( $s2['proof_id'] )->remote_key;
    ok( (int) $s2['proof_id'] === (int) $s1['proof_id'] && $k2 !== $k && loads( $s2['thumb_url'] ) && count( bucket_files() ) === $n, 'replacing gives a new address and removes the old photo', array( $k, $k2, $n, count( bucket_files() ) ) );
    touch( "$BD/down" );
    $s3 = up( "/studio/session/$code/proof", $a, 'S1.jpg', array( 'frame' => '77', 'replace' => '1' ) );
    ok( $s3['stored'] === 'server' && loads( $s3['thumb_url'] ), 'replacing while the bucket is down shows the new photo from the server', $s3 );
    unlink( "$BD/down" );
    $p = TwellerFlow2_Storage::push_proof( $row( $s1['proof_id'] ) );
    ok( $p['ok'] && count( bucket_files() ) === $n, 'then moves, and the old bucket copy goes', $p );
}

// Bucket down, then the mover
touch( "$BD/down" );
$r3 = up( "/culling/$code/upload", $a, 'DOWN.jpg' );
ok( $r3['ok'] && $r3['stored'] === 'server' && on_disk( $code ) === 2, 'bucket down: the photo is kept on the server', $r3 );
ok( loads( TwellerFlow2_Culling::proof_urls( $code, $row( $r3['proof_id'] ) )['url'] ), 'and still shows' );
unlink( "$BD/down" );
$st = call( 'GET', '/automation/storage' );
ok( $st['active'] && $st['counts']['culling']['local'] >= 1 && $st['counts']['recent'] >= 1 && strpos( json_encode( $st ), 'SK' ) === false, 'the app gets the numbers, never the keys', $st );
$wpdb->query( "UPDATE $PT SET uploaded_at = '2020-01-01 00:00:00' WHERE id = " . (int) $r3['proof_id'] );
$wpdb->query( "UPDATE $GT SET storage = 'held' WHERE storage = 'local'" );
conf( array( 'auto_move' => true ) );
TwellerFlow2_Storage::cron_move();
ok( $row( $r3['proof_id'] )->storage === 's3' && on_disk( $code ) === 0, 'the background mover takes it over by itself, with no gallery photo waiting', $row( $r3['proof_id'] ) );

// Older photos from before the bucket
conf( array( 'enabled' => false ) );
$old = up( "/culling/$code/upload", $b, 'OLD.jpg' );
ok( $old['stored'] === 'server', 'switched off: stays on the server', $old );
ok( loads( TwellerFlow2_Culling::proof_urls( $code, $row( $r1['proof_id'] ) )['url'] ), 'photos already in the bucket still show when uploads are switched off' );
conf( array() );
$wpdb->query( "UPDATE $PT SET uploaded_at = '2020-01-01 00:00:00' WHERE id = " . (int) $old['proof_id'] );
call( 'POST', '/automation/storage', array( 'do' => 'pause' ) );
$m = call( 'POST', '/automation/storage', array( 'do' => 'status-typo' ) );
ok( ( $m['code'] ?? '' ) === 'bad_action', 'unknown actions are refused', $m );
ok( call( 'GET', '/automation/storage' )['paused'] === true, 'pause from the app' );
call( 'POST', '/automation/storage', array( 'do' => 'resume' ) );
$m = call( 'POST', '/automation/storage', array( 'do' => 'move' ) );
ok( ( $m['run']['moved'] ?? 0 ) === 1 && $m['counts']['culling']['local'] === 0, 'move now from the app', $m );

// Fail counts must not collide with a gallery photo of the same id
conf( array( 'enabled' => false ) );
$x = up( "/culling/$code/upload", $b, 'X.jpg' ); conf( array() );
$wpdb->query( "UPDATE $PT SET uploaded_at = '2020-01-01 00:00:00' WHERE id = " . (int) $x['proof_id'] );
update_option( TwellerFlow2_Storage::OPT_FAILS, array( (int) $x['proof_id'] => 3 ), false );
$m = TwellerFlow2_Storage::move_batch( 5 );
ok( $m['moved'] === 1, 'a stuck gallery photo does not hold back a culling photo of the same number', $m );
delete_option( TwellerFlow2_Storage::OPT_FAILS );

// Cameras name photos .JPG in capitals; WordPress saves them as .jpg
function files_in( $code ) { $d = TwellerFlow2_Culling::get_proof_dir( $code ); $o = array(); foreach ( array( $d, "$d/thumbs" ) as $x ) foreach ( (array) @scandir( $x ) as $n ) if ( is_file( "$x/$n" ) ) $o[] = substr( "$x/$n", strlen( $d ) + 1 ); sort( $o ); return $o; }
$big = tempnam( sys_get_temp_dir(), 'big' ); $im = imagecreatetruecolor( 2400, 1600 );
for ( $i = 0; $i < 4000; $i++ ) imagefilledellipse( $im, mt_rand( 0, 2400 ), mt_rand( 0, 1600 ), 60, 60, mt_rand( 0, 0xFFFFFF ) );
imagejpeg( $im, $big, 95 );
$before = files_in( $code );
$c1 = up( "/culling/$code/upload", $big, 'DSC0100.JPG' );
ok( ( $c1['stored'] ?? '' ) === 'bucket' && ( $c1['filename'] ?? '' ) === 'DSC0100.JPG' && files_in( $code ) === $before, 'a .JPG photo leaves no copy on the server', array( $c1, array_diff( files_in( $code ), $before ) ) );
$u  = TwellerFlow2_Culling::proof_urls( $code, $row( $c1['proof_id'] ) );
$w  = function ( $url ) { $i = getimagesizefromstring( wp_remote_retrieve_body( wp_remote_get( $url ) ) ); return $i ? $i[0] : 0; };
ok( $w( $u['url'] ) === 1600 && $w( $u['thumb_url'] ) === 600, 'a .JPG photo is made smaller like any other', array( $w( $u['url'] ), $w( $u['thumb_url'] ) ) );
conf( array( 'enabled' => false ) );
$c2 = up( "/culling/$code/upload", $big, 'DSC0101.JPG' );
ok( array_values( array_diff( files_in( $code ), $before ) ) === array( 'DSC0101.JPG', 'thumbs/DSC0101.JPG' ), 'storage off: one photo and one small copy, under the right name', array_diff( files_in( $code ), $before ) );

// Copies left by 3.93.0 and before
$c3 = up( "/culling/$code/upload", $a, 'KEEP.jpg' );
conf( array() );
$dir = TwellerFlow2_Culling::get_proof_dir( $code );
foreach ( array( 'DSC0100.jpg', 'thumbs/DSC0100.jpg', 'DSC0101.jpg', 'thumbs/DSC0101.jpg', 'unknown.jpg' ) as $n ) copy( $a, "$dir/$n" );
$wpdb->insert( $PT, array( 'session_id' => $sid, 'session_code' => $code, 'filename' => 'ONLY.JPG', 'storage' => 'local' ) ); $only = $wpdb->insert_id; copy( $a, "$dir/ONLY.jpg" );
$wpdb->insert( $PT, array( 'session_id' => $sid, 'session_code' => $code, 'filename' => 'KEEP.JPG', 'storage' => 's3' ) ); $twin = $wpdb->insert_id;
$had = files_in( $code );
update_option( TwellerFlow2_Storage::DB_OPT, '2' ); TwellerFlow2_Storage::maybe_upgrade();
$lost = array_values( array_diff( $had, files_in( $code ) ) );
ok( $lost === array( 'DSC0100.jpg', 'DSC0101.jpg', 'thumbs/DSC0100.jpg', 'thumbs/DSC0101.jpg' ), 'the update clears old stray copies, and nothing else', $lost );
ok( TwellerFlow2_Culling::clear_stray_copies() === 0, 'a second run finds nothing' );
$wpdb->query( "DELETE FROM $PT WHERE id IN ( " . (int) $only . ',' . (int) $twin . ' )' );
foreach ( array( 'unknown.jpg', 'ONLY.jpg' ) as $n ) unlink( "$dir/$n" );
$c4 = TwellerFlow2_Gallery::get_gallery_dir( $code ); wp_mkdir_p( "$c4/thumbs" ); copy( $big, "$c4/G.JPG" );
TwellerFlow2_Gallery::create_thumbnail( "$c4/G.JPG", "$c4/thumbs/G.JPG", 800 );
ok( array_values( array_diff( scandir( "$c4/thumbs" ), array( '.', '..' ) ) ) === array( 'G.JPG' ), 'a finished gallery’s small copy keeps its name too', scandir( "$c4/thumbs" ) );
unlink( "$c4/thumbs/G.JPG" ); unlink( "$c4/G.JPG" ); unlink( $big );
foreach ( array( $c2, $c3 ) as $x ) TwellerFlow2_Storage::push_proof( $row( $x['proof_id'] ) );

// Deleted while being sent
conf( array( 'enabled' => false ) );
$g = up( "/culling/$code/upload", $b, 'GONE.jpg' ); conf( array() );
$stale = $row( $g['proof_id'] ); $n = count( bucket_files() );
$wpdb->delete( $PT, array( 'id' => $g['proof_id'] ) );
$p = TwellerFlow2_Storage::push_proof( $stale );
ok( ! $p['ok'] && count( bucket_files() ) === $n, 'a photo deleted during its move leaves nothing in the bucket', $p );
TwellerFlow2_Culling::delete_proof_files( array( $stale ) );

// Lists and deleting, as the website calls them
wp_set_current_user( 1 );
$list = call( 'GET', "/culling/$code" );
$ps1 = $list['proofs'] ?? array();
ok( count( $ps1 ) > 2 && ! array_filter( $ps1, function ( $p ) { return ! loads( $p['thumb_url'] ) || ! loads( $p['url'] ); } ), 'every photo on the client page loads', array_keys( (array) $list ) );
$n = count( bucket_files() );
$rq = new WP_REST_Request( 'DELETE' ); $rq->set_param( 'proof_id', $r1['proof_id'] ); $rq->set_param( 'id', $r1['proof_id'] ); $rq->set_param( 'code', $code );
$d = TwellerFlow2_Culling::rest_delete_proof_admin( $rq );
ok( ! is_wp_error( $d ) && count( bucket_files() ) === $n - 2, 'deleting one removes it from the bucket', $d );
$d = TwellerFlow2_Culling::rest_delete_all_proofs( $rq );
ok( ! is_wp_error( $d ) && count( bucket_files() ) === $n0, 'deleting all empties the session’s folder', array( $d, count( bucket_files() ), $n0 ) );
$r9 = up( "/culling/$code/upload", $a, 'LAST.jpg' );
$rq = new WP_REST_Request( 'POST' ); foreach ( array( 'code' => $code, 'session_code' => $code, 'confirm' => 'DELETE' ) as $k => $v ) $rq->set_param( $k, $v );
$d = TwellerFlow2_Photo_Automation::rest_session_delete( $rq );
ok( ! is_wp_error( $d ) && count( bucket_files() ) === $n0 && ! TwellerFlow2_Session::get( $sid ), 'deleting the client removes their culling photos', array( $d, count( bucket_files() ) ) );

// wp-admin's delete
$sid2 = TwellerFlow2_Session::create( array( 'client_name' => 'Cull Two', 'client_email' => 'c@example.com', 'session_type' => 'christmas', 'session_date' => '2026-12-21' ) );
if ( is_array( $sid2 ) ) $sid2 = $sid2['id'] ?? $sid2['session_id'];
$code2 = TwellerFlow2_Session::get( $sid2 )->tracking_code;
$z = up( "/culling/$code2/upload", $a, 'Z.jpg' );
ok( $z['stored'] === 'bucket' && count( bucket_files() ) === $n0 + 2, 'a second client’s photo is up', $z );
TwellerFlow2_Session::delete( $sid2 );
ok( count( bucket_files() ) === $n0, 'deleting the client in the website admin clears the bucket too' );

$wpdb->query( "UPDATE $GT SET storage = 'local' WHERE storage = 'held'" );
$was === false ? delete_option( TwellerFlow2_Storage::OPT ) : update_option( TwellerFlow2_Storage::OPT, $was );
echo $fail ? "$fail FAILED\n" : "ALL PASSED\n";
exit( $fail ? 1 : 0 );
