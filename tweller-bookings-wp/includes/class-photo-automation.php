<?php
/**
 * Photo Automation — WordPress-side integration with local folder watcher
 */
if ( ! defined( 'ABSPATH' ) ) exit;

class TwellerFlow2_Photo_Automation {

    public static function init() {
        add_action( 'rest_api_init', array( __CLASS__, 'register_rest_routes' ) );
        add_action( 'tweller_flow_2_session_created', array( __CLASS__, 'on_session_created' ), 10, 2 );
    }

    public static function register_rest_routes() {
        // Local agent advances a session's stage (allow GET+POST — some hosts block POST to REST API)
        register_rest_route( 'tweller-flow-2/v1', '/automation/advance', array(
            'methods'  => array( 'GET', 'POST' ),
            'callback' => array( __CLASS__, 'rest_advance_stage' ),
            'permission_callback' => array( __CLASS__, 'verify_api_key' ),
        ));

        // Local agent queries sessions by date (for folder-to-session matching)
        register_rest_route( 'tweller-flow-2/v1', '/automation/sessions', array(
            'methods'  => 'GET',
            'callback' => array( __CLASS__, 'rest_sessions_by_date' ),
            'permission_callback' => array( __CLASS__, 'verify_api_key' ),
        ));

        // Get automation status for a session
        register_rest_route( 'tweller-flow-2/v1', '/automation/status/(?P<code>[a-zA-Z0-9\-]+)', array(
            'methods'  => 'GET',
            'callback' => array( __CLASS__, 'rest_get_status' ),
            'permission_callback' => function() {
                return current_user_can( 'manage_options' );
            },
        ));

        // LR plugin: find-or-create a session (for last-minute / unregistered shoots)
        register_rest_route( 'tweller-flow-2/v1', '/automation/create-session', array(
            'methods'  => array( 'GET', 'POST' ),
            'callback' => array( __CLASS__, 'rest_create_session' ),
            'permission_callback' => array( __CLASS__, 'verify_api_key' ),
        ));

        // Mobile app: pipeline overview for the dashboard
        register_rest_route( 'tweller-flow-2/v1', '/automation/overview', array(
            'methods'  => 'GET',
            'callback' => array( __CLASS__, 'rest_overview' ),
            'permission_callback' => array( __CLASS__, 'verify_api_key' ),
        ));

        // Mobile app: full session detail — info, timeline, culling, gallery
        register_rest_route( 'tweller-flow-2/v1', '/automation/session/(?P<code>[a-zA-Z0-9\-]+)', array(
            'methods'  => 'GET',
            'callback' => array( __CLASS__, 'rest_session_detail' ),
            'permission_callback' => array( __CLASS__, 'verify_api_key' ),
        ));

        // Mobile app: update editable session fields (payment status, notes)
        register_rest_route( 'tweller-flow-2/v1', '/automation/session/(?P<code>[a-zA-Z0-9\-]+)/update', array(
            'methods'  => 'POST',
            'callback' => array( __CLASS__, 'rest_session_update' ),
            'permission_callback' => array( __CLASS__, 'verify_api_key' ),
        ));

        // Mobile app: approve or reject a client's bank-transfer receipt —
        // the same action the studio takes in wp-admin, from the phone.
        register_rest_route( 'tweller-flow-2/v1', '/automation/session/(?P<code>[a-zA-Z0-9\-]+)/verify-receipt', array(
            'methods'  => 'POST',
            'callback' => array( __CLASS__, 'rest_verify_receipt' ),
            'permission_callback' => array( __CLASS__, 'verify_api_key' ),
        ));

        // Mobile app: delete a session and every file that belongs to it
        // Mobile app: cancel a booking (keeps the record, frees the slot, removes
        // the Google Calendar event) — or reinstate it with undo=1.
        register_rest_route( 'tweller-flow-2/v1', '/automation/session/(?P<code>[a-zA-Z0-9\-]+)/included', array(
            'methods'  => 'POST',
            'callback' => array( 'TwellerFlow2_Studio', 'rest_included' ),
            'permission_callback' => array( __CLASS__, 'verify_api_key' ),
        ));
        register_rest_route( 'tweller-flow-2/v1', '/automation/session/(?P<code>[a-zA-Z0-9\-]+)/cancel', array(
            'methods'  => 'POST',
            'callback' => array( __CLASS__, 'rest_session_cancel' ),
            'permission_callback' => array( __CLASS__, 'verify_api_key' ),
        ));

        register_rest_route( 'tweller-flow-2/v1', '/automation/session/(?P<code>[a-zA-Z0-9\-]+)/delete', array(
            'methods'  => 'POST',
            'callback' => array( __CLASS__, 'rest_session_delete' ),
            'permission_callback' => array( __CLASS__, 'verify_api_key' ),
        ));

        // Mobile app: reschedule with the new date still to be decided — or put
        // the original date back with undo=1.
        register_rest_route( 'tweller-flow-2/v1', '/automation/session/(?P<code>[a-zA-Z0-9\-]+)/reschedule-later', array(
            'methods'  => 'POST',
            'callback' => array( __CLASS__, 'rest_reschedule_later' ),
            'permission_callback' => array( __CLASS__, 'verify_api_key' ),
        ));

        // Mobile app: every gallery that is ready or sent, with photos for its cover
        register_rest_route( 'tweller-flow-2/v1', '/automation/albums', array(
            'methods'  => 'GET',
            'callback' => array( __CLASS__, 'rest_albums' ),
            'permission_callback' => array( __CLASS__, 'verify_api_key' ),
        ));

        // Mobile app: manage the delivery gallery (list / delete photos / cover)
        register_rest_route( 'tweller-flow-2/v1', '/automation/gallery/(?P<code>[a-zA-Z0-9\-]+)', array(
            'methods'  => 'GET',
            'callback' => array( __CLASS__, 'rest_gallery_list' ),
            'permission_callback' => array( __CLASS__, 'verify_api_key' ),
        ));
        register_rest_route( 'tweller-flow-2/v1', '/automation/gallery/(?P<code>[a-zA-Z0-9\-]+)/photo-delete', array(
            'methods'  => 'POST',
            'callback' => array( __CLASS__, 'rest_gallery_photo_delete' ),
            'permission_callback' => array( __CLASS__, 'verify_api_key' ),
        ));
        register_rest_route( 'tweller-flow-2/v1', '/automation/gallery/(?P<code>[a-zA-Z0-9\-]+)/cover', array(
            'methods'  => 'POST',
            'callback' => array( __CLASS__, 'rest_gallery_cover' ),
            'permission_callback' => array( __CLASS__, 'verify_api_key' ),
        ));
    }

    /** Delete a session plus its gallery photos, culling proofs and options. */
    public static function rest_session_delete( $request ) {
        $code    = sanitize_text_field( $request['code'] );
        $confirm = sanitize_text_field( $request->get_param( 'confirm' ) ?? '' );
        if ( $confirm !== 'DELETE' ) {
            return new WP_Error( 'confirm_required', 'Pass confirm=DELETE to delete a session', array( 'status' => 400 ) );
        }

        $session = TwellerFlow2_Session::get_by_code( $code );
        if ( ! $session ) {
            return new WP_Error( 'not_found', 'Session not found', array( 'status' => 404 ) );
        }

        global $wpdb;

        // Gallery files + rows
        if ( class_exists( 'TwellerFlow2_Gallery' ) ) {
            TwellerFlow2_Gallery::delete_photo_files( $code, TwellerFlow2_Gallery::get_photos( $session->id ) );
            self::delete_dir( TwellerFlow2_Gallery::get_gallery_dir( $code ) );
            $wpdb->delete( $wpdb->prefix . 'tweller_gallery_photos', array( 'session_id' => $session->id ) );
            delete_option( 'tweller_gallery_pw_' . $session->id );
            delete_option( 'tweller_album_numbers_' . $session->id );
            delete_option( 'tweller_album_numbers_' . $session->id . '_originals' );
            delete_option( 'tweller_gallery_cover_' . $session->id );
            delete_option( 'tweller_gallery_cover_pos_' . $session->id );
        }

        // Culling proofs + selections + flags
        if ( class_exists( 'TwellerFlow2_Culling' ) ) {
            TwellerFlow2_Culling::delete_proof_files( TwellerFlow2_Culling::get_proofs( $session->id ) );
            self::delete_dir( TwellerFlow2_Culling::get_proof_dir( $code ) );
            $wpdb->delete( $wpdb->prefix . 'tweller_culling_proofs', array( 'session_id' => $session->id ) );
            $wpdb->delete( $wpdb->prefix . 'tweller_culling_selections', array( 'session_id' => $session->id ) );
            delete_option( 'tweller_culling_enabled_' . $session->id );
            delete_option( 'tweller_culling_submitted_' . $session->id );
            delete_option( 'tweller_culling_ready_' . $session->id );
            delete_option( 'tweller_culling_upsell_' . $session->id );
            delete_option( 'tweller_culling_pw_' . $session->id );
            delete_option( 'tweller_culling_included_' . $session->id );
        }

        delete_option( 'tf_receipt_' . $session->id );

        // Session row + stage history + notifications (also fires the
        // session-deleted action other integrations listen to)
        TwellerFlow2_Session::delete( $session->id );
        do_action( 'tweller_flow_2_session_deleted', $session->id, $session );

        return rest_ensure_response( array( 'ok' => true, 'deleted' => $code ) );
    }

    /** Recursively delete an uploads directory (guarded to wp uploads). */
    private static function delete_dir( $dir ) {
        $uploads = wp_upload_dir();
        if ( ! $dir || strpos( $dir, $uploads['basedir'] ) !== 0 || ! is_dir( $dir ) ) return;
        $files = new RecursiveIteratorIterator(
            new RecursiveDirectoryIterator( $dir, RecursiveDirectoryIterator::SKIP_DOTS ),
            RecursiveIteratorIterator::CHILD_FIRST
        );
        foreach ( $files as $f ) {
            $f->isDir() ? @rmdir( $f->getRealPath() ) : @unlink( $f->getRealPath() );
        }
        @rmdir( $dir );
    }

    /** Gallery listing for the app — not stage-gated like the client route. */
    public static function rest_gallery_list( $request ) {
        $code    = sanitize_text_field( $request['code'] );
        $session = TwellerFlow2_Session::get_by_code( $code );
        if ( ! $session || ! class_exists( 'TwellerFlow2_Gallery' ) ) {
            return new WP_Error( 'not_found', 'Session not found', array( 'status' => 404 ) );
        }

        $photos = TwellerFlow2_Gallery::get_photos( $session->id );
        $list   = array();
        foreach ( $photos as $p ) {
            $urls   = TwellerFlow2_Gallery::photo_urls( $code, $p );
            $list[] = array(
                'id'        => (int) $p->id,
                'filename'  => $p->filename,
                'url'       => $urls['url'],
                'thumb_url' => $urls['thumb_url'],
                'category'  => $p->category ?? '',
            );
        }

        return rest_ensure_response( array(
            'ok'      => true,
            'photos'  => $list,
            'count'   => count( $list ),
            'cover'   => TwellerFlow2_Gallery::get_cover( $session ),
            'stage'   => $session->current_stage,
            // Posting rules for the app's "Post or save photos" screen.
            'social'  => class_exists( 'TwellerFlow2_Social_Posting' ) ? TwellerFlow2_Social_Posting::info( $session ) : null,
            'client_name'  => $session->client_name,
            'session_type' => TwellerFlow2_Session::session_type_label( $session ),
        ));
    }

    /** Delete one or more gallery photos (files + rows). */
    public static function rest_gallery_photo_delete( $request ) {
        $code    = sanitize_text_field( $request['code'] );
        $session = TwellerFlow2_Session::get_by_code( $code );
        if ( ! $session ) {
            return new WP_Error( 'not_found', 'Session not found', array( 'status' => 404 ) );
        }

        $ids = $request->get_param( 'photo_ids' );
        if ( ! is_array( $ids ) ) {
            $ids = array_filter( array_map( 'trim', explode( ',', (string) $request->get_param( 'photo_ids' ) ) ) );
        }
        if ( empty( $ids ) ) {
            return new WP_Error( 'no_ids', 'photo_ids required', array( 'status' => 400 ) );
        }

        global $wpdb;
        $table   = $wpdb->prefix . 'tweller_gallery_photos';
        $deleted = 0;
        $gone    = array();

        foreach ( $ids as $photo_id ) {
            $photo_id = intval( $photo_id );
            $photo = $wpdb->get_row( $wpdb->prepare(
                "SELECT * FROM $table WHERE id = %d AND session_id = %d", $photo_id, $session->id
            ));
            if ( ! $photo ) continue;
            $gone[] = $photo;
            $wpdb->delete( $table, array( 'id' => $photo_id ) );
            $deleted++;
        }
        TwellerFlow2_Gallery::delete_photo_files( $code, $gone );

        return rest_ensure_response( array( 'ok' => true, 'deleted' => $deleted ) );
    }

    /** Set the gallery cover photo and/or focal position from the app. */
    public static function rest_gallery_cover( $request ) {
        $code    = sanitize_text_field( $request['code'] );
        $session = TwellerFlow2_Session::get_by_code( $code );
        if ( ! $session ) {
            return new WP_Error( 'not_found', 'Session not found', array( 'status' => 404 ) );
        }

        $photo_id = intval( $request->get_param( 'photo_id' ) ?? 0 );
        $pos_x    = $request->get_param( 'pos_x' );
        $pos_y    = $request->get_param( 'pos_y' );

        if ( $photo_id ) {
            update_option( 'tweller_gallery_cover_' . $session->id, $photo_id );
        }
        if ( $pos_x !== null && $pos_y !== null ) {
            $pos_x = max( 0, min( 100, floatval( $pos_x ) ) );
            $pos_y = max( 0, min( 100, floatval( $pos_y ) ) );
            update_option( 'tweller_gallery_cover_pos_' . $session->id, round( $pos_x, 1 ) . ',' . round( $pos_y, 1 ) );
        }

        TwellerFlow2_Gallery::generate_og_image( $session );

        return rest_ensure_response( array( 'ok' => true, 'cover' => TwellerFlow2_Gallery::get_cover( $session ) ) );
    }

    /**
     * Dashboard payload for the mobile app: how many sessions sit at each
     * stage, who's shooting next, and which sessions are waiting on the
     * photographer (selections in, receipt to verify).
     */
    public static function rest_overview( $request ) {
        global $wpdb;
        $table = $wpdb->prefix . TWELLER_FLOW_2_TABLE_SESSIONS;

        $stage_counts = TwellerFlow2_Session::get_stage_counts();

        $today = current_time( 'Y-m-d' );
        $upcoming = $wpdb->get_results( $wpdb->prepare(
            "SELECT * FROM $table WHERE session_date >= %s AND current_stage NOT IN ('delivered','cancelled')
             ORDER BY session_date ASC, session_time ASC LIMIT 5",
            $today
        ));
        $upcoming = array_map( function ( $s ) {
            return array(
                'id'            => $s->id,
                'tracking_code' => $s->tracking_code,
                'client_name'   => $s->client_name,
                'package_type'  => $s->package_type,
                'session_date'  => $s->session_date,
                'session_time'  => $s->session_time,
                'location'      => $s->location,
                'current_stage' => $s->current_stage,
                'shoot'         => self::shoot_info( $s ),
            );
        }, $upcoming ?: array() );

        // Clients who have picked, and whose RAW files are not all in the storage bucket
        $raws = TwellerFlow2_Raws::wanted( (array) $wpdb->get_results( "SELECT id, current_stage FROM $table WHERE current_stage NOT IN ('uploaded','delivered','cancelled') ORDER BY session_date DESC LIMIT 100" ) );
        $raws_wanted = array();
        foreach ( $raws as $id => $missing ) {
            $s = TwellerFlow2_Session::get( $id );
            $raws_wanted[] = array( 'tracking_code' => $s->tracking_code, 'client_name' => $s->client_name, 'session_date' => $s->session_date, 'missing' => $missing );
        }

        // Sessions needing the photographer's attention
        $attention = array();
        $active = $wpdb->get_results(
            "SELECT id, tracking_code, client_name, package_type, session_date, current_stage, payment_status
             FROM $table WHERE current_stage NOT IN ('delivered','cancelled') ORDER BY session_date DESC LIMIT 50"
        );
        foreach ( $active as $s ) {
            $reasons = array();
            if ( $s->payment_status === 'verifying' ) {
                $reasons[] = 'Receipt to verify';
            }
            if ( get_option( 'tweller_culling_submitted_' . $s->id, false )
                 && ! in_array( $s->current_stage, array( 'edited', 'exporting', 'exported', 'uploading', 'uploaded' ), true ) ) {
                $reasons[] = 'Selections in — ready to edit';
            }
            if ( $s->current_stage === 'culling' && class_exists( 'TwellerFlow2_Culling' )
                 && ! get_option( 'tweller_culling_submitted_' . $s->id, false ) ) {
                $reasons[] = 'Client choosing photos';
            }
            if ( $reasons ) {
                $attention[] = array(
                    'tracking_code' => $s->tracking_code,
                    'client_name'   => $s->client_name,
                    'session_date'  => $s->session_date,
                    'current_stage' => $s->current_stage,
                    'reasons'       => $reasons,
                );
            }
        }

        return rest_ensure_response( array(
            'ok'            => true,
            'stage_counts'  => $stage_counts,
            'active_count'  => TwellerFlow2_Session::count_active(),
            'total_count'   => array_sum( $stage_counts ),
            'upcoming'      => $upcoming,
            'reschedules'   => TwellerFlow2_Reschedules::pending_list(),
            'originals'     => TwellerFlow2_Originals::todo(),
            'raws_wanted'   => $raws_wanted,
            'attention'     => $attention,
            'booking_url'   => self::get_booking_page_url(),
            // Per-session links for the app's "Share booking link" picker.
            'booking_links' => class_exists( 'TwellerFlow2_Booking_Links' ) ? TwellerFlow2_Booking_Links::all_links() : array(),
            // The app's share picker offers the gift card page too, while gift cards are on sale.
            'gift_card_url' => ( class_exists( 'TwellerFlow2_Gift_Cards' ) && TwellerFlow2_Gift_Cards::selling() ) ? TwellerFlow2_Gift_Cards::page_url() : '',
            'social_ready'  => class_exists( 'TwellerFlow2_Social_Posting' ) ? TwellerFlow2_Social_Posting::ready_list() : array(),
            'packages'      => self::get_packages_list(),
            'session_types' => self::session_types_list(),
            'trees'         => TwellerFlow2_Trees::app_summary(),
        ));
    }

    /** What was booked, in words: session type, package and backdrop. */
    public static function shoot_info( $session ) {
        static $packages = null;
        if ( $packages === null ) $packages = (array) get_option( 'tweller_flow_2_packages', array() );
        $key = (string) $session->package_type;
        $pkg = $packages[ $key ] ?? array();
        return array(
            'type'     => self::type_name( $session ),
            'package'  => $pkg['name'] ?? ucwords( str_replace( '_', ' ', $key ) ),
            'minutes'  => (int) ( $pkg['duration'] ?? 0 ),
            'images'   => $pkg ? TwellerFlow2_Studio::included_info( $session )['included'] : 0,
            'choice'   => $pkg ? TwellerFlow2_Studio::choice_line( $session ) : '',
            'backdrop' => class_exists( 'TwellerFlow2_Backdrop_Edits' ) ? TwellerFlow2_Backdrop_Edits::summary( $session ) : null,
        );
    }

    /** Reschedule without a new date yet (or undo=1 to keep the original date). */
    public static function rest_reschedule_later( $request ) {
        $session = TwellerFlow2_Session::get_by_code( sanitize_text_field( $request['code'] ) );
        if ( ! $session ) {
            return new WP_Error( 'not_found', 'Session not found', array( 'status' => 404 ) );
        }
        $undo   = ! empty( $request->get_param( 'undo' ) );
        $reason = sanitize_textarea_field( $request->get_param( 'reason' ) ?? '' );
        $result = $undo ? TwellerFlow2_Reschedules::restore( $session ) : TwellerFlow2_Reschedules::hold( $session, $reason );
        if ( is_wp_error( $result ) ) return $result;

        $when = self::when_label( $result['from_date'], $result['from_time'] );
        TwellerFlow2_Session::record_stage_history(
            $session->id, $session->current_stage, $session->current_stage_index,
            $undo ? '[Mobile] Kept the original date: ' . $when
                  : '[Mobile] To be rescheduled, was ' . $when . ( $reason !== '' ? ' — ' . $reason : '' )
        );
        return rest_ensure_response( array(
            'ok'       => true,
            'pending'  => TwellerFlow2_Reschedules::pending( $session->id ),
            'calendar' => self::calendar_status( $session->id ),
        ) );
    }

    /**
     * Every album with photos in it, most recently delivered (or, until then,
     * uploaded) first. When the studio picked a cover, that is the only
     * candidate; otherwise the first few photos go along and the app shows
     * the one with the clearest faces.
     */
    public static function rest_albums( $request ) {
        global $wpdb;
        if ( ! class_exists( 'TwellerFlow2_Gallery' ) ) return rest_ensure_response( array( 'ok' => true, 'albums' => array() ) );
        $table   = $wpdb->prefix . TWELLER_FLOW_2_TABLE_SESSIONS;
        $history = $wpdb->prefix . TWELLER_FLOW_2_TABLE_STAGE_HISTORY;
        $photos  = $wpdb->prefix . 'tweller_gallery_photos';
        // The first "delivered" entry: later ones are notes on a delivered shoot.
        // Bought originals are added afterwards and must not count as a new upload.
        $rows = $wpdb->get_results( "SELECT s.*, g.n AS gallery_n, g.uploaded AS gallery_at,
                ( SELECT MIN( h.timestamp ) FROM $history h WHERE h.session_id = s.id AND h.stage = 'delivered' ) AS delivered_at
            FROM $table s
            JOIN ( SELECT session_id, COUNT(*) AS n, MAX( CASE WHEN category = 'originals' THEN NULL ELSE uploaded_at END ) AS uploaded FROM $photos GROUP BY session_id ) g ON g.session_id = s.id
            WHERE s.current_stage <> 'cancelled'" );
        foreach ( (array) $rows as $s ) {
            $s->is_sent = $s->current_stage === 'delivered';
            $s->when    = (string) ( ( $s->is_sent ? $s->delivered_at : '' ) ?: ( $s->gallery_at ?: $s->session_date ) );
        }
        usort( $rows, function ( $a, $b ) { return strcmp( $b->when, $a->when ) ?: (int) $b->id - (int) $a->id; } );

        $out = array();
        foreach ( array_slice( $rows, 0, 300 ) as $s ) {
            $out[] = array(
                'tracking_code' => $s->tracking_code,
                'client_name'   => $s->client_name,
                'session_date'  => $s->session_date,
                'current_stage' => $s->current_stage,
                'photo_count'   => (int) $s->gallery_n,
                'shoot'         => self::shoot_info( $s ),
                'album_date'    => $s->when,
            ) + self::album_pictures( $s );
        }
        return rest_ensure_response( array( 'ok' => true, 'albums' => $out ) );
    }

    /** Cover candidates for an album (only the studio's pick, if there is one), and its focus point. */
    public static function album_pictures( $s ) {
        global $wpdb;
        $photos   = $wpdb->prefix . 'tweller_gallery_photos';
        $cover_id = (int) get_option( 'tweller_gallery_cover_' . $s->id, 0 );
        $picked   = $cover_id ? $wpdb->get_results( $wpdb->prepare( "SELECT * FROM $photos WHERE id = %d AND session_id = %d", $cover_id, $s->id ) ) : array();
        if ( ! $picked ) {
            $picked = $wpdb->get_results( $wpdb->prepare( "SELECT * FROM $photos WHERE session_id = %d ORDER BY sort_order ASC LIMIT 6", $s->id ) );
        }
        $pos = array_map( 'floatval', explode( ',', (string) get_option( 'tweller_gallery_cover_pos_' . $s->id, '' ) ) );
        return array(
            'focus'  => count( $pos ) === 2 ? array( 'x' => $pos[0], 'y' => $pos[1] ) : null,
            'photos' => self::thumbs( $s, $picked ),
        );
    }

    private static function thumbs( $s, $rows ) {
        return array_map( function ( $p ) use ( $s ) {
            return array( 'id' => (int) $p->id, 'thumb' => TwellerFlow2_Gallery::photo_urls( $s->tracking_code, $p )['thumb_url'] );
        }, (array) $rows );
    }

    /** Photos to show on the app's Ready to post card: not posted yet, the cover first. */
    public static function postable_pictures( $s, $posted ) {
        global $wpdb;
        $rows = (array) $wpdb->get_results( $wpdb->prepare(
            "SELECT * FROM {$wpdb->prefix}tweller_gallery_photos WHERE session_id = %d ORDER BY ( id = %d ) DESC, sort_order ASC LIMIT 60",
            $s->id, (int) get_option( 'tweller_gallery_cover_' . $s->id, 0 )
        ) );
        $rows = array_filter( $rows, function ( $p ) use ( $posted ) { return ! in_array( (int) $p->id, $posted, true ); } );
        return self::thumbs( $s, array_slice( array_values( $rows ), 0, 5 ) );
    }

    /** Session types for the app's pickers: key and name. */
    public static function session_types_list() {
        $out = array();
        foreach ( (array) get_option( 'tweller_flow_2_session_types', array() ) as $key => $t ) {
            $out[] = array( 'key' => (string) $key, 'name' => $t['name'] ?? ucwords( str_replace( '_', ' ', (string) $key ) ) );
        }
        return $out;
    }

    /**
     * The session type, or, where none was recorded, the only type its package
     * can be booked under (a Christmas Mini is always a Christmas session).
     */
    private static function type_name( $session ) {
        $name = TwellerFlow2_Session::session_type_label( $session );
        if ( $name !== '' ) return $name;
        $hits = array();
        foreach ( (array) get_option( 'tweller_flow_2_session_types', array() ) as $key => $t ) {
            if ( in_array( (string) $session->package_type, (array) ( $t['allowed_packages'] ?? array() ), true ) ) $hits[] = $key;
        }
        return count( $hits ) === 1 ? TwellerFlow2_Session::session_type_label( (string) $hits[0] ) : '';
    }

    /** Packages as a flat list for the app's New Booking form. */
    public static function get_packages_list() {
        $packages = get_option( 'tweller_flow_2_packages', array() );
        $out = array();
        foreach ( (array) $packages as $key => $pkg ) {
            $out[] = array(
                'key'   => $key,
                'name'  => $pkg['name'] ?? ucfirst( (string) $key ),
                'price' => floatval( $pkg['price'] ?? 0 ),
            );
        }
        return $out;
    }

    /**
     * Everything the mobile session screen shows: the full session row,
     * stage timeline, culling + gallery status, selections, receipt info.
     */
    public static function rest_session_detail( $request ) {
        $code    = sanitize_text_field( $request['code'] );
        $session = TwellerFlow2_Session::get_by_code( $code );
        if ( ! $session ) {
            return new WP_Error( 'not_found', 'Session not found', array( 'status' => 404 ) );
        }

        $stages_conf = TwellerFlow2_Database::get_stages();
        $stage_keys  = TwellerFlow2_Database::get_stage_keys();
        $stages = array();
        foreach ( $stage_keys as $i => $key ) {
            $stages[] = array(
                'key'    => $key,
                'label'  => $stages_conf[ $key ]['label'] ?? ucfirst( $key ),
                'notify' => ! empty( $stages_conf[ $key ]['notify'] ),
            );
        }

        $timeline = array();
        foreach ( TwellerFlow2_Session::get_history( $session->id ) as $h ) {
            $timeline[] = array(
                'stage'       => $h->stage,
                'stage_index' => (int) $h->stage_index,
                'label'       => $stages_conf[ $h->stage ]['label'] ?? ucfirst( $h->stage ),
                'timestamp'   => $h->timestamp,
                'notes'       => $h->notes,
            );
        }

        $culling    = null;
        $selections = array();
        if ( class_exists( 'TwellerFlow2_Culling' ) ) {
            $culling = TwellerFlow2_Culling::get_summary( $session->id );
            // A few of the uploaded photos, and when the last one came in.
            $culling['preview'] = array();
            $culling['last_at'] = '';
            if ( $culling['proof_count'] ) {
                $proofs = TwellerFlow2_Culling::get_proofs( $session->id );
                foreach ( array_slice( $proofs, 0, 5 ) as $p ) {
                    $culling['preview'][] = array( 'id' => (int) $p->id, 'thumb' => TwellerFlow2_Culling::proof_urls( $code, $p )['thumb_url'] );
                }
                $culling['last_at'] = max( array_map( function ( $p ) { return (string) $p->uploaded_at; }, $proofs ) );
            }
            if ( ! empty( $culling['submitted'] ) ) {
                foreach ( TwellerFlow2_Culling::get_selections( $session->id ) as $sel ) {
                    $selections[] = array(
                        'filename' => $sel->filename,
                        'star'     => (int) $sel->star_rating,
                    );
                }
            }
        }

        $gallery = null;
        if ( class_exists( 'TwellerFlow2_Gallery' ) ) {
            $info = TwellerFlow2_Gallery::get_gallery_info( $session->id, $session->tracking_code );
            $gallery = array(
                'photo_count'   => $info['photo_count'],
                'total_size_mb' => $info['total_size_mb'],
                'has_password'  => $info['has_password'],
                'preview'       => array(),
            );
            // A few photos for the client screen, the cover first.
            if ( $info['photo_count'] ) {
                $cover = TwellerFlow2_Gallery::get_cover( $session );
                if ( $cover ) $gallery['preview'][] = array( 'id' => $cover['photo_id'], 'thumb' => $cover['thumb_url'] );
                foreach ( array_slice( TwellerFlow2_Gallery::get_photos( $session->id ), 0, 6 ) as $p ) {
                    if ( count( $gallery['preview'] ) >= 5 ) break;
                    if ( $cover && (int) $p->id === $cover['photo_id'] ) continue;
                    $gallery['preview'][] = array( 'id' => (int) $p->id, 'thumb' => TwellerFlow2_Gallery::photo_urls( $code, $p )['thumb_url'] );
                }
            }
        }

        $receipt     = get_option( 'tf_receipt_' . $session->id, null );
        $receipt_out = null;
        if ( is_array( $receipt ) ) {
            $receipt_out = array(
                'url'          => $receipt['url'] ?? '',
                'ocr'          => $receipt['ocr'] ?? '',
                'confirmed'    => ! empty( $receipt['confirmed'] ),
                'bank'         => $receipt['bank'] ?? '',
                'date'         => $receipt['date'] ?? '',
                'ref'          => $receipt['ref'] ?? '',
                // pending until the studio acts, then approved / rejected —
                // lets the app hide the approve card once it's been handled.
                'status'       => $receipt['status'] ?? 'pending',
                'processed_at' => $receipt['processed_at'] ?? '',
            );
        }

        $tracker_page = get_option( 'tweller_flow_2_tracker_page', '' );
        $links = array(
            'tracker' => $tracker_page ? $tracker_page . ( strpos( $tracker_page, '?' ) !== false ? '&' : '?' ) . 'code=' . $session->tracking_code : '',
            'culling' => class_exists( 'TwellerFlow2_Culling' ) ? TwellerFlow2_Culling::get_culling_page_url( $session->tracking_code ) : '',
            'gallery' => $session->gallery_url,
        );

        // Money context so the app can show "Balance due TT$X" on the
        // approval card without recomputing from stale fields.
        $total   = (float) $session->total_amount;
        $deposit = (float) $session->deposit_amount;
        $payment = array(
            'total'   => $total,
            'deposit' => $deposit,
            'balance' => max( 0, round( $total - $deposit, 2 ) ),
        );

        return rest_ensure_response( array(
            'ok'         => true,
            'session'    => $session,
            'stages'     => $stages,
            'timeline'   => $timeline,
            'culling'    => $culling,
            'choose'     => TwellerFlow2_Studio::included_info( $session ),   // how many photos they can choose
            'selections' => $selections,
            'gallery'    => $gallery,
            'receipt'    => $receipt_out,
            'payment'    => $payment,
            'links'      => $links,
            'session_type_label' => TwellerFlow2_Session::session_type_label( $session ),
            'shoot'      => self::shoot_info( $session ),
            'originals'  => TwellerFlow2_Originals::summary( $session ),
            'raws'       => TwellerFlow2_Raws::summary( $session->id ),
            'reschedule' => array(
                'pending' => TwellerFlow2_Reschedules::pending( $session->id ),
                'history' => TwellerFlow2_Reschedules::history( $session->id ),
            ),
            'social'     => class_exists( 'TwellerFlow2_Social_Posting' ) ? TwellerFlow2_Social_Posting::info( $session ) : null,
        ));
    }

    /**
     * Mobile app: approve or reject a bank-transfer receipt.
     *
     * Delegates to the same TwellerFlow2_Session::verify_receipt() the
     * wp-admin form uses, so approving from the phone does exactly what
     * approving from the desktop does — sets the amount, moves the booking
     * to Confirmed, emails the client their balance, and recolours the
     * calendar event.
     */
    public static function rest_verify_receipt( $request ) {
        $session = TwellerFlow2_Session::get_by_code( sanitize_text_field( $request['code'] ) );
        if ( ! $session ) {
            return new WP_Error( 'not_found', 'Session not found', array( 'status' => 404 ) );
        }

        $action = sanitize_text_field( (string) $request->get_param( 'action' ) );
        if ( ! in_array( $action, array( 'approve', 'reject' ), true ) ) {
            return new WP_Error( 'bad_action', 'action must be approve or reject', array( 'status' => 400 ) );
        }

        $amount = (float) $request->get_param( 'amount' );
        $result = TwellerFlow2_Session::verify_receipt( $session->id, $action, $amount );
        if ( is_wp_error( $result ) ) return $result;

        TwellerFlow2_Session::record_stage_history(
            $session->id, $session->current_stage, $session->current_stage_index,
            '[Mobile] Receipt ' . ( $action === 'approve' ? 'approved' : 'rejected' )
        );

        return rest_ensure_response( $result );
    }

    /** Update the fields the mobile app can edit. */
    public static function rest_session_update( $request ) {
        $code    = sanitize_text_field( $request['code'] );
        $session = TwellerFlow2_Session::get_by_code( $code );
        if ( ! $session ) {
            return new WP_Error( 'not_found', 'Session not found', array( 'status' => 404 ) );
        }

        $update  = array();
        $changed = array();

        $payment = sanitize_text_field( $request->get_param( 'payment_status' ) ?? '' );
        if ( $payment && in_array( $payment, array( 'pending', 'verifying', 'deposit', 'paid' ), true ) ) {
            $update['payment_status'] = $payment;
            $changed[] = 'payment: ' . $payment;
        }

        $notes = $request->get_param( 'notes' );
        if ( $notes !== null ) {
            $update['notes'] = sanitize_textarea_field( $notes );
            $changed[] = 'notes';
        }

        $type = $request->get_param( 'session_type' );
        if ( $type !== null ) {
            $type = sanitize_key( $type );
            if ( ! in_array( $type, array_column( self::session_types_list(), 'key' ), true ) ) {
                return new WP_Error( 'bad_type', 'Unknown session type', array( 'status' => 400 ) );
            }
            $update['session_type'] = $type;
            $changed[] = 'session type: ' . TwellerFlow2_Session::session_type_label( $type );
        }

        // Reschedule. Session::update() fires tweller_flow_2_session_updated
        // when the date/time really changes, and Google Calendar sync moves
        // the event from that hook — nothing calendar-specific needed here.
        $new_date = $request->get_param( 'session_date' );
        $new_time = $request->get_param( 'session_time' );
        $rescheduled = false;
        if ( $new_date !== null || $new_time !== null ) {
            if ( (string) $session->current_stage === 'cancelled' ) {
                return new WP_Error( 'cancelled', 'This session is cancelled — reinstate it before rescheduling.', array( 'status' => 409 ) );
            }
            if ( $new_date !== null ) {
                $new_date = sanitize_text_field( $new_date );
                $d = DateTime::createFromFormat( '!Y-m-d', $new_date );
                if ( ! $d || $d->format( 'Y-m-d' ) !== $new_date ) {
                    return new WP_Error( 'bad_date', 'session_date must be YYYY-MM-DD', array( 'status' => 400 ) );
                }
                $update['session_date'] = $new_date;
            }
            if ( $new_time !== null ) {
                $new_time = sanitize_text_field( $new_time );
                if ( $new_time !== '' && ! preg_match( '/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/', $new_time ) ) {
                    return new WP_Error( 'bad_time', 'session_time must be HH:MM (24h) or empty for all-day', array( 'status' => 400 ) );
                }
                $update['session_time'] = $new_time === '' ? '' : substr( $new_time, 0, 5 );
            }
            $old_when = self::when_label( $session->session_date, $session->session_time );
            $new_when = self::when_label(
                $update['session_date'] ?? $session->session_date,
                array_key_exists( 'session_time', $update ) ? $update['session_time'] : $session->session_time
            );
            if ( $old_when !== $new_when ) {
                $rescheduled = true;
                $changed[] = 'rescheduled from ' . $old_when . ' to ' . $new_when;
            } else {
                unset( $update['session_date'], $update['session_time'] );
            }
        }

        if ( empty( $update ) ) {
            return new WP_Error( 'nothing_to_update', 'No editable fields provided', array( 'status' => 400 ) );
        }

        TwellerFlow2_Session::update( $session->id, $update );
        TwellerFlow2_Session::record_stage_history(
            $session->id, $session->current_stage, $session->current_stage_index,
            '[Mobile] Updated ' . implode( ', ', $changed )
        );

        if ( isset( $update['payment_status'] ) ) {
            // Calendar sync flips the event color when payment lands
            do_action( 'tweller_flow_2_payment_updated', $session->id );
        }

        $emailed = false;
        if ( $rescheduled && ! empty( $request->get_param( 'notify' ) ) ) {
            $emailed = self::email_client_schedule_change( TwellerFlow2_Session::get( $session->id ), 'rescheduled', '' );
        }

        return rest_ensure_response( array(
            'ok'       => true,
            'updated'  => array_keys( $update ),
            'emailed'  => $emailed,
            'calendar' => $rescheduled ? self::calendar_status( $session->id ) : null,
        ) );
    }

    /**
     * Cancel a booking from the mobile app — or reinstate it (undo=1).
     *
     * Cancelling is not deleting: the row, payments, notes and history stay,
     * the stage becomes 'cancelled' (the stage it was at is remembered for
     * reinstating), the time slot opens up on the public booking page, and
     * the Google Calendar event is removed via the session_updated hook.
     * Refunds are not touched — handle money separately.
     */
    public static function rest_session_cancel( $request ) {
        $code    = sanitize_text_field( $request['code'] );
        $session = TwellerFlow2_Session::get_by_code( $code );
        if ( ! $session ) {
            return new WP_Error( 'not_found', 'Session not found', array( 'status' => 404 ) );
        }
        $undo   = ! empty( $request->get_param( 'undo' ) );
        $notify = ! empty( $request->get_param( 'notify' ) );
        $reason = sanitize_textarea_field( $request->get_param( 'reason' ) ?? '' );
        $prev_opt = 'tweller_cancelled_prev_stage_' . $session->id;
        $is_cancelled = ( (string) $session->current_stage === 'cancelled' );

        if ( $undo ) {
            if ( ! $is_cancelled ) {
                return new WP_Error( 'not_cancelled', 'This session is not cancelled.', array( 'status' => 409 ) );
            }
            $prev = get_option( $prev_opt, '' );
            $keys = TwellerFlow2_Database::get_stage_keys();
            if ( ! in_array( $prev, $keys, true ) ) $prev = 'booked';
            TwellerFlow2_Session::update( $session->id, array( 'current_stage' => $prev ) );
            delete_option( $prev_opt );
            TwellerFlow2_Session::record_stage_history( $session->id, $prev, $session->current_stage_index, '[Mobile] Reinstated' );
            return rest_ensure_response( array(
                'ok' => true, 'stage' => $prev, 'emailed' => false,
                'calendar' => self::calendar_status( $session->id ),
            ) );
        }

        if ( $is_cancelled ) {
            return new WP_Error( 'already_cancelled', 'This session is already cancelled.', array( 'status' => 409 ) );
        }

        update_option( $prev_opt, (string) $session->current_stage, false );
        TwellerFlow2_Session::update( $session->id, array( 'current_stage' => 'cancelled' ) );
        TwellerFlow2_Session::record_stage_history(
            $session->id, 'cancelled', $session->current_stage_index,
            '[Mobile] Cancelled' . ( $reason !== '' ? ' — ' . $reason : '' )
        );

        $emailed = $notify ? self::email_client_schedule_change( $session, 'cancelled', $reason ) : false;

        return rest_ensure_response( array(
            'ok' => true, 'stage' => 'cancelled', 'emailed' => $emailed,
            'calendar' => self::calendar_status( $session->id ),
        ) );
    }

    /** "Sat 14 Mar 2026, 2:00 PM" — for history notes and emails. */
    private static function when_label( $date, $time ) {
        if ( empty( $date ) ) return 'no date';
        $ts = strtotime( $date . ' ' . ( $time ?: '00:00' ) );
        return $time ? date( 'D j M Y, g:i A', $ts ) : date( 'D j M Y', $ts ) . ' (all day)';
    }

    /** Last calendar sync result for a session, so the app can say whether Google moved. */
    private static function calendar_status( $session_id ) {
        if ( ! class_exists( 'TwellerFlow2_Google_Calendar' ) || ! TwellerFlow2_Google_Calendar::is_ready() ) {
            return array( 'synced' => false, 'message' => 'Google Calendar is not connected.' );
        }
        $has_event = (bool) get_option( TwellerFlow2_Google_Calendar::EVENT_OPT_PREFIX . $session_id, '' );
        $s = TwellerFlow2_Session::get( $session_id );
        if ( $s && (string) $s->current_stage === 'cancelled' ) {
            return array( 'synced' => ! $has_event, 'message' => $has_event ? 'Calendar event could not be removed.' : 'Removed from Google Calendar.' );
        }
        if ( $s && empty( $s->session_date ) ) {
            return array( 'synced' => ! $has_event, 'message' => $has_event ? 'Calendar event could not be removed.' : 'Removed from Google Calendar.' );
        }
        return array( 'synced' => $has_event, 'message' => $has_event ? 'Google Calendar updated.' : 'Google Calendar sync failed — it will retry in 5 minutes.' );
    }

    /** Tell the client their session moved or was cancelled. */
    private static function email_client_schedule_change( $session, $kind, $reason ) {
        if ( ! $session || empty( $session->client_email ) || ! class_exists( 'TwellerFlow2_Notifications' ) ) return false;
        $N = 'TwellerFlow2_Notifications';
        $name = esc_html( $session->client_name );
        $why  = $reason !== '' ? "<p style='color:" . $N::C_TEXT . "; line-height:1.7;'>" . nl2br( esc_html( $reason ) ) . '</p>' : '';
        if ( $kind === 'rescheduled' ) {
            $packages = get_option( 'tweller_flow_2_packages', array() );
            $pkg_name = $packages[ $session->package_type ]['name'] ?? ucfirst( (string) $session->package_type );
            $subject  = 'Your session has been rescheduled';
            $body = "<h2 style='color:" . $N::C_BLACK . "; font-weight:600;'>Your session has a new date</h2>
                <p style='color:" . $N::C_TEXT . ";'>Hi {$name},</p>
                <p style='color:" . $N::C_TEXT . "; line-height:1.7;'>Your photo session has been moved. Here are the updated details:</p>
                " . $N::session_details_card( $session, $pkg_name ) . "
                " . $N::email_button_row( $N::get_tracker_url( $session->tracking_code ), 'View My Booking' ) . "
                <p style='color:" . $N::C_TEXT . ";'>If the new time doesn't work for you, just reply to this email.<br><br>Warm regards,<br><strong>The Tweller Studios Team</strong></p>";
        } else {
            $subject = 'Your session has been cancelled';
            $body = "<h2 style='color:" . $N::C_BLACK . "; font-weight:600;'>Your session has been cancelled</h2>
                <p style='color:" . $N::C_TEXT . ";'>Hi {$name},</p>
                <p style='color:" . $N::C_TEXT . "; line-height:1.7;'>Your photo session on <strong>" . esc_html( self::when_label( $session->session_date, $session->session_time ) ) . "</strong> has been cancelled.</p>
                {$why}
                <p style='color:" . $N::C_TEXT . ";'>If you have any questions, or would like to book a new date, just reply to this email.<br><br>Warm regards,<br><strong>The Tweller Studios Team</strong></p>";
        }
        return (bool) $N::send_email( $session, $subject, $body );
    }

    /** Resolve (and cache) the public booking page URL. */
    public static function get_booking_page_url() {
        $url = get_option( 'tweller_flow_2_booking_page', '' );
        if ( $url ) return $url;

        $existing = get_posts( array(
            'post_type'   => 'page',
            'post_status' => 'publish',
            's'           => '[tweller_booking]',
            'numberposts' => 1,
        ) );
        if ( ! empty( $existing ) ) {
            $url = get_permalink( $existing[0]->ID );
            update_option( 'tweller_flow_2_booking_page', $url );
        }
        return $url;
    }

    /**
     * Find-or-create a session from the Lightroom plugin.
     * If a session already exists for the same client name + date, it is
     * returned instead of creating a duplicate.
     */
    public static function rest_create_session( $request ) {
        $client_name  = sanitize_text_field( $request->get_param( 'client_name' ) );
        $client_email = sanitize_email( $request->get_param( 'client_email' ) ?? '' );
        $session_date = sanitize_text_field( $request->get_param( 'session_date' ) ?? '' );
        $package_type = sanitize_text_field( $request->get_param( 'package_type' ) ?? 'mini' );

        // Extended fields used by the mobile app's New Booking form
        $client_phone   = sanitize_text_field( $request->get_param( 'client_phone' ) ?? '' );
        $session_time   = sanitize_text_field( $request->get_param( 'session_time' ) ?? '' );
        $location       = sanitize_text_field( $request->get_param( 'location' ) ?? '' );
        $members_count  = intval( $request->get_param( 'members_count' ) ?? 1 );
        $total_amount   = floatval( $request->get_param( 'total_amount' ) ?? 0 );
        $deposit_amount = floatval( $request->get_param( 'deposit_amount' ) ?? 0 );
        $payment_status = sanitize_text_field( $request->get_param( 'payment_status' ) ?? '' );
        $notes          = sanitize_textarea_field( $request->get_param( 'notes' ) ?? '' );
        $send_email     = ! empty( $request->get_param( 'send_email' ) );
        $from_mobile    = ! empty( $request->get_param( 'source_mobile' ) );

        if ( ! $client_name ) {
            return new WP_Error( 'missing_params', 'client_name is required', array( 'status' => 400 ) );
        }
        if ( $session_date && strtotime( $session_date ) ) {
            // Normalize whatever format was sent to Y-m-d
            $session_date = date( 'Y-m-d', strtotime( $session_date ) );
        } else {
            $session_date = current_time( 'Y-m-d' );
        }
        if ( ! in_array( $payment_status, array( 'pending', 'verifying', 'deposit', 'paid' ), true ) ) {
            $payment_status = $from_mobile ? 'pending' : 'paid';
        }

        // Reuse an existing session for the same client + date
        global $wpdb;
        $table = $wpdb->prefix . TWELLER_FLOW_2_TABLE_SESSIONS;
        $existing = $wpdb->get_row( $wpdb->prepare(
            "SELECT * FROM $table WHERE client_name = %s AND session_date = %s ORDER BY id DESC LIMIT 1",
            $client_name, $session_date
        ));
        if ( $existing ) {
            return rest_ensure_response( array(
                'ok'            => true,
                'existing'      => true,
                'session_id'    => $existing->id,
                'tracking_code' => $existing->tracking_code,
                'client_name'   => $existing->client_name,
            ));
        }

        $session_id = TwellerFlow2_Session::create( array(
            'client_name'        => $client_name,
            'client_email'       => $client_email,
            'client_phone'       => $client_phone,
            'package_type'       => $package_type,
            'session_type'       => sanitize_key( (string) $request->get_param( 'session_type' ) ),
            'session_date'       => $session_date,
            'session_time'       => $session_time,
            'location'           => $location,
            'members_count'      => max( 1, $members_count ),
            'total_amount'       => $total_amount,
            'deposit_amount'     => $deposit_amount,
            'payment_status'     => $payment_status,
            'notes'              => $notes !== '' ? $notes : ( $from_mobile ? 'Created from mobile app' : 'Created from Lightroom plugin' ),
            'skip_notifications' => ! $send_email,
        ));

        if ( ! $session_id ) {
            return new WP_Error( 'create_failed', 'Could not create session', array( 'status' => 500 ) );
        }

        $session = TwellerFlow2_Session::get( $session_id );
        self::log_activity( $session_id, 'booked', $from_mobile ? 'Session created from mobile app' : 'Session created from Lightroom plugin' );

        return rest_ensure_response( array(
            'ok'            => true,
            'existing'      => false,
            'session_id'    => $session_id,
            'tracking_code' => $session->tracking_code,
            'client_name'   => $session->client_name,
        ));
    }

    public static function verify_api_key( $request ) {
        $settings = self::get_settings();
        $api_key = $settings['api_key'] ?? '';

        if ( empty( $api_key ) ) {
            $ip = $_SERVER['REMOTE_ADDR'] ?? '';
            return in_array( $ip, array( '127.0.0.1', '::1' ) );
        }

        $provided_key = $request->get_param( 'api_key' );
        if ( ! $provided_key ) {
            // Tweller Studio apps send the key in their own header, so it never
            // lands in a URL (server logs) and survives hosts that strip Authorization.
            $provided_key = $request->get_header( 'x_tweller_key' );
        }
        if ( ! $provided_key ) {
            $auth_header = $request->get_header( 'Authorization' );
            if ( $auth_header && str_starts_with( $auth_header, 'Bearer ' ) ) {
                $provided_key = substr( $auth_header, 7 );
            }
        }

        return hash_equals( $api_key, $provided_key ?? '' );
    }

    public static function rest_advance_stage( $request ) {
        $session_code = sanitize_text_field( $request->get_param( 'session_code' ) );
        $target_stage = sanitize_text_field( $request->get_param( 'target_stage' ) );
        $notes        = sanitize_text_field( $request->get_param( 'notes' ) ?? '' );
        $gallery_url  = esc_url_raw( $request->get_param( 'gallery_url' ) ?? '' );
        $photo_count  = intval( $request->get_param( 'photo_count' ) ?? 0 );

        if ( ! $session_code || ! $target_stage ) {
            return new WP_Error( 'missing_params', 'session_code and target_stage are required', array( 'status' => 400 ) );
        }

        $session = TwellerFlow2_Session::get_by_code( $session_code );
        if ( ! $session ) {
            return new WP_Error( 'not_found', 'Session not found', array( 'status' => 404 ) );
        }

        $update_data = array();
        if ( $gallery_url ) $update_data['gallery_url'] = $gallery_url;
        if ( $photo_count )  $update_data['photo_count'] = $photo_count;
        if ( ! empty( $update_data ) ) {
            TwellerFlow2_Session::update( $session->id, $update_data );
        }

        // Was this gallery already live before this call? Used to fire the
        // studio "gallery uploaded" alert exactly once — on the first move
        // into uploaded/delivered, not on every re-send from the watcher.
        $was_ready = in_array( $session->current_stage, array( 'uploaded', 'delivered' ), true );

        $result = TwellerFlow2_Session::set_stage( $session->id, $target_stage, '[Watcher] ' . $notes );

        if ( ! $result ) {
            return new WP_Error( 'advance_failed', 'Could not set stage to ' . $target_stage, array( 'status' => 400 ) );
        }

        self::log_activity( $session->id, $target_stage, $notes );

        // Customised studio backend email when a gallery is uploaded & sent
        // from Lightroom — separate from the client's delivery email (and
        // from the Bcc copy of it). Fires once, when the gallery first goes live.
        if ( ! $was_ready && in_array( $result, array( 'uploaded', 'delivered' ), true )
             && class_exists( 'TwellerFlow2_Notifications' ) ) {
            TwellerFlow2_Notifications::notify_studio_gallery_uploaded(
                TwellerFlow2_Session::get( $session->id ), $photo_count, $gallery_url
            );
        }

        $stages_conf = TwellerFlow2_Database::get_stages();
        $notified = ! empty( $stages_conf[ $result ]['notify'] ) && ! empty( $session->client_email );

        return rest_ensure_response( array(
            'ok'         => true,
            'session_id' => $session->id,
            'new_stage'  => $result,
            'notified'   => $notified,
        ));
    }

    public static function rest_sessions_by_date( $request ) {
        global $wpdb;
        $table = $wpdb->prefix . TWELLER_FLOW_2_TABLE_SESSIONS;

        $date   = sanitize_text_field( $request->get_param( 'date' ) ?? '' );
        $range  = sanitize_text_field( $request->get_param( 'range' ) ?? '' );
        $search = sanitize_text_field( $request->get_param( 'search' ) ?? '' );
        $stage  = sanitize_text_field( $request->get_param( 'stage' ) ?? '' );

        // Columns the mobile app + Lightroom picker need (extra fields are
        // ignored by older clients).
        $cols = "id, tracking_code, client_name, client_email, client_phone,
                 package_type, session_date, session_time, location, members_count,
                 current_stage, current_stage_index, folder_name, photo_count,
                 payment_status, deposit_amount, total_amount, estimated_delivery,
                 notes, created_at, updated_at";
        if ( TwellerFlow2_Session::has_column( 'session_type' ) ) $cols .= ', session_type';

        if ( $range === 'all' || $search || $stage ) {
            // Mobile client manager: every session, filterable.
            $where  = '1=1';
            $values = array();
            if ( $stage ) {
                $where   .= ' AND current_stage = %s';
                $values[] = $stage;
            }
            if ( $search ) {
                $like    = '%' . $wpdb->esc_like( $search ) . '%';
                $where  .= ' AND (client_name LIKE %s OR client_email LIKE %s OR tracking_code LIKE %s)';
                array_push( $values, $like, $like, $like );
            }
            $sql = "SELECT $cols FROM $table WHERE $where ORDER BY (session_date IS NULL) DESC, session_date DESC, id DESC LIMIT 300";
            $sessions = $wpdb->get_results( $values ? $wpdb->prepare( $sql, $values ) : $sql );
        } elseif ( $range === 'recent' ) {
            // Lightroom session picker: the latest sessions, newest first.
            // No date window and no stage filter — a session created moments
            // ago from Lightroom (or already delivered) must always appear.
            $sessions = $wpdb->get_results(
                "SELECT $cols FROM $table ORDER BY session_date DESC, id DESC LIMIT 30"
            );
        } elseif ( $date ) {
            $sessions = $wpdb->get_results( $wpdb->prepare(
                "SELECT $cols FROM $table WHERE session_date = %s ORDER BY session_time ASC",
                $date
            ));
        } else {
            // Return all non-delivered sessions
            $sessions = $wpdb->get_results(
                "SELECT $cols FROM $table WHERE current_stage NOT IN ('delivered','cancelled')
                 ORDER BY session_date DESC LIMIT 50"
            );
        }

        // What was booked, and whether it is waiting for a new date
        foreach ( (array) $sessions as $row ) {
            $row->shoot        = self::shoot_info( $row );
            $row->needs_date   = (bool) TwellerFlow2_Reschedules::pending( $row->id );
        }

        // Add culling_enabled flag to each session
        if ( class_exists( 'TwellerFlow2_Culling' ) ) {
            foreach ( $sessions as &$s ) {
                $s->culling_enabled = TwellerFlow2_Culling::is_culling_enabled( $s->id );
                $s->culling_submitted = (bool) get_option( 'tweller_culling_submitted_' . $s->id, false );
            }
        }

        return rest_ensure_response( $sessions ?: array() );
    }

    public static function rest_get_status( $request ) {
        $code = sanitize_text_field( $request['code'] );
        $session = TwellerFlow2_Session::get_by_code( $code );

        if ( ! $session ) {
            return new WP_Error( 'not_found', 'Session not found', array( 'status' => 404 ) );
        }

        $log = self::get_activity_log( $session->id );

        return rest_ensure_response( array(
            'ok'            => true,
            'session_code'  => $code,
            'current_stage' => $session->current_stage,
            'folder_name'   => $session->folder_name,
            'photo_count'   => $session->photo_count,
            'activity_log'  => $log,
        ));
    }

    public static function on_session_created( $session_id, $data ) {
        // Nothing to do on creation for now — folder watcher handles detection
    }

    // ── Settings ─────────────────────────────────────────

    public static function get_settings() {
        return get_option( 'tweller_flow_2_automation', array(
            'enabled'          => false,
            'backend_url'      => 'http://localhost:3001',
            'api_key'          => '',
            'watch_dir'        => '',
            'gallery_base_url' => '',
        ));
    }

    public static function save_settings( $data ) {
        $settings = array(
            'enabled'           => ! empty( $data['automation_enabled'] ),
            'backend_url'       => esc_url_raw( $data['automation_backend_url'] ?? 'http://localhost:3001' ),
            'api_key'           => sanitize_text_field( $data['automation_api_key'] ?? '' ),
            'watch_dir'         => sanitize_text_field( $data['automation_watch_dir'] ?? '' ),
            'gallery_base_url'  => esc_url_raw( $data['automation_gallery_base_url'] ?? '' ),
        );
        update_option( 'tweller_flow_2_automation', $settings );
        return $settings;
    }

    // ── Activity log ─────────────────────────────────────

    public static function log_activity( $session_id, $stage, $message ) {
        $log = get_option( 'tweller_flow_2_automation_log', array() );

        array_unshift( $log, array(
            'session_id' => $session_id,
            'stage'      => $stage,
            'message'    => $message,
            'timestamp'  => current_time( 'mysql' ),
        ));

        $log = array_slice( $log, 0, 200 );
        update_option( 'tweller_flow_2_automation_log', $log );
    }

    public static function get_activity_log( $session_id = null, $limit = 50 ) {
        $log = get_option( 'tweller_flow_2_automation_log', array() );

        if ( $session_id ) {
            $log = array_filter( $log, function( $entry ) use ( $session_id ) {
                return $entry['session_id'] == $session_id;
            });
        }

        return array_slice( array_values( $log ), 0, $limit );
    }
}
