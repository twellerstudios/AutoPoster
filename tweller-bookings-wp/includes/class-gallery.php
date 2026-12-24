<?php
/**
 * Tweller Flow Gallery — Photo upload, storage, and client gallery
 */
if ( ! defined( 'ABSPATH' ) ) exit;

class TwellerFlow2_Gallery {

    /** Gallery uploads directory under wp-content/uploads/ */
    const UPLOAD_SUBDIR = 'tweller-gallery';

    public static function init() {
        add_action( 'rest_api_init', array( __CLASS__, 'register_rest_routes' ) );
    }

    // ── REST Routes ─────────────────────────────────────

    public static function register_rest_routes() {
        // Upload photo (from watcher / LR plugin / admin drag-drop)
        // Route is /photo-upload (not under /gallery/) to avoid conflicting
        // with the /gallery/{code} regex route when auth fails.
        register_rest_route( 'tweller-flow-2/v1', '/photo-upload', array(
            'methods'             => 'POST',
            'callback'            => array( __CLASS__, 'rest_upload_photo' ),
            'permission_callback' => array( 'TwellerFlow2_Photo_Automation', 'verify_api_key' ),
        ));

        // Get gallery photos (public — used by client tracker)
        register_rest_route( 'tweller-flow-2/v1', '/gallery/(?P<code>[a-zA-Z0-9\-]+)', array(
            'methods'             => 'GET',
            'callback'            => array( __CLASS__, 'rest_get_gallery' ),
            'permission_callback' => '__return_true',
        ));

        // Verify gallery password
        register_rest_route( 'tweller-flow-2/v1', '/gallery/(?P<code>[a-zA-Z0-9\-]+)/verify', array(
            'methods'             => 'POST',
            'callback'            => array( __CLASS__, 'rest_verify_password' ),
            'permission_callback' => '__return_true',
        ));

        // Download single photo (proxied for password-protected galleries)
        register_rest_route( 'tweller-flow-2/v1', '/gallery/(?P<code>[a-zA-Z0-9\-]+)/download', array(
            'methods'             => 'GET',
            'callback'            => array( __CLASS__, 'rest_download_photo' ),
            'permission_callback' => '__return_true',
        ));

        // Download all photos as zip
        register_rest_route( 'tweller-flow-2/v1', '/gallery/(?P<code>[a-zA-Z0-9\-]+)/download-all', array(
            'methods'             => 'GET',
            'callback'            => array( __CLASS__, 'rest_download_all' ),
            'permission_callback' => '__return_true',
        ));

        // Admin: delete gallery photo
        register_rest_route( 'tweller-flow-2/v1', '/gallery/(?P<code>[a-zA-Z0-9\-]+)/photo/(?P<photo_id>\d+)', array(
            'methods'             => 'DELETE',
            'callback'            => array( __CLASS__, 'rest_delete_photo' ),
            'permission_callback' => function() { return current_user_can( 'manage_options' ); },
        ));

        // Check existing photo filenames (used by watcher to avoid re-uploads)
        register_rest_route( 'tweller-flow-2/v1', '/gallery/(?P<code>[a-zA-Z0-9\-]+)/filenames', array(
            'methods'             => 'GET',
            'callback'            => array( __CLASS__, 'rest_get_filenames' ),
            'permission_callback' => array( 'TwellerFlow2_Photo_Automation', 'verify_api_key' ),
        ));

        // Admin: batch delete photos
        register_rest_route( 'tweller-flow-2/v1', '/gallery/(?P<code>[a-zA-Z0-9\-]+)/batch-delete', array(
            'methods'             => 'POST',
            'callback'            => array( __CLASS__, 'rest_batch_delete' ),
            'permission_callback' => function() { return current_user_can( 'manage_options' ); },
        ));

        // Admin: reorder photos
        register_rest_route( 'tweller-flow-2/v1', '/gallery/(?P<code>[a-zA-Z0-9\-]+)/reorder', array(
            'methods'             => 'POST',
            'callback'            => array( __CLASS__, 'rest_reorder' ),
            'permission_callback' => function() { return current_user_can( 'manage_options' ); },
        ));

        // Admin: set gallery password
        register_rest_route( 'tweller-flow-2/v1', '/gallery/(?P<code>[a-zA-Z0-9\-]+)/password', array(
            'methods'             => 'POST',
            'callback'            => array( __CLASS__, 'rest_set_password' ),
            'permission_callback' => function() { return current_user_can( 'manage_options' ); },
        ));

        // Admin: set gallery cover photo + focal position
        register_rest_route( 'tweller-flow-2/v1', '/gallery/(?P<code>[a-zA-Z0-9\-]+)/cover', array(
            'methods'             => 'POST',
            'callback'            => array( __CLASS__, 'rest_set_cover' ),
            'permission_callback' => function() { return current_user_can( 'manage_options' ); },
        ));
    }

    // ── Admin: Cover Photo & Position ──────────────────

    public static function rest_set_cover( $request ) {
        $code     = sanitize_text_field( $request['code'] );
        $photo_id = intval( $request->get_param( 'photo_id' ) ?? 0 );
        $pos_x    = $request->get_param( 'pos_x' );
        $pos_y    = $request->get_param( 'pos_y' );

        $session = TwellerFlow2_Session::get_by_code( $code );
        if ( ! $session ) {
            return new WP_Error( 'not_found', 'Session not found', array( 'status' => 404 ) );
        }

        if ( $photo_id ) {
            update_option( 'tweller_gallery_cover_' . $session->id, $photo_id );
        }
        if ( $pos_x !== null && $pos_y !== null ) {
            $pos_x = max( 0, min( 100, floatval( $pos_x ) ) );
            $pos_y = max( 0, min( 100, floatval( $pos_y ) ) );
            update_option( 'tweller_gallery_cover_pos_' . $session->id, round( $pos_x, 1 ) . ',' . round( $pos_y, 1 ) );
        }

        // Regenerate the social-share (og:image) crop from the new cover/position
        self::generate_og_image( $session );

        $cover = self::get_cover( $session );
        return rest_ensure_response( array( 'ok' => true, 'cover' => $cover ) );
    }

    /**
     * Resolve the gallery cover: chosen photo (or first photo) + focal position.
     * Returns null when the gallery is empty.
     */
    public static function get_cover( $session ) {
        global $wpdb;
        $table = $wpdb->prefix . 'tweller_gallery_photos';

        $cover_id = (int) get_option( 'tweller_gallery_cover_' . $session->id, 0 );
        $photo = null;
        if ( $cover_id ) {
            $photo = $wpdb->get_row( $wpdb->prepare(
                "SELECT * FROM $table WHERE id = %d AND session_id = %d", $cover_id, $session->id
            ));
        }
        if ( ! $photo ) {
            $photo = $wpdb->get_row( $wpdb->prepare(
                "SELECT * FROM $table WHERE session_id = %d ORDER BY sort_order ASC LIMIT 1", $session->id
            ));
        }
        if ( ! $photo ) return null;

        $pos = get_option( 'tweller_gallery_cover_pos_' . $session->id, '50,50' );
        $parts = explode( ',', $pos );
        $pos_x = isset( $parts[0] ) ? floatval( $parts[0] ) : 50;
        $pos_y = isset( $parts[1] ) ? floatval( $parts[1] ) : 50;

        $urls = self::photo_urls( $session->tracking_code, $photo );

        return array(
            'photo_id'  => (int) $photo->id,
            'url'       => $urls['url'],
            'thumb_url' => $urls['thumb_url'],
            'pos_x'     => $pos_x,
            'pos_y'     => $pos_y,
            'position'  => $pos_x . '% ' . $pos_y . '%',
        );
    }

    /**
     * Generate a 1200x630 crop of the cover photo centred on the focal point.
     * Used as og:image so shared links show the right part of the photo.
     */
    public static function generate_og_image( $session ) {
        $cover = self::get_cover( $session );
        if ( ! $cover ) return false;

        global $wpdb;
        $table = $wpdb->prefix . 'tweller_gallery_photos';
        $photo = $wpdb->get_row( $wpdb->prepare(
            "SELECT * FROM $table WHERE id = %d", $cover['photo_id']
        ));
        if ( ! $photo ) return false;

        $gallery_dir = self::get_gallery_dir( $session->tracking_code );
        $local = self::local_file( $session->tracking_code, $photo );
        if ( is_wp_error( $local ) ) return false;
        $source = $local['path'];

        $editor = wp_get_image_editor( $source );
        if ( is_wp_error( $editor ) ) { if ( $local['temp'] ) @unlink( $source ); return false; }

        $size = $editor->get_size();
        $src_w = $size['width'];
        $src_h = $size['height'];

        // Target 1200x630 (1.9:1). Crop the largest region at that ratio
        // centred on the focal point, then scale down.
        $target_ratio = 1200 / 630;
        $crop_w = $src_w;
        $crop_h = (int) round( $crop_w / $target_ratio );
        if ( $crop_h > $src_h ) {
            $crop_h = $src_h;
            $crop_w = (int) round( $crop_h * $target_ratio );
        }

        $focal_x = (int) round( $src_w * $cover['pos_x'] / 100 );
        $focal_y = (int) round( $src_h * $cover['pos_y'] / 100 );

        $crop_x = max( 0, min( $src_w - $crop_w, $focal_x - (int) ( $crop_w / 2 ) ) );
        $crop_y = max( 0, min( $src_h - $crop_h, $focal_y - (int) ( $crop_h / 2 ) ) );

        $editor->crop( $crop_x, $crop_y, $crop_w, $crop_h, 1200, 630 );
        $editor->set_quality( 82 );
        wp_mkdir_p( $gallery_dir );
        $saved = $editor->save( $gallery_dir . '/og-cover.jpg', 'image/jpeg' );
        if ( $local['temp'] ) @unlink( $source );

        return ! is_wp_error( $saved );
    }

    public static function get_og_image_url( $session ) {
        $gallery_dir = self::get_gallery_dir( $session->tracking_code );
        if ( ! file_exists( $gallery_dir . '/og-cover.jpg' ) ) {
            // Try to build it on the fly (first share before admin repositioned)
            if ( ! self::generate_og_image( $session ) ) return '';
        }
        return self::get_gallery_url( $session->tracking_code ) . '/og-cover.jpg?v=' . filemtime( $gallery_dir . '/og-cover.jpg' );
    }

    // ── Upload ─────────────────────────────────────────

    /**
     * Save a single uploaded photo file to a session gallery.
     * $file is a standard $_FILES entry (or REST file params entry).
     * $original_id files it under Originals, as the edit of that white
     * background preview (an earlier edit of the same one is replaced).
     * $by_code names it after the shoot: 20-December-2026-JaneDoe-Mini-001.jpg.
     * $source_name is what it was called before ($file's own name when empty),
     * $source_id Lightroom's own id for the photo, when it comes from there.
     * Returns array( 'ok', 'photo_id', 'filename' ) or WP_Error.
     */
    public static function save_photo_file( $session, $file, $original_id = 0, $by_code = false, $source_name = '', $source_id = '' ) {
        $session_code = $session->tracking_code;

        if ( $file['error'] !== UPLOAD_ERR_OK ) {
            // Code 7 (can't write) almost always means the server disk is full.
            $status = (int) $file['error'] === UPLOAD_ERR_CANT_WRITE ? 507 : 400;
            return new WP_Error( 'upload_error', TwellerFlow2_Storage_Guard::upload_error_message( $file['error'] ), array( 'status' => $status ) );
        }

        // Validate file type
        $allowed = array( 'image/jpeg', 'image/jpg', 'image/png', 'image/webp' );
        $finfo = finfo_open( FILEINFO_MIME_TYPE );
        $mime  = finfo_file( $finfo, $file['tmp_name'] );
        finfo_close( $finfo );

        if ( ! in_array( $mime, $allowed ) ) {
            return new WP_Error( 'invalid_type', 'Only JPEG, PNG, and WebP images are allowed', array( 'status' => 400 ) );
        }

        // Create gallery directory
        $gallery_dir = self::get_gallery_dir( $session_code );
        $thumbs_dir  = $gallery_dir . '/thumbs';
        wp_mkdir_p( $gallery_dir );
        wp_mkdir_p( $thumbs_dir );

        // Sanitize filename
        $filename = sanitize_file_name( $file['name'] );
        $dest     = $gallery_dir . '/' . $filename;

        // One at a time from here until the file is in place, so two uploads
        // at once are never given the same name.
        global $wpdb;
        $lock = 'tf2_album_' . $wpdb->prefix . $session->id;
        $wpdb->get_var( $wpdb->prepare( 'SELECT GET_LOCK(%s, 15)', $lock ) );
        if ( $by_code ) {
            $source_name = $source_name ?: sanitize_text_field( $file['name'] );
            $filename    = self::name_by_code( $session, $gallery_dir, strtolower( pathinfo( $filename, PATHINFO_EXTENSION ) ) ?: 'jpg', $source_id ?: $source_name, (bool) $original_id );
            $dest        = $gallery_dir . '/' . $filename;
        }

        // Avoid overwrites
        $i = 1;
        // (Checks the gallery's records too: photos moved to the storage
        // bucket are no longer on disk, but their names are still taken.)
        while ( file_exists( $dest ) || self::get_photo_by_filename( $session->id, $filename ) ) {
            $info = pathinfo( $filename );
            $dest = $gallery_dir . '/' . $info['filename'] . '-' . $i . '.' . $info['extension'];
            $filename = $info['filename'] . '-' . $i . '.' . $info['extension'];
            $i++;
        }

        $moved = move_uploaded_file( $file['tmp_name'], $dest );
        $wpdb->get_var( $wpdb->prepare( 'SELECT RELEASE_LOCK(%s)', $lock ) );
        if ( ! $moved ) {
            return new WP_Error( 'move_failed', 'Could not save uploaded file', array( 'status' => 500 ) );
        }

        // Generate thumbnail (800px wide for gallery grid)
        $thumb_path = $thumbs_dir . '/' . $filename;
        self::create_thumbnail( $dest, $thumb_path, 800 );

        // Store in database
        $photo_id = self::insert_photo( $session->id, $session_code, $filename );

        // Remembered so the same photo can be recognised if it is picked again.
        // On its own, so a missing column can never cost the photo its record.
        if ( $by_code && $photo_id ) {
            $wpdb->update( $wpdb->prefix . 'tweller_gallery_photos', array( 'source_name' => mb_substr( $source_name, 0, 255 ) ), array( 'id' => $photo_id ) );
        }

        if ( $original_id && $photo_id ) {
            global $wpdb;
            $table = $wpdb->prefix . 'tweller_gallery_photos';
            $old   = $wpdb->get_results( $wpdb->prepare( "SELECT * FROM $table WHERE session_id = %d AND category = 'originals' AND original_id = %d", $session->id, $original_id ) );
            $wpdb->update( $table, array( 'category' => 'originals', 'original_id' => $original_id ), array( 'id' => $photo_id ) );
            foreach ( (array) $old as $o ) {
                self::delete_photo_files( $session_code, array( $o ) );
                $wpdb->delete( $table, array( 'id' => $o->id ) );
            }
        }

        // Size + CRC now, while the file is here: downloads stream as ZIPs
        // without re-reading every photo first.
        global $wpdb;
        $wpdb->update( $wpdb->prefix . 'tweller_gallery_photos', array(
            'file_size' => (int) filesize( $dest ),
            'crc32'     => hash_file( 'crc32b', $dest ),
        ), array( 'id' => $photo_id ) );

        // Into the storage bucket, freeing the server copy. If the bucket
        // can't be reached the photo stays here and moves in the background.
        $stored = 'server';
        if ( $photo_id && class_exists( 'TwellerFlow2_Storage' ) && TwellerFlow2_Storage::active() ) {
            $row  = $wpdb->get_row( $wpdb->prepare( "SELECT * FROM {$wpdb->prefix}tweller_gallery_photos WHERE id = %d", $photo_id ) );
            $push = $row ? TwellerFlow2_Storage::push_photo( $row ) : array( 'ok' => false );
            $stored = ! empty( $push['ok'] ) ? 'bucket' : 'server';
        }

        // Update gallery URL on the session
        $tracker_url = get_option( 'tweller_flow_2_tracker_page', '' );
        if ( $tracker_url ) {
            $gallery_url = $tracker_url . ( strpos( $tracker_url, '?' ) !== false ? '&' : '?' ) . 'code=' . $session_code . '#gallery';
            TwellerFlow2_Session::update( $session->id, array( 'gallery_url' => $gallery_url ) );
        }

        return array(
            'ok'       => true,
            'photo_id' => $photo_id,
            'filename' => $filename,
            'stored'   => $stored,
        );
    }

    public static function rest_upload_photo( $request ) {
        $session_code = sanitize_text_field( $request->get_param( 'session_code' ) );
        $password     = sanitize_text_field( $request->get_param( 'gallery_password' ) );

        if ( empty( $session_code ) ) {
            return new WP_Error( 'missing_code', 'session_code is required', array( 'status' => 400 ) );
        }

        $session = TwellerFlow2_Session::get_by_code( $session_code );
        if ( ! $session ) {
            return new WP_Error( 'not_found', 'Session not found', array( 'status' => 404 ) );
        }

        // Edited white background originals the client bought.
        $original_id = 0;
        if ( $request->get_param( 'category' ) === 'originals' ) {
            $up   = $request->get_file_params()['photo'] ?? array();
            $name = sanitize_text_field( (string) $request->get_param( 'source_name' ) ) ?: sanitize_text_field( $up['name'] ?? '' );
            $original_id = TwellerFlow2_Originals::check_delivery( $session, $name, sanitize_text_field( (string) $request->get_param( 'source_id' ) ) );
            if ( is_wp_error( $original_id ) ) return $original_id;
        }

        // Set gallery password if provided
        if ( ! empty( $password ) ) {
            self::set_password( $session->id, $password );
        }

        // Handle file upload
        $files = $request->get_file_params();
        if ( empty( $files['photo'] ) ) {
            return new WP_Error( 'no_file', 'No photo file provided', array( 'status' => 400 ) );
        }

        $result = self::save_photo_file( $session, $files['photo'], $original_id, (bool) $request->get_param( 'name_by_code' ), sanitize_text_field( (string) $request->get_param( 'source_name' ) ), sanitize_text_field( (string) $request->get_param( 'source_id' ) ) );
        if ( is_wp_error( $result ) ) {
            return $result;
        }
        if ( $original_id ) {
            // Extra photos for an album that is already out: the stage stays put.
            TwellerFlow2_Originals::refresh_fulfilled( $session->id );
            return rest_ensure_response( $result );
        }

        // Auto-advance: once photos start arriving, move the session to
        // "uploading" if it's still at an earlier stage (booked, editing, etc.)
        $stage_keys    = TwellerFlow2_Database::get_stage_keys();
        $current_idx   = array_search( $session->current_stage, $stage_keys );
        $uploading_idx = array_search( 'uploading', $stage_keys );
        if ( $current_idx !== false && $uploading_idx !== false && $current_idx < $uploading_idx ) {
            TwellerFlow2_Session::set_stage( $session->id, 'uploading', 'Photos uploading from Lightroom', false );
        }

        return rest_ensure_response( $result );
    }

    // ── Get Gallery ────────────────────────────────────

    public static function rest_get_gallery( $request ) {
        $code     = sanitize_text_field( $request['code'] );
        $token    = sanitize_text_field( $request->get_param( 'token' ) );

        $session = TwellerFlow2_Session::get_by_code( $code );
        if ( ! $session ) {
            return new WP_Error( 'not_found', 'Gallery not found', array( 'status' => 404 ) );
        }

        // Check if gallery has password
        $password_hash = get_post_meta( $session->id, '_tweller_gallery_password', true );
        // Use option fallback for non-post storage
        if ( ! $password_hash ) {
            $password_hash = get_option( 'tweller_gallery_pw_' . $session->id, '' );
        }

        $has_password  = ! empty( $password_hash );
        $is_unlocked   = false;

        if ( ! $has_password || current_user_can( 'manage_options' ) ) {
            // The studio never has to type a client's gallery password.
            $is_unlocked = true;
        } elseif ( $token ) {
            $is_unlocked = self::verify_token( $session->id, $token );
        }

        // Show gallery once images are uploaded or delivered
        if ( ! in_array( $session->current_stage, array( 'uploaded', 'delivered' ), true ) ) {
            return rest_ensure_response( array(
                'ok'            => true,
                'ready'         => false,
                'has_password'  => $has_password,
                'photos'        => array(),
                'client_name'   => $session->client_name,
                'session_date'  => $session->session_date,
            ));
        }

        if ( ! $is_unlocked ) {
            return rest_ensure_response( array(
                'ok'           => true,
                'ready'        => true,
                'has_password' => true,
                'unlocked'     => false,
                'photo_count'  => self::count_photos( $session->id ),
                'client_name'  => $session->client_name,
                'session_date' => $session->session_date,
            ));
        }

        $photos = self::get_photos( $session->id );

        // Originals after the album itself, whatever order they were uploaded in.
        $is_orig = function ( $p ) { return ( $p->category ?? '' ) === 'originals'; };
        $photos  = array_merge( array_values( array_filter( $photos, function ( $p ) use ( $is_orig ) { return ! $is_orig( $p ); } ) ), array_values( array_filter( $photos, $is_orig ) ) );

        $photo_list = array();
        foreach ( $photos as $photo ) {
            $urls = self::photo_urls( $code, $photo );
            $photo_list[] = array(
                'id'        => $photo->id,
                'filename'  => $photo->filename,
                'url'       => $urls['url'],
                'thumb_url' => $urls['thumb_url'],
                'category'  => $photo->category ?? '',
            );
        }

        return rest_ensure_response( array(
            'ok'           => true,
            'ready'        => true,
            'has_password' => $has_password,
            'unlocked'     => true,
            'client_name'  => $session->client_name,
            'session_date' => $session->session_date,
            'photos'       => $photo_list,
            'photo_count'  => count( $photo_list ),
            'cover'        => self::get_cover( $session ),
        ));
    }

    // ── Verify Password ────────────────────────────────

    public static function rest_verify_password( $request ) {
        $code     = sanitize_text_field( $request['code'] );
        $password = sanitize_text_field( $request->get_param( 'password' ) );

        $session = TwellerFlow2_Session::get_by_code( $code );
        if ( ! $session ) {
            return new WP_Error( 'not_found', 'Gallery not found', array( 'status' => 404 ) );
        }

        $password_hash = get_option( 'tweller_gallery_pw_' . $session->id, '' );

        if ( empty( $password_hash ) ) {
            // No password set — auto-unlock
            $token = self::generate_token( $session->id );
            return rest_ensure_response( array( 'ok' => true, 'token' => $token ) );
        }

        if ( ! wp_check_password( $password, $password_hash ) ) {
            return new WP_Error( 'wrong_password', 'Incorrect password', array( 'status' => 403 ) );
        }

        $token = self::generate_token( $session->id );
        return rest_ensure_response( array( 'ok' => true, 'token' => $token ) );
    }

    // ── Download ───────────────────────────────────────

    public static function rest_download_photo( $request ) {
        $code     = sanitize_text_field( $request['code'] );
        $filename = sanitize_file_name( $request->get_param( 'file' ) );

        $session = TwellerFlow2_Session::get_by_code( $code );
        if ( ! $session || ! in_array( $session->current_stage, array( 'uploaded', 'delivered' ), true ) ) {
            return new WP_Error( 'not_found', 'Not found', array( 'status' => 404 ) );
        }

        $photo = self::get_photo_by_filename( $session->id, $filename );

        // In the storage bucket: hand the browser a short-lived link that
        // saves the file under its name.
        if ( $photo && self::in_bucket( $photo ) ) {
            if ( class_exists( 'TwellerFlow2_Client_Activity' ) ) {
                TwellerFlow2_Client_Activity::log( $session->id, $code, 'photo_downloaded', $filename );
            }
            nocache_headers();
            header( 'Location: ' . TwellerFlow2_Storage::download_url( $photo->remote_key, $photo->filename ), true, 302 );
            exit;
        }

        $file_path = self::get_gallery_dir( $code ) . '/' . $filename;
        if ( ! file_exists( $file_path ) ) {
            return new WP_Error( 'not_found', 'Photo not found', array( 'status' => 404 ) );
        }

        // Track download
        if ( class_exists( 'TwellerFlow2_Client_Activity' ) ) {
            TwellerFlow2_Client_Activity::log( $session->id, $code, 'photo_downloaded', $filename );
        }

        header( 'Content-Type: image/jpeg' );
        header( 'Content-Disposition: attachment; filename="' . $filename . '"' );
        header( 'Content-Length: ' . filesize( $file_path ) );
        readfile( $file_path );
        exit;
    }

    public static function rest_download_all( $request ) {
        $code = sanitize_text_field( $request['code'] );

        $session = TwellerFlow2_Session::get_by_code( $code );
        if ( ! $session || ! in_array( $session->current_stage, array( 'uploaded', 'delivered' ), true ) ) {
            return new WP_Error( 'not_found', 'Not found', array( 'status' => 404 ) );
        }

        $photos = self::get_photos( $session->id );
        if ( empty( $photos ) ) {
            return new WP_Error( 'empty', 'No photos in gallery', array( 'status' => 404 ) );
        }

        // Streamed straight to the browser from wherever each photo lives —
        // nothing is built on the server's disk first.
        $names = array();
        foreach ( $photos as $p ) if ( ( $p->category ?? '' ) === 'originals' ) $names[ $p->id ] = 'Originals/' . $p->filename;
        $entries = self::zip_entries( $code, $photos, $names );
        if ( empty( $entries ) ) {
            return new WP_Error( 'empty', 'The photos in this gallery could not be found.', array( 'status' => 404 ) );
        }

        // Track download
        if ( class_exists( 'TwellerFlow2_Client_Activity' ) ) {
            TwellerFlow2_Client_Activity::log( $session->id, $code, 'all_downloaded', count( $entries ) . ' photos' );
        }

        $zip_name = sanitize_file_name( $session->client_name ) . '-photos.zip';
        TwellerFlow2_Zip_Stream::send( $entries, $zip_name, $request->get_param( 'dl' ) );
    }

    /**
     * A build path nobody else can collide with, hidden from directory
     * listings, inside the gallery folder so it lands on the same filesystem.
     */
    public static function temp_zip_path( $gallery_dir ) {
        return trailingslashit( $gallery_dir ) . '.tf2-dl-' . wp_generate_password( 16, false ) . '.zip';
    }

    /**
     * Zipping a multi-gigabyte gallery outlasts the default limits, and a
     * visitor who navigates away must not leave the archive behind in a
     * publicly reachable uploads folder — so we keep running to the unlink.
     */
    public static function prepare_for_large_download() {
        if ( function_exists( 'set_time_limit' ) ) { @set_time_limit( 0 ); }
        @ignore_user_abort( true );
    }

    /**
     * Send a built ZIP, then delete it.
     *
     * The archive is built synchronously before this runs, so the browser sees
     * nothing at all until the first byte here — that silence is what made the
     * download button look dead. `$signal` is a token the client polls for: the
     * cookie is written at the exact moment streaming begins, which is the only
     * truthful "your download has started" the page can observe.
     */
    public static function stream_zip( $zip_path, $download_name, $signal = '' ) {
        $signal = preg_replace( '/[^A-Za-z0-9]/', '', (string) $signal );
        if ( $signal !== '' ) {
            // Readable by JS on purpose — it is a per-click nonce, not a secret.
            setcookie( 'tf2_dl', $signal, time() + 600, '/', '', is_ssl(), false );
        }

        nocache_headers();
        header( 'Content-Type: application/zip' );
        header( 'Content-Disposition: attachment; filename="' . $download_name . '"' );
        header( 'Content-Length: ' . filesize( $zip_path ) );
        header( 'X-Robots-Tag: noindex, nofollow' );

        // An active output buffer would hold the entire archive in PHP memory —
        // fatal on a large gallery — and gzip would make Content-Length a lie.
        while ( ob_get_level() > 0 ) { ob_end_clean(); }

        readfile( $zip_path );
        @unlink( $zip_path );
        exit;
    }

    // ── Admin: Delete Photo ────────────────────────────

    public static function rest_delete_photo( $request ) {
        $code     = sanitize_text_field( $request['code'] );
        $photo_id = intval( $request['photo_id'] );

        global $wpdb;
        $table = $wpdb->prefix . 'tweller_gallery_photos';
        $photo = $wpdb->get_row( $wpdb->prepare( "SELECT * FROM $table WHERE id = %d", $photo_id ) );

        if ( ! $photo ) {
            return new WP_Error( 'not_found', 'Photo not found', array( 'status' => 404 ) );
        }

        // Delete files (server and bucket)
        self::delete_photo_files( $photo->session_code ?: $code, array( $photo ) );

        // Delete DB record
        $wpdb->delete( $table, array( 'id' => $photo_id ) );

        return rest_ensure_response( array( 'ok' => true ) );
    }

    // ── Admin: Batch Delete Photos ─────────────────────

    public static function rest_batch_delete( $request ) {
        $code      = sanitize_text_field( $request['code'] );
        $photo_ids = $request->get_param( 'photo_ids' );

        if ( ! is_array( $photo_ids ) || empty( $photo_ids ) ) {
            return new WP_Error( 'no_ids', 'No photo IDs provided', array( 'status' => 400 ) );
        }

        global $wpdb;
        $table   = $wpdb->prefix . 'tweller_gallery_photos';
        $deleted = 0;
        $gone    = array();

        foreach ( $photo_ids as $photo_id ) {
            $photo_id = intval( $photo_id );
            $photo = $wpdb->get_row( $wpdb->prepare( "SELECT * FROM $table WHERE id = %d AND session_code = %s", $photo_id, $code ) );
            if ( ! $photo ) continue;

            $gone[] = $photo;
            $wpdb->delete( $table, array( 'id' => $photo_id ) );
            $deleted++;
        }
        self::delete_photo_files( $code, $gone );

        return rest_ensure_response( array( 'ok' => true, 'deleted' => $deleted ) );
    }

    // ── Admin: Reorder Photos ────────────────────────────

    public static function rest_reorder( $request ) {
        $code  = sanitize_text_field( $request['code'] );
        $order = $request->get_param( 'order' );

        if ( ! is_array( $order ) || empty( $order ) ) {
            return new WP_Error( 'no_order', 'No order provided', array( 'status' => 400 ) );
        }

        global $wpdb;
        $table = $wpdb->prefix . 'tweller_gallery_photos';

        foreach ( $order as $idx => $photo_id ) {
            $wpdb->update(
                $table,
                array( 'sort_order' => intval( $idx ) ),
                array( 'id' => intval( $photo_id ), 'session_code' => $code )
            );
        }

        return rest_ensure_response( array( 'ok' => true ) );
    }

    // ── Admin: Set Password ────────────────────────────

    public static function rest_set_password( $request ) {
        $code     = sanitize_text_field( $request['code'] );
        $password = sanitize_text_field( $request->get_param( 'password' ) );

        $session = TwellerFlow2_Session::get_by_code( $code );
        if ( ! $session ) {
            return new WP_Error( 'not_found', 'Session not found', array( 'status' => 404 ) );
        }

        if ( empty( $password ) ) {
            delete_option( 'tweller_gallery_pw_' . $session->id );
        } else {
            self::set_password( $session->id, $password );
        }

        return rest_ensure_response( array( 'ok' => true ) );
    }

    /**
     * The next name in the album: {shoot code}-001.jpg, -002...
     *
     * Likes and cached pictures go by file name, so a number is never given
     * to another photo, even after the first one is deleted. The same photo
     * ($who) gets its old number back when it is uploaded again.
     * Call it with the album locked.
     */
    private static function name_by_code( $session, $dir, $ext, $who, $original ) {
        $base   = sanitize_file_name( $session->tracking_code . ( $original ? '-Original' : '' ) );
        $option = 'tweller_album_numbers_' . $session->id . ( $original ? '_originals' : '' );
        wp_cache_delete( $option, 'options' );        // another upload may just have changed it
        wp_cache_delete( 'notoptions', 'options' );
        $used   = array_merge( array( 'top' => 0, 'by' => array() ), (array) get_option( $option, array() ) );

        $taken = array();
        foreach ( self::get_photos( $session->id ) as $p ) {
            if ( preg_match( '/^' . preg_quote( $base, '/' ) . '-(\d{1,6})\.\w+$/i', $p->filename, $m ) ) $taken[ (int) $m[1] ] = true;
        }
        $who = md5( $who );
        $n   = (int) ( $used['by'][ $who ] ?? 0 );
        if ( ! $n || isset( $taken[ $n ] ) || file_exists( sprintf( '%s/%s-%03d.%s', $dir, $base, $n, $ext ) ) ) {
            $n = max( array_merge( array( (int) $used['top'] ), array_keys( $taken ) ) );
            do { $n++; } while ( file_exists( sprintf( '%s/%s-%03d.%s', $dir, $base, $n, $ext ) ) );
        }
        $used['by'][ $who ] = $n;
        $used['top']        = max( (int) $used['top'], $n );
        update_option( $option, $used, false );
        return sprintf( '%s-%03d.%s', $base, $n, $ext );
    }

    // ── Get Filenames (for watcher dedup) ───────────────

    public static function rest_get_filenames( $request ) {
        $code = sanitize_text_field( $request['code'] );
        $session = TwellerFlow2_Session::get_by_code( $code );
        if ( ! $session ) {
            return new WP_Error( 'not_found', 'Session not found', array( 'status' => 404 ) );
        }

        $photos = self::get_photos( $session->id );
        $filenames = array();
        $count = 0;
        $want = sanitize_key( (string) $request->get_param( 'category' ) );
        foreach ( $photos as $photo ) {
            if ( ( $photo->category ?? '' ) !== $want ) continue;
            $count++;
            $filenames[] = $photo->filename;
            // What it was called before it was named after the shoot
            if ( ( $photo->source_name ?? '' ) !== '' ) $filenames[] = $photo->source_name;
        }

        return rest_ensure_response( array(
            'ok'        => true,
            'filenames' => $filenames,
            'count'     => $count,
        ));
    }

    // ── Database ───────────────────────────────────────

    public static function create_table() {
        global $wpdb;
        $table = $wpdb->prefix . 'tweller_gallery_photos';
        $charset_collate = $wpdb->get_charset_collate();

        $sql = "CREATE TABLE $table (
            id bigint(20) unsigned NOT NULL AUTO_INCREMENT,
            session_id bigint(20) unsigned NOT NULL,
            session_code varchar(120) NOT NULL,
            filename varchar(255) NOT NULL,
            source_name varchar(255) NOT NULL DEFAULT '',
            sort_order int DEFAULT 0,
            uploaded_at datetime DEFAULT CURRENT_TIMESTAMP,
            storage varchar(10) NOT NULL DEFAULT 'local',
            remote_key varchar(500) NOT NULL DEFAULT '',
            file_size bigint(20) unsigned NOT NULL DEFAULT 0,
            crc32 varchar(8) NOT NULL DEFAULT '',
            category varchar(20) NOT NULL DEFAULT '',
            original_id bigint(20) unsigned NOT NULL DEFAULT 0,
            PRIMARY KEY (id),
            KEY session_id (session_id),
            KEY session_code (session_code),
            KEY storage (storage)
        ) $charset_collate;";

        require_once( ABSPATH . 'wp-admin/includes/upgrade.php' );
        dbDelta( $sql );
    }

    public static function insert_photo( $session_id, $session_code, $filename ) {
        global $wpdb;
        $table = $wpdb->prefix . 'tweller_gallery_photos';

        // Get next sort order
        $max_order = $wpdb->get_var( $wpdb->prepare(
            "SELECT MAX(sort_order) FROM $table WHERE session_id = %d",
            $session_id
        ));

        $wpdb->insert( $table, array(
            'session_id'   => $session_id,
            'session_code' => $session_code,
            'filename'     => $filename,
            'sort_order'   => ( $max_order ?? -1 ) + 1,
            'uploaded_at'  => current_time( 'mysql' ),
        ));

        return $wpdb->insert_id;
    }

    public static function get_photos( $session_id ) {
        global $wpdb;
        $table = $wpdb->prefix . 'tweller_gallery_photos';
        return $wpdb->get_results( $wpdb->prepare(
            "SELECT * FROM $table WHERE session_id = %d ORDER BY sort_order ASC",
            $session_id
        ));
    }

    public static function count_photos( $session_id ) {
        global $wpdb;
        $table = $wpdb->prefix . 'tweller_gallery_photos';
        return (int) $wpdb->get_var( $wpdb->prepare(
            "SELECT COUNT(*) FROM $table WHERE session_id = %d",
            $session_id
        ));
    }

    // ── File Helpers ───────────────────────────────────

    /** Is this photo row's file in the storage bucket (rather than on the server)? */
    public static function in_bucket( $photo ) {
        return isset( $photo->storage ) && $photo->storage === 's3' && ! empty( $photo->remote_key )
            && class_exists( 'TwellerFlow2_Storage' ) && TwellerFlow2_Storage::configured();
    }

    /** Full-size and thumbnail addresses for a photo row, wherever it is stored. */
    public static function photo_urls( $session_code, $photo ) {
        if ( self::in_bucket( $photo ) ) {
            return array(
                'url'       => TwellerFlow2_Storage::url( $photo->remote_key ),
                'thumb_url' => TwellerFlow2_Storage::url( TwellerFlow2_Storage::thumb_key( $photo->remote_key ) ),
            );
        }
        $base = self::get_gallery_url( $session_code );
        $file = rawurlencode( $photo->filename );
        return array( 'url' => $base . '/' . $file, 'thumb_url' => $base . '/thumbs/' . $file );
    }

    /** filename => [ url, thumb_url ] for a whole gallery (for code that only knows filenames). */
    public static function urls_by_filename( $session ) {
        static $cache = array();
        $sid = (int) $session->id;
        if ( ! isset( $cache[ $sid ] ) ) {
            $cache[ $sid ] = array();
            foreach ( self::get_photos( $sid ) as $p ) $cache[ $sid ][ $p->filename ] = self::photo_urls( $session->tracking_code, $p );
        }
        return $cache[ $sid ];
    }

    public static function get_photo_by_filename( $session_id, $filename ) {
        global $wpdb;
        return $wpdb->get_row( $wpdb->prepare(
            "SELECT * FROM {$wpdb->prefix}tweller_gallery_photos WHERE session_id = %d AND filename = %s ORDER BY id DESC LIMIT 1",
            $session_id, $filename
        ) );
    }

    /**
     * A file on the server's disk for this photo: the gallery copy, or a
     * temporary download from the bucket (delete it when done if 'temp').
     * Returns [ path, temp ] or WP_Error.
     */
    public static function local_file( $session_code, $photo ) {
        if ( self::in_bucket( $photo ) ) {
            if ( ! function_exists( 'wp_tempnam' ) ) require_once ABSPATH . 'wp-admin/includes/file.php';
            $tmp = wp_tempnam( 'tf2-' . $photo->filename );
            if ( ! $tmp ) return new WP_Error( 'tmp', 'No temporary folder on the server.' );
            $got = TwellerFlow2_Storage::get_to_file( $photo->remote_key, $tmp );
            if ( is_wp_error( $got ) ) return $got;
            return array( 'path' => $tmp, 'temp' => true );
        }
        $path = self::get_gallery_dir( $session_code ) . '/' . $photo->filename;
        if ( ! is_file( $path ) ) return new WP_Error( 'not_found', 'Photo not found: ' . $photo->filename );
        return array( 'path' => $path, 'temp' => false );
    }

    /**
     * A local copy of the gallery photo at a bucket address (as saved on a
     * print order), for building print files. '' when the address isn't one
     * of ours. The copy is deleted when the request ends.
     */
    public static function local_copy_for_url( $url ) {
        if ( ! class_exists( 'TwellerFlow2_Storage' ) ) return '';
        $key = TwellerFlow2_Storage::key_from_url( $url );
        if ( strpos( $key, 'galleries/' ) !== 0 ) return '';
        if ( strpos( $key, '/thumbs/' ) !== false ) $key = str_replace( '/thumbs/', '/', $key );
        global $wpdb;
        $photo = $wpdb->get_row( $wpdb->prepare( "SELECT * FROM {$wpdb->prefix}tweller_gallery_photos WHERE remote_key = %s LIMIT 1", $key ) );
        if ( ! $photo || ! self::in_bucket( $photo ) ) return '';
        $tmp = self::local_file( $photo->session_code, $photo );
        if ( is_wp_error( $tmp ) ) return '';
        if ( $tmp['temp'] ) {
            $p = $tmp['path'];
            register_shutdown_function( function () use ( $p ) { @unlink( $p ); } );
        }
        return $tmp['path'];
    }

    /** Remove photos' files from the server and the bucket. */
    public static function delete_photo_files( $session_code, $photos ) {
        $dir  = self::get_gallery_dir( $session_code );
        $keys = array();
        foreach ( (array) $photos as $p ) {
            if ( ! $p ) continue;
            @unlink( $dir . '/' . $p->filename );
            @unlink( $dir . '/thumbs/' . $p->filename );
            if ( ! empty( $p->remote_key ) && class_exists( 'TwellerFlow2_Storage' ) && TwellerFlow2_Storage::configured() ) {
                $keys[] = $p->remote_key;
                $keys[] = TwellerFlow2_Storage::thumb_key( $p->remote_key );
            }
        }
        if ( $keys ) TwellerFlow2_Storage::delete_many( $keys );
    }

    /**
     * ZIP entries (see TwellerFlow2_Zip_Stream) for photo rows. $names maps
     * photo id => path inside the zip (default: the filename). Photos that
     * can't be found are left out.
     */
    public static function zip_entries( $session_code, $photos, $names = array() ) {
        global $wpdb;
        $table   = $wpdb->prefix . 'tweller_gallery_photos';
        $dir     = self::get_gallery_dir( $session_code );
        $entries = array();
        foreach ( (array) $photos as $p ) {
            $name = $names[ $p->id ] ?? $p->filename;
            $time = ! empty( $p->uploaded_at ) ? (int) strtotime( $p->uploaded_at ) : time();
            if ( self::in_bucket( $p ) ) {
                $size = (int) $p->file_size;
                $crc  = (string) $p->crc32;
                if ( $size <= 0 || strlen( $crc ) !== 8 ) {
                    // Size/CRC unknown (shouldn't happen): read it once and remember.
                    $tmp = self::local_file( $session_code, $p );
                    if ( is_wp_error( $tmp ) ) continue;
                    $size = (int) filesize( $tmp['path'] );
                    $crc  = hash_file( 'crc32b', $tmp['path'] );
                    @unlink( $tmp['path'] );
                    $wpdb->update( $table, array( 'file_size' => $size, 'crc32' => $crc ), array( 'id' => $p->id ) );
                }
                $entries[] = array( 'name' => $name, 'size' => $size, 'crc' => $crc, 'time' => $time,
                    'read' => TwellerFlow2_Storage::zip_reader( $p->remote_key ) );
            } else {
                $path = $dir . '/' . $p->filename;
                if ( ! is_file( $path ) ) continue;
                $size = (int) filesize( $path );
                $crc  = ( strlen( (string) ( $p->crc32 ?? '' ) ) === 8 && (int) ( $p->file_size ?? 0 ) === $size ) ? $p->crc32 : hash_file( 'crc32b', $path );
                $entries[] = array( 'name' => $name, 'size' => $size, 'crc' => $crc, 'time' => $time,
                    'read' => TwellerFlow2_Zip_Stream::file_reader( $path ) );
            }
        }
        return $entries;
    }

    public static function get_gallery_dir( $session_code ) {
        $upload_dir = wp_upload_dir();
        return $upload_dir['basedir'] . '/' . self::UPLOAD_SUBDIR . '/' . $session_code;
    }

    public static function get_gallery_url( $session_code ) {
        $upload_dir = wp_upload_dir();
        return $upload_dir['baseurl'] . '/' . self::UPLOAD_SUBDIR . '/' . $session_code;
    }

    public static function create_thumbnail( $source, $dest, $max_width = 800 ) {
        $editor = wp_get_image_editor( $source );
        if ( is_wp_error( $editor ) ) {
            // Fallback: just copy the original
            copy( $source, $dest );
            return;
        }

        $size = $editor->get_size();
        if ( $size['width'] > $max_width ) {
            $editor->resize( $max_width, null, false );
        }

        $editor->set_quality( 82 );
        self::save_as( $editor, $dest );
    }

    /**
     * Save under exactly the name asked for. WordPress writes DSC0100.JPG as
     * DSC0100.jpg, which left the file we asked for untouched and a second
     * copy beside it that nothing knew about.
     */
    public static function save_as( $editor, $path ) {
        $saved = $editor->save( $path );
        if ( is_wp_error( $saved ) || empty( $saved['path'] ) || $saved['path'] === $path ) return $saved;
        if ( ! @rename( $saved['path'], $path ) ) return new WP_Error( 'save_name', 'Could not rename ' . basename( $saved['path'] ) );
        clearstatcache();
        return array_merge( $saved, array( 'path' => $path, 'file' => basename( $path ) ) );
    }

    // ── Password / Token ──────────────────────────────

    public static function set_password( $session_id, $password ) {
        $hash = wp_hash_password( $password );
        update_option( 'tweller_gallery_pw_' . $session_id, $hash );
    }

    public static function generate_token( $session_id ) {
        $secret = wp_salt( 'auth' );
        $expiry = time() + ( 24 * 60 * 60 ); // 24 hours
        $token  = base64_encode( $session_id . ':' . $expiry . ':' . hash_hmac( 'sha256', $session_id . ':' . $expiry, $secret ) );
        return $token;
    }

    public static function verify_token( $session_id, $token ) {
        $decoded = base64_decode( $token );
        if ( ! $decoded ) return false;

        $parts = explode( ':', $decoded );
        if ( count( $parts ) !== 3 ) return false;

        list( $token_sid, $expiry, $hash ) = $parts;

        if ( intval( $token_sid ) !== intval( $session_id ) ) return false;
        if ( time() > intval( $expiry ) ) return false;

        $secret   = wp_salt( 'auth' );
        $expected = hash_hmac( 'sha256', $token_sid . ':' . $expiry, $secret );

        return hash_equals( $expected, $hash );
    }

    // ── Admin helpers ──────────────────────────────────

    public static function get_gallery_info( $session_id, $session_code ) {
        $photos   = self::get_photos( $session_id );
        $has_pw   = ! empty( get_option( 'tweller_gallery_pw_' . $session_id, '' ) );
        $dir      = self::get_gallery_dir( $session_code );
        $dir_size = 0;
        if ( is_dir( $dir ) ) {
            foreach ( (array) glob( $dir . '/*.{jpg,jpeg,png,webp}', GLOB_BRACE ) as $f ) {
                $dir_size += filesize( $f );
            }
        }
        foreach ( $photos as $p ) {
            if ( self::in_bucket( $p ) ) $dir_size += (int) $p->file_size;
        }

        return array(
            'photos'        => $photos,
            'photo_count'   => count( $photos ),
            'has_password'  => $has_pw,
            'total_size_mb' => round( $dir_size / 1048576, 1 ),
        );
    }
}
