<?php
/** Reschedule-later flow and backdrop summary, against the real classes with a tiny in-memory WordPress. */
date_default_timezone_set( 'UTC' );
define( 'ABSPATH', __DIR__ );
define( 'TWELLER_FLOW_2_TABLE_SESSIONS', 'sessions' );
define( 'TWELLER_FLOW_2_TABLE_STAGE_HISTORY', 'history' );
define( 'TWELLER_FLOW_2_TABLE_NOTIFICATIONS', 'notif' );
$OPT = array(
    'tweller_flow_2_packages'      => array( 'mini' => array( 'name' => 'Mini Session', 'duration' => 30, 'images' => 10 ) ),
    'tweller_flow_2_session_types' => array( 'christmas' => array( 'name' => 'Christmas Photos' ) ),
);
$HOOKS = array(); $DELETED = 0;
function get_option( $k, $d = false ) { global $OPT; return $OPT[ $k ] ?? $d; }
function update_option( $k, $v, $a = null ) { global $OPT; $OPT[ $k ] = $v; }
function delete_option( $k ) { global $OPT; unset( $OPT[ $k ] ); }
function add_action( $h, $cb, $p = 10, $n = 1 ) { global $HOOKS; $HOOKS[ $h ][ $p ][] = array( $cb, $n ); }
function do_action( $h, ...$a ) { global $HOOKS; $l = $HOOKS[ $h ] ?? array(); ksort( $l ); foreach ( $l as $cbs ) foreach ( $cbs as $c ) call_user_func_array( $c[0], array_slice( $a, 0, $c[1] ) ); }
function apply_filters( $t, $v ) { return $v; }
function current_time( $t ) { return gmdate( 'Y-m-d H:i:s' ); }
function wp_cache_get() { return array( 'session_type', 'attribution' ); }
function sanitize_text_field( $s ) { return trim( (string) $s ); }
function sanitize_textarea_field( $s ) { return trim( (string) $s ); }
function wp_next_scheduled() { return true; }
function rest_ensure_response( $d ) { return $d; }
class WP_Error { public $code; function __construct( $c, $m = '', $d = null ) { $this->code = $c; } }
function is_wp_error( $x ) { return $x instanceof WP_Error; }
class DB {
    public $prefix = '', $rows = array(), $history = array(), $insert_id = 0;
    function prepare( $q, ...$a ) { return array( $q, $a ); }
    function get_row( $p ) { foreach ( $this->rows as $r ) if ( (string) $r['id'] === (string) $p[1][0] || $r['tracking_code'] === $p[1][0] ) return (object) $r; return null; }
    function update( $t, $d, $w ) { if ( $t === 'sessions' ) $this->rows[ $w['id'] ] = array_merge( $this->rows[ $w['id'] ], $d ); return 1; }
    function insert( $t, $d ) { $this->history[] = $d; return 1; }
    function delete() { return 1; }
}
$wpdb = new DB();
class TwellerFlow2_Google_Contacts {
    static function get_config() { return array(); } static function is_connected() { return true; } static function is_calendar_authorized() { return true; }
    static function get_access_token() { return 't'; } static function log_event() {} static function set_sync_status() {}
}
function admin_url( $p ) { return $p; }
function wp_json_encode( $x ) { return json_encode( $x ); }
function wp_remote_request( $u, $a ) { global $DELETED; if ( $a['method'] === 'DELETE' ) $DELETED++; return array( 'code' => $a['method'] === 'DELETE' ? 204 : 200, 'body' => '{"id":"ev1"}' ); }
function wp_remote_post( $u, $a ) { return array( 'code' => 200, 'body' => '{"id":"ev2"}' ); }
function wp_remote_retrieve_response_code( $r ) { return $r['code']; }
function wp_remote_retrieve_body( $r ) { return $r['body']; }
class TwellerFlow2_Booking_Shortcode { static function backdrops() { return array( 'christmas' => array( 'choices' => array(
    array( 'key' => 'snowy', 'name' => 'Snowy Window', 'thumb' => 's.jpg', 'full' => 'l.jpg', 'kind' => 'scene' ),
    array( 'key' => 'fire', 'name' => 'Cosy Fire', 'thumb' => 'f.jpg', 'full' => 'F.jpg', 'kind' => 'scene' ) ) ) ); } }
$inc = dirname( __DIR__ ) . '/tweller-bookings-wp/includes/';
foreach ( array( 'session', 'google-calendar', 'backdrop-edits', 'photo-automation', 'reschedules' ) as $c ) require $inc . "class-$c.php";
TwellerFlow2_Google_Calendar::init();
TwellerFlow2_Reschedules::init();

class Req implements ArrayAccess { public $p; function __construct( $p ) { $this->p = $p; } function get_param( $k ) { return $this->p[ $k ] ?? null; }
    function offsetGet( $k ): mixed { return $this->p[ $k ]; } function offsetExists( $k ): bool { return isset( $this->p[ $k ] ); } function offsetSet( $k, $v ): void {} function offsetUnset( $k ): void {} }
$fail = 0;
function ok( $c, $m ) { global $fail; echo ( $c ? 'PASS ' : 'FAIL ' ) . $m . "\n"; if ( ! $c ) $fail++; }
$wpdb->rows[1] = array( 'id' => 1, 'tracking_code' => 'A-1', 'client_name' => 'Test', 'client_phone' => '', 'client_email' => '', 'package_type' => 'mini', 'session_type' => 'christmas',
    'session_date' => '2026-12-23', 'session_time' => '14:00:00', 'current_stage' => 'confirmed', 'current_stage_index' => 1, 'payment_status' => 'paid', 'location' => '', 'notes' => '', 'estimated_delivery' => '2027-01-06', 'created_at' => '2026-12-01' );
$OPT[ TwellerFlow2_Google_Calendar::EVENT_OPT_PREFIX . '1' ] = 'ev1';
$A = 'TwellerFlow2_Photo_Automation';
$row = function () use ( $wpdb ) { return $wpdb->rows[1]; };

$r = $A::rest_reschedule_later( new Req( array( 'code' => 'A-1', 'reason' => 'Baby is sick' ) ) );
ok( ! is_wp_error( $r ) && $row()['session_date'] === null && $row()['session_time'] === null, 'hold clears the date and time' );
ok( $DELETED === 1 && $r['calendar']['synced'], 'hold removes the calendar event' );
$list = TwellerFlow2_Reschedules::pending_list();
ok( count( $list ) === 1 && $list[0]['from_date'] === '2026-12-23' && $list[0]['reason'] === 'Baby is sick' && $list[0]['requested_at'], 'on the to-do list with original date, reason and when' );
ok( $row()['current_stage'] === 'confirmed' && $row()['payment_status'] === 'paid', 'stage and payment untouched' );
ok( is_wp_error( $A::rest_reschedule_later( new Req( array( 'code' => 'A-1' ) ) ) ), 'cannot hold twice' );
$wpdb->rows[1]['current_stage'] = 'cancelled';
ok( TwellerFlow2_Reschedules::pending_list() === array(), 'cancelled sessions drop off the list' );
$wpdb->rows[1]['current_stage'] = 'confirmed';

TwellerFlow2_Session::update( 1, array( 'session_date' => '', 'session_time' => '' ) );
ok( TwellerFlow2_Reschedules::pending( 1 ) !== null && $row()['session_date'] === null, 'saving with an empty date keeps it waiting' );

$r = $A::rest_session_update( new Req( array( 'code' => 'A-1', 'session_date' => '2027-01-10', 'session_time' => '' ) ) );
$h = TwellerFlow2_Reschedules::history( 1 );
ok( ! is_wp_error( $r ) && TwellerFlow2_Reschedules::pending( 1 ) === null, 'a new date closes the reminder' );
ok( $h[0]['type'] === 'moved' && $h[0]['from_date'] === '2026-12-23' && $h[0]['to_date'] === '2027-01-10' && count( $h ) === 2, 'history has the hold and the move' );
ok( $row()['estimated_delivery'] === '2027-01-24' && $row()['session_time'] === null, 'delivery estimate follows; no time means all day, not midnight' );
ok( get_option( TwellerFlow2_Google_Calendar::EVENT_OPT_PREFIX . '1' ) === 'ev2', 'calendar event is back' );

$A::rest_reschedule_later( new Req( array( 'code' => 'A-1' ) ) );
$A::rest_reschedule_later( new Req( array( 'code' => 'A-1', 'undo' => '1' ) ) );
ok( $row()['session_date'] === '2027-01-10' && TwellerFlow2_Reschedules::pending( 1 ) === null && TwellerFlow2_Reschedules::history( 1 )[0]['type'] === 'restored', 'undo restores the date' );

$s = TwellerFlow2_Session::get( 1 );
ok( $A::shoot_info( $s )['type'] === 'Christmas Photos' && $A::shoot_info( $s )['package'] === 'Mini Session' && $A::shoot_info( $s )['backdrop'] === null, 'shoot info without a backdrop' );
TwellerFlow2_Backdrop_Edits::save_plan( 1, array( 'session_type' => 'christmas', 'primary' => 'snowy', 'paid' => array(), 'free' => 'fire', 'free_eligible' => 1, 'custom' => '' ) );
$b = $A::shoot_info( $s )['backdrop'];
ok( $b['primary']['name'] === 'Snowy Window' && $b['primary']['thumb'] === 's.jpg' && $b['extras'][0]['free'] === true, 'backdrop with picture and free extra' );
$s2 = clone $s; $s2->id = 2; $s2->session_type = ''; $s2->notes = "Hello\nBackdrop: Red Barn";
ok( $A::shoot_info( $s2 )['backdrop']['primary']['name'] === 'Red Barn', 'backdrop named only in the notes' );
TwellerFlow2_Session::delete( 1 );
ok( TwellerFlow2_Reschedules::history( 1 ) === array(), 'deleting cleans up' );
exit( $fail ? 1 : 0 );
