<?php
/**
 * Social media portal: sign-in, what is shown, limits and what stays private.
 * Uses the shoots tests/albums-test.php leaves behind, on a throwaway, running site.
 *   WP_LOAD=/path/wp-load.php php tests/social-portal-test.php
 */
error_reporting( E_ALL & ~E_DEPRECATED );
$load = getenv( 'WP_LOAD' ) or exit( "Set WP_LOAD to a throwaway site's wp-load.php\n" );
$_SERVER['HTTP_HOST'] = 'localhost';
require $load;
$fail = 0;
function ok( $c, $m, $x = null ) { global $fail; echo ( $c ? 'PASS ' : 'FAIL ' ) . $m . ( $c || $x === null ? '' : ' -> ' . substr( json_encode( $x ), 0, 300 ) ) . "\n"; if ( ! $c ) $fail++; }
$P = TwellerFlow2_Social_Portal::class; $code = 0; $head = '';
function http( $url, $post = null, $jar = null, $follow = true ) {
    global $code, $head; $c = curl_init( $url );
    curl_setopt_array( $c, array( CURLOPT_RETURNTRANSFER => 1, CURLOPT_PROXY => '', CURLOPT_HEADER => 1, CURLOPT_FOLLOWLOCATION => $follow ) );
    if ( $jar ) curl_setopt_array( $c, array( CURLOPT_COOKIEJAR => $jar, CURLOPT_COOKIEFILE => $jar ) );
    if ( $post !== null ) curl_setopt( $c, CURLOPT_POSTFIELDS, http_build_query( $post ) );
    $r = curl_exec( $c ); $code = curl_getinfo( $c, CURLINFO_HTTP_CODE ); $n = curl_getinfo( $c, CURLINFO_HEADER_SIZE ); curl_close( $c );
    $head = substr( $r, 0, $n ); return substr( $r, $n );
}
function nonce( $html ) { return preg_match( '/name="_wpnonce" value="([^"]+)"/', $html, $m ) ? $m[1] : ''; }
global $wpdb; $T = $wpdb->prefix;
$wpdb->query( "DELETE FROM {$T}options WHERE option_name LIKE '%transient%tw_sp_%' OR option_name LIKE 'tweller_social_p%'" ); wp_cache_flush();
foreach ( get_users( array( 'role' => 'tweller_social' ) ) as $u ) $P::remove_person( $u->ID );
$by = array(); foreach ( $wpdb->get_results( "SELECT * FROM {$T}tweller_sessions" ) as $s ) $by[ $s->client_name ] = $s;
$avery = $by['Avery Joseph']; $blake = $by['Blake Thomas']; $casey = $by['Casey Ali']; $drew = $by['Drew Mohammed'];
$C = 'TwellerFlow2_Image_Consent';
$C::set( $avery->id, 'limited' ); $C::set( $blake->id, 'declined' ); $C::set( $casey->id, 'unlimited' ); delete_option( 'tweller_flow_2_consent_' . $drew->id );
$ids = fn( $s ) => array_map( 'intval', $wpdb->get_col( "SELECT id FROM {$T}tweller_gallery_photos WHERE session_id = $s->id ORDER BY id" ) );
$A = $ids( $avery );

// Who
$r = $P::add_person( 'Sam Post', 'sam@example.test' );
ok( ! is_wp_error( $r ) && strpos( $r['link'], 'key=' ), 'person added with a set-password link', $r );
ok( is_wp_error( $P::add_person( 'X', get_option( 'admin_email' ) ) ), 'an existing website account cannot be turned into one' );
ok( is_wp_error( $P::invite( 1 ) ), 'no password link is ever made for an admin' );
$jar = tempnam( sys_get_temp_dir(), 'sp' ); $anon = tempnam( sys_get_temp_dir(), 'sp' );
$h = http( $r['link'], null, $anon ); ok( strpos( $h, 'Choose your password' ) !== false, 'link opens the password page', substr( $h, 0, 200 ) );
http( $r['link'] ); // a WhatsApp preview must not use the link up
$f = array( 'do' => 'password', 'key' => '', 'login' => '', '_wpnonce' => nonce( $h ) );
preg_match( '/name="key" value="([^"]+)"/', $h, $m ); $f['key'] = $m[1]; preg_match( '/name="login" value="([^"]+)"/', $h, $m ); $f['login'] = $m[1];
$x = http( $P::url(), $f + array( 'password' => 'short' ), $anon ); ok( strpos( $x, 'at least 10' ) !== false, 'short password refused' );
$x = http( $P::url(), $f + array( 'password' => 'a-good-password-1' ), $jar ); ok( strpos( $x, 'Ready to post' ) !== false, 'password saved and signed in', substr( strip_tags( $x ), 0, 200 ) );
$x = http( $r['link'], null, $anon ); ok( strpos( $x, 'expired or was already used' ) !== false, 'link works once' );

// What they see
$home = http( $P::url(), null, $jar );
ok( strpos( $home, '>Avery<' ) !== false, 'agreed and delivered album is shown' );
ok( strpos( $home, '>Blake<' ) === false, 'privacy client is not shown' );
ok( strpos( $home, '>Casey<' ) === false, 'album the client has not received is not shown' );
ok( strpos( $home, '>Drew<' ) === false, 'client who was never asked stays hidden' );
$page = http( add_query_arg( 'album', $avery->id, $P::url() ), null, $jar );
ok( strpos( $page, 'id="grid"' ) !== false, 'album opens' );
foreach ( array( $avery->tracking_code, 'Joseph', 'tweller-gallery', 'example.test' ) as $secret ) ok( stripos( $home . $page, $secret ) === false, "pages do not contain $secret" );
$P::set_shown( array( $drew->id ), true ); ok( strpos( http( $P::url(), null, $jar ), '>Drew<' ) !== false, 'studio can switch an older album on' );
$P::set_shown( array( $drew->id ), false ); $D = $ids( $drew );
http( add_query_arg( 'preview', $D[0], $P::url() ), null, $jar ); ok( $code === 404, 'hidden album: preview refused', $code );
http( add_query_arg( 'preview', $ids( $blake )[0], $P::url() ), null, $jar ); ok( $code === 404, 'privacy client: preview refused', $code );

// Files and limits
$img = http( add_query_arg( 'preview', $A[0], $P::url() ), null, $jar ); ok( $code === 200 && @imagecreatefromstring( $img ), 'preview is a picture', $code );
http( add_query_arg( 'preview', $A[0], $P::url() ) ); ok( $code === 403, 'preview needs sign-in', $code );
http( add_query_arg( 'file', $A[0], $P::url() ), null, $jar ); ok( $code === 403, 'full size refused before it is counted', $code );
$claim = fn( $album, $list, $n = null ) => json_decode( http( $P::url(), array( 'do' => 'claim', '_wpnonce' => $n ?? nonce( $page ), 'album' => $album, 'ids' => implode( ',', $list ) ), $jar ), true );
$claim( $avery->id, array( $A[0] ), 'bad' ); ok( $code === 403, 'forged request refused', $code );
$claim( $avery->id, array( $D[0] ) ); ok( $code === 400, 'photo from another album refused', $code );
$claim( $blake->id, $ids( $blake ) ); ok( $code === 404, 'privacy client: download refused', $code );
$r1 = $claim( $avery->id, array( $A[0], $A[1] ) ); ok( $code === 200 && count( $r1['files'] ) === 2, 'download allowed and counted', $r1 );
ok( strpos( json_encode( $r1 ), $avery->tracking_code ) === false, 'download links do not contain the shoot code' );
$full = http( $r1['files'][0]['url'], null, $jar ); ok( $code === 200 && stripos( $head, 'attachment' ) && strlen( $full ) >= strlen( $img ), 'full size file arrives', $head );
$z = http( $r1['zip'], null, $jar ); file_put_contents( $jar . '.zip', $z ); $za = new ZipArchive(); ok( $za->open( $jar . '.zip' ) === true && $za->numFiles === 2, 'zip has both photos' );
$z = http( str_replace( $A[1], $A[2], $r1['zip'] ), null, $jar ); file_put_contents( $jar . '.zip', $z ); $za = new ZipArchive(); ok( $za->open( $jar . '.zip' ) === true && $za->numFiles === 1, 'zip leaves out a photo that was not counted' );
wp_cache_flush(); ok( TwellerFlow2_Social_Posting::info( $avery )['remaining'] === 3, 'counts against the same limit the app uses' );
$claim( $avery->id, array( $A[0] ) ); wp_cache_flush(); ok( TwellerFlow2_Social_Posting::info( $avery )['remaining'] === 3, 'same photo again is free' );

// Several at once must not get past the limit: 1 left, 2 new photos asked for separately
update_option( 'tweller_social_posted_' . $avery->id, array( $A[0] => 1, 900001 => 1, 900002 => 1, 900003 => 1 ), false );
$mh = curl_multi_init(); $hs = array();
foreach ( array( $A[1], $A[2], $A[3] ) as $id ) { $c = curl_init( $P::url() ); curl_setopt_array( $c, array( CURLOPT_RETURNTRANSFER => 1, CURLOPT_PROXY => '', CURLOPT_COOKIEFILE => $jar, CURLOPT_POSTFIELDS => http_build_query( array( 'do' => 'claim', '_wpnonce' => nonce( $page ), 'album' => $avery->id, 'ids' => $id ) ) ) ); curl_multi_add_handle( $mh, $c ); $hs[] = $c; }
do { curl_multi_exec( $mh, $on ); curl_multi_select( $mh ); } while ( $on );
$codes = array_map( fn( $c ) => curl_getinfo( $c, CURLINFO_HTTP_CODE ), $hs ); sort( $codes ); ok( $codes === array( 200, 403, 403 ), 'three at once with one left: only one gets through', $codes );
ok( count( $P::log_rows() ) >= 2 && $P::log_rows()[0]['who'] === 'Sam Post', 'studio sees who downloaded' );

// Client changes their mind
$C::set( $avery->id, 'declined' ); http( $r1['files'][0]['url'], null, $jar ); ok( $code === 404, 'consent withdrawn: even counted files stop', $code ); $C::set( $avery->id, 'limited' );

// Elsewhere on the site
http( admin_url(), null, $jar, false ); ok( $code === 302 && strpos( $head, 'social-portal' ) || strpos( $head, 'tweller_social' ), 'wp-admin sends them back to the portal', $head );
$rest = json_decode( http( home_url( '/?rest_route=/tweller-flow-2/v1/automation/social-portal' ), null, $jar ), true ); ok( in_array( $code, array( 401, 403 ), true ), 'studio data needs the studio key', $code );
$g = http( $P::url(), null, tempnam( sys_get_temp_dir(), 'sp' ) );
$x = http( $P::url(), array( 'do' => 'login', '_wpnonce' => nonce( $g ), 'email' => get_option( 'admin_email' ), 'password' => 'admin' ) ); ok( strpos( $x, 'don’t match' ) !== false, 'admin accounts cannot sign in here' );
for ( $i = 0; $i < 9; $i++ ) $x = http( $P::url(), array( 'do' => 'login', '_wpnonce' => nonce( $g ), 'email' => 'sam@example.test', 'password' => 'wrong' ) );
ok( strpos( $x, 'Too many tries' ) !== false, 'password guessing is stopped' );
$uid = $P::people()[0]['id']; $P::remove_person( $uid ); $x = http( $P::url(), null, $jar ); ok( strpos( $x, 'Sign in' ) !== false && strpos( $x, '>Avery<' ) === false, 'removed person is out straight away' );
$wpdb->query( "DELETE FROM {$T}options WHERE option_name LIKE '%transient%tw_sp_%'" ); delete_option( 'tweller_social_posted_' . $avery->id );
echo $fail ? "\n$fail FAILED\n" : "\nALL PASS\n"; exit( $fail ? 1 : 0 );
