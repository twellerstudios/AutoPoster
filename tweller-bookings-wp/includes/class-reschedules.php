<?php
if ( ! defined( 'ABSPATH' ) ) exit;

/**
 * Bookings waiting for a new date.
 *
 * "Reschedule, date to be decided" takes the session off its old date: the
 * slot opens on the booking page and the Google Calendar event goes away. The
 * session itself stays exactly as it was (stage, payments, notes) and is kept
 * on a to-do list until a new date is set, from the app or from wp-admin.
 *
 * Every date change is also logged per session: when, from what, to what, why.
 */
class TwellerFlow2_Reschedules {

    const OPT_PENDING = 'tweller_resched_pending'; // [ session id => [ from_date, from_time, requested_at, reason ] ]
    const OPT_LOG     = 'tweller_resched_log_';    // + session id => list of changes, oldest first

    public static function init() {
        // Before Google Calendar (20), so a slow API call never delays the list.
        add_action( 'tweller_flow_2_session_updated', array( __CLASS__, 'on_session_updated' ), 5, 3 );
        add_action( 'tweller_flow_2_session_deleted', array( __CLASS__, 'on_session_deleted' ) );
    }

    private static function all_pending() {
        $p = get_option( self::OPT_PENDING, array() );
        return is_array( $p ) ? $p : array();
    }

    /** The open "needs a new date" entry for a session, or null. */
    public static function pending( $session_id ) {
        return self::all_pending()[ (int) $session_id ] ?? null;
    }

    /** Date changes for a session, newest first. */
    public static function history( $session_id ) {
        $log = get_option( self::OPT_LOG . (int) $session_id, array() );
        return is_array( $log ) ? array_reverse( $log ) : array();
    }

    private static function log( $session_id, $entry ) {
        $key = self::OPT_LOG . (int) $session_id;
        $log = get_option( $key, array() );
        if ( ! is_array( $log ) ) $log = array();
        $log[] = array_merge( array( 'at' => current_time( 'mysql' ) ), $entry );
        update_option( $key, array_slice( $log, -30 ), false );
    }

    /** Take a session off its date and put it on the to-do list. */
    public static function hold( $session, $reason = '' ) {
        if ( (string) $session->current_stage === 'cancelled' ) {
            return new WP_Error( 'cancelled', 'This session is cancelled. Reinstate it before rescheduling.', array( 'status' => 409 ) );
        }
        if ( self::pending( $session->id ) ) {
            return new WP_Error( 'already_pending', 'This session is already waiting for a new date.', array( 'status' => 409 ) );
        }
        $entry = array(
            'from_date'    => (string) ( $session->session_date ?? '' ),
            'from_time'    => (string) ( $session->session_time ?? '' ),
            'requested_at' => current_time( 'mysql' ),
            'reason'       => (string) $reason,
        );
        $result = TwellerFlow2_Session::update( $session->id, array(
            'session_date'       => null,
            'session_time'       => null,
            'estimated_delivery' => null,
        ) );
        if ( $result === false ) {
            return new WP_Error( 'save_failed', 'Could not save the reschedule.', array( 'status' => 500 ) );
        }
        $all = self::all_pending();
        $all[ (int) $session->id ] = $entry;
        update_option( self::OPT_PENDING, $all, false );
        self::log( $session->id, array( 'type' => 'held', 'from_date' => $entry['from_date'], 'from_time' => $entry['from_time'], 'reason' => $entry['reason'] ) );
        return $entry;
    }

    /** Changed their mind: back to the original date. */
    public static function restore( $session ) {
        $p = self::pending( $session->id );
        if ( ! $p ) return new WP_Error( 'not_pending', 'This session is not waiting for a new date.', array( 'status' => 409 ) );
        if ( $p['from_date'] === '' ) return new WP_Error( 'no_date', 'This session had no date before. Set one instead.', array( 'status' => 409 ) );
        // The updated hook closes the entry and writes the log.
        $result = TwellerFlow2_Session::update( $session->id, array( 'session_date' => $p['from_date'], 'session_time' => $p['from_time'] ) );
        return $result === false ? new WP_Error( 'save_failed', 'Could not restore the date.', array( 'status' => 500 ) ) : $p;
    }

    /** Any save that gives a session a (different) date, wherever it came from. */
    public static function on_session_updated( $id, $data = array(), $before = null ) {
        if ( ! $before || ( ! array_key_exists( 'session_date', $data ) && ! array_key_exists( 'session_time', $data ) ) ) return;
        $now = TwellerFlow2_Session::get( $id );
        if ( ! $now || empty( $now->session_date ) ) return; // being put on hold: hold() logs that itself

        $new = array( (string) $now->session_date, substr( (string) $now->session_time, 0, 5 ) );
        $old = array( (string) $before->session_date, substr( (string) $before->session_time, 0, 5 ) );
        $p   = self::pending( $id );
        if ( $p ) $old = array( $p['from_date'], substr( $p['from_time'], 0, 5 ) );
        elseif ( $new === $old || $old[0] === '' ) return;

        if ( $p ) {
            $all = self::all_pending();
            unset( $all[ (int) $id ] );
            update_option( self::OPT_PENDING, $all, false );
        }
        $days = (int) get_option( 'tweller_flow_2_delivery_days', 14 );
        TwellerFlow2_Session::update( $id, array( 'estimated_delivery' => date( 'Y-m-d', strtotime( $now->session_date . " + $days days" ) ) ) );
        self::log( $id, array(
            'type'      => $new === $old ? 'restored' : 'moved',
            'from_date' => $old[0], 'from_time' => $old[1],
            'to_date'   => $new[0], 'to_time'   => $new[1],
            'reason'    => '',
        ) );
    }

    public static function on_session_deleted( $id ) {
        delete_option( self::OPT_LOG . (int) $id );
        $all = self::all_pending();
        if ( isset( $all[ (int) $id ] ) ) {
            unset( $all[ (int) $id ] );
            update_option( self::OPT_PENDING, $all, false );
        }
    }

    /** The app's to-do list, longest-waiting first. Cancelled sessions are left out. */
    public static function pending_list() {
        $out = array();
        foreach ( self::all_pending() as $sid => $p ) {
            $s = TwellerFlow2_Session::get( (int) $sid );
            if ( ! $s || (string) $s->current_stage === 'cancelled' ) continue;
            $out[] = array_merge( $p, array(
                'tracking_code' => $s->tracking_code,
                'client_name'   => $s->client_name,
                'client_phone'  => (string) $s->client_phone,
                'current_stage' => $s->current_stage,
                'shoot'         => TwellerFlow2_Photo_Automation::shoot_info( $s ),
            ) );
        }
        usort( $out, function ( $a, $b ) { return strcmp( $a['requested_at'], $b['requested_at'] ); } );
        return $out;
    }
}
