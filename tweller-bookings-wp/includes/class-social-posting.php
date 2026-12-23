<?php
if ( ! defined( 'ABSPATH' ) ) exit;

/**
 * Posting client photos to the studio's social media — from the app.
 *
 * Each client chose at booking how their photos may be shared
 * (TwellerFlow2_Image_Consent): none, up to 5, or as many as the studio
 * likes. The app's "Post or save photos" screen reads the limit from here
 * and records what was actually shared, so "up to 5" holds across every
 * time the studio posts from that gallery — not just within one go.
 *
 * Bookings made before the consent question existed have no choice on
 * record; they are treated as "up to 5", the standard, and flagged as such.
 */
class TwellerFlow2_Social_Posting {

    const LIMITED_MAX = 5;
    const OPT_LOG     = 'tweller_social_portal_log';
    const OPT_POSTED  = 'tweller_social_posted_'; // + session id => [photo_id => time]

    public static function init() {
        add_action( 'rest_api_init', array( __CLASS__, 'register_routes' ) );
    }

    public static function register_routes() {
        register_rest_route( 'tweller-flow-2/v1', '/automation/gallery/(?P<code>[a-zA-Z0-9\-]+)/posted', array(
            'methods'             => 'POST',
            'callback'            => array( __CLASS__, 'rest_mark_posted' ),
            'permission_callback' => array( 'TwellerFlow2_Photo_Automation', 'verify_api_key' ),
        ) );
    }

    /** Photo ids already shared from this session, keyed id => unix time. */
    public static function posted( $session_id ) {
        $p = get_option( self::OPT_POSTED . (int) $session_id, array() );
        return is_array( $p ) ? $p : array();
    }

    /**
     * What the studio may do with this client's photos.
     *
     * @return array{choice:string, label:string, limit:int|null, posted:int[], remaining:int|null, recorded:bool}
     *         limit/remaining null = no cap; 0 = do not post.
     */
    public static function info( $session ) {
        $choice = class_exists( 'TwellerFlow2_Image_Consent' ) ? TwellerFlow2_Image_Consent::get( $session->id ) : '';
        $recorded = $choice !== '';
        if ( ! $recorded ) $choice = 'limited';

        if ( $choice === 'declined' ) {
            $limit = 0;
            $label = 'Do not post — client asked for privacy';
        } elseif ( $choice === 'unlimited' ) {
            $limit = null;
            $label = 'OK to post — as many as you like';
        } else {
            $limit = self::LIMITED_MAX;
            $label = $recorded ? 'OK to post — up to ' . self::LIMITED_MAX . ' photos' : 'Not recorded (older booking) — treat as up to ' . self::LIMITED_MAX;
        }

        $posted = array_map( 'intval', array_keys( self::posted( $session->id ) ) );
        return array(
            'choice'    => $choice,
            'label'     => $label,
            'limit'     => $limit,
            'posted'    => $posted,
            'remaining' => $limit === null ? null : max( 0, $limit - count( $posted ) ),
            'recorded'  => $recorded,
        );
    }

    /** App: record photos that were just shared out. Enforces the limit. */
    public static function rest_mark_posted( $request ) {
        $session = TwellerFlow2_Session::get_by_code( sanitize_text_field( $request['code'] ) );
        if ( ! $session ) {
            return new WP_Error( 'not_found', 'Session not found', array( 'status' => 404 ) );
        }

        $ids = $request->get_param( 'photo_ids' );
        if ( ! is_array( $ids ) ) $ids = explode( ',', (string) $ids );
        $ids = array_values( array_unique( array_filter( array_map( 'intval', $ids ) ) ) );
        if ( ! $ids ) {
            return new WP_Error( 'no_photos', 'No photos given.', array( 'status' => 400 ) );
        }

        $done = self::claim( $session, $ids );
        if ( is_wp_error( $done ) ) return $done;

        return rest_ensure_response( array( 'ok' => true, 'social' => self::info( $session ) ) );
    }

    /**
     * Count photos as posted, within the client's limit. The app and the social
     * portal both come through here, one at a time, so together they cannot go
     * over it. Photos already counted are free.
     *
     * @param string $who Name for the download log (portal downloads only).
     * @return true|WP_Error
     */
    public static function claim( $session, $ids, $who = '' ) {
        global $wpdb;
        $lock = 'tweller_post_' . md5( DB_NAME . $wpdb->prefix );
        if ( ! $wpdb->get_var( $wpdb->prepare( 'SELECT GET_LOCK(%s, 10)', $lock ) ) ) {
            return new WP_Error( 'busy', 'The website is busy. Try again in a moment.', array( 'status' => 503 ) );
        }
        // Read what another request may just have written, not this one's copy.
        wp_cache_delete( self::OPT_POSTED . (int) $session->id, 'options' );
        wp_cache_delete( 'notoptions', 'options' );
        wp_cache_delete( self::OPT_LOG, 'options' );
        $r = self::claim_locked( $session, $ids, $who );
        $wpdb->query( $wpdb->prepare( 'SELECT RELEASE_LOCK(%s)', $lock ) );
        return $r;
    }

    private static function claim_locked( $session, $ids, $who ) {
        global $wpdb;
        $ours = array_map( 'intval', $wpdb->get_col( $wpdb->prepare( "SELECT id FROM {$wpdb->prefix}tweller_gallery_photos WHERE session_id = %d", $session->id ) ) );
        if ( ! $ids || array_diff( $ids, $ours ) ) {
            return new WP_Error( 'no_photos', 'Those photos are not in this album.', array( 'status' => 400 ) );
        }
        $info   = self::info( $session );
        $posted = self::posted( $session->id );
        $new    = array_values( array_diff( $ids, array_keys( $posted ) ) );

        if ( $info['limit'] === 0 ) {
            return new WP_Error( 'declined', 'This client asked for their photos not to be posted.', array( 'status' => 403 ) );
        }
        if ( $info['limit'] !== null && count( $new ) > $info['remaining'] ) {
            return new WP_Error( 'over_limit', sprintf( 'This client allows %d posted photos; %d already used.', $info['limit'], count( $posted ) ), array( 'status' => 403 ) );
        }
        if ( ! $new ) return true;

        foreach ( $new as $id ) $posted[ $id ] = time();
        update_option( self::OPT_POSTED . (int) $session->id, $posted, false );
        if ( $who !== '' ) {
            $log   = (array) get_option( self::OPT_LOG, array() );
            $log[] = array( 'who' => $who, 'session' => (int) $session->id, 'ids' => $new, 'at' => current_time( 'mysql' ) );
            update_option( self::OPT_LOG, array_slice( $log, -300 ), false );
        }
        return true;
    }

    /**
     * Recent delivered galleries the studio may post from, newest first —
     * the app's "Ready to post" list.
     */
    public static function ready_list( $limit = 8 ) {
        global $wpdb;
        $table = $wpdb->prefix . TWELLER_FLOW_2_TABLE_SESSIONS;
        $rows  = $wpdb->get_results(
            "SELECT * FROM $table WHERE current_stage IN ('uploaded','delivered') ORDER BY updated_at DESC LIMIT 40"
        );
        $out = array();
        foreach ( (array) $rows as $s ) {
            $info = self::info( $s );
            if ( $info['limit'] === 0 || $info['remaining'] === 0 ) continue;
            $out[] = array(
                'tracking_code' => $s->tracking_code,
                'client_name'   => $s->client_name,
                'session_type'  => TwellerFlow2_Photo_Automation::shoot_info( $s )['type'],
                'session_date'  => $s->session_date,
                'label'         => $info['label'],
                'remaining'     => $info['remaining'],
                'posted'        => count( $info['posted'] ),
                'photos'        => TwellerFlow2_Photo_Automation::postable_pictures( $s, $info['posted'] ),
            );
            if ( count( $out ) >= $limit ) break;
        }
        return $out;
    }
}
