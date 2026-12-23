<?php
/**
 * Christmas trees (/send-a-gift/), end to end over HTTP on a real WordPress.
 * Use a throwaway site only: it creates trees and changes settings.
 *   WP_LOAD=/path/wp-load.php php tests/trees-test.php
 * With BUCKET=http://localhost:8140 (see fake-bucket.php) it also checks pictures.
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
update_option( TwellerFlow2_Trees::OPT, array( 'need_email' => 0 ) );
forget_limits();

// Christmas morning, wherever the maker is.
$d23 = gmmktime( 12, 0, 0, 12, 23, 2026 );
ok( TwellerFlow2_Trees::christmas( 240, $d23 ) === gmmktime( 10, 0, 0, 12, 25, 2026 ), 'Trinidad opens at 6am, 10:00 UTC on the 25th' );
ok( TwellerFlow2_Trees::christmas( -660, $d23 ) === gmmktime( 19, 0, 0, 12, 24, 2026 ), 'Sydney opens at 6am, 19:00 UTC on the 24th' );
ok( TwellerFlow2_Trees::christmas( 240, gmmktime( 2, 0, 0, 1, 1, 2027 ) ) < gmmktime( 2, 0, 0, 1, 1, 2027 ), 'made after Christmas: opens straight away' );
ok( TwellerFlow2_Trees::christmas( 99999, $d23 ) <= gmmktime( 18, 0, 0, 12, 25, 2026 ), 'a silly time zone is clamped' );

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
$tid  = (int) $wpdb->get_var( $wpdb->prepare( "SELECT id FROM {$wpdb->prefix}tweller_trees WHERE slug = %s", $m['slug'] ) );
$give = function ( $b ) use ( $m ) { $q = new WP_REST_Request( 'POST', "/tweller-flow-2/v1/trees/{$m['slug']}/gifts" ); $q->set_header( 'content-type', 'application/json' ); $q->set_body( json_encode( $b + array( 'from' => 'Kern', 'item' => 'star', 'message' => 'TOPSECRET' ) ) ); return rest_do_request( $q )->get_data(); };
$tell = function ( $r ) use ( $wpdb ) { $GLOBALS['mails'] = array(); TwellerFlow2_Trees::tell( (int) $wpdb->get_var( $wpdb->prepare( "SELECT id FROM {$wpdb->prefix}tweller_tree_gifts WHERE uid = %s", $r['gift']['id'] ) ) ); return $GLOBALS['mails']; };
set_open( $m['slug'], time() + 90000 );
$x  = $give( array( 'email' => 'kern@example.test', 'opens' => 'christmas' ) ); $ms = $tell( $x );
ok( has_action( 'shutdown' ) && count( $ms ) === 2, 'both people are emailed', array_column( $ms, 'subject' ) );
ok( $ms[0]['to'] === 'm@example.test' && $ms[0]['subject'] === 'You got a gift from Kern', 'the person: you got a gift', $ms[0]['subject'] );
ok( $ms[1]['to'] === 'kern@example.test' && $ms[1]['subject'] === 'You sent a gift to Mailer', 'the sender: you sent a gift, and to whom', $ms[1]['subject'] );
$txt = fn( $q ) => html_entity_decode( $q['message'], ENT_QUOTES );
ok( strpos( $txt( $ms[0] ), "You can't open it yet. It opens at 6am on December 25th, Christmas morning." ) !== false && strpos( $txt( $ms[1] ), "They can't open it yet. It opens at 6am on December 25th" ) !== false, 'both say it opens at 6am on December 25th' );
ok( strpos( json_encode( $ms ), 'TOPSECRET' ) === false && strpos( $ms[0]['message'], 'kern@' ) === false && strpos( $ms[1]['message'], '#key=' ) === false, 'no note, no sender address, and no private link to the sender' );
ok( ! $tell( $x ), 'never emailed twice' );
preg_match( '/#key=([a-z0-9]{32})/', $ms[0]['message'], $mk );
$v = http( 'GET', "/trees/{$m['slug']}", null, $mk[1] ); ok( $v['owner'] === true, 'the button in the email opens the tree as its owner' );
http( 'POST', "/trees/{$m['slug']}/gifts/{$x['gift']['id']}/open", null, $mk[1] ); ok( $http_code === 403, 'a Christmas gift stays shut' );
$y  = $give( array( 'email' => 'kern@example.test', 'opens' => 'now' ) ); $ms = $tell( $y );
ok( strpos( $txt( $ms[0] ), 'You can open it right away.' ) !== false && strpos( $txt( $ms[1] ), 'They can open it right away.' ) !== false, 'or that it opens right away' );
http( 'POST', "/trees/{$m['slug']}/gifts/{$y['gift']['id']}/open", null, $mk[1] ); ok( $http_code === 200, 'a right-away gift opens now, on the same tree' );
for ( $i = 0, $sent = 0, $last = array(); $i < 11; $i++ ) { $z = $give( array( 'from' => "Pal $i" ) ); $sent += count( $tell( $z ) ); }
ok( $sent === 8 && wp_next_scheduled( TwellerFlow2_Trees::CRON, array( $tid ) ), 'a busy tree: the rest are gathered', $sent );
$mails = array(); TwellerFlow2_Trees::send_notice( $tid ); TwellerFlow2_Trees::send_notice( $tid );
ok( count( $mails ) === 1 && $mails[0]['subject'] === 'You got 3 more gifts', 'into one email', array_column( $mails, 'subject' ) );
preg_match( '/#mute=([a-f0-9]+)/', $mails[0]['message'], $mm );
$s1 = TwellerFlow2_Trees::settings(); update_option( TwellerFlow2_Trees::OPT, array( 'need_email' => 1 ) + $s1 );
ok( $give( array() )['code'] === 'email' && $give( array( 'email' => 'x' ) )['code'] === 'email', 'the sender must give an address when that is on' );
$r = http( 'POST', '/trees', array( 'name' => 'No mail' ) ); ok( $r['code'] === 'email', 'and so must the tree maker' );
update_option( TwellerFlow2_Trees::OPT, $s1 );

// Their own gift, with a picture.
ok( $give( array( 'item' => 'custom' ) )['code'] === 'item', 'their own gift needs words or a picture' );
$w = $give( array( 'item' => 'custom', 'title' => 'A weekend in Tobago', 'opens' => 'now', 'design' => array( 'hand' => 1, 'tape' => array( array( 1, 20, -30, 400 ), array( 9, 'x' ), array( 0, 0, 0, 0 ) ) ) ) );
ok( $w['gift']['design']['hand'] === 1 && $w['gift']['design']['tape'] === array( array( 1, 20, -30, 90 ), array( 0, 0, 0, 0 ) ), 'hand wrapping is kept, and cleaned', $w['gift']['design'] );
ok( strpos( json_encode( http( 'GET', "/trees/{$m['slug']}" ) ), 'Tobago' ) === false, 'what it is stays secret' );
$r = http( 'POST', "/trees/{$m['slug']}/gifts/{$w['gift']['id']}/open", null, $m['key'] ); ok( $r['gift']['title'] === 'A weekend in Tobago' && $r['gift']['photo'] === false, 'and shows once opened', $r );
$png = 'data:image/png;base64,' . base64_encode( ( function () { $i = imagecreatetruecolor( 2000, 1000 ); imagefill( $i, 0, 0, imagecolorallocate( $i, 200, 30, 40 ) ); ob_start(); imagepng( $i ); return ob_get_clean(); } )() );
$was = get_option( TwellerFlow2_Storage::OPT ); delete_option( TwellerFlow2_Storage::OPT );
ok( $give( array( 'item' => 'custom', 'photo' => $png ) )['code'] === 'photo', 'no storage: the picture is refused, not kept on this server' );
if ( getenv( 'BUCKET' ) ) {
    update_option( TwellerFlow2_Storage::OPT, array( 'enabled' => true, 'provider' => 'b2', 'endpoint' => getenv( 'BUCKET' ), 'bucket' => 'b', 'key_id' => 'k', 'secret' => 's' ) );
    $p = $give( array( 'item' => 'custom', 'photo' => $png, 'opens' => 'now' ) ); ok( ! empty( $p['gift']['id'] ), 'a picture is accepted', $p );
    $pkey = $wpdb->get_var( $wpdb->prepare( "SELECT photo FROM {$wpdb->prefix}tweller_tree_gifts WHERE uid = %s", $p['gift']['id'] ) );
    ok( preg_match( '~^send-a-gift/\d+/[a-f0-9]{32}\.jpg$~', $pkey ) && TwellerFlow2_Storage::head( $pkey )['exists'], 'and is in the bucket', $pkey );
    $pp = "/trees/{$m['slug']}/gifts/{$p['gift']['id']}";
    http( 'GET', "$pp/photo", null, $m['key'] ); ok( $http_code === 404, 'not shown before the gift is opened' );
    http( 'POST', "$pp/open", null, $m['key'] ); http( 'GET', "$pp/photo" ); ok( $http_code === 403, 'never shown to visitors' );
    $img = getimagesizefromstring( (string) http( 'GET', "$pp/photo", null, $m['key'] ) ); ok( $http_code === 200 && $img && $img[0] === 1600 && $img['mime'] === 'image/jpeg', 'the owner sees it, resized', $img );
    foreach ( array( 'data:image/svg+xml;base64,PHN2Zy8+', 'data:image/png;base64,' . base64_encode( '<?php echo 1;' ) ) as $evil ) ok( $give( array( 'item' => 'custom', 'photo' => $evil ) )['code'] === 'photo', 'things that are not pictures are refused' );
    http( 'DELETE', $pp, null, $m['key'] ); ok( ! TwellerFlow2_Storage::head( $pkey )['exists'], 'removing the gift erases its picture' );
    $give( array( 'item' => 'custom', 'photo' => $png ) ); $pkey = $wpdb->get_var( "SELECT photo FROM {$wpdb->prefix}tweller_tree_gifts WHERE photo <> '' ORDER BY id DESC LIMIT 1" );
}

// The studio's numbers.
$ppl = array_column( TwellerFlow2_Tree_Insights::people(), null, 'email' );
ok( $ppl['kern@example.test']['sent'] === 2 && $ppl['kern@example.test']['to'] === array( 'Mailer' ) && $ppl['m@example.test']['trees'] === 1 && $ppl['m@example.test']['got'] >= 14 && $ppl['m@example.test']['opened'] === 2 + 0, 'people, what they sent and got', $ppl['m@example.test'] );
$tt = TwellerFlow2_Tree_Insights::totals(); ok( $tt['by_hand'] >= 1 && $tt['custom'] >= 1 && $tt['right_away'] >= 2 && $tt['people'] === count( TwellerFlow2_Tree_Insights::people() ), 'totals add up', $tt );
$b4 = array_sum( array_column( TwellerFlow2_Tree_Insights::days(), 'visits' ) ); http( 'POST', '/trees-count', array( 'what' => 'tree' ) ); http( 'POST', '/trees-count', array( 'what' => 'evil' ) );
ok( array_sum( array_column( TwellerFlow2_Tree_Insights::days(), 'visits' ) ) === $b4 + 1, 'visits are counted' );
if ( getenv( 'BUCKET' ) ) { http( 'DELETE', "/trees/{$m['slug']}/gifts/none", null, $m['key'] ); }
http( 'POST', "/trees/{$m['slug']}/mute", array( 'token' => 'bad' ) ); ok( $http_code === 403, 'a wrong stop link does nothing' );
http( 'POST', "/trees/{$m['slug']}/mute", array( 'token' => $mm[1] ) ); ok( $http_code === 200 && ! $wpdb->get_var( "SELECT email FROM {$wpdb->prefix}tweller_trees WHERE id = $tid" ), 'the stop link erases the address' );

// Pages.
// Studio app
$ps = TwellerFlow2_Photo_Automation::get_settings(); $ps['api_key'] = 'k'; foreach ( array( 'tweller_flow_2_automation', 'tweller_flow_2_photo_automation' ) as $o1 ) update_option( $o1, $ps );
http( 'GET', '/automation/trees' ); ok( in_array( $http_code, array( 401, 403 ), true ), 'the app list needs the studio key', $http_code );
$app = function ( $m, $p, $b = array() ) { $q = new WP_REST_Request( $m, "/tweller-flow-2/v1/automation/trees$p" ); $q->set_header( 'X-Tweller-Key', 'k' ); foreach ( $b as $k => $v ) $q->set_param( $k, $v ); return rest_do_request( $q ); };
$al = $app( 'GET', '' )->get_data(); $mine = array_values( array_filter( $al['trees'], fn( $x ) => strpos( $x['url'], $slug ) !== false ) )[0] ?? null;
ok( $mine && $mine['gifts'] >= 1 && $al['summary']['trees'] > 1, 'the app sees trees and counts', $al );
ok( ! preg_match( '/TOPSECRET|Eat it slow|Tobago|send-a-gift\\/\d|key_hash|' . $key . '/', json_encode( $al ) ), 'but no messages, pictures or keys' );
ok( in_array( 'kern@example.test', array_column( $al['insights']['people'], 'email' ), true ) && count( $al['insights']['days'] ) === 30, 'and the people and daily numbers' );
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
$admin = file_get_contents( TWELLER_FLOW_2_PLUGIN_DIR . 'admin/views/trees.php' ); ok( strpos( $admin, 'message' ) === false && ! preg_match( '/->photo|\[.title.\]/', $admin ), 'the admin screen does not show private messages' );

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
if ( getenv( 'BUCKET' ) ) { TwellerFlow2_Trees::app_summary(); $er = new ReflectionMethod( 'TwellerFlow2_Trees', 'erase' ); $er->setAccessible( true ); $er->invoke( null, $tid ); ok( ! TwellerFlow2_Storage::head( $pkey )['exists'], 'deleting a tree erases its pictures' ); }
$was === false ? delete_option( TwellerFlow2_Storage::OPT ) : update_option( TwellerFlow2_Storage::OPT, $was );
delete_option( TwellerFlow2_Trees::OPT );
echo $fail ? "\n$fail FAILED\n" : "\nall passed\n";
exit( $fail ? 1 : 0 );
