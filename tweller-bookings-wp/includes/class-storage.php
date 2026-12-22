<?php
if ( ! defined( 'ABSPATH' ) ) exit;

/**
 * Gallery photos in a storage bucket instead of on the web server's disk.
 *
 * Works with any S3-compatible service: Amazon S3, Backblaze B2, Cloudflare
 * R2, Wasabi. The website, gallery pages, passwords and downloads stay in
 * this plugin exactly as before; only the photo files live in the bucket.
 *
 *  - The bucket stays private. Each photo is shown through a signed link
 *    that expires; links are stable for six hours at a time so browsers can
 *    cache them. With a public address set (photos.yoursite.com through
 *    Cloudflare or CloudFront) photos load from that address instead.
 *  - Every gallery gets its own random folder, so a photo's address can't be
 *    guessed from the client's name or shoot date.
 *  - A photo is deleted from the server only after the bucket has confirmed
 *    the upload (Content-MD5 checked by the bucket, size checked after).
 *  - Older galleries move over in the background, a batch at a time.
 *
 * No SDK: requests are signed here with AWS Signature Version 4 and sent
 * with cURL, streaming files to and from disk.
 */
class TwellerFlow2_Storage {

    const OPT         = 'tweller_flow_2_storage';
    const OPT_DIR     = 'tweller_flow_2_s3_dir_';       // + session id → that gallery's folder
    const OPT_STATUS  = 'tweller_flow_2_storage_status'; // mover progress and last error
    const OPT_FAILS   = 'tweller_flow_2_storage_fails';  // photo id → failed attempts
    const DB_OPT      = 'tweller_flow_2_storage_db';
    const DB_VERSION  = '1';
    const CRON        = 'tweller_storage_move';
    const LOCK        = 'tf2_storage_lock';
    const OPT_PAUSED  = 'tweller_flow_2_storage_paused'; // when moving was paused (0 = not paused)
    const LINK_WINDOW = 21600;   // signed links change every 6 hours…
    const LINK_LIFE   = 43200;   // …and each lasts 12, so a fresh one is good for at least 6
    const MAX_FAILS   = 3;
    const FRESH       = 600;   // seconds a new upload is left to finish its own move

    private static $signing_keys = array();

    public static function init() {
        self::maybe_upgrade();
        add_filter( 'cron_schedules', array( __CLASS__, 'cron_schedules' ) );
        add_action( self::CRON, array( __CLASS__, 'cron_move' ) );
        add_action( 'wp_ajax_tf2_storage_move', array( __CLASS__, 'ajax_move' ) );
        add_action( 'wp_ajax_tf2_storage_pause', array( __CLASS__, 'ajax_pause' ) );
        add_action( 'admin_init', array( __CLASS__, 'handle_admin_post' ) );
        add_action( 'admin_menu', array( __CLASS__, 'admin_menu' ), 30 );
        add_action( 'init', array( __CLASS__, 'schedule' ), 20 );
    }

    // ── Settings ──────────────────────────────────────

    public static function providers() {
        return array(
            'b2'     => 'Backblaze B2',
            'aws'    => 'Amazon S3',
            'r2'     => 'Cloudflare R2',
            'wasabi' => 'Wasabi',
            'other'  => 'Other S3-compatible',
        );
    }

    public static function settings() {
        $s = get_option( self::OPT, array() );
        $s = array_merge( array(
            'enabled'    => false,   // new uploads go to the bucket
            'provider'   => 'b2',
            'region'     => '',
            'endpoint'   => '',      // e.g. s3.us-east-005.backblazeb2.com (not needed for Amazon S3)
            'bucket'     => '',
            'key_id'     => '',
            'secret'     => '',
            'public_url' => '',      // optional: https://photos.example.com
            'auto_move'  => true,    // move older galleries in the background
        ), is_array( $s ) ? $s : array() );
        // wp-config.php can hold the keys instead of the database.
        if ( defined( 'TWELLER_STORAGE_KEY_ID' ) && TWELLER_STORAGE_KEY_ID ) $s['key_id'] = TWELLER_STORAGE_KEY_ID;
        if ( defined( 'TWELLER_STORAGE_SECRET' ) && TWELLER_STORAGE_SECRET ) $s['secret'] = TWELLER_STORAGE_SECRET;
        return $s;
    }

    public static function save_settings( $in ) {
        $old = get_option( self::OPT, array() );
        $old = is_array( $old ) ? $old : array();
        $provider = sanitize_key( $in['provider'] ?? 'b2' );
        if ( ! isset( self::providers()[ $provider ] ) ) $provider = 'b2';
        $endpoint = trim( (string) ( $in['endpoint'] ?? '' ) );
        $endpoint = preg_replace( '#/+$#', '', $endpoint );
        if ( $endpoint !== '' && ! preg_match( '#^https?://#i', $endpoint ) ) $endpoint = 'https://' . $endpoint;
        $public = trim( (string) ( $in['public_url'] ?? '' ) );
        $public = $public === '' ? '' : esc_url_raw( preg_match( '#^https?://#i', $public ) ? $public : 'https://' . $public );
        $secret = trim( (string) ( $in['secret'] ?? '' ) );
        update_option( self::OPT, array(
            'enabled'    => ! empty( $in['enabled'] ),
            'provider'   => $provider,
            'region'     => sanitize_text_field( trim( (string) ( $in['region'] ?? '' ) ) ),
            'endpoint'   => $endpoint,
            'bucket'     => sanitize_text_field( trim( (string) ( $in['bucket'] ?? '' ) ) ),
            'key_id'     => sanitize_text_field( trim( (string) ( $in['key_id'] ?? '' ) ) ),
            // Blank keeps the saved secret (the form never shows it).
            'secret'     => $secret !== '' ? $secret : (string) ( $old['secret'] ?? '' ),
            'public_url' => untrailingslashit( $public ),
            'auto_move'  => ! empty( $in['auto_move'] ),
        ), false );
        self::$signing_keys = array();
        self::schedule();
    }

    /** Bucket, keys and where to reach it are all filled in. */
    public static function configured() {
        $s = self::settings();
        if ( $s['bucket'] === '' || $s['key_id'] === '' || $s['secret'] === '' ) return false;
        return $s['provider'] === 'aws' ? self::region() !== '' : $s['endpoint'] !== '';
    }

    /** New uploads (and the background mover) go to the bucket. */
    public static function active() {
        $s = self::settings();
        return ! empty( $s['enabled'] ) && self::configured() && function_exists( 'curl_init' );
    }

    public static function region() {
        $s = self::settings();
        if ( $s['region'] !== '' ) return $s['region'];
        if ( $s['provider'] === 'r2' ) return 'auto';
        if ( $s['provider'] === 'aws' ) return 'us-east-1';
        // s3.us-east-005.backblazeb2.com → us-east-005; s3.eu-central-1.wasabisys.com → eu-central-1
        if ( preg_match( '#^(?:https?://)?s3\.([a-z0-9-]+)\.#i', $s['endpoint'], $m ) ) return strtolower( $m[1] );
        return 'us-east-1';
    }

    // ── Addresses ─────────────────────────────────────

    /** [ scheme, host(:port), path ] for an object key ('' = the bucket itself). */
    private static function locate( $key ) {
        $s      = self::settings();
        $bucket = $s['bucket'];
        if ( $s['provider'] === 'aws' && $s['endpoint'] === '' ) {
            $scheme = 'https';
            $host   = 's3.' . self::region() . '.amazonaws.com';
            $path_style = strpos( $bucket, '.' ) !== false;   // dotted names break the TLS wildcard
        } else {
            $ep     = $s['endpoint'] !== '' ? $s['endpoint'] : 'https://s3.' . self::region() . '.amazonaws.com';
            $scheme = stripos( $ep, 'http://' ) === 0 ? 'http' : 'https';
            $host   = preg_replace( '#^https?://#i', '', $ep );
            $host   = preg_replace( '#/.*$#', '', $host );
            $path_style = true;
        }
        $ekey = self::encode_key( $key );
        if ( $path_style ) {
            return array( $scheme, $host, '/' . rawurlencode( $bucket ) . ( $key !== '' ? '/' . $ekey : '/' ) );
        }
        return array( $scheme, $bucket . '.' . $host, '/' . $ekey );
    }

    public static function encode_key( $key ) {
        return implode( '/', array_map( 'rawurlencode', explode( '/', (string) $key ) ) );
    }

    /** Where a browser loads $key from: the public address, or a signed link. */
    public static function url( $key ) {
        $s = self::settings();
        if ( $s['public_url'] !== '' ) return $s['public_url'] . '/' . self::encode_key( $key );
        $now = time();
        return self::presign( $key, self::LINK_LIFE, array(), $now - ( $now % self::LINK_WINDOW ) );
    }

    /** A signed download link that saves the photo under $filename. */
    public static function download_url( $key, $filename ) {
        $name = str_replace( array( '"', "\r", "\n" ), '', (string) $filename );
        return self::presign( $key, 3600, array(
            'response-content-disposition' => 'attachment; filename="' . $name . '"',
        ) );
    }

    /** Bucket object addresses start with these (public address and/or the bucket's own). */
    private static function url_bases() {
        $s     = self::settings();
        $bases = array();
        if ( $s['public_url'] !== '' ) $bases[] = $s['public_url'] . '/';
        if ( self::configured() ) {
            list( $scheme, $host, $path ) = self::locate( '' );
            $bases[] = $scheme . '://' . $host . rtrim( $path, '/' ) . '/';
        }
        return $bases;
    }

    /** The object key if $url points into the bucket, else ''. */
    public static function key_from_url( $url ) {
        $url = (string) $url;
        $bare = preg_replace( '/[?#].*$/', '', $url );
        foreach ( self::url_bases() as $base ) {
            if ( strpos( $bare, $base ) === 0 ) return rawurldecode( substr( $bare, strlen( $base ) ) );
        }
        return '';
    }

    public static function owns_url( $url ) {
        return self::key_from_url( $url ) !== '';
    }

    /** For saving on an order: the address without an expiring signature. */
    public static function canonical_url( $url ) {
        return self::owns_url( $url ) ? preg_replace( '/[?#].*$/', '', (string) $url ) : (string) $url;
    }

    /** For showing a saved address: a working link again (re-signed if needed). */
    public static function fresh_url( $url ) {
        $key = self::key_from_url( $url );
        return $key !== '' ? self::url( $key ) : (string) $url;
    }

    public static function thumb_key( $key ) {
        $dir = dirname( $key );
        return ( $dir === '.' ? '' : $dir . '/' ) . 'thumbs/' . basename( $key );
    }

    /** This gallery's folder in the bucket, made once: "<shoot code>-<16 random hex>". */
    public static function gallery_dir( $session_id, $session_code ) {
        $opt = self::OPT_DIR . (int) $session_id;
        $dir = (string) get_option( $opt, '' );
        if ( $dir === '' ) {
            $code = preg_replace( '/[^A-Za-z0-9\-]/', '', (string) $session_code );
            $dir  = 'galleries/' . ( $code !== '' ? $code . '-' : '' ) . bin2hex( random_bytes( 8 ) );
            add_option( $opt, $dir, '', false );
            $dir = (string) get_option( $opt, $dir );   // another request may have won the race
        }
        return $dir;
    }

    // ── Signing (AWS Signature Version 4) ─────────────

    private static function signing_key( $date, $region ) {
        $k = $date . '/' . $region;
        if ( ! isset( self::$signing_keys[ $k ] ) ) {
            $s  = self::settings();
            $kd = hash_hmac( 'sha256', $date, 'AWS4' . $s['secret'], true );
            $kr = hash_hmac( 'sha256', $region, $kd, true );
            $ks = hash_hmac( 'sha256', 's3', $kr, true );
            self::$signing_keys[ $k ] = hash_hmac( 'sha256', 'aws4_request', $ks, true );
        }
        return self::$signing_keys[ $k ];
    }

    private static function canonical_query( array $query ) {
        $pairs = array();
        foreach ( $query as $k => $v ) $pairs[ rawurlencode( (string) $k ) ] = rawurlencode( (string) $v );
        ksort( $pairs, SORT_STRING );
        $out = array();
        foreach ( $pairs as $k => $v ) $out[] = $k . '=' . $v;
        return implode( '&', $out );
    }

    /**
     * Signed headers for a request. $headers: lowercase name => value, sent
     * as given. Returns them with host, x-amz-date, x-amz-content-sha256 and
     * authorization added.
     */
    public static function sign_headers( $method, $host, $path, array $query, array $headers, $payload_hash, $time = null ) {
        $s       = self::settings();
        $region  = self::region();
        $time    = $time === null ? time() : (int) $time;
        $amzdate = gmdate( 'Ymd\THis\Z', $time );
        $date    = substr( $amzdate, 0, 8 );

        $headers['host']                 = $host;
        $headers['x-amz-date']           = $amzdate;
        $headers['x-amz-content-sha256'] = $payload_hash;
        $canon = array();
        foreach ( $headers as $k => $v ) $canon[ strtolower( $k ) ] = trim( preg_replace( '/\s+/', ' ', (string) $v ) );
        ksort( $canon, SORT_STRING );
        $lines = '';
        foreach ( $canon as $k => $v ) $lines .= $k . ':' . $v . "\n";
        $signed = implode( ';', array_keys( $canon ) );

        $creq  = implode( "\n", array( $method, $path, self::canonical_query( $query ), $lines, $signed, $payload_hash ) );
        $scope = $date . '/' . $region . '/s3/aws4_request';
        $sts   = "AWS4-HMAC-SHA256\n" . $amzdate . "\n" . $scope . "\n" . hash( 'sha256', $creq );
        $sig   = hash_hmac( 'sha256', $sts, self::signing_key( $date, $region ) );

        $canon['authorization'] = 'AWS4-HMAC-SHA256 Credential=' . $s['key_id'] . '/' . $scope
            . ', SignedHeaders=' . $signed . ', Signature=' . $sig;
        return $canon;
    }

    /** A presigned GET link for $key, valid $expires seconds from $time. */
    public static function presign( $key, $expires = 3600, array $params = array(), $time = null ) {
        $s       = self::settings();
        $region  = self::region();
        $time    = $time === null ? time() : (int) $time;
        $amzdate = gmdate( 'Ymd\THis\Z', $time );
        $date    = substr( $amzdate, 0, 8 );
        $scope   = $date . '/' . $region . '/s3/aws4_request';
        list( $scheme, $host, $path ) = self::locate( $key );

        $query = array_merge( $params, array(
            'X-Amz-Algorithm'     => 'AWS4-HMAC-SHA256',
            'X-Amz-Credential'    => $s['key_id'] . '/' . $scope,
            'X-Amz-Date'          => $amzdate,
            'X-Amz-Expires'       => (string) max( 1, min( 604800, (int) $expires ) ),
            'X-Amz-SignedHeaders' => 'host',
        ) );
        $cq    = self::canonical_query( $query );
        $creq  = implode( "\n", array( 'GET', $path, $cq, 'host:' . $host . "\n", 'host', 'UNSIGNED-PAYLOAD' ) );
        $sts   = "AWS4-HMAC-SHA256\n" . $amzdate . "\n" . $scope . "\n" . hash( 'sha256', $creq );
        $sig   = hash_hmac( 'sha256', $sts, self::signing_key( $date, $region ) );
        return $scheme . '://' . $host . $path . '?' . $cq . '&X-Amz-Signature=' . $sig;
    }

    // ── Requests ──────────────────────────────────────

    /**
     * One signed request. $o: query, headers, body (string), file (path to
     * PUT), sink (callable receiving body chunks of a 2xx GET), timeout.
     * Returns [ status, headers, body, error ].
     */
    private static function request( $method, $key, array $o = array() ) {
        $res = array( 'status' => 0, 'headers' => array(), 'body' => '', 'error' => '' );
        if ( ! function_exists( 'curl_init' ) ) { $res['error'] = 'PHP cURL is not available on this server.'; return $res; }

        list( $scheme, $host, $path ) = self::locate( $key );
        $query   = $o['query'] ?? array();
        $headers = $o['headers'] ?? array();
        if ( isset( $o['file'] ) )      $hash = hash_file( 'sha256', $o['file'] );
        elseif ( isset( $o['body'] ) )  $hash = hash( 'sha256', $o['body'] );
        else                            $hash = hash( 'sha256', '' );

        $signed = self::sign_headers( $method, $host, $path, $query, $headers, $hash );
        $send   = array( 'Expect:' );
        foreach ( $signed as $k => $v ) if ( $k !== 'host' ) $send[] = $k . ': ' . $v;

        $cq  = self::canonical_query( $query );
        $url = $scheme . '://' . $host . $path . ( $cq !== '' ? '?' . $cq : '' );

        $ch = curl_init( $url );
        $fh = null;
        curl_setopt( $ch, CURLOPT_CUSTOMREQUEST, $method );
        curl_setopt( $ch, CURLOPT_HTTPHEADER, $send );
        curl_setopt( $ch, CURLOPT_CONNECTTIMEOUT, 15 );
        curl_setopt( $ch, CURLOPT_TIMEOUT, (int) ( $o['timeout'] ?? 120 ) );
        curl_setopt( $ch, CURLOPT_FOLLOWLOCATION, false );
        $ca = ABSPATH . WPINC . '/certificates/ca-bundle.crt';
        if ( $scheme === 'https' && is_readable( $ca ) ) curl_setopt( $ch, CURLOPT_CAINFO, $ca );
        if ( $method === 'HEAD' ) curl_setopt( $ch, CURLOPT_NOBODY, true );

        if ( isset( $o['file'] ) ) {
            $fh = fopen( $o['file'], 'rb' );
            curl_setopt( $ch, CURLOPT_UPLOAD, true );
            curl_setopt( $ch, CURLOPT_INFILE, $fh );
            curl_setopt( $ch, CURLOPT_INFILESIZE, filesize( $o['file'] ) );
        } elseif ( isset( $o['body'] ) ) {
            curl_setopt( $ch, CURLOPT_POSTFIELDS, $o['body'] );
        }

        $status = 0;
        curl_setopt( $ch, CURLOPT_HEADERFUNCTION, function ( $ch, $line ) use ( &$res, &$status ) {
            if ( preg_match( '#^HTTP/\S+\s+(\d{3})#', $line, $m ) ) { $status = (int) $m[1]; $res['headers'] = array(); }
            elseif ( strpos( $line, ':' ) !== false ) {
                list( $k, $v ) = explode( ':', $line, 2 );
                $res['headers'][ strtolower( trim( $k ) ) ] = trim( $v );
            }
            return strlen( $line );
        } );
        $sink = $o['sink'] ?? null;
        curl_setopt( $ch, CURLOPT_WRITEFUNCTION, function ( $ch, $chunk ) use ( &$res, &$status, $sink ) {
            if ( $sink && $status >= 200 && $status < 300 ) {
                if ( call_user_func( $sink, $chunk ) === false ) return 0;   // abort
            } elseif ( strlen( $res['body'] ) < 65536 ) {
                $res['body'] .= $chunk;
            }
            return strlen( $chunk );
        } );

        $ok = curl_exec( $ch );
        $res['status'] = $status ?: (int) curl_getinfo( $ch, CURLINFO_RESPONSE_CODE );
        if ( $ok === false ) $res['error'] = curl_error( $ch );
        curl_close( $ch );
        if ( $fh ) fclose( $fh );
        return $res;
    }

    /** A readable reason from a failed response. */
    private static function why( $r, $what ) {
        if ( $r['error'] !== '' ) return $what . ': ' . $r['error'];
        $msg = '';
        if ( preg_match( '#<Code>(.*?)</Code>#s', $r['body'], $m ) ) $msg = $m[1];
        if ( preg_match( '#<Message>(.*?)</Message>#s', $r['body'], $m ) ) $msg .= ( $msg ? ' — ' : '' ) . $m[1];
        $hint = '';
        if ( $r['status'] === 403 ) $hint = ' Check the key ID, secret key and that the key is allowed to use this bucket.';
        if ( $r['status'] === 404 && stripos( $msg, 'NoSuchBucket' ) !== false ) $hint = ' Check the bucket name and endpoint/region.';
        if ( $r['status'] === 301 || stripos( $msg, 'PermanentRedirect' ) !== false || stripos( $msg, 'AuthorizationHeaderMalformed' ) !== false ) $hint = ' The region doesn\'t match the bucket\'s region.';
        return $what . ' failed (HTTP ' . $r['status'] . ( $msg ? ': ' . wp_strip_all_tags( $msg ) : '' ) . ').' . $hint;
    }

    /** Upload a file. The bucket rejects it unless every byte arrived (Content-MD5). */
    public static function put_file( $path, $key, $content_type = '' ) {
        if ( ! is_readable( $path ) ) return new WP_Error( 'storage_read', 'Could not read ' . basename( $path ) );
        if ( $content_type === '' ) {
            $ft = wp_check_filetype( $path );
            $content_type = $ft['type'] ?: 'application/octet-stream';
        }
        $size = filesize( $path );
        $r = self::request( 'PUT', $key, array(
            'file'    => $path,
            'headers' => array(
                'content-md5'   => base64_encode( md5_file( $path, true ) ),
                'content-type'  => $content_type,
                'cache-control' => 'public, max-age=31536000, immutable',
            ),
            'timeout' => max( 120, (int) ( $size / 262144 ) ),   // at least ~256 KB/s
        ) );
        if ( $r['status'] !== 200 ) return new WP_Error( 'storage_put', self::why( $r, 'Upload of ' . basename( $path ) ) );
        return true;
    }

    public static function put_string( $body, $key, $content_type = 'text/plain' ) {
        $r = self::request( 'PUT', $key, array(
            'body'    => $body,
            'headers' => array( 'content-md5' => base64_encode( md5( $body, true ) ), 'content-type' => $content_type ),
        ) );
        if ( $r['status'] !== 200 ) return new WP_Error( 'storage_put', self::why( $r, 'Upload' ) );
        return true;
    }

    /** [ exists, size ] or WP_Error. */
    public static function head( $key ) {
        $r = self::request( 'HEAD', $key, array( 'timeout' => 30 ) );
        if ( $r['status'] === 200 ) return array( 'exists' => true, 'size' => (int) ( $r['headers']['content-length'] ?? -1 ) );
        if ( $r['status'] === 404 ) return array( 'exists' => false, 'size' => 0 );
        return new WP_Error( 'storage_head', self::why( $r, 'Check' ) );
    }

    public static function delete( $key ) {
        $r = self::request( 'DELETE', $key, array( 'timeout' => 30 ) );
        return in_array( $r['status'], array( 200, 204, 404 ), true );
    }

    /** Delete many keys, up to 1,000 per request. Returns how many requests failed. */
    public static function delete_many( array $keys ) {
        $keys = array_values( array_unique( array_filter( array_map( 'strval', $keys ) ) ) );
        $bad  = 0;
        foreach ( array_chunk( $keys, 1000 ) as $chunk ) {
            $xml = '<?xml version="1.0" encoding="UTF-8"?><Delete><Quiet>true</Quiet>';
            foreach ( $chunk as $k ) $xml .= '<Object><Key>' . htmlspecialchars( $k, ENT_XML1 | ENT_QUOTES, 'UTF-8' ) . '</Key></Object>';
            $xml .= '</Delete>';
            $r = self::request( 'POST', '', array(
                'query'   => array( 'delete' => '' ),
                'body'    => $xml,
                'headers' => array( 'content-md5' => base64_encode( md5( $xml, true ) ), 'content-type' => 'application/xml' ),
            ) );
            if ( $r['status'] !== 200 || strpos( $r['body'], '<Error>' ) !== false ) {
                // Some services lack batch delete: fall back to one at a time.
                foreach ( $chunk as $k ) if ( ! self::delete( $k ) ) $bad++;
            }
        }
        return $bad;
    }

    /** Stream $key through $out( $chunk ). Returns bytes sent or WP_Error. */
    public static function stream( $key, $out ) {
        $n = 0;
        $r = self::request( 'GET', $key, array(
            'timeout' => 3600,
            'sink'    => function ( $chunk ) use ( $out, &$n ) {
                $n += strlen( $chunk );
                $out( $chunk );
                return ! connection_aborted();
            },
        ) );
        if ( $r['status'] !== 200 ) return new WP_Error( 'storage_get', self::why( $r, 'Download of ' . basename( $key ) ) );
        return $n;
    }

    /** Download $key to a local file. */
    public static function get_to_file( $key, $path ) {
        $fh = @fopen( $path, 'wb' );
        if ( ! $fh ) return new WP_Error( 'storage_write', 'Could not write a temporary file on the server.' );
        $r = self::request( 'GET', $key, array(
            'timeout' => 600,
            'sink'    => function ( $chunk ) use ( $fh ) { return fwrite( $fh, $chunk ) !== false; },
        ) );
        fclose( $fh );
        if ( $r['status'] !== 200 ) { @unlink( $path ); return new WP_Error( 'storage_get', self::why( $r, 'Download of ' . basename( $key ) ) ); }
        return true;
    }

    /** A reader for TwellerFlow2_Zip_Stream. */
    public static function zip_reader( $key ) {
        return function ( $out ) use ( $key ) { return self::stream( $key, $out ); };
    }

    // ── Moving photos into the bucket ─────────────────

    /**
     * Upload one gallery photo (and its thumbnail) and free the server copy.
     * Returns [ 'ok' => bool, 'freed' => bytes, 'error' => string ].
     */
    public static function push_photo( $photo ) {
        global $wpdb;
        $table = $wpdb->prefix . 'tweller_gallery_photos';
        $dir   = TwellerFlow2_Gallery::get_gallery_dir( $photo->session_code );
        $orig  = $dir . '/' . $photo->filename;
        $thumb = $dir . '/thumbs/' . $photo->filename;

        if ( ! is_file( $orig ) ) {
            // Gone from the server: either the upload (or another run) moved it
            // a moment ago, or it was deleted. Only a photo still marked as on
            // the server is recorded as missing.
            $now = $wpdb->get_var( $wpdb->prepare( "SELECT storage FROM $table WHERE id = %d", $photo->id ) );
            if ( $now !== 'local' && $now !== '' ) return array( 'ok' => false, 'freed' => 0, 'error' => 'skipped' );
            $wpdb->query( $wpdb->prepare( "UPDATE $table SET storage = 'missing' WHERE id = %d AND storage = 'local'", $photo->id ) );
            return array( 'ok' => false, 'freed' => 0, 'error' => 'missing' );
        }

        $size = (int) filesize( $orig );
        $crc  = hash_file( 'crc32b', $orig );
        $key  = self::gallery_dir( $photo->session_id, $photo->session_code ) . '/' . $photo->filename;

        $put = self::put_file( $orig, $key );
        if ( is_wp_error( $put ) ) return array( 'ok' => false, 'freed' => 0, 'error' => $put->get_error_message() );
        $h = self::head( $key );
        if ( is_wp_error( $h ) ) return array( 'ok' => false, 'freed' => 0, 'error' => $h->get_error_message() );
        if ( ! $h['exists'] || ( $h['size'] >= 0 && $h['size'] !== $size ) ) {
            return array( 'ok' => false, 'freed' => 0, 'error' => 'The bucket copy of ' . $photo->filename . ' did not match — kept on the server.' );
        }

        if ( ! is_file( $thumb ) ) {
            wp_mkdir_p( dirname( $thumb ) );
            TwellerFlow2_Gallery::create_thumbnail( $orig, $thumb, 800 );
        }
        if ( is_file( $thumb ) ) {
            $tput = self::put_file( $thumb, self::thumb_key( $key ) );
            if ( is_wp_error( $tput ) ) return array( 'ok' => false, 'freed' => 0, 'error' => $tput->get_error_message() );
        }

        $wpdb->update( $table, array(
            'storage'    => 's3',
            'remote_key' => $key,
            'file_size'  => $size,
            'crc32'      => $crc,
        ), array( 'id' => $photo->id ) );
        if ( ! $wpdb->get_var( $wpdb->prepare( "SELECT id FROM $table WHERE id = %d", $photo->id ) ) ) {
            // Deleted from the gallery while it was being sent.
            self::delete_many( array( $key, self::thumb_key( $key ) ) );
            return array( 'ok' => false, 'freed' => 0, 'error' => 'skipped' );
        }

        $freed = $size + ( is_file( $thumb ) ? (int) filesize( $thumb ) : 0 );
        @unlink( $orig );
        @unlink( $thumb );
        return array( 'ok' => true, 'freed' => $freed, 'error' => '' );
    }

    /** Photos still on the server, oldest first, skipping ones that keep failing. */
    private static function pending_rows( $limit ) {
        global $wpdb;
        $table = $wpdb->prefix . 'tweller_gallery_photos';
        $fails = array_keys( array_filter( (array) get_option( self::OPT_FAILS, array() ), function ( $n ) { return $n >= self::MAX_FAILS; } ) );
        $skip  = $fails ? ' AND id NOT IN (' . implode( ',', array_map( 'intval', $fails ) ) . ')' : '';
        return (array) $wpdb->get_results( $wpdb->prepare(
            "SELECT * FROM $table WHERE storage = 'local'$skip AND ( uploaded_at IS NULL OR uploaded_at < %s ) ORDER BY id ASC LIMIT %d",
            self::fresh_cutoff(), $limit
        ) );
    }

    /**
     * Photos uploaded after this moment are still being sent to the bucket by
     * their own upload, so the background mover leaves them alone. If that
     * upload couldn't reach the bucket, the mover picks the photo up after.
     */
    private static function fresh_cutoff() {
        return wp_date( 'Y-m-d H:i:s', time() - self::FRESH );
    }

    public static function counts() {
        global $wpdb;
        $table = $wpdb->prefix . 'tweller_gallery_photos';
        $rows  = (array) $wpdb->get_results( "SELECT storage, COUNT(*) AS n, SUM(file_size) AS bytes FROM $table GROUP BY storage" );
        $out   = array( 'local' => 0, 's3' => 0, 'missing' => 0, 's3_bytes' => 0, 'stuck' => 0, 'recent' => 0 );
        foreach ( $rows as $r ) {
            $k = $r->storage ?: 'local';
            $out[ $k ] = (int) $r->n;
            if ( $k === 's3' ) $out['s3_bytes'] = (float) $r->bytes;
        }
        $out['recent'] = (int) $wpdb->get_var( $wpdb->prepare( "SELECT COUNT(*) FROM $table WHERE storage = 'local' AND uploaded_at >= %s", self::fresh_cutoff() ) );
        $out['stuck'] = count( array_filter( (array) get_option( self::OPT_FAILS, array() ), function ( $n ) { return $n >= self::MAX_FAILS; } ) );
        return $out;
    }

    /** Move photos for up to $seconds. Returns the run's summary. */
    public static function move_batch( $seconds = 20 ) {
        $sum = array( 'moved' => 0, 'freed' => 0, 'errors' => array(), 'busy' => false, 'paused' => false );
        if ( ! self::active() ) { $sum['errors'][] = 'Photo storage is off or not set up.'; return $sum; }
        if ( self::paused() ) { $sum['paused'] = true; return $sum; }

        // One mover at a time (admin page and background run).
        $now  = time();
        $lock = (int) get_option( self::LOCK, 0 );
        if ( $lock && $now - $lock < 90 ) { $sum['busy'] = true; return $sum; }
        update_option( self::LOCK, $now, false );

        $start = microtime( true );
        $fails = (array) get_option( self::OPT_FAILS, array() );
        while ( microtime( true ) - $start < $seconds ) {
            $rows = self::pending_rows( 10 );
            if ( ! $rows ) break;
            $errors_this_round = 0;
            foreach ( $rows as $p ) {
                if ( microtime( true ) - $start >= $seconds ) break;
                // Pause takes effect between photos, not at the end of the batch.
                if ( self::paused() ) { $sum['paused'] = true; break 2; }
                $r = self::push_photo( $p );
                if ( $r['ok'] ) {
                    $sum['moved']++;
                    $sum['freed'] += $r['freed'];
                    unset( $fails[ $p->id ] );
                } elseif ( $r['error'] !== 'missing' && $r['error'] !== 'skipped' ) {
                    $fails[ $p->id ] = (int) ( $fails[ $p->id ] ?? 0 ) + 1;
                    $sum['errors'][] = $r['error'];
                    $errors_this_round++;
                }
                update_option( self::LOCK, time(), false );
            }
            update_option( self::OPT_FAILS, $fails, false );
            if ( $errors_this_round >= 3 ) break;   // likely a settings problem: stop and report
        }
        update_option( self::OPT_FAILS, $fails, false );
        delete_option( self::LOCK );

        $st = (array) get_option( self::OPT_STATUS, array() );
        $st['moved_total'] = (int) ( $st['moved_total'] ?? 0 ) + $sum['moved'];
        $st['freed_total'] = (float) ( $st['freed_total'] ?? 0 ) + $sum['freed'];
        $st['last_run']    = time();
        $st['last_error']  = $sum['errors'] ? end( $sum['errors'] ) : '';
        update_option( self::OPT_STATUS, $st, false );
        return $sum;
    }

    /** Clear "stuck" marks so those photos are tried again. */
    public static function retry_stuck() {
        delete_option( self::OPT_FAILS );
    }

    // ── Background runs ───────────────────────────────

    public static function cron_schedules( $s ) {
        $s['tf2_five_minutes'] = array( 'interval' => 300, 'display' => 'Every five minutes' );
        return $s;
    }

    public static function schedule() {
        $s    = self::settings();
        $want = self::active() && ! empty( $s['auto_move'] ) && ! self::paused();
        $next = wp_next_scheduled( self::CRON );
        if ( $want && ! $next ) wp_schedule_event( time() + 60, 'tf2_five_minutes', self::CRON );
        if ( ! $want && $next ) wp_clear_scheduled_hook( self::CRON );
    }

    public static function cron_move() {
        $s = self::settings();
        if ( ! self::active() || empty( $s['auto_move'] ) || self::paused() ) return;
        if ( ! self::pending_rows( 1 ) ) return;
        self::move_batch( 45 );
    }

    /**
     * When moving was paused (a timestamp), or 0. Read straight from the
     * database so a batch already running sees a pause pressed elsewhere.
     */
    public static function paused() {
        global $wpdb;
        if ( empty( $wpdb->options ) ) return (int) get_option( self::OPT_PAUSED, 0 );
        return (int) $wpdb->get_var( $wpdb->prepare( "SELECT option_value FROM {$wpdb->options} WHERE option_name = %s LIMIT 1", self::OPT_PAUSED ) );
    }

    /** Pause or resume moving older photos. New uploads still go to the bucket. */
    public static function set_paused( $on ) {
        if ( $on ) update_option( self::OPT_PAUSED, time(), false );
        else delete_option( self::OPT_PAUSED );
        wp_cache_delete( self::OPT_PAUSED, 'options' );
        self::schedule();
    }

    public static function ajax_pause() {
        if ( ! current_user_can( 'manage_options' ) ) wp_send_json_error( 'Not allowed', 403 );
        check_ajax_referer( 'tf2_storage_move' );
        self::set_paused( ( $_POST['state'] ?? '' ) === 'pause' );
        wp_send_json_success( array( 'paused' => self::paused(), 'counts' => self::counts() ) );
    }

    public static function ajax_move() {
        if ( ! current_user_can( 'manage_options' ) ) wp_send_json_error( 'Not allowed', 403 );
        check_ajax_referer( 'tf2_storage_move' );
        if ( ! empty( $_POST['retry'] ) ) self::retry_stuck();
        $sum = self::move_batch( 8 );   // short steps: live progress, quick to pause
        wp_send_json_success( array(
            'run'    => $sum,
            'counts' => self::counts(),
            'free'   => class_exists( 'TwellerFlow2_Storage_Guard' ) ? TwellerFlow2_Storage_Guard::free_bytes() : null,
        ) );
    }

    // ── Connection test ───────────────────────────────

    /**
     * Upload, read back (the same way a gallery visitor's browser will),
     * and delete a small test file. Returns a list of [ ok, step ] lines.
     */
    public static function test() {
        $steps = array();
        if ( ! function_exists( 'curl_init' ) ) return array( array( false, 'PHP cURL is missing on this server — ask your host to enable it.' ) );
        if ( ! self::configured() ) return array( array( false, 'Fill in the bucket, key ID, secret key and endpoint (or region) first.' ) );

        $key  = 'tweller-connection-test/' . wp_generate_password( 10, false ) . '.txt';
        $body = 'Tweller connection test ' . gmdate( 'c' );
        $put  = self::put_string( $body, $key, 'text/plain' );
        if ( is_wp_error( $put ) ) return array( array( false, $put->get_error_message() ) );
        $steps[] = array( true, 'Uploaded a test file to the bucket.' );

        $h = self::head( $key );
        $steps[] = is_wp_error( $h ) ? array( false, $h->get_error_message() ) : array( (bool) $h['exists'], $h['exists'] ? 'The bucket confirmed it.' : 'The bucket says the file is not there.' );

        $url = self::url( $key );
        $get = wp_remote_get( $url, array( 'timeout' => 20 ) );
        $ok  = ! is_wp_error( $get ) && (int) wp_remote_retrieve_response_code( $get ) === 200 && trim( wp_remote_retrieve_body( $get ) ) === $body;
        $s   = self::settings();
        if ( $ok ) {
            $steps[] = array( true, $s['public_url'] !== '' ? 'It loads from ' . $s['public_url'] . '.' : 'It loads through a signed link, the way gallery visitors will see photos.' );
        } else {
            $code = is_wp_error( $get ) ? $get->get_error_message() : 'HTTP ' . wp_remote_retrieve_response_code( $get );
            $steps[] = array( false, ( $s['public_url'] !== '' ? 'It did not load from ' . $s['public_url'] . ' (' . $code . '). Check the address and its Cloudflare/CloudFront setup, or clear the field to use signed links.' : 'It did not load through a signed link (' . $code . ').' ) );
        }

        $steps[] = array( self::delete( $key ), 'Deleted the test file.' );
        return $steps;
    }

    // ── Database ──────────────────────────────────────

    public static function maybe_upgrade() {
        if ( get_option( self::DB_OPT ) === self::DB_VERSION ) return;
        TwellerFlow2_Gallery::create_table();   // adds storage, remote_key, file_size, crc32
        update_option( self::DB_OPT, self::DB_VERSION );
    }

    // ── Admin ─────────────────────────────────────────

    public static function admin_menu() {
        add_submenu_page( 'tweller-flow-2', 'Photo Storage', 'Photo Storage', 'manage_options', 'tweller-flow-2-storage', array( __CLASS__, 'page' ) );
    }

    public static function page() {
        if ( ! current_user_can( 'manage_options' ) ) return;
        include TWELLER_FLOW_2_PLUGIN_DIR . 'admin/views/storage.php';
    }

    public static function handle_admin_post() {
        if ( empty( $_POST['tf2_storage_action'] ) || ! current_user_can( 'manage_options' ) ) return;
        check_admin_referer( 'tf2_storage' );
        $action = sanitize_key( $_POST['tf2_storage_action'] );
        $back   = admin_url( 'admin.php?page=tweller-flow-2-storage' );
        if ( $action === 'save' || $action === 'save_test' ) {
            self::save_settings( wp_unslash( $_POST ) );
            if ( $action === 'save_test' ) {
                set_transient( 'tf2_storage_test_' . get_current_user_id(), self::test(), 300 );
                $back = add_query_arg( 'tested', 1, $back );
            } else {
                $back = add_query_arg( 'saved', 1, $back );
            }
        }
        wp_safe_redirect( $back );
        exit;
    }
}
