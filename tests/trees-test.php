<?php
/**
 * Christmas trees (/send-a-gift/), end to end over HTTP on a real WordPress.
 * Use a throwaway site only: it creates trees and changes settings.
 *   WP_LOAD=/path/wp-load.php php tests/trees-test.php
 */
error_reporting( E_ALL & ~E_DEPRECATED );
$load = getenv( 'WP_LOAD' ) or exit( "Set WP_LOAD to a throwaway site's wp-load.php\n" );
$_SERVER['HTTP_HOST'] = 'localhost';
require $load;
$fail = 0;
function ok( $c, $m, $x = null ) { global $fail; echo ( $c ? 'PASS ' : 'FAIL ' ) . $m . ( $c || $x === null ? '' : ' -> ' . json_encode( $x ) ) . "\n"; if ( ! $c ) $fail++; }
function http( $method, $path, $body = null, $key = '' ) {
    $c = curl_init( home_url( '/?rest_route=/tweller-flow-2/v1' ) . $path );
    $h = array( 'Content-Type: application/json' );
    if ( $key ) $h[] = 'X-Tree-Key: ' . $key;
    curl_setopt_array( $c, array( CURLOPT_RETURNTRANSFER => 1, CURLOPT_CUSTOMREQUEST => $method, CURLOPT_PROXY => '', CURLOPT_HTTPHEADER => $h ) );
    if ( $body !== null ) curl_setopt( $c, CURLOPT_POSTFIELDS, json_encode( $body ) );
    $r = curl_exec( $c );
    $GLOBALS['http_code'] = curl_getinfo( $c, CURLINFO_HTTP_CODE );
    return json_decode( $r, true ) ?? $r;
}
function page( $path ) { $c = curl_init( home_url( $path ) ); curl_setopt_array( $c, array( CURLOPT_RETURNTRANSFER => 1, CURLOPT_PROXY => '' ) ); $r = curl_exec( $c ); $GLOBALS['http_code'] = curl_getinfo( $c, CURLINFO_HTTP_CODE ); return $r; }
function forget_limits() { global $wpdb; $wpdb->query( "DELETE FROM $wpdb->options WHERE option_name LIKE '%tf2_tr_%'" ); wp_cache_flush(); }
function set_open( $slug, $ts ) { global $wpdb; $wpdb->update( $wpdb->prefix . 'tweller_trees', array( 'open_at' => $ts ), array( 'slug' => $slug ) ); }
$mails = array();
add_filter( 'pre_wp_mail', function ( $n, $a ) { $GLOBALS['mails'][] = $a; return true; }, 5, 2 );
delete_option( TwellerFlow2_Trees::OPT );
forget_limits();

// Christmas morning, wherever the maker is.
$d23 = gmmktime( 12, 0, 0, 12, 23, 2026 );
ok( TwellerFlow2_Trees::christmas( 240, $d23 ) === gmmktime( 4, 0, 0, 12, 25, 2026 ), 'Trinidad opens at 04:00 UTC on the 25th' );
ok( TwellerFlow2_Trees::christmas( -660, $d23 ) === gmmktime( 13, 0, 0, 12, 24, 2026 ), 'Sydney opens at 13:00 UTC on the 24th' );
ok( TwellerFlow2_Trees::christmas( 240, gmmktime( 2, 0, 0, 1, 1, 2027 ) ) < gmmktime( 2, 0, 0, 1, 1, 2027 ), 'made after Christmas: opens straight away' );
ok( TwellerFlow2_Trees::christmas( 99999, $d23 ) <= gmmktime( 12, 0, 0, 12, 25, 2026 ), 'a silly time zone is clamped' );

$r = http( 'POST', '/trees', array( 'name' => '  ' ) );
ok( $http_code === 400 && $r['code'] === 'name', 'a tree needs a name', $r );
$r = http( 'POST', '/trees', array( 'name' => 'Bot', 'website' => 'x' ) ); ok( $http_code === 400, 'bots that fill the hidden field are refused' );
$r = http( 'POST', '/trees', array( 'name' => 'Ann', 'email' => 'nope' ) ); ok( $r['code'] === 'email', 'a broken email is caught', $r );
$r = http( 'POST', '/trees', array( 'name' => 'Joseph Family <script>alert(1)</script> www.spam.com', 'greeting' => 'Hello', 'tz' => 240, 'style' => array( 'tree' => 'frosted', 'lights' => 'evil' ) ) );
ok( $http_code === 201 && strlen( $r['key'] ) === 32, 'tree made', $r );
ok( ! preg_match( '/script|spam/', $r['tree']['name'] ), 'markup and links are stripped from the name', $r['tree']['name'] );
ok( $r['tree']['style']['tree'] === 'frosted' && $r['tree']['style']['lights'] === 'warm', 'unknown styles fall back' );
$slug = $r['slug']; $key = $r['key'];
global $wpdb;
$row = $wpdb->get_row( $wpdb->prepare( "SELECT * FROM {$wpdb->prefix}tweller_trees WHERE slug = %s", $slug ), ARRAY_A );
ok( strpos( json_encode( $row ), $key ) === false, 'the private key itself is never stored' );
set_open( $slug, time() + 3600 );

$design = array( 'shape' => 'round', 'pattern' => 'hibiscus', 'paper' => '#112233', 'ink' => 'red;}', 'size' => 99, 'evil' => 'x' );
$g = http( 'POST', "/trees/$slug/gifts", array( 'from' => 'Granny', 'item' => 'blackcake', 'message' => "Eat it slow\n<b>x</b>", 'design' => $design ) );
ok( $http_code === 201, 'gift placed', $g );
$gid = $g['gift']['id'];
ok( $g['gift']['design']['shape'] === 'round' && $g['gift']['design']['ink'] === '#f7efdc' && $g['gift']['design']['size'] === 2 && ! isset( $g['gift']['design']['evil'] ), 'design is cleaned', $g['gift']['design'] );
$r = http( 'POST', "/trees/$slug/gifts", array( 'from' => '', 'item' => 'teddy' ) ); ok( $r['code'] === 'from', 'the tag must be signed' );
$r = http( 'POST', "/trees/$slug/gifts", array( 'from' => 'A', 'item' => 'bomb' ) ); ok( $r['code'] === 'item', 'unknown contents refused' );

$secret = '/blackcake|slow|"hint"|"item"|"message"|"email"/';
$v = http( 'GET', "/trees/$slug" );
ok( count( $v['gifts'] ) === 1 && ! preg_match( $secret, json_encode( $v ) ), 'visitors see the wrapping, never the contents', $v );
$v = http( 'GET', "/trees/$slug", null, $key );
ok( $v['owner'] && $v['gifts'][0]['hint'] === 'heavy' && ! preg_match( '/blackcake|slow/', json_encode( $v ) ), 'the maker gets a shake hint, not the contents', $v );
$v = http( 'GET', "/trees/$slug", null, str_repeat( 'a', 32 ) ); ok( $v['owner'] === false, 'a wrong key is a visitor' );
http( 'POST', "/trees/$slug/gifts/$gid/open" ); ok( $http_code === 403, 'visitors cannot open gifts' );
$r = http( 'POST', "/trees/$slug/gifts/$gid/open", null, $key ); ok( $r['code'] === 'sealed', 'sealed until Christmas', $r );
set_open( $slug, time() - 5 );
$r = http( 'POST', "/trees/$slug/gifts/$gid/open", null, $key );
ok( $r['gift']['item'] === 'blackcake' && $r['gift']['message'] === "Eat it slow\nx", 'opens on the day', $r );
$v = http( 'GET', "/trees/$slug" ); ok( $v['gifts'][0]['opened'] && ! preg_match( $secret, json_encode( $v ) ), 'an opened gift is still private', $v );

$o = http( 'POST', '/trees', array( 'name' => 'Other' ) );
http( 'POST', "/trees/{$o['slug']}/gifts/$gid/open", null, $o['key'] ); ok( $http_code === 404, 'one key cannot open another tree\'s gift' );
foreach ( array( array( 'POST', '' ), array( 'DELETE', '' ), array( 'DELETE', "/gifts/$gid" ) ) as $x ) { http( $x[0], "/trees/$slug$x[1]", array( 'name' => 'Hacked' ), $o['key'] ); ok( $http_code === 403, "$x[0] $x[1] needs this tree's key" ); }
$r = http( 'POST', "/trees/$slug", array( 'name' => 'The Josephs', 'opens' => 'anytime' ), $key ); ok( $r['name'] === 'The Josephs' && $r['openAt'] === 0, 'the maker can change it' );

// Changed your mind? For a day, unopened, with the token only the giver's phone got.
function undo( $path, $t ) { $c = curl_init( home_url( '/?rest_route=/tweller-flow-2/v1' ) . $path ); curl_setopt_array( $c, array( CURLOPT_RETURNTRANSFER => 1, CURLOPT_CUSTOMREQUEST => 'DELETE', CURLOPT_PROXY => '', CURLOPT_HTTPHEADER => array( "X-Gift-Key: $t" ) ) ); curl_exec( $c ); return curl_getinfo( $c, CURLINFO_HTTP_CODE ); }
$u = http( 'POST', "/trees/$slug/gifts", array( 'from' => 'Kern', 'item' => 'mug' ) ); $up = "/trees/$slug/gifts/{$u['gift']['id']}";
ok( undo( $up, str_repeat( 'a', 32 ) ) === 403, 'a made-up token takes nothing back' );
$wpdb->update( $wpdb->prefix . 'tweller_tree_gifts', array( 'created_at' => time() - 90000 ), array( 'uid' => $u['gift']['id'] ) ); ok( undo( $up, $u['undo'] ) === 409, 'too late after a day' );
$wpdb->update( $wpdb->prefix . 'tweller_tree_gifts', array( 'created_at' => time() ), array( 'uid' => $u['gift']['id'] ) ); ok( undo( $up, $u['undo'] ) === 200, 'the giver can take it back' );

// Emails: to the maker only, no studio copy, nothing private in them.
$_SERVER['REMOTE_ADDR'] = '127.0.0.9';
$req = new WP_REST_Request( 'POST', '/tweller-flow-2/v1/trees' ); $req->set_header( 'content-type', 'application/json' ); $req->set_body( json_encode( array( 'name' => 'Mailer', 'email' => 'm@example.test' ) ) );
$m = rest_do_request( $req )->get_data();
ok( count( $mails ) === 1 && strpos( $mails[0]['message'], '#key=' . $m['key'] ) !== false && ! preg_match( '/^(cc|bcc):/im', implode( "\n", (array) $mails[0]['headers'] ) ), 'private link emailed, studio not copied' );
for ( $i = 0; $i < 3; $i++ ) { $req = new WP_REST_Request( 'POST', "/tweller-flow-2/v1/trees/{$m['slug']}/gifts" ); $req->set_header( 'content-type', 'application/json' ); $req->set_body( json_encode( array( 'from' => "Pal $i", 'item' => 'star', 'message' => 'TOPSECRET' ) ) ); rest_do_request( $req ); }
$tid = (int) $wpdb->get_var( $wpdb->prepare( "SELECT id FROM {$wpdb->prefix}tweller_trees WHERE slug = %s", $m['slug'] ) );
ok( (bool) wp_next_scheduled( TwellerFlow2_Trees::CRON, array( $tid ) ), 'a gift email is queued' );
TwellerFlow2_Trees::send_notice( $tid ); TwellerFlow2_Trees::send_notice( $tid );
ok( count( $mails ) === 2 && strpos( $mails[1]['subject'], '3 gifts' ) === 0 && strpos( $mails[1]['message'], 'TOPSECRET' ) === false, 'three gifts make one email, without the messages', array_column( $mails, 'subject' ) );
preg_match( '/#mute=([a-f0-9]+)/', $mails[1]['message'], $mm );
http( 'POST', "/trees/{$m['slug']}/mute", array( 'token' => 'bad' ) ); ok( $http_code === 403, 'a wrong stop link does nothing' );
http( 'POST', "/trees/{$m['slug']}/mute", array( 'token' => $mm[1] ) ); ok( $http_code === 200 && ! $wpdb->get_var( "SELECT email FROM {$wpdb->prefix}tweller_trees WHERE id = $tid" ), 'the stop link erases the address' );

// Pages.
// Studio app
$ps = TwellerFlow2_Photo_Automation::get_settings(); $ps['api_key'] = 'k'; foreach ( array( 'tweller_flow_2_automation', 'tweller_flow_2_photo_automation' ) as $o1 ) update_option( $o1, $ps );
http( 'GET', '/automation/trees' ); ok( in_array( $http_code, array( 401, 403 ), true ), 'the app list needs the studio key', $http_code );
$app = function ( $m, $p, $b = array() ) { $q = new WP_REST_Request( $m, "/tweller-flow-2/v1/automation/trees$p" ); $q->set_header( 'X-Tweller-Key', 'k' ); foreach ( $b as $k => $v ) $q->set_param( $k, $v ); return rest_do_request( $q ); };
$al = $app( 'GET', '' )->get_data(); $mine = array_values( array_filter( $al['trees'], fn( $x ) => strpos( $x['url'], $slug ) !== false ) )[0] ?? null;
ok( $mine && $mine['gifts'] >= 1 && $al['summary']['trees'] > 1, 'the app sees trees and counts', $al );
ok( ! preg_match( '/TOPSECRET|Eat it slow|example\.test|key_hash|' . $key . '/', json_encode( $al ) ), 'but no messages, emails or keys' );
$app( 'POST', "/{$mine['id']}", array( 'do' => 'hide' ) ); http( 'GET', "/trees/$slug" ); ok( $http_code === 404, 'the app can hide a tree' );
$app( 'POST', "/{$mine['id']}", array( 'do' => 'show' ) ); http( 'GET', "/trees/$slug" ); ok( $http_code === 200, 'and show it again' );
ok( $app( 'POST', "/{$mine['id']}", array( 'do' => 'x' ) )->get_status() === 400 && $app( 'POST', '/999999', array( 'do' => 'hide' ) )->get_status() === 404, 'nonsense is refused' );
$app( 'POST', '/settings', array( 'emails' => '0' ) ); ok( ! TwellerFlow2_Trees::settings()['emails'] && TwellerFlow2_Trees::settings()['enabled'], 'one switch leaves the other alone' ); $app( 'POST', '/settings', array( 'emails' => '1' ) );
$h = page( '/send-a-gift/' ); ok( $http_code === 200, '/send-a-gift/ is served' );
$c = curl_init( home_url( "/tree/$slug/?utm=a" ) ); curl_setopt_array( $c, array( CURLOPT_RETURNTRANSFER => 1, CURLOPT_PROXY => '' ) ); curl_exec( $c );
ok( curl_getinfo( $c, CURLINFO_HTTP_CODE ) === 301 && curl_getinfo( $c, CURLINFO_REDIRECT_URL ) === home_url( "/send-a-gift/$slug/?utm=a" ), 'old /tree/ links are forwarded', curl_getinfo( $c, CURLINFO_REDIRECT_URL ) );
$h = page( "/send-a-gift/$slug/" ); ok( $http_code === 200 && strpos( $h, $key ) === false, 'a tree page is served' );
page( '/send-a-gift/nobody-here/' ); ok( $http_code === 404, 'an unknown tree is a 404' );
page( '/treehouse/' ); ok( strpos( page( '/treehouse/' ), 'data-tree-app' ) === false, 'other addresses are left alone' );
$admin = file_get_contents( TWELLER_FLOW_2_PLUGIN_DIR . 'admin/views/trees.php' ); ok( strpos( $admin, 'message' ) === false, 'the admin screen does not show private messages' );

// The server's choices and what the page can draw must match.
foreach ( glob( TWELLER_FLOW_2_PLUGIN_DIR . 'public/js/tree-choices.json' ) as $f ) {
    $js = json_decode( file_get_contents( $f ), true );
    $want = array( 'items' => array_keys( TwellerFlow2_Trees::items() ) ) + TwellerFlow2_Trees::choices() + TwellerFlow2_Trees::tree_choices();
    foreach ( $want as $k => $list ) { $have = $js[ $k ] ?? array(); sort( $have ); sort( $list ); ok( $have === $list, "page and server agree on: $k", array( $have, $list ) ); }
}

forget_limits();
for ( $i = 0, $slow = 0; $i < 32; $i++ ) { http( 'POST', '/trees', array( 'name' => "T$i" ) ); if ( $http_code === 429 ) $slow++; }
ok( $slow === 2, 'mass tree-making is slowed', $slow ); forget_limits();
http( 'DELETE', "/trees/$slug", null, $key ); ok( ! $wpdb->get_var( "SELECT COUNT(*) FROM {$wpdb->prefix}tweller_tree_gifts WHERE uid = '$gid'" ), 'deleting a tree erases its gifts' );
update_option( TwellerFlow2_Trees::OPT, array( 'enabled' => 0 ) ); page( '/send-a-gift/' ); ok( $http_code === 404, 'switched off: no page' ); http( 'POST', '/trees', array( 'name' => 'X' ) ); ok( $http_code === 403, 'switched off: no new trees' );
delete_option( TwellerFlow2_Trees::OPT );
echo $fail ? "\n$fail FAILED\n" : "\nall passed\n";
exit( $fail ? 1 : 0 );
