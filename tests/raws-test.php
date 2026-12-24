<?php
/**
 * RAW files straight to the storage bucket, on a throwaway WordPress.
 * The site and tests/fake-bucket.php must be running.
 *   WP_LOAD=... BUCKET=http://localhost:8140 BUCKET_DIR=/its/folder php tests/raws-test.php
 */
error_reporting( E_ALL & ~E_DEPRECATED );
$load = getenv( 'WP_LOAD' ) or exit( "Set WP_LOAD to a throwaway site's wp-load.php\n" );
$_SERVER['HTTP_HOST'] = 'localhost';
require $load;
$fail = 0; $BD = getenv( 'BUCKET_DIR' );
function ok( $c, $m, $x = null ) { global $fail; echo ( $c ? 'PASS ' : 'FAIL ' ) . $m . ( $c || $x === null ? '' : ' -> ' . json_encode( $x ) ) . "\n"; if ( ! $c ) $fail++; }
function call( $method, $path, $p = array(), $key = 'k' ) {
    $r = new WP_REST_Request( $method, '/tweller-flow-2/v1' . $path );
    $r->set_header( 'X-Tweller-Key', $key );
    foreach ( $p as $k => $v ) $r->set_param( $k, $v );
    $res = rest_do_request( $r );
    return array( 'http' => $res->get_status() ) + (array) json_decode( json_encode( $res->get_data() ), true );
}
function put( $url, $body ) { $r = wp_remote_request( $url, array( 'method' => 'PUT', 'body' => $body, 'timeout' => 20 ) ); return wp_remote_retrieve_response_code( $r ); }
function files() { global $BD; return count( preg_grep( '#/[0-9a-f]{32}$#', glob( "$BD/*" ) ) ); }
TwellerFlow2_Raws::create_table();
global $wpdb; $T = TwellerFlow2_Raws::table();
$ps = TwellerFlow2_Photo_Automation::get_settings(); $ps['api_key'] = 'k';
foreach ( array( 'tweller_flow_2_automation', 'tweller_flow_2_photo_automation' ) as $k ) update_option( $k, $ps );
foreach ( array( '/down', '/half', '-kept' ) as $f ) @unlink( "$BD$f" );
$was  = get_option( TwellerFlow2_Storage::OPT );
$conf = array( 'enabled' => true, 'provider' => 'b2', 'endpoint' => getenv( 'BUCKET' ), 'region' => 'us-test', 'bucket' => 'cull', 'key_id' => 'AK', 'secret' => 'SK', 'auto_move' => false );
update_option( TwellerFlow2_Storage::OPT, $conf );
function client( $name ) {
    $sid = TwellerFlow2_Session::create( array( 'client_name' => $name, 'client_email' => md5( $name ) . '@example.com', 'session_type' => 'christmas', 'session_date' => '2026-12-20' ) );
    return TwellerFlow2_Session::get( is_array( $sid ) ? ( $sid['id'] ?? $sid['session_id'] ) : $sid );
}
$s = client( 'Raw Test' ); $c = $s->tracking_code; $n0 = files();
$A = random_bytes( 300000 ); $B = random_bytes( 300000 );   // uncompressed RAWs are all the same size
$send = function ( $name, $body, $taken = '' ) use ( $c ) {
    $r = call( 'POST', "/raws/$c/start", array( 'name' => $name, 'size' => strlen( $body ), 'taken' => $taken ) );
    if ( empty( $r['url'] ) ) return $r;
    $r['put'] = put( $r['url'], $body );
    return $r + array( 'done' => call( 'POST', "/raws/$c/done", array( 'id' => $r['id'] ) ) );
};

ok( call( 'POST', "/raws/$c/start", array( 'name' => 'A.ARW', 'size' => 5 ), 'wrong' )['http'] === 401 && call( 'GET', '/raws', array(), '' )['http'] === 401, 'needs the API key' );
ok( call( 'POST', "/raws/$c/start", array( 'name' => 'shell.php', 'size' => 5 ) )['http'] === 400 && call( 'POST', "/raws/$c/start", array( 'name' => 'A.ARW', 'size' => 0 ) )['http'] === 400, 'only RAW files' );
$r = $send( 'DSC00012.ARW', $A, '2026-12-20 10:00:07' );
ok( ( $r['put'] ?? 0 ) === 200 && ! empty( $r['done']['ok'] ) && files() === $n0 + 1, 'a RAW goes straight to the bucket', $r );
$up = wp_upload_dir()['basedir'];
ok( ! array_filter( iterator_to_array( new RecursiveIteratorIterator( new RecursiveDirectoryIterator( $up, FilesystemIterator::SKIP_DOTS ) ) ), function ( $f ) { return preg_match( '/\.arw$/i', $f ); } ), 'nothing on the server' );
$again = $send( 'DSC00012.ARW', $A, '2026-12-20 10:00:07' );
ok( ! empty( $again['already'] ) && empty( $again['url'] ), 'the same photo is not sent twice' );
$r2 = $send( 'DSC00012.ARW', $B, '2026-12-20 15:30:00' );
$l  = call( 'GET', "/raws/$c" );
ok( array_column( $l['files'], 'name' ) === array( 'DSC00012 (2).ARW', 'DSC00012.ARW' ), 'another camera\'s photo of the same name and size is kept beside it', $l['files'] );

touch( "$BD/half" );
$h = $send( 'DSC00013.ARW', $A, '2026-12-20 10:01:00' );
ok( $h['done']['http'] === 409 && call( 'GET', "/raws/$c" )['summary']['count'] === 2, 'half a file is not counted', $h['done'] );
unlink( "$BD/half" );
$h2 = $send( 'DSC00013.ARW', $A, '2026-12-20 10:01:00' );
ok( ! empty( $h2['done']['ok'] ) && $h2['id'] === $h['id'], 'sent again, it takes its own place' );
$st = call( 'POST', "/raws/$c/start", array( 'name' => 'DSC00014.ARW', 'size' => strlen( $B ), 'taken' => '' ) );
put( $st['url'], $B );
ok( ! empty( call( 'POST', "/raws/$c/start", array( 'name' => 'DSC00014.ARW', 'size' => strlen( $B ), 'taken' => '' ) )['already'] ), 'arrived, but the phone never heard: not sent again' );
touch( "$BD/down" );
$d = call( 'POST', "/raws/$c/done", array( 'id' => $h2['id'] ) );
ok( $d['http'] === 502, 'storage out of reach is said, not guessed', $d );
unlink( "$BD/down" );

// What the client picked
TwellerFlow2_Culling::enable_culling( $s->id );
$pt = $wpdb->prefix . 'tweller_culling_proofs'; $ids = array();
foreach ( array( 'DSC00012.JPG', 'DSC00013.JPG', 'DSC00020.ARW', 'DSC00021.JPG' ) as $i => $n ) { $wpdb->insert( $pt, array( 'session_id' => $s->id, 'session_code' => $c, 'filename' => preg_replace( '/ARW$/', 'JPG', $n ), 'original_filename' => $n, 'sort_order' => $i ) ); $ids[] = $wpdb->insert_id; }
$sum = call( 'GET', "/raws/$c" );
ok( $sum['picks'] === array() && count( $sum['proofs'] ) === 4, 'nothing picked yet; the shoot\'s photos are listed' );
$wanted = function () use ( $c ) { foreach ( call( 'GET', '/automation/overview' )['raws_wanted'] as $w ) if ( $w['tracking_code'] === $c ) return $w['missing']; return 0; };
ok( $wanted() === 0, 'nothing wanted before the client picks' );
foreach ( array( 0, 2 ) as $i ) $wpdb->insert( $wpdb->prefix . 'tweller_culling_selections', array( 'session_id' => $s->id, 'session_code' => $c, 'proof_id' => $ids[ $i ], 'filename' => $i ? 'DSC00020.ARW' : 'DSC00012.JPG' ) );
update_option( 'tweller_culling_submitted_' . $s->id, current_time( 'mysql' ) );
$sum = call( 'GET', "/raws/$c" );
ok( $sum['picks'] === array( 'DSC00012.JPG', 'DSC00020.ARW' ) && $sum['summary']['picked'] === 2 && $sum['summary']['ready'] === 1, '1 of the 2 picks has its RAW', $sum['summary'] );
ok( $wanted() === 1, 'the app is told one is wanted' );
$send( 'DSC00020.ARW', $A, '2026-12-20 10:20:00' );
ok( $wanted() === 0 && call( 'GET', "/automation/session/$c" )['raws']['ready'] === 2, 'then none' );

// Lightroom
$mine = function () use ( $c ) { foreach ( call( 'GET', '/raws' )['sessions'] as $x ) if ( $x['code'] === $c ) return $x['photos']; return array(); };
$w = $mine(); $by = array_column( $w, null, 'name' );
ok( count( $w ) === 5 && $by['DSC00012 (2).ARW']['picked'] && $by['DSC00012.ARW']['picked'] && ! $by['DSC00013.ARW']['picked'], 'Lightroom sees what is waiting and what was picked', $w );
ok( wp_remote_retrieve_body( wp_remote_get( $by['DSC00012.ARW']['url'] ) ) === $A && wp_remote_retrieve_body( wp_remote_get( $by['DSC00012 (2).ARW']['url'] ) ) === $B, 'and downloads exactly the file that was sent' );
call( 'POST', "/raws/$c/got", array( 'ids' => array( $by['DSC00012.ARW']['id'], $by['DSC00013.ARW']['id'] ) ) );
ok( count( $mine() ) === 3, 'what it has is not offered again' );

// Cleaning up
$r = call( 'POST', "/raws/$c/remove", array( 'ids' => (string) $by['DSC00013.ARW']['id'] ) );
ok( $r['removed'] === 1 && files() === $n0 + 4, 'remove one' );
touch( "$BD/down" );
ok( call( 'POST', "/raws/$c/remove", array( 'ids' => 'all' ) )['http'] === 502 && call( 'GET', "/raws/$c" )['summary']['count'] === 4, 'storage out of reach: nothing is forgotten' );
unlink( "$BD/down" );
$o = client( 'Other Raw' ); $x = call( 'POST', "/raws/{$o->tracking_code}/start", array( 'name' => 'DSC00012.ARW', 'size' => strlen( $A ) ) ); put( $x['url'], $A ); call( 'POST', "/raws/{$o->tracking_code}/done", array( 'id' => $x['id'] ) );
ok( call( 'POST', "/raws/{$o->tracking_code}/remove", array( 'ids' => (string) $by['DSC00012.ARW']['id'] ) )['removed'] === 0, 'one client\'s address can\'t remove another\'s' );
call( 'POST', "/automation/session/$c/delete", array( 'confirm' => 'DELETE' ) );
ok( files() === $n0 + 1 && ! $wpdb->get_var( "SELECT COUNT(*) FROM $T WHERE session_id = {$s->id}" ), 'a deleted client\'s RAWs leave the bucket too, the other client\'s stay', files() - $n0 );
ok( ! is_file( "$BD-kept" ) || ! preg_match( '#^raws/#m', file_get_contents( "$BD-kept" ) ), 'really deleted, not kept as an old version' );
update_option( TwellerFlow2_Storage::OPT, array( 'enabled' => false ) + $conf );
ok( call( 'POST', "/raws/{$o->tracking_code}/start", array( 'name' => 'Z.ARW', 'size' => 9 ) )['http'] === 409, 'storage switched off: refused, never put on the server' );
update_option( TwellerFlow2_Storage::OPT, $conf );
TwellerFlow2_Session::delete( $o->id );
update_option( TwellerFlow2_Storage::OPT, $was );
echo $fail ? "$fail FAILED\n" : "ALL PASS\n";
exit( $fail ? 1 : 0 );
